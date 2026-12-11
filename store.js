const { ref } = require('./firebase');

async function getUser(id) {
  const snap = await ref(`users/${id}`).get();
  return snap.exists() ? snap.val() : null;
}
async function ensureUser(ctx) {
  const id = String(ctx.from.id);
  const old = await getUser(id);
  const user = {
    id,
    name: [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(' '),
    username: ctx.from.username || '',
    language: old?.language || process.env.DEFAULT_LANGUAGE || 'en',
    balance: Number(old?.balance || 0),
    blocked: Boolean(old?.blocked),
    joinedAt: old?.joinedAt || Date.now(),
    lastSeen: Date.now()
  };
  await ref(`users/${id}`).update(user);
  return user;
}
async function creditWallet(userId, amount, orderId) {
  const safeId = String(orderId).replace(/[.#$/\[\]]/g, '_');
  const paymentRef = ref(`creditedPayments/${safeId}`);
  const result = await paymentRef.transaction(current => current || {
    userId: String(userId), amount: Number(amount), creditedAt: Date.now()
  });
  if (!result.committed || !result.snapshot.val() || result.snapshot.val().userId !== String(userId)) {
    return false;
  }
  const walletRef = ref(`users/${userId}/balance`);
  await walletRef.transaction(current => Number(current || 0) + Number(amount));
  await ref(`transactions/${userId}`).push({
    type: 'credit', amount: Number(amount), reference: String(orderId), createdAt: Date.now()
  });
  return true;
}
module.exports = { getUser, ensureUser, creditWallet };
