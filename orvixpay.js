const BASE = (process.env.ORVIX_BASE_URL || 'https://orvixpay-kslj.onrender.com').replace(/\/$/, '');
const KEY = process.env.ORVIX_API_KEY;

async function createOrder({ amount, title, redirectUrl }) {
  if (!KEY) throw new Error('ORVIX_API_KEY is missing');
  const response = await fetch(`${BASE}/api/developer/create-order`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      orvix_api: KEY,
      amount,
      title: title || 'ORVIX TG&WP STORE wallet recharge',
      redirect_url: redirectUrl || process.env.PAYMENT_REDIRECT_URL
    })
  });
  const data = await response.json();
  if (!response.ok || !data.success || !data.data?.payment_url || !data.data?.order_id) {
    throw new Error(data.message || 'Unable to create payment order');
  }
  return data.data;
}

async function getOrderStatus(orderId) {
  if (!KEY) throw new Error('ORVIX_API_KEY is missing');
  const response = await fetch(`${BASE}/api/developer/order-status/${encodeURIComponent(orderId)}`, {
    headers: { 'X-OrvixAPI-Key': KEY }
  });
  const data = await response.json();
  if (!response.ok || !data.success) throw new Error(data.message || 'Order status lookup failed');
  return data.data;
}
module.exports = { createOrder, getOrderStatus };
