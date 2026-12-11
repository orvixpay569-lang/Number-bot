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
  const uid = String(userId);
  const oid = String(orderId);
  const value = Number(amount);
  if (!uid || !oid || !Number.isFinite(value) || value <= 0) {
    throw new Error('Invalid wallet credit details');
  }

  // Use a deterministic, Firebase-safe key for the provider order ID.
  const safeId = Buffer.from(oid, 'utf8').toString('base64url');
  const rootRef = ref();
  let applied = false;

  // A single root transaction makes the ledger entry and balance increment
  // atomic. Repeated callbacks / manual checks cannot credit the same order twice.
  const result = await rootRef.transaction(root => {
    applied = false;
    root = root || {};
    root.creditedPayments = root.creditedPayments || {};
    root.users = root.users || {};
    root.transactions = root.transactions || {};

    if (root.creditedPayments[safeId]) return root;

    const user = root.users[uid] || { id: uid, balance: 0 };
    const currentBalance = Number(user.balance || 0);
    const newBalance = Math.round((currentBalance + value) * 100) / 100;
    user.balance = newBalance;
    root.users[uid] = user;
    root.creditedPayments[safeId] = {
      userId: uid,
      amount: value,
      reference: oid,
      status: 'success',
      creditedAt: Date.now()
    };
    root.transactions[uid] = root.transactions[uid] || {};
    root.transactions[uid][safeId] = {
      type: 'credit',
      amount: value,
      reference: oid,
      createdAt: Date.now()
    };
    applied = true;
    return root;
  });

  const finalRoot = result.snapshot.val() || {};
  const finalBalance = Number(finalRoot.users?.[uid]?.balance || 0);
  return {
    credited: Boolean(result.committed && applied),
    alreadyCredited: Boolean(finalRoot.creditedPayments?.[safeId] && !applied),
    balance: finalBalance
  };
}

module.exports = { getUser, ensureUser, creditWallet };
