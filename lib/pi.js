// Pi Platform API helpers (server side).
// PI_API_KEY comes from the Pi Developer Portal (use the MAINNET key for the Mainnet app).
const PI_API = 'https://api.minepi.com/v2';
const API_KEY = process.env.PI_API_KEY || '';

// Local testing only: DEV_FAKE_PI=1 lets the token "dev:<username>" log in and fakes payments.
// It is ignored whenever PI_API_KEY is set, so it can never switch on in production.
const FAKE = !API_KEY && process.env.DEV_FAKE_PI === '1';
const fakePayments = new Map();

async function piFetch(path, { method = 'GET', auth, body } = {}) {
  const res = await fetch(PI_API + path, {
    method,
    headers: { Authorization: auth, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  if (!res.ok) {
    const err = new Error(`Pi API ${method} ${path} failed (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

// Verify a user's access token. Cached for 5 minutes so we don't call Pi on every request.
const tokenCache = new Map();
async function verifyUser(accessToken) {
  if (!accessToken) return null;
  const hit = tokenCache.get(accessToken);
  if (hit && hit.until > Date.now()) return hit.user;
  let user;
  if (FAKE) {
    if (!accessToken.startsWith('dev:')) return null;
    const name = accessToken.slice(4).replace(/[^a-zA-Z0-9_]/g, '').slice(0, 30) || 'tester';
    user = { uid: 'uid_' + name, username: name };
  } else {
    try {
      const me = await piFetch('/me', { auth: `Bearer ${accessToken}` });
      user = { uid: me.uid, username: me.username };
    } catch {
      return null;
    }
  }
  tokenCache.set(accessToken, { user, until: Date.now() + 5 * 60 * 1000 });
  if (tokenCache.size > 5000) tokenCache.clear();
  return user;
}

async function getPayment(paymentId) {
  if (FAKE) return fakePayments.get(paymentId) || null;
  return piFetch(`/payments/${encodeURIComponent(paymentId)}`, { auth: `Key ${API_KEY}` });
}
async function approvePayment(paymentId) {
  if (FAKE) { const p = fakePayments.get(paymentId); if (p) p.status.developer_approved = true; return p; }
  return piFetch(`/payments/${encodeURIComponent(paymentId)}/approve`, { method: 'POST', auth: `Key ${API_KEY}` });
}
async function completePayment(paymentId, txid) {
  if (FAKE) { const p = fakePayments.get(paymentId); if (p) { p.status.developer_completed = true; p.transaction = { txid }; } return p; }
  return piFetch(`/payments/${encodeURIComponent(paymentId)}/complete`, { method: 'POST', auth: `Key ${API_KEY}`, body: { txid } });
}
async function cancelPayment(paymentId) {
  if (FAKE) { fakePayments.delete(paymentId); return {}; }
  return piFetch(`/payments/${encodeURIComponent(paymentId)}/cancel`, { method: 'POST', auth: `Key ${API_KEY}` });
}

// Test helper used only in FAKE mode (simulates the Pi wallet creating a payment).
function fakeCreatePayment({ uid, amount, metadata }) {
  if (!FAKE) throw new Error('not in fake mode');
  const id = 'fakepay_' + Math.random().toString(36).slice(2, 10);
  fakePayments.set(id, { identifier: id, user_uid: uid, amount, metadata, status: {}, transaction: null });
  return id;
}

module.exports = { verifyUser, getPayment, approvePayment, completePayment, cancelPayment, fakeCreatePayment, FAKE, hasKey: Boolean(API_KEY) };
