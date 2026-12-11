require('dotenv').config();
const express = require('express');
const { Telegraf, Markup } = require('telegraf');
const { ref } = require('./firebase');
const { t } = require('./i18n');
const { createOrder, getOrderStatus } = require('./orvixpay');
const { ensureUser, getUser, creditWallet } = require('./store');

const required = ['BOT_TOKEN', 'OWNER_ID', 'FIREBASE_DATABASE_URL', 'ORVIX_API_KEY', 'PAYMENT_REDIRECT_URL'];
for (const key of required) if (!process.env[key]) throw new Error(`Missing environment variable: ${key}`);
const bot = new Telegraf(process.env.BOT_TOKEN);
const app = express();
app.use(express.json());
const OWNER = String(process.env.OWNER_ID);
const isAdmin = (id) => String(id) === OWNER;

function mainKeyboard(lang, id) {
  const rows = [
    [Markup.button.callback(t(lang, 'store'), 'store'), Markup.button.callback(t(lang, 'funds'), 'funds')],
    [Markup.button.callback(t(lang, 'wallet'), 'wallet'), Markup.button.callback(t(lang, 'orders'), 'orders')],
    [Markup.button.callback(t(lang, 'support'), 'support'), Markup.button.callback(t(lang, 'terms'), 'terms')],
    [Markup.button.callback(t(lang, 'language'), 'language')]
  ];
  if (isAdmin(id)) rows.push([Markup.button.callback('⚙️ Admin Panel', 'admin')]);
  return Markup.inlineKeyboard(rows);
}
async function langOf(id) {
  const u = await getUser(id);
  return u?.language || 'en';
}
async function channelGate(ctx) {
  const snap = await ref('settings/requiredChannels').get();
  const channels = snap.val() || [];
  if (!channels.length) return true;
  for (const channel of channels) {
    try {
      const member = await ctx.telegram.getChatMember(channel, ctx.from.id);
      if (!['creator', 'administrator', 'member'].includes(member.status)) return false;
    } catch { return false; }
  }
  return true;
}
async function showMenu(ctx) {
  const user = await ensureUser(ctx);
  if (user.blocked) return ctx.reply('Your account is restricted. Contact support.');
  const lang = user.language;
  if (!(await channelGate(ctx))) {
    const snap = await ref('settings/requiredChannels').get();
    const channels = snap.val() || [];
    const rows = channels.map(ch => [Markup.button.url(`Join ${ch}`, `https://t.me/${String(ch).replace('@','')}`)]);
    rows.push([Markup.button.callback('✅ Verify', 'verify_join')]);
    return ctx.reply(t(lang, 'joinRequired'), Markup.inlineKeyboard(rows));
  }
  return ctx.reply(`${t(lang, 'welcome')}\n\n${t(lang, 'menu')}`, mainKeyboard(lang, ctx.from.id));
}
bot.start(showMenu);
bot.command('id', ctx => ctx.reply(`Your Telegram ID: ${ctx.from.id}`));
bot.command('help', ctx => ctx.reply('Use /start to open the store. Contact the support button for help.'));
bot.command('admin', async ctx => {
  if (!isAdmin(ctx.from.id)) return;
  return ctx.reply('Admin Panel', adminKeyboard());
});
function adminKeyboard() {
  return Markup.inlineKeyboard([
    [Markup.button.callback('📊 Dashboard', 'adm_stats'), Markup.button.callback('👥 Users', 'adm_users')],
    [Markup.button.callback('➕ Add Category', 'adm_addcat'), Markup.button.callback('➕ Add Product', 'adm_addprod')],
    [Markup.button.callback('📦 Products', 'adm_products'), Markup.button.callback('🧾 Orders', 'adm_orders')],
    [Markup.button.callback('📣 Broadcast', 'adm_broadcast'), Markup.button.callback('📢 Force Join', 'adm_channels')],
    [Markup.button.callback('📜 Edit T&C', 'adm_terms'), Markup.button.callback('🔘 Custom Buttons', 'adm_buttons')],
    [Markup.button.callback('⬅️ Main Menu', 'home')]
  ]);
}
const pending = new Map();
bot.action('home', async ctx => { await ctx.answerCbQuery(); await showMenu(ctx); });
bot.action('verify_join', async ctx => {
  await ctx.answerCbQuery();
  if (await channelGate(ctx)) {
    const u = await ensureUser(ctx);
    return ctx.reply(t(u.language, 'joined'), mainKeyboard(u.language, ctx.from.id));
  }
  return ctx.reply(t(await langOf(ctx.from.id), 'notJoined'));
});
bot.action('language', async ctx => {
  await ctx.answerCbQuery();
  return ctx.reply(t(await langOf(ctx.from.id), 'selectLanguage'), Markup.inlineKeyboard([
    [Markup.button.callback('English', 'lang_en')],
    [Markup.button.callback('हिन्दी', 'lang_hi')],
    [Markup.button.callback('Hinglish', 'lang_hinglish')]
  ]));
});
for (const lang of ['en','hi','hinglish']) bot.action(`lang_${lang}`, async ctx => {
  await ref(`users/${ctx.from.id}/language`).set(lang);
  await ctx.answerCbQuery('Language updated');
  await showMenu(ctx);
});
bot.action('store', async ctx => {
  await ctx.answerCbQuery();
  const snap = await ref('categories').get();
  const categories = snap.val() || {};
  const rows = Object.entries(categories).filter(([,v]) => v.active !== false).map(([id,v]) => [Markup.button.callback(v.name, `cat_${id}`)]);
  if (!rows.length) return ctx.reply(t(await langOf(ctx.from.id), 'empty'));
  return ctx.reply(t(await langOf(ctx.from.id), 'chooseCategory'), Markup.inlineKeyboard([...rows, [Markup.button.callback(t(await langOf(ctx.from.id), 'back'), 'home')]]));
});
bot.action(/^cat_(.+)$/, async ctx => {
  await ctx.answerCbQuery();
  const categoryId = ctx.match[1];
  const snap = await ref('products').orderByChild('categoryId').equalTo(categoryId).get();
  const products = snap.val() || {};
  const rows = Object.entries(products).filter(([,p]) => p.active !== false && Number(p.stock || 0) > 0)
    .map(([id,p]) => [Markup.button.callback(`${p.name} — ₹${p.price}`, `prod_${id}`)]);
  return ctx.reply(rows.length ? 'Available products:' : t(await langOf(ctx.from.id), 'empty'),
    Markup.inlineKeyboard([...rows, [Markup.button.callback(t(await langOf(ctx.from.id), 'back'), 'store')]]));
});
bot.action(/^prod_(.+)$/, async ctx => {
  await ctx.answerCbQuery();
  const id = ctx.match[1];
  const snap = await ref(`products/${id}`).get();
  if (!snap.exists()) return ctx.reply('Product not found.');
  const p = snap.val();
  if (p.active === false || Number(p.stock || 0) < 1) return ctx.reply('This product is unavailable.');
  return ctx.reply(`${p.name}\n\n${p.description || ''}\n\nPrice: ₹${p.price}\nAvailable: ${p.stock}`,
    Markup.inlineKeyboard([[Markup.button.callback('🛒 Buy Now', `buy_${id}`)], [Markup.button.callback('⬅️ Back', `cat_${p.categoryId}`)]]));
});
bot.action(/^buy_(.+)$/, async ctx => {
  await ctx.answerCbQuery();
  const id = ctx.match[1];
  const snap = await ref(`products/${id}`).get();
  if (!snap.exists()) return ctx.reply('Product not found.');
  const p = snap.val();
  if (p.active === false || Number(p.stock || 0) < 1) return ctx.reply('Product out of stock.');
  const order = await ref('orders').push({
    userId: String(ctx.from.id), productId: id, productName: p.name,
    amount: Number(p.price), status: 'pending_fulfillment', createdAt: Date.now()
  });
  await ref(`products/${id}/stock`).transaction(n => Math.max(0, Number(n || 0) - 1));
  await ctx.reply(`${t(await langOf(ctx.from.id), 'orderCreated')}\nOrder: ${order.key}`);
  await bot.telegram.sendMessage(OWNER, `New order ${order.key}\nUser: ${ctx.from.id}\nProduct: ${p.name}\nAmount: ₹${p.price}`);
});
bot.action('funds', async ctx => {
  await ctx.answerCbQuery();
  pending.set(ctx.from.id, { type: 'funds' });
  await ctx.reply(t(await langOf(ctx.from.id), 'enterAmount'));
});
bot.action('wallet', async ctx => {
  await ctx.answerCbQuery();
  const u = await getUser(ctx.from.id);
  await ctx.reply(`Wallet balance: ₹${Number(u?.balance || 0).toFixed(2)}`);
});
bot.action('orders', async ctx => {
  await ctx.answerCbQuery();
  const snap = await ref('orders').orderByChild('userId').equalTo(String(ctx.from.id)).get();
  const orders = snap.val() || {};
  const lines = Object.entries(orders).slice(-20).map(([id,o]) => `${id} — ${o.productName} — ${o.status}`);
  await ctx.reply(lines.length ? lines.join('\n') : 'You have no orders yet.');
});
bot.action('support', async ctx => {
  await ctx.answerCbQuery();
  const support = process.env.SUPPORT_USERNAME;
  await ctx.reply(support ? `Support: @${support.replace('@','')}` : 'Please contact the store admin.');
});
bot.action('terms', async ctx => {
  await ctx.answerCbQuery();
  const snap = await ref('settings/terms').get();
  await ctx.reply(snap.val() || 'Terms and conditions have not been configured yet.');
});
bot.action('admin', async ctx => {
  await ctx.answerCbQuery();
  if (isAdmin(ctx.from.id)) await ctx.reply('Admin Panel', adminKeyboard());
});
bot.on('text', async ctx => {
  const state = pending.get(ctx.from.id);
  if (!state) return;
  if (state.type === 'funds') {
    const amount = Number(ctx.message.text.trim());
    if (!Number.isFinite(amount) || amount <= 0 || amount > 100000) return ctx.reply(t(await langOf(ctx.from.id), 'invalidAmount'));
    pending.delete(ctx.from.id);
    try {
      const order = await createOrder({ amount, title: 'ORVIX TG&WP STORE wallet recharge' });
      await ref(`paymentOrders/${order.order_id}`).set({
        userId: String(ctx.from.id), amount, status: 'pending', createdAt: Date.now()
      });
      return ctx.reply(`${t(await langOf(ctx.from.id), 'paymentCreated')}\nOrder: ${order.order_id}`,
        Markup.inlineKeyboard([[Markup.button.url('💳 Pay Now', order.payment_url)]]));
    } catch (e) {
      console.error(e);
      return ctx.reply('Payment service is temporarily unavailable. Please try again later.');
    }
  }
  if (!isAdmin(ctx.from.id)) { pending.delete(ctx.from.id); return; }
  const value = ctx.message.text.trim();
  if (state.type === 'addcat') {
    const item = await ref('categories').push({ name: value, active: true, createdAt: Date.now() });
    pending.delete(ctx.from.id);
    return ctx.reply(`Category added: ${value}\nID: ${item.key}`, adminKeyboard());
  }
  if (state.type === 'addprod') {
    const parts = value.split('|').map(x => x.trim());
    if (parts.length < 4) return ctx.reply('Format: categoryId | product name | price | stock | description (optional)');
    const [categoryId, name, priceRaw, stockRaw, ...desc] = parts;
    const price = Number(priceRaw), stock = Number(stockRaw);
    if (!Number.isFinite(price) || price <= 0 || !Number.isInteger(stock) || stock < 0) return ctx.reply('Invalid price or stock.');
    const item = await ref('products').push({ categoryId, name, price, stock, description: desc.join('|'), active: true, createdAt: Date.now() });
    pending.delete(ctx.from.id);
    return ctx.reply(`Product added: ${name}\nID: ${item.key}`, adminKeyboard());
  }
  if (state.type === 'terms') {
    await ref('settings/terms').set(value); pending.delete(ctx.from.id);
    return ctx.reply('Terms updated.', adminKeyboard());
  }
  if (state.type === 'channels') {
    const channels = value.split(',').map(x => x.trim()).filter(Boolean);
    await ref('settings/requiredChannels').set(channels); pending.delete(ctx.from.id);
    return ctx.reply('Required channels updated. Ensure the bot is an admin in each channel.', adminKeyboard());
  }
  if (state.type === 'broadcast') {
    pending.delete(ctx.from.id);
    const snap = await ref('users').get();
    const users = snap.val() || {};
    let sent = 0;
    for (const id of Object.keys(users)) {
      try { if (!users[id].blocked) { await bot.telegram.sendMessage(id, value); sent++; } } catch {}
    }
    return ctx.reply(`Broadcast completed. Sent to ${sent} users.`, adminKeyboard());
  }
});
bot.action('adm_stats', async ctx => {
  await ctx.answerCbQuery();
  if (!isAdmin(ctx.from.id)) return;
  const [u,o,p] = await Promise.all([ref('users').get(), ref('orders').get(), ref('paymentOrders').get()]);
  await ctx.reply(`Users: ${Object.keys(u.val() || {}).length}\nOrders: ${Object.keys(o.val() || {}).length}\nPayment orders: ${Object.keys(p.val() || {}).length}`, adminKeyboard());
});
bot.action('adm_users', async ctx => {
  await ctx.answerCbQuery();
  if (!isAdmin(ctx.from.id)) return;
  const snap = await ref('users').get(); const users = snap.val() || {};
  const text = Object.values(users).slice(-30).map(u => `${u.id} | ${u.name || ''} | ₹${u.balance || 0} | ${u.blocked ? 'Blocked' : 'Active'}`).join('\n');
  await ctx.reply(text || 'No users yet.', adminKeyboard());
});
bot.action('adm_addcat', async ctx => { await ctx.answerCbQuery(); if (isAdmin(ctx.from.id)) { pending.set(ctx.from.id,{type:'addcat'}); await ctx.reply('Send category name:'); } });
bot.action('adm_addprod', async ctx => { await ctx.answerCbQuery(); if (isAdmin(ctx.from.id)) { pending.set(ctx.from.id,{type:'addprod'}); await ctx.reply('Send: categoryId | product name | price | stock | description (optional)'); } });
bot.action('adm_products', async ctx => {
  await ctx.answerCbQuery(); if (!isAdmin(ctx.from.id)) return;
  const snap = await ref('products').get(); const products = snap.val() || {};
  await ctx.reply(Object.entries(products).map(([id,p]) => `${id} | ${p.name} | ₹${p.price} | stock ${p.stock}`).join('\n') || 'No products.', adminKeyboard());
});
bot.action('adm_orders', async ctx => {
  await ctx.answerCbQuery(); if (!isAdmin(ctx.from.id)) return;
  const snap = await ref('orders').get(); const orders = snap.val() || {};
  await ctx.reply(Object.entries(orders).slice(-30).map(([id,o]) => `${id} | ${o.productName} | ${o.status} | user ${o.userId}`).join('\n') || 'No orders.', adminKeyboard());
});
bot.action('adm_broadcast', async ctx => { await ctx.answerCbQuery(); if (isAdmin(ctx.from.id)) { pending.set(ctx.from.id,{type:'broadcast'}); await ctx.reply('Send broadcast text:'); } });
bot.action('adm_terms', async ctx => { await ctx.answerCbQuery(); if (isAdmin(ctx.from.id)) { pending.set(ctx.from.id,{type:'terms'}); await ctx.reply('Send new Terms & Conditions:'); } });
bot.action('adm_channels', async ctx => { await ctx.answerCbQuery(); if (isAdmin(ctx.from.id)) { pending.set(ctx.from.id,{type:'channels'}); await ctx.reply('Send channel usernames separated by commas, e.g. @channel1,@channel2. Bot must be admin in each channel.'); } });
bot.action('adm_buttons', async ctx => {
  await ctx.answerCbQuery(); if (!isAdmin(ctx.from.id)) return;
  await ctx.reply('Custom buttons are stored in Firebase at customButtons/. Add entries with {label, url, active}. A button editor is planned for the next build.');
});
bot.catch(err => console.error('Telegram bot error:', err));
app.get('/', (_req,res) => res.send('ORVIX TG&WP STORE backend is running.'));
app.get('/payment-return', async (req,res) => {
  const orderId = String(req.query.zp_order || '');
  if (!orderId) return res.status(400).send('Missing order id.');
  try {
    const status = await getOrderStatus(orderId);
    if (status.status === 'success') {
      const snap = await ref(`paymentOrders/${orderId}`).get();
      if (!snap.exists()) return res.status(404).send('Payment order not found in store.');
      const p = snap.val();
      if (p.status !== 'success') {
        await creditWallet(p.userId, p.amount, orderId);
        await ref(`paymentOrders/${orderId}/status`).set('success');
        try { await bot.telegram.sendMessage(p.userId, '✅ Payment confirmed. Your wallet has been credited.'); } catch {}
      }
      return res.send('Payment confirmed. You can return to Telegram.');
    }
    if (status.status === 'pending') return res.status(202).send('Payment pending. Return to Telegram and check again shortly.');
    await ref(`paymentOrders/${orderId}/status`).set('failed');
    return res.status(400).send('Payment failed or not found.');
  } catch (e) {
    console.error('Payment callback error:', e);
    return res.status(502).send('Unable to verify payment right now. Please retry later.');
  }
});
const port = Number(process.env.PORT || 3000);
app.listen(port, () => console.log(`ORVIX server listening on ${port}`));
bot.launch().then(() => console.log('Telegram bot launched')).catch(console.error);
process.once('SIGINT', () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));
