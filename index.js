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
bot.command('checkpayment', async ctx => {
  const orderId = String(ctx.message.text.split(/\s+/)[1] || '');
  if (!orderId) return ctx.reply('Usage: /checkpayment ORDER_ID');
  try {
    const result = await verifyAndCredit(orderId, ctx.from.id);
    if (result.status === 'success') return ctx.reply(result.alreadyCredited ? `✅ Already credited. Wallet balance: ₹${result.balance.toFixed(2)}` : `✅ Payment verified. Wallet balance: ₹${result.balance.toFixed(2)}`);
    if (result.status === 'failed') return ctx.reply('❌ ORVIX PAY reports this payment as failed.');
    return ctx.reply('⏳ Payment is still pending. Check again shortly.');
  } catch (e) {
    console.error('Manual payment check failed:', e);
    return ctx.reply(e.statusCode === 403 ? 'This order does not belong to your account.' : 'Unable to verify this order right now.');
  }
});
bot.command('admin', async ctx => {
  if (!isAdmin(ctx.from.id)) return;
  return ctx.reply('Admin Panel', adminKeyboard());
});
function adminKeyboard() {
  return Markup.inlineKeyboard([
    [Markup.button.callback('📊 Dashboard', 'adm_stats'), Markup.button.callback('👥 Users', 'adm_users')],
    [Markup.button.callback('➕ Add Category', 'adm_addcat'), Markup.button.callback('➕ Add Product', 'adm_addprod')],
    [Markup.button.callback('📦 Manage Products', 'adm_products'), Markup.button.callback('🧾 Show Orders', 'adm_orders')],
    [Markup.button.callback('📂 Categories', 'adm_categories'), Markup.button.callback('👤 Manage Users', 'adm_users')],
    [Markup.button.callback('📣 Broadcast', 'adm_broadcast'), Markup.button.callback('📢 Force Join', 'adm_channels')],
    [Markup.button.callback('📜 Edit T&C', 'adm_terms'), Markup.button.callback('🔘 Custom Buttons', 'adm_buttons')],
    [Markup.button.callback('⬅️ Main Menu', 'home')]
  ]);
}
const pending = new Map();
const COUNTRY_OPTIONS = [
  ['🌍 Global', 'Global'], ['🇮🇳 India', 'India'], ['🇺🇸 USA', 'United States'],
  ['🇬🇧 UK', 'United Kingdom'], ['🇦🇪 UAE', 'United Arab Emirates'],
  ['🇵🇰 Pakistan', 'Pakistan'], ['🇧🇩 Bangladesh', 'Bangladesh'],
  ['🇳🇵 Nepal', 'Nepal'], ['🇱🇰 Sri Lanka', 'Sri Lanka'], ['🇨🇦 Canada', 'Canada'],
  ['🇦🇺 Australia', 'Australia'], ['🇩🇪 Germany', 'Germany'], ['🇫🇷 France', 'France'],
  ['🌐 Other', 'Other']
];
function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>\"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','\"':'&quot;',"'":'&#39;'}[ch]));
}
async function broadcastText(message) {
  const snap = await ref('users').get();
  const users = snap.val() || {};
  let sent = 0, failed = 0, skipped = 0;
  for (const [id, user] of Object.entries(users)) {
    if (user?.blocked) { skipped++; continue; }
    try { await bot.telegram.sendMessage(id, message, { parse_mode: 'HTML', disable_web_page_preview: true }); sent++; }
    catch { failed++; }
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  return { sent, failed, skipped };
}
async function broadcastNewProduct(product) {
  const message = `🆕 <b>New product added to ORVIX TG&WP STORE!</b>\n\n<b>${escapeHtml(product.name)}</b>\n💰 Price: ₹${Number(product.price).toFixed(2)}\n🌍 Country: ${escapeHtml(product.country)}\n\n${escapeHtml(product.description || 'See the store for details.')}`;
  return broadcastText(message);
}
function countryKeyboard() {
  const rows = [];
  for (let i = 0; i < COUNTRY_OPTIONS.length; i += 2) {
    rows.push(COUNTRY_OPTIONS.slice(i, i + 2).map(([label, value]) => Markup.button.callback(label, `prod_country_${Buffer.from(value).toString('base64url')}`)));
  }
  rows.push([Markup.button.callback('Cancel', 'adm_cancel_product')]);
  return Markup.inlineKeyboard(rows);
}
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
    .map(([id,p]) => [Markup.button.callback(`${p.name} — ₹${p.price} (${p.country || 'Global'})`, `prod_${id}`)]);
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
  return ctx.reply(`${p.name}\n\n${p.description || ''}\n\nPrice: ₹${p.price}\nCountry: ${p.country || 'Global'}\nAvailable: ${p.stock}`,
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
      return ctx.reply(`${t(await langOf(ctx.from.id), 'paymentCreated')}\nOrder: ${order.order_id}\n\nPayment complete hone ke baad neeche Check Payment dabayein.`,
        Markup.inlineKeyboard([
          [Markup.button.url('💳 Pay Now', order.payment_url)],
          [Markup.button.callback('🔄 Check Payment', `checkpay_${order.order_id}`)]
        ]));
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
  if (state.type === 'product_name') {
    if (value.length < 2 || value.length > 80) return ctx.reply('Product name must be 2–80 characters. Send the name again:');
    state.product.name = value; state.type = 'product_price';
    return ctx.reply('Send product price in INR (numbers only):');
  }
  if (state.type === 'product_price') {
    const price = Number(value);
    if (!Number.isFinite(price) || price <= 0 || price > 1000000) return ctx.reply('Enter a valid price greater than 0:');
    state.product.price = Math.round(price * 100) / 100; state.type = 'product_description';
    return ctx.reply('Send product description:');
  }
  if (state.type === 'product_description') {
    if (value.length > 1000) return ctx.reply('Description is too long. Keep it under 1000 characters:');
    state.product.description = value; state.type = 'product_country';
    return ctx.reply('Choose product country:', countryKeyboard());
  }
  if (state.type === 'product_stock') {
    const stock = Number(value);
    if (!Number.isInteger(stock) || stock < 0 || stock > 1000000) return ctx.reply('Enter stock as a whole number (0 or more):');
    state.product.stock = stock;
    const product = { ...state.product, active: true, createdAt: Date.now() };
    const item = await ref('products').push(product);
    pending.delete(ctx.from.id);
    let report = 'Product saved.';
    try {
      const stats = await broadcastNewProduct(product);
      report += `\nAutomatic broadcast: ${stats.sent} sent, ${stats.failed} failed, ${stats.skipped} blocked/skipped.`;
    } catch (err) {
      console.error('New product broadcast failed:', err);
      report += '\nProduct saved, but automatic broadcast failed. Use Admin → Broadcast to notify users.';
    }
    return ctx.reply(`✅ Product added: ${product.name}\nPrice: ₹${product.price}\nCountry: ${product.country}\nStock: ${product.stock}\nProduct ref: ${item.key}\n\n${report}`, adminKeyboard());
  }
  if (state.type === 'edit_product_field') {
    const { productId, field } = state;
    let parsed = value;
    if (field === 'price') { parsed = Number(value); if (!Number.isFinite(parsed) || parsed <= 0) return ctx.reply('Enter a valid price greater than zero:'); }
    if (field === 'stock') { parsed = Number(value); if (!Number.isInteger(parsed) || parsed < 0) return ctx.reply('Enter stock as a whole number (0 or more):'); }
    if (field === 'name' && (value.length < 2 || value.length > 80)) return ctx.reply('Name must be 2–80 characters. Send again:');
    if (field === 'description' && value.length > 1000) return ctx.reply('Description must be under 1000 characters. Send again:');
    await ref(`products/${productId}`).update({ [field]: parsed, updatedAt: Date.now() });
    pending.delete(ctx.from.id);
    return ctx.reply(`✅ Product ${field} updated.`, adminKeyboard());
  }
  if (state.type === 'rename_category') {
    if (value.length < 2 || value.length > 60) return ctx.reply('Category name must be 2–60 characters. Send again:');
    await ref(`categories/${state.categoryId}`).update({ name: value, updatedAt: Date.now() });
    pending.delete(ctx.from.id);
    return ctx.reply('✅ Category renamed.', adminKeyboard());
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
    const stats = await broadcastText(escapeHtml(value));
    return ctx.reply(`📣 Broadcast completed.\nSent: ${stats.sent}\nFailed: ${stats.failed}\nBlocked/skipped: ${stats.skipped}`, adminKeyboard());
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
bot.action('adm_addprod', async ctx => {
  await ctx.answerCbQuery(); if (!isAdmin(ctx.from.id)) return;
  const snap = await ref('categories').get();
  const categories = snap.val() || {};
  const rows = Object.entries(categories).filter(([, c]) => c.active !== false).map(([id, c]) => [Markup.button.callback(c.name, `prodcat_${id}`)]);
  if (!rows.length) return ctx.reply('First add a category using Add Category.');
  rows.push([Markup.button.callback('Cancel', 'adm_cancel_product')]);
  pending.set(ctx.from.id, { type: 'choose_product_category', product: {} });
  return ctx.reply('Choose product category (category ID is handled automatically):', Markup.inlineKeyboard(rows));
});
bot.action(/^prodcat_(.+)$/, async ctx => {
  await ctx.answerCbQuery(); if (!isAdmin(ctx.from.id)) return;
  const state = pending.get(ctx.from.id);
  if (!state || state.type !== 'choose_product_category') return ctx.reply('Product setup expired. Start Add Product again.');
  const snap = await ref(`categories/${ctx.match[1]}`).get();
  if (!snap.exists()) return ctx.reply('Category not found. Start again.');
  state.product.categoryId = ctx.match[1];
  state.product.categoryName = snap.val().name;
  state.type = 'product_name';
  return ctx.reply('Send product name (2–80 characters):');
});
bot.action(/^prod_country_(.+)$/, async ctx => {
  await ctx.answerCbQuery(); if (!isAdmin(ctx.from.id)) return;
  const state = pending.get(ctx.from.id);
  if (!state || !['product_country','edit_product_country'].includes(state.type)) return ctx.reply('Product setup expired. Start again.');
  let country;
  try { country = Buffer.from(ctx.match[1], 'base64url').toString('utf8'); } catch { return ctx.reply('Invalid country. Try again.'); }
  if (!COUNTRY_OPTIONS.some(([, value]) => value === country)) return ctx.reply('Invalid country selection.');
  if (state.type === 'edit_product_country') {
    await ref(`products/${state.productId}`).update({ country, updatedAt: Date.now() });
    pending.delete(ctx.from.id);
    return ctx.reply('✅ Product country updated.', adminKeyboard());
  }
  state.product.country = country; state.type = 'product_stock';
  return ctx.reply('Send available stock quantity (whole number; use 0 for out of stock):');
});
bot.action('adm_cancel_product', async ctx => {
  await ctx.answerCbQuery('Cancelled'); if (!isAdmin(ctx.from.id)) return;
  pending.delete(ctx.from.id); return ctx.reply('Product creation cancelled.', adminKeyboard());
});
bot.action('adm_products', async ctx => {
  await ctx.answerCbQuery(); if (!isAdmin(ctx.from.id)) return;
  const snap = await ref('products').get(); const products = snap.val() || {};
  const entries = Object.entries(products).slice(-40).reverse();
  if (!entries.length) return ctx.reply('No products found.', adminKeyboard());
  const rows = entries.map(([id, p]) => [Markup.button.callback(`${p.active === false ? '⛔' : '🟢'} ${String(p.name).slice(0, 32)} · ₹${p.price}`, `adm_product_${id}`)]);
  rows.push([Markup.button.callback('➕ Add Product', 'adm_addprod')], [Markup.button.callback('⬅️ Admin Panel', 'admin')]);
  return ctx.reply('📦 Product Manager — select a product to edit or delete:', Markup.inlineKeyboard(rows));
});
bot.action(/^adm_product_(.+)$/, async ctx => {
  await ctx.answerCbQuery(); if (!isAdmin(ctx.from.id)) return;
  const id = ctx.match[1], snap = await ref(`products/${id}`).get();
  if (!snap.exists()) return ctx.reply('Product not found.');
  const p = snap.val();
  return ctx.reply(`📦 <b>${escapeHtml(p.name)}</b>\nPrice: ₹${p.price}\nCountry: ${escapeHtml(p.country || 'Global')}\nStock: ${p.stock}\nStatus: ${p.active === false ? 'Disabled' : 'Active'}\nDescription: ${escapeHtml(p.description || '-')}`, {
    parse_mode: 'HTML', ...Markup.inlineKeyboard([
      [Markup.button.callback('✏️ Edit Name', `editprod_${id}_name`), Markup.button.callback('💰 Edit Price', `editprod_${id}_price`)],
      [Markup.button.callback('📝 Edit Description', `editprod_${id}_description`)],
      [Markup.button.callback('🌍 Edit Country', `editprod_${id}_country`), Markup.button.callback('📦 Edit Stock', `editprod_${id}_stock`)],
      [Markup.button.callback(p.active === false ? '🟢 Enable' : '⛔ Disable', `toggleprod_${id}`)],
      [Markup.button.callback('🗑️ Delete Product', `delprod_${id}`)],
      [Markup.button.callback('⬅️ Product List', 'adm_products')]
    ])
  });
});
for (const field of ['name','price','description','stock']) {
  bot.action(new RegExp(`^editprod_(.+)_${field}$`), async ctx => {
    await ctx.answerCbQuery(); if (!isAdmin(ctx.from.id)) return;
    const id = ctx.match[1];
    pending.set(ctx.from.id, { type: 'edit_product_field', productId: id, field });
    return ctx.reply(`Send new product ${field}:`);
  });
}
bot.action(/^editprod_(.+)_country$/, async ctx => {
  await ctx.answerCbQuery(); if (!isAdmin(ctx.from.id)) return;
  pending.set(ctx.from.id, { type: 'edit_product_country', productId: ctx.match[1] });
  return ctx.reply('Choose new country:', countryKeyboard());
});
bot.action(/^toggleprod_(.+)$/, async ctx => {
  await ctx.answerCbQuery(); if (!isAdmin(ctx.from.id)) return;
  const r = ref(`products/${ctx.match[1]}`), snap = await r.get();
  if (!snap.exists()) return ctx.reply('Product not found.');
  const active = snap.val().active !== false;
  await r.update({ active: !active, updatedAt: Date.now() });
  return ctx.reply(`Product ${active ? 'disabled' : 'enabled'}.`, adminKeyboard());
});
bot.action(/^delprod_(.+)$/, async ctx => {
  await ctx.answerCbQuery(); if (!isAdmin(ctx.from.id)) return;
  return ctx.reply('Are you sure you want to permanently delete this product?', Markup.inlineKeyboard([
    [Markup.button.callback('✅ Yes, delete', `confirmdelprod_${ctx.match[1]}`), Markup.button.callback('Cancel', `adm_product_${ctx.match[1]}`)]
  ]));
});
bot.action(/^confirmdelprod_(.+)$/, async ctx => {
  await ctx.answerCbQuery(); if (!isAdmin(ctx.from.id)) return;
  await ref(`products/${ctx.match[1]}`).remove();
  return ctx.reply('🗑️ Product deleted.', adminKeyboard());
});
bot.action('adm_orders', async ctx => {
  await ctx.answerCbQuery(); if (!isAdmin(ctx.from.id)) return;
  const snap = await ref('orders').get(); const orders = snap.val() || {};
  const entries = Object.entries(orders).slice(-40).reverse();
  if (!entries.length) return ctx.reply('No orders found.', adminKeyboard());
  const rows = entries.map(([id, o]) => [Markup.button.callback(`${String(o.status || 'new').toUpperCase()} · ${String(o.productName || 'Order').slice(0,24)} · ${id.slice(-6)}`, `adm_order_${id}`)]);
  rows.push([Markup.button.callback('⬅️ Admin Panel', 'admin')]);
  return ctx.reply('🧾 Order Manager — select an order:', Markup.inlineKeyboard(rows));
});
bot.action(/^adm_order_(.+)$/, async ctx => {
  await ctx.answerCbQuery(); if (!isAdmin(ctx.from.id)) return;
  const id = ctx.match[1], snap = await ref(`orders/${id}`).get();
  if (!snap.exists()) return ctx.reply('Order not found.');
  const o = snap.val();
  return ctx.reply(`🧾 ORDER ${id}\nProduct: ${o.productName}\nAmount: ₹${o.amount}\nUser: ${o.userId}\nStatus: ${o.status}\nCreated: ${new Date(o.createdAt || Date.now()).toLocaleString('en-IN')}`, Markup.inlineKeyboard([
    [Markup.button.callback('🟡 Pending', `orderstatus_${id}_pending`), Markup.button.callback('🔵 Processing', `orderstatus_${id}_processing`)],
    [Markup.button.callback('✅ Completed', `orderstatus_${id}_completed`), Markup.button.callback('❌ Cancelled', `orderstatus_${id}_cancelled`)],
    [Markup.button.callback('⬅️ All Orders', 'adm_orders')]
  ]));
});
bot.action(/^orderstatus_(.+)_(pending|processing|completed|cancelled)$/, async ctx => {
  await ctx.answerCbQuery(); if (!isAdmin(ctx.from.id)) return;
  const id = ctx.match[1], status = ctx.match[2], orderRef = ref(`orders/${id}`), snap = await orderRef.get();
  if (!snap.exists()) return ctx.reply('Order not found.');
  await orderRef.update({ status, updatedAt: Date.now(), updatedBy: String(ctx.from.id) });
  const order = snap.val();
  try { await bot.telegram.sendMessage(order.userId, `📦 Your order ${id} status is now: ${status.toUpperCase()}`); } catch {}
  return ctx.reply(`Order status updated to ${status}.`, adminKeyboard());
});
bot.action('adm_categories', async ctx => {
  await ctx.answerCbQuery(); if (!isAdmin(ctx.from.id)) return;
  const snap = await ref('categories').get(), cats = snap.val() || {};
  const rows = Object.entries(cats).map(([id,c]) => [Markup.button.callback(`${c.active === false ? '⛔' : '📂'} ${c.name}`, `adm_cat_${id}`)]);
  rows.push([Markup.button.callback('➕ Add Category', 'adm_addcat')], [Markup.button.callback('⬅️ Admin Panel', 'admin')]);
  return ctx.reply('Category manager:', Markup.inlineKeyboard(rows));
});
bot.action(/^adm_cat_(.+)$/, async ctx => {
  await ctx.answerCbQuery(); if (!isAdmin(ctx.from.id)) return;
  const id = ctx.match[1], r = ref(`categories/${id}`), snap = await r.get();
  if (!snap.exists()) return ctx.reply('Category not found.');
  return ctx.reply(`Category: ${snap.val().name}`, Markup.inlineKeyboard([
    [Markup.button.callback('✏️ Rename', `renamecat_${id}`), Markup.button.callback(snap.val().active === false ? 'Enable' : 'Disable', `togglecat_${id}`)],
    [Markup.button.callback('🗑️ Delete', `deletecat_${id}`)], [Markup.button.callback('⬅️ Categories', 'adm_categories')]
  ]));
});
bot.action(/^renamecat_(.+)$/, async ctx => { await ctx.answerCbQuery(); if (!isAdmin(ctx.from.id)) return; pending.set(ctx.from.id,{type:'rename_category',categoryId:ctx.match[1]}); return ctx.reply('Send new category name:'); });
bot.action(/^togglecat_(.+)$/, async ctx => { await ctx.answerCbQuery(); if (!isAdmin(ctx.from.id)) return; const r=ref(`categories/${ctx.match[1]}`), s=await r.get(); if (!s.exists()) return ctx.reply('Not found.'); await r.update({active:s.val().active===false,updatedAt:Date.now()}); return ctx.reply('Category status updated.',adminKeyboard()); });
bot.action(/^deletecat_(.+)$/, async ctx => { await ctx.answerCbQuery(); if (!isAdmin(ctx.from.id)) return; const id=ctx.match[1], products=await ref('products').orderByChild('categoryId').equalTo(id).get(); if (products.exists()) return ctx.reply('Cannot delete: this category still has products. Move or delete those products first.'); await ref(`categories/${id}`).remove(); return ctx.reply('Category deleted.',adminKeyboard()); });
bot.action('adm_broadcast', async ctx => { await ctx.answerCbQuery(); if (isAdmin(ctx.from.id)) { pending.set(ctx.from.id,{type:'broadcast'}); await ctx.reply('Send broadcast text:'); } });
bot.action('adm_terms', async ctx => { await ctx.answerCbQuery(); if (isAdmin(ctx.from.id)) { pending.set(ctx.from.id,{type:'terms'}); await ctx.reply('Send new Terms & Conditions:'); } });
bot.action('adm_channels', async ctx => { await ctx.answerCbQuery(); if (isAdmin(ctx.from.id)) { pending.set(ctx.from.id,{type:'channels'}); await ctx.reply('Send channel usernames separated by commas, e.g. @channel1,@channel2. Bot must be admin in each channel.'); } });
bot.action('adm_buttons', async ctx => {
  await ctx.answerCbQuery(); if (!isAdmin(ctx.from.id)) return;
  await ctx.reply('Custom buttons are stored in Firebase at customButtons/. Add entries with {label, url, active}. A button editor is planned for the next build.');
});
bot.catch(err => console.error('Telegram bot error:', err));
app.get('/', (_req,res) => res.send('ORVIX TG&WP STORE backend is running.'));

async function verifyAndCredit(orderId, expectedUserId = null) {
  const localSnap = await ref(`paymentOrders/${orderId}`).get();
  if (!localSnap.exists()) throw Object.assign(new Error('Payment order not found in store'), { statusCode: 404 });
  const payment = localSnap.val();
  if (expectedUserId && String(payment.userId) !== String(expectedUserId)) {
    throw Object.assign(new Error('This payment order does not belong to you'), { statusCode: 403 });
  }
  if (payment.status === 'success') {
    const user = await getUser(payment.userId);
    return { status: 'success', alreadyCredited: true, balance: Number(user?.balance || 0) };
  }

  // Never trust zp_result or browser query parameters. Ask ORVIX PAY directly.
  const provider = await getOrderStatus(orderId);
  const providerStatus = String(provider.status || '').toLowerCase();
  if (providerStatus !== 'success') {
    if (providerStatus === 'failed' || providerStatus === 'failure') {
      await ref(`paymentOrders/${orderId}/status`).set('failed');
      return { status: 'failed' };
    }
    return { status: 'pending' };
  }

  // If provider returns an amount, ensure it matches the amount stored at order creation.
  const providerAmount = provider.amount ?? provider.order_amount ?? provider.total_amount;
  if (providerAmount !== undefined && Math.round(Number(providerAmount) * 100) !== Math.round(Number(payment.amount) * 100)) {
    throw Object.assign(new Error('Verified provider amount does not match stored order amount'), { statusCode: 409 });
  }

  const credit = await creditWallet(payment.userId, payment.amount, orderId);
  await ref(`paymentOrders/${orderId}`).update({ status: 'success', verifiedAt: Date.now() });
  try {
    await bot.telegram.sendMessage(payment.userId, credit.credited
      ? `✅ Payment successful! ₹${Number(payment.amount).toFixed(2)} added to your wallet.\nNew balance: ₹${credit.balance.toFixed(2)}`
      : `✅ This payment was already credited.\nWallet balance: ₹${credit.balance.toFixed(2)}`);
  } catch (notifyError) { console.error('Wallet notification failed:', notifyError.message); }
  return { status: 'success', ...credit };
}

bot.action(/^checkpay_(.+)$/, async ctx => {
  await ctx.answerCbQuery('Checking payment status…');
  try {
    const result = await verifyAndCredit(ctx.match[1], ctx.from.id);
    if (result.status === 'success') {
      return ctx.reply(result.alreadyCredited ? `✅ Payment already credited. Wallet: ₹${result.balance.toFixed(2)}` : `✅ Payment verified and ₹${result.balance.toFixed(2)} is now your wallet balance.`);
    }
    if (result.status === 'failed') return ctx.reply('❌ Gateway reports that this payment failed.');
    return ctx.reply('⏳ Payment is still pending at ORVIX PAY. Please check again shortly.');
  } catch (e) {
    console.error('Payment status check failed:', e);
    return ctx.reply('Could not verify this payment right now. Please try again later or contact support with your order ID.');
  }
});

app.get('/payment-return', async (req,res) => {
  const orderId = String(req.query.zp_order || '');
  if (!orderId) return res.status(400).send('Missing order id (zp_order). Return to Telegram and use Check Payment.');
  try {
    const result = await verifyAndCredit(orderId);
    if (result.status === 'success') return res.send('Payment verified. Your wallet has been updated. You can return to Telegram.');
    if (result.status === 'pending') return res.status(202).send('Payment is still pending. Return to Telegram and press Check Payment shortly.');
    return res.status(400).send('Payment failed according to ORVIX PAY.');
  } catch (e) {
    console.error('Payment callback error:', e);
    return res.status(e.statusCode || 502).send('Unable to verify payment right now. Return to Telegram and press Check Payment.');
  }
});
const port = Number(process.env.PORT || 3000);
app.listen(port, () => console.log(`ORVIX server listening on ${port}`));
bot.launch().then(() => console.log('Telegram bot launched')).catch(console.error);
process.once('SIGINT', () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));
