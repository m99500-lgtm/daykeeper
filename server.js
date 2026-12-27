// Daykeeper server — one date, one keeper.
// Runs locally with `node server.js` and on Vercel through api/index.js.
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const store = require('./lib/store');
const pi = require('./lib/pi');

const app = express();
app.use(express.json({ limit: '20kb' }));

// ---------- settings (change in Vercel > Settings > Environment Variables) ----------
const MIN_PRICE = Number(process.env.MIN_PRICE_PI || 1); // minimum Pi to keep a day
const MAX_PRICE = Number(process.env.MAX_PRICE_PI || 10000); // guard against typos
const YEAR_SPAN = 10; // past and future years open for keeping
const ADMINS = (process.env.ADMIN_USERNAMES || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const FOOTPRINT_MAX = 60;
const LIMITS = { message: 80, question: 60, option: 24, wish: 60 };
// Where collected Pi goes (percent). Change in Vercel env vars; they should add up to 100.
const ALLOCATION = [
  { key: 'ops', pct: Number(process.env.ALLOC_OPS || 50) },
  { key: 'community', pct: Number(process.env.ALLOC_COMMUNITY || 30) },
  { key: 'ecosystem', pct: Number(process.env.ALLOC_ECOSYSTEM || 20) },
];
const PI_UNIT = 1e7; // totals are stored as whole numbers of 0.0000001 Pi
// "Everyone's days": nobody can keep these; anyone can leave a wish instead.
// `md` repeats every year, `date` is that one day only. Names and reasons live in public/i18n.js.
const COMMON_DAYS = [
  { id: 'newyear', md: '01-01', icon: '🌅' },
  { id: 'piday', date: '2019-03-14', icon: 'π' },
  { id: 'pi2day', date: '2019-06-28', icon: 'π' },
];

// ---------- helpers ----------
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const fail = (res, status, code, extra = {}) => res.status(status).json({ ok: false, error: code, ...extra });

function yearRange() {
  const y = new Date().getUTCFullYear();
  return { min: y - YEAR_SPAN, max: y + YEAR_SPAN };
}
function isValidDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return false;
  const r = yearRange();
  return y >= r.min && y <= r.max;
}
// π positions: 'pi:314' = the 314th digit after the decimal point (3.1415… → 1 is digit 1).
const PI_MAX = 30000000;
function isPiId(s) {
  const m = typeof s === 'string' && /^pi:([1-9]\d{0,7})$/.exec(s);
  return Boolean(m) && Number(m[1]) <= PI_MAX;
}
const piNum = (s) => Number(s.slice(3));
// Anything that can be kept: a calendar date or a π position.
const isValidTarget = (s) => isValidDate(s) || isPiId(s);
function cleanText(v, max) {
  if (typeof v !== 'string') return '';
  const s = v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return [...s].slice(0, max).join('');
}
function cleanOptions(arr) {
  if (!Array.isArray(arr)) return [];
  return arr.map((o) => cleanText(o, LIMITS.option)).filter(Boolean).slice(0, 4);
}
function roundPi(n) {
  return Math.round(Number(n) * 1e7) / 1e7; // Pi has 7 decimal places
}
function validAmount(n) {
  const v = roundPi(n);
  return Number.isFinite(v) && v >= MIN_PRICE && v <= MAX_PRICE ? v : null;
}
// A time-capsule message opens when the date begins anywhere on Earth (UTC+14).
function opensAt(date) {
  if (isPiId(date)) return 0; // π positions have no time capsule
  const [y, m, d] = date.split('-').map(Number);
  return Date.UTC(y, m - 1, d) - 14 * 3600e3;
}
const isFuture = (date) => Date.now() < opensAt(date);
function commonFor(date) {
  if (isPiId(date)) return null;
  return COMMON_DAYS.find((c) => c.date === date || (c.md && c.md === date.slice(5))) || null;
}
const isAdmin = (user) => Boolean(user && ADMINS.includes(String(user.username).toLowerCase()));

// Consecutive years the keeper holds the same month-day, counted through `date`.
function streakFor(keptDates, date) {
  if (isPiId(date)) return 1;
  const md = date.slice(5);
  const years = new Set(keptDates.filter((d) => isValidDate(d) && d.slice(5) === md).map((d) => Number(d.slice(0, 4))));
  const y = Number(date.slice(0, 4));
  let run = 1;
  for (let k = y - 1; years.has(k); k--) run++;
  for (let k = y + 1; years.has(k); k++) run++;
  return run;
}
function badgeFor(run) {
  if (run >= 10) return 'legend';
  if (run >= 5) return 'gold';
  if (run >= 2) return 'silver';
  return null;
}

async function authUser(req) {
  const h = req.get('authorization') || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  return pi.verifyUser(token);
}
const requireUser = wrap(async (req, res, next) => {
  const user = await authUser(req);
  if (!user) return fail(res, 401, 'login_required');
  req.user = user;
  next();
});

function publicDay(day, viewer) {
  if (!day) return null;
  // uid and paymentId stay private; txid is public so anyone can check it on the Pi blockchain.
  const { uid, paymentId, ...rest } = day;
  if (rest.org && !rest.org.verified && !(viewer && (viewer.uid === uid || isAdmin(viewer)))) rest.org = { ...rest.org, url: '' };
  if (rest.capsule) {
    rest.opensAt = opensAt(day.date);
    const sealed = isFuture(day.date);
    rest.sealed = sealed;
    // Until the day comes, only the keeper (and admin) can read the message.
    if (sealed && !(viewer && (viewer.uid === uid || isAdmin(viewer)))) {
      rest.message = '';
      rest.locked = true;
    }
  }
  return rest;
}

// ---------- ecosystem days: a day kept for a Pi app, a community or a shop ----------
const ORG_TYPES = ['app', 'community', 'shop'];
const ORG_NAME_MAX = 40;
// Only Pi-hosted addresses, so a link on a day can't point to a look-alike site.
function cleanOrgUrl(u) {
  if (typeof u !== 'string' || !u.trim()) return '';
  let x;
  try { x = new URL(u.trim()); } catch { return null; }
  if (x.protocol !== 'https:') return null;
  const h = x.hostname.toLowerCase();
  const ok = h === 'pinet.com' || h.endsWith('.pinet.com') || h === 'minepi.com' || h.endsWith('.minepi.com');
  return ok ? x.origin + (x.pathname === '/' ? '' : x.pathname) : null;
}
// Returns { org } (org may be null) or { error }.
function cleanOrg(o) {
  if (!o || typeof o !== 'object' || !ORG_TYPES.includes(o.type)) return { org: null };
  const name = cleanText(o.name, ORG_NAME_MAX);
  if (!name) return { error: 'org_name' };
  const url = cleanOrgUrl(o.url);
  if (url === null) return { error: 'org_url' };
  return { org: { type: o.type, name, url, verified: false } };
}
const sameOrg = (a, b) => Boolean(a && b && a.type === b.type && a.name === b.name && a.url === b.url);
async function syncOrgIndex(date, org) {
  await store.cmd(org ? 'SADD' : 'SREM', 'orgdays', date);
}

// ---------- joining a kept day ("together") ----------
// The keeper is always the first person who paid. After that, apps, communities, shops and
// any Pioneer can join the same day, each paying once. Joining never changes the keeper.
const JOIN_MAX = Number(process.env.JOIN_MAX || 100);
const JOIN_MSG_MAX = 80;
function publicJoin(j, viewer) {
  const { uid, paymentId, ...rest } = j;
  if (rest.org && !rest.org.verified && !(viewer && (viewer.uid === uid || isAdmin(viewer)))) rest.org = { ...rest.org, url: '' };
  rest.mine = Boolean(viewer && viewer.uid === uid);
  return rest;
}
async function readJoins(date) {
  const raw = (await store.cmd('LRANGE', `joins:${date}`, '0', String(JOIN_MAX + 10))) || [];
  return raw.map((x) => { try { return JSON.parse(x); } catch { return null; } }).filter(Boolean).reverse(); // oldest first
}
async function finalizeJoin({ uid, username, date, paymentId, txid, amount }) {
  const joins = await readJoins(date);
  const same = joins.find((j) => j.paymentId === paymentId);
  if (same) return { ok: true, join: same };
  const day = await getDay(date);
  const draft = (await store.getJSON(`jdraft:${uid}:${date}`)) || {};
  if (!day || day.uid === uid || joins.some((j) => j.uid === uid) || joins.length >= JOIN_MAX) {
    await store.setJSON(`refund:${paymentId}`, { uid, username, date, paymentId, txid, amount, kind: 'join', at: Date.now() });
    await store.cmd('SADD', 'refunds', paymentId);
    return { ok: false, error: 'join_refund_pending' };
  }
  const join = {
    id: paymentId.slice(-10), uid, username, amount: roundPi(amount),
    message: draft.message || '', org: draft.org || null, txid: txid || '', paymentId, at: Date.now(),
  };
  await store.pipeline([
    ['LPUSH', `joins:${date}`, JSON.stringify(join)],
    ['SADD', `joiners:${date}`, uid],
    ['SADD', `user:${uid}:joined`, date],
    join.org ? ['SADD', 'orgjoindays', date] : ['GET', '__none__'],
    ['INCRBY', 'total:pi', String(Math.round(join.amount * PI_UNIT))],
    ['INCR', 'counter:joins'],
    ['DEL', `jdraft:${uid}:${date}`],
    ['SET', `payment:${paymentId}`, JSON.stringify({ uid, date, amount, status: 'completed', txid, kind: 'join' })],
  ]);
  return { ok: true, join };
}

// ---------- retired dates ("영구 결번"): one person keeps the same month-day every year ----------
// Years already kept by someone stay theirs. Every other year — including years that open later —
// belongs to the retiree. Stored once as retired:{MM-DD}; each date is read through getDay().
const RETIRE_MIN = Number(process.env.RETIRE_MIN_PI || 314);
const RETIRE_MAX = Number(process.env.RETIRE_MAX_PI || 100000);
const isMd = (s) => typeof s === 'string' && /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(s) && !Number.isNaN(Date.UTC(2024, Number(s.slice(0, 2)) - 1, Number(s.slice(3)))) && new Date(Date.UTC(2024, Number(s.slice(0, 2)) - 1, Number(s.slice(3)))).getUTCDate() === Number(s.slice(3));
function validRetireAmount(v) {
  const a = roundPi(Number(v));
  return Number.isFinite(a) && a >= RETIRE_MIN && a <= RETIRE_MAX ? a : null;
}
async function getRetired(md) { return isMd(md) ? store.getJSON(`retired:${md}`) : null; }
// The day as everyone sees it: a real record, or the retiree's year of a retired month-day.
async function getDay(date) {
  const real = await store.getJSON(`day:${date}`);
  if (real || !isValidDate(date) || commonFor(date)) return real;
  const r = await getRetired(date.slice(5));
  if (!r) return null;
  return { date, uid: r.uid, username: r.username, amount: r.amount, message: r.message || '', question: r.question || '',
    options: r.options || [], capsule: false, org: r.org || null, serial: r.serial, txid: r.txid || '', paymentId: r.paymentId,
    keptAt: r.at, retired: r.md };
}
// Years of this month-day in the open range and who holds each (keeper, retiree, everyone's day).
async function retireYears(md) {
  const r = yearRange(); const out = [];
  for (let y = r.min; y <= r.max; y++) {
    const date = `${y}-${md}`;
    if (!isValidDate(date)) continue;
    out.push({ y, date, common: Boolean(commonFor(date)), keeper: (await store.cmd('HGET', `yearmap:${y}`, date)) || null });
  }
  return out;
}
const validPayMeta = (m) => Boolean(m) && (m.kind === 'retire'
  ? typeof m.date === 'string' && m.date.startsWith('retire:') && isMd(m.date.slice(7))
  : isValidTarget(m.date));
async function finalizeRetire({ uid, username, md, paymentId, txid, amount }) {
  const ex = await getRetired(md);
  if (ex) {
    if (ex.paymentId === paymentId) return { ok: true, retired: ex };
    await store.setJSON(`refund:${paymentId}`, { uid, username, md, paymentId, txid, amount, kind: 'retire', at: Date.now() });
    await store.cmd('SADD', 'refunds', paymentId);
    return { ok: false, error: 'retire_taken_refund_pending' };
  }
  const draft = (await store.getJSON(`rdraft:${uid}:${md}`)) || {};
  const serial = await store.cmd('INCR', 'counter:serial');
  const rec = { md, uid, username, amount: roundPi(amount), message: draft.message || '', question: '', options: [], org: null,
    serial, txid: txid || '', paymentId, at: Date.now() };
  const set = await store.cmd('SET', `retired:${md}`, JSON.stringify(rec), 'NX');
  if (set !== 'OK') return finalizeRetire({ uid, username, md, paymentId, txid, amount });
  await store.pipeline([
    ['SADD', 'retiredset', md],
    ['SADD', `user:${uid}:retired`, md],
    ['SADD', 'keepers', uid],
    ['INCR', 'counter:retired'],
    ['INCRBY', 'total:pi', String(Math.round(rec.amount * PI_UNIT))],
    ['DEL', `lock:retire:${md}`, `rdraft:${uid}:${md}`],
    ['SET', `payment:${paymentId}`, JSON.stringify({ uid, date: `retire:${md}`, md, amount, status: 'completed', txid, kind: 'retire' })],
  ]);
  if (await store.cmd('GET', 'keepercount:built')) {
    const now = Number(await store.cmd('HGET', 'keepercount', username)) || 0;
    await store.cmd('HSET', 'keepercount', username, String(now + 1));
  }
  return { ok: true, retired: rec };
}

// ---------- finalize a paid adoption ----------
async function finalizeAdoption({ uid, username, date, paymentId, txid, amount }) {
  const existing = await store.getJSON(`day:${date}`);
  if (existing) {
    if (existing.paymentId === paymentId) return { ok: true, day: existing };
    // Someone else holds the day (should not happen thanks to the lock). Record for a manual refund.
    await store.setJSON(`refund:${paymentId}`, { uid, username, date, paymentId, txid, amount, at: Date.now() });
    await store.cmd('SADD', 'refunds', paymentId);
    return { ok: false, error: 'date_taken_refund_pending' };
  }
  const draft = (await store.getJSON(`draft:${uid}:${date}`)) || {};
  const serial = await store.cmd('INCR', 'counter:serial');
  const day = {
    date,
    uid,
    username,
    amount: roundPi(amount),
    message: draft.message || '',
    question: draft.question || '',
    options: draft.question ? draft.options || [] : [],
    capsule: Boolean(draft.capsule),
    org: draft.org || null,
    serial,
    txid: txid || '',
    paymentId,
    keptAt: Date.now(),
  };
  const set = await store.cmd('SET', `day:${date}`, JSON.stringify(day), 'NX');
  if (set !== 'OK') return finalizeAdoption({ uid, username, date, paymentId, txid, amount });
  await store.pipeline([
    isPiId(date) ? ['HSET', 'pimap', String(piNum(date)), username] : ['HSET', `yearmap:${date.slice(0, 4)}`, date, username],
    day.capsule && !isPiId(date) ? ['SADD', `capsules:${date.slice(0, 4)}`, date] : ['GET', '__none__'],
    ['SADD', `user:${uid}:days`, date],
    ['SADD', 'keepers', uid],
    day.org ? ['SADD', 'orgdays', date] : ['GET', '__none__'],
    ['INCRBY', 'total:pi', String(Math.round(roundPi(amount) * PI_UNIT))],
    ['DEL', `lock:${date}`, `draft:${uid}:${date}`],
    ['SET', `payment:${paymentId}`, JSON.stringify({ uid, date, amount, status: 'completed', txid })],
  ]);
  if (await store.cmd('GET', 'keepercount:built')) {
    const now = Number(await store.cmd('HGET', 'keepercount', username)) || 0;
    await store.cmd('HSET', 'keepercount', username, String(now + 1));
  }
  return { ok: true, day };
}

// ---------- routes ----------
app.get('/api/config', (req, res) => {
  const r = yearRange();
  res.json({
    ok: true,
    minPrice: MIN_PRICE,
    maxPrice: MAX_PRICE,
    retireMin: RETIRE_MIN,
    retireMax: RETIRE_MAX,
    yearMin: r.min,
    yearMax: r.max,
    sandbox: process.env.PI_SANDBOX === '1',
    devMode: pi.FAKE,
    limits: { ...LIMITS, footprint: FOOTPRINT_MAX },
    allocation: ALLOCATION,
    commonDays: COMMON_DAYS,
  });
});

// Public record of how much Pi came in and how it was used.
app.get('/api/transparency', wrap(async (req, res) => {
  const [totalRaw, serial, keepers, logRaw] = await store.pipeline([
    ['GET', 'total:pi'], ['GET', 'counter:serial'], ['SCARD', 'keepers'], ['LRANGE', 'spend:log', '0', '199'],
  ]);
  const total = Number(totalRaw || 0) / PI_UNIT;
  const records = (logRaw || []).map((r) => { try { return JSON.parse(r); } catch { return null; } }).filter(Boolean);
  const used = {};
  records.forEach((r) => { used[r.category] = roundPi((used[r.category] || 0) + r.amount); });
  res.json({
    ok: true,
    totalPi: roundPi(total),
    daysKept: Number(serial || 0),
    keepers: Number(keepers || 0),
    allocation: ALLOCATION.map((a) => ({ ...a, allocatedPi: roundPi((total * a.pct) / 100), usedPi: used[a.key] || 0 })),
    records,
  });
}));

// Admin: record a real use of collected Pi (amount, note, blockchain tx).
app.post('/api/admin/spend', requireUser, wrap(async (req, res) => {
  if (!isAdmin(req.user)) return fail(res, 403, 'not_admin');
  const category = String((req.body && req.body.category) || '');
  if (!ALLOCATION.some((a) => a.key === category)) return fail(res, 400, 'invalid_category');
  const amount = roundPi(req.body.amount);
  if (!Number.isFinite(amount) || amount <= 0) return fail(res, 400, 'invalid_amount');
  const rec = {
    id: crypto.randomBytes(6).toString('hex'),
    category,
    amount,
    note: cleanText(req.body.note, 100),
    txid: cleanText(req.body.txid, 100).replace(/\s/g, ''),
    at: Date.now(),
  };
  await store.cmd('LPUSH', 'spend:log', JSON.stringify(rec));
  res.json({ ok: true, record: rec });
}));

app.delete('/api/admin/spend/:id', requireUser, wrap(async (req, res) => {
  if (!isAdmin(req.user)) return fail(res, 403, 'not_admin');
  const all = await store.cmd('LRANGE', 'spend:log', '0', '-1');
  const raw = all.find((r) => { try { return JSON.parse(r).id === req.params.id; } catch { return false; } });
  if (!raw) return fail(res, 404, 'not_found');
  await store.cmd('LREM', 'spend:log', '0', raw);
  res.json({ ok: true });
}));

// Ecosystem days: every day kept for an app, a community or a shop.
app.get('/api/orgs', wrap(async (req, res) => {
  const ids = (await store.cmd('SMEMBERS', 'orgdays')) || [];
  const days = ids.length ? await store.cmd('MGET', ...ids.map((d) => `day:${d}`)) : [];
  const list = [];
  days.forEach((raw) => {
    if (!raw) return;
    const d = JSON.parse(raw);
    if (!d.org) return;
    list.push({ date: d.date, username: d.username, org: { ...d.org, url: d.org.verified ? d.org.url : '' }, serial: d.serial });
  });
  const jdays = (await store.cmd('SMEMBERS', 'orgjoindays')) || [];
  for (const date of jdays) {
    (await readJoins(date)).forEach((j) => {
      if (j.org) list.push({ date, username: j.username, joined: true, org: { ...j.org, url: j.org.verified ? j.org.url : '' } });
    });
  }
  list.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.joined ? 1 : 0) - (b.joined ? 1 : 0)));
  res.json({ ok: true, count: list.length, verified: list.filter((x) => x.org.verified).length, list });
}));

// Admin: mark an ecosystem day as checked (its link is then shown).
app.post('/api/day/:date/verify', requireUser, wrap(async (req, res) => {
  if (!isAdmin(req.user)) return fail(res, 403, 'not_admin');
  const { date } = req.params;
  if (!isValidTarget(date)) return fail(res, 400, 'invalid_date');
  const day = await getDay(date);
  if (!day || !day.org) return fail(res, 404, 'not_kept');
  day.org.verified = !(req.body && req.body.verified === false);
  await store.setJSON(`day:${date}`, day);
  res.json({ ok: true, org: day.org });
}));

app.get('/api/stats', wrap(async (req, res) => {
  const [serial, keepers, joins, retiredN] = await store.pipeline([['GET', 'counter:serial'], ['SCARD', 'keepers'], ['GET', 'counter:joins'], ['GET', 'counter:retired']]);
  const kc = await keeperCounts();
  const operatorDays = Object.entries(kc).filter(([name]) => ADMINS.includes(name.toLowerCase())).reduce((a, [, n]) => a + n, 0);
  res.json({ ok: true, daysKept: Number(serial || 0), keepers: Number(keepers || 0), joins: Number(joins || 0), retired: Number(retiredN || 0), operatorDays });
}));

// A calendar file for one day: all-day, repeats every year, reminders 3 days before and on the day (9:00).
app.get('/api/ics/:date', (req, res) => {
  const { date } = req.params;
  if (!isValidDate(date)) return fail(res, 400, 'invalid_date');
  const ko = String(req.query.lang || '').startsWith('ko');
  const ymd = date.replace(/-/g, '');
  const next = new Date(Date.parse(date + 'T00:00:00Z') + 864e5).toISOString().slice(0, 10).replace(/-/g, '');
  const host = `${req.headers['x-forwarded-proto'] || 'https'}://${req.headers.host}`;
  const title = ko ? `Daykeeper · 나의 날 ${date}` : `Daykeeper · My day ${date}`;
  const desc = ko ? '내가 지키는 날이에요. 하루에 지킴이는 단 한 사람.' : 'The day I keep. One date, one keeper.';
  const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Daykeeper//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:daykeeper-${date}@daykeeper`, `DTSTAMP:${stamp}`,
    `DTSTART;VALUE=DATE:${ymd}`, `DTEND;VALUE=DATE:${next}`, 'RRULE:FREQ=YEARLY',
    `SUMMARY:${title}`, `DESCRIPTION:${desc}\\n${host}`, `URL:${host}`, 'TRANSP:TRANSPARENT',
    'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${title}`, 'TRIGGER:-P2DT15H', 'END:VALARM',
    'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${title}`, 'TRIGGER:PT9H', 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR', '',
  ];
  res.set('Content-Type', 'text/calendar; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="daykeeper-${date}.ics"`);
  res.send(lines.join('\r\n'));
});

// Today's footprints: anyone signed in may leave one short line on today's date (free, one per day).
// "Today" is accepted wherever on Earth that date is currently today (UTC+14 to UTC-12).
// How many days each username keeps (for the ✦ keeper mark). Built once from the year maps, then kept up to date.
async function keeperCounts() {
  if (!(await store.cmd('GET', 'keepercount:built'))) {
    const { min, max } = yearRange();
    const counts = {};
    for (let y = min; y <= max; y++) {
      const map = store.hashToObject(await store.cmd('HGETALL', `yearmap:${y}`));
      Object.values(map).forEach((name) => { counts[name] = (counts[name] || 0) + 1; });
    }
    Object.values(store.hashToObject(await store.cmd('HGETALL', 'pimap'))).forEach((name) => { counts[name] = (counts[name] || 0) + 1; });
    const cmds = Object.entries(counts).map(([name, n]) => ['HSET', 'keepercount', name, String(n)]);
    if (cmds.length) await store.pipeline(cmds);
    await store.cmd('SET', 'keepercount:built', '1');
    return counts;
  }
  const raw = store.hashToObject(await store.cmd('HGETALL', 'keepercount'));
  const out = {};
  Object.entries(raw).forEach(([k, v]) => { out[k] = Number(v) || 0; });
  return out;
}

// Footprints per date for one year (how bright each star glows). Built once per year, then kept up to date.
async function footprintCounts(y) {
  if (!(await store.cmd('GET', `fpcount:built:${y}`))) {
    const dates = [];
    for (let d = new Date(Date.UTC(y, 0, 1)); d.getUTCFullYear() === y; d.setUTCDate(d.getUTCDate() + 1)) dates.push(d.toISOString().slice(0, 10));
    const counts = await store.pipeline(dates.map((date) => ['SCARD', `fpusers:${date}`]));
    const cmds = [];
    dates.forEach((date, i) => { if (Number(counts[i])) cmds.push(['HSET', `fpcount:${y}`, date, String(counts[i])]); });
    if (cmds.length) await store.pipeline(cmds);
    await store.cmd('SET', `fpcount:built:${y}`, '1');
  }
  const raw = store.hashToObject(await store.cmd('HGETALL', `fpcount:${y}`));
  const out = {};
  Object.entries(raw).forEach(([k, v]) => { if (Number(v) > 0) out[k] = Number(v); });
  return out;
}
async function bumpFootprintCount(date, delta) {
  const y = date.slice(0, 4);
  if (!(await store.cmd('GET', `fpcount:built:${y}`))) return; // the next full count picks it up
  const now = Number(await store.cmd('HGET', `fpcount:${y}`, date)) || 0;
  await store.cmd('HSET', `fpcount:${y}`, date, String(Math.max(0, now + delta)));
}

function isTodaySomewhere(date) {
  const start = Date.parse(date + 'T00:00:00Z');
  const now = Date.now();
  return now >= start - 14 * 3600e3 && now < start + 36 * 3600e3;
}
const parseList = (raw) => (raw || []).map((w) => { try { return JSON.parse(w); } catch { return null; } }).filter(Boolean);

app.get('/api/footprints/:date', wrap(async (req, res) => {
  const { date } = req.params;
  if (!isValidDate(date)) return fail(res, 400, 'invalid_date');
  const viewer = await authUser(req);
  const [raw, count, left] = await store.pipeline([
    ['LRANGE', `footprints:${date}`, '0', '19'],
    ['SCARD', `fpusers:${date}`],
    viewer ? ['SISMEMBER', `fpusers:${date}`, viewer.uid] : ['GET', '__none__'],
  ]);
  const admin = isAdmin(viewer);
  const kc = await keeperCounts();
  const items = parseList(raw).map(({ uid, ...f }) => ({ ...f, keeper: kc[f.username] || 0, mine: Boolean(viewer && viewer.uid === uid), canDelete: Boolean(viewer && (viewer.uid === uid || admin)) }));
  res.json({ ok: true, date, open: isTodaySomewhere(date), count: Number(count || 0), items, left: Boolean(Number(left)) });
}));

app.post('/api/footprints/:date', requireUser, wrap(async (req, res) => {
  const { date } = req.params;
  if (!isValidDate(date)) return fail(res, 400, 'invalid_date');
  if (!isTodaySomewhere(date)) return fail(res, 400, 'not_today');
  const text = cleanText(req.body && req.body.text, FOOTPRINT_MAX);
  if (!text) return fail(res, 400, 'empty_wish');
  const added = await store.cmd('SADD', `fpusers:${date}`, req.user.uid);
  if (!Number(added)) return fail(res, 409, 'already_footprint');
  const fp = { id: crypto.randomBytes(6).toString('hex'), uid: req.user.uid, username: req.user.username, text, at: Date.now() };
  await store.pipeline([['LPUSH', `footprints:${date}`, JSON.stringify(fp)], ['LTRIM', `footprints:${date}`, '0', '499']]);
  await bumpFootprintCount(date, 1);
  res.json({ ok: true });
}));

app.delete('/api/footprints/:date/:id', requireUser, wrap(async (req, res) => {
  const { date, id } = req.params;
  if (!isValidDate(date)) return fail(res, 400, 'invalid_date');
  const all = await store.cmd('LRANGE', `footprints:${date}`, '0', '-1');
  const raw = (all || []).find((w) => { try { return JSON.parse(w).id === id; } catch { return false; } });
  if (!raw) return fail(res, 404, 'wish_not_found');
  const fp = JSON.parse(raw);
  if (fp.uid !== req.user.uid && !isAdmin(req.user)) return fail(res, 403, 'not_owner');
  await store.pipeline([['LREM', `footprints:${date}`, '0', raw], ['SREM', `fpusers:${date}`, fp.uid]]);
  await bumpFootprintCount(date, -1);
  res.json({ ok: true });
}));

// Visitor counter: one count per browser per day (UTC). No personal data is stored.
app.post('/api/visit', wrap(async (req, res) => {
  const vid = String((req.body && req.body.vid) || '').replace(/[^a-zA-Z0-9]/g, '').slice(0, 40);
  const day = new Date().toISOString().slice(0, 10);
  if (vid.length >= 8) {
    const added = await store.cmd('SADD', `visitors:${day}`, vid);
    if (Number(added) === 1) await store.pipeline([['INCR', 'visitors:total'], ['EXPIRE', `visitors:${day}`, String(3 * 86400)]]);
  }
  const [today, total] = await store.pipeline([['SCARD', `visitors:${day}`], ['GET', 'visitors:total']]);
  res.json({ ok: true, today: Number(today || 0), total: Number(total || 0) });
}));

app.post('/api/me', requireUser, (req, res) => {
  res.json({ ok: true, user: { username: req.user.username, isAdmin: isAdmin(req.user) } });
});

app.get('/api/year/:year', wrap(async (req, res) => {
  const y = Number(req.params.year);
  const r = yearRange();
  if (!Number.isInteger(y) || y < r.min || y > r.max) return fail(res, 400, 'year_out_of_range');
  const [flat, capsules, rset] = await store.pipeline([['HGETALL', `yearmap:${y}`], ['SMEMBERS', `capsules:${y}`], ['SMEMBERS', 'retiredset']]);
  const days = store.hashToObject(flat);
  const retired = [];
  for (const md of rset || []) {
    const date = `${y}-${md}`;
    if (!isValidDate(date) || commonFor(date)) continue;
    if (!days[date]) { const r = await getRetired(md); if (r) { days[date] = r.username; retired.push(date); } }
  }
  res.json({ ok: true, year: y, days, retired, capsules: (capsules || []).filter(isFuture), footprints: await footprintCounts(y) });
}));

// Every kept π position → keeper name.
app.get('/api/pi/map', wrap(async (req, res) => {
  res.json({ ok: true, max: PI_MAX, kept: store.hashToObject(await store.cmd('HGETALL', 'pimap')) });
}));

// Who keeps the same month-day in every open year (e.g. every March 14 from -10 to +10 years).
app.get('/api/same-day/:md', wrap(async (req, res) => {
  const { md } = req.params;
  if (!/^\d{2}-\d{2}$/.test(md)) return fail(res, 400, 'invalid_date');
  const r = yearRange();
  const years = [];
  for (let y = r.min; y <= r.max; y++) years.push(y);
  const names = await store.pipeline(years.map((y) => ['HGET', `yearmap:${y}`, `${y}-${md}`]));
  const out = {};
  const r2 = await getRetired(md);
  years.forEach((y, i) => { const d = `${y}-${md}`; if (isValidDate(d)) out[y] = names[i] || (r2 && !commonFor(d) ? r2.username : null); });
  res.json({ ok: true, md, years: out });
}));

app.get('/api/day/:date', wrap(async (req, res) => {
  const { date } = req.params;
  if (!isValidTarget(date)) return fail(res, 400, 'invalid_date');
  const viewer = await authUser(req);
  const [dayRaw, lock, cheers, votesFlat, wishesRaw] = await store.pipeline([
    ['GET', `day:${date}`],
    ['GET', `lock:${date}`],
    ['SCARD', `cheers:${date}`],
    ['HGETALL', `votes:${date}`],
    ['LRANGE', `wishes:${date}`, '0', '49'],
  ]);
  const day = dayRaw ? JSON.parse(dayRaw) : await getDay(date);
  const common = commonFor(date);
  const out = { ok: true, date, kept: Boolean(day), reserved: !day && Boolean(lock), common };
  const wishes = (wishesRaw || []).map((w) => { try { return JSON.parse(w); } catch { return null; } }).filter(Boolean);
  const kc = await keeperCounts();
  const publicWishes = (viewer) => wishes.map(({ uid, ...w }) => ({ ...w, keeper: kc[w.username] || 0, mine: Boolean(viewer && viewer.uid === uid) }));
  out.keeperMarks = day ? kc[day.username] || 0 : 0;
  out.byOperator = Boolean(day && ADMINS.includes(String(day.username).toLowerCase()));

  // An everyone's day with no keeper: open to wishes from all.
  if (!day && common) {
    const [together, wished] = await store.pipeline([
      ['SCARD', `wished:${date}`],
      viewer ? ['SISMEMBER', `wished:${date}`, viewer.uid] : ['GET', '__none__'],
    ]);
    Object.assign(out, { together: Number(together || 0), wishes: publicWishes(viewer) });
    if (viewer) out.viewer = { isAdmin: isAdmin(viewer), wished: Boolean(Number(wished)) };
    return res.json(out);
  }
  if (!day) return res.json(out);

  const votes = store.hashToObject(votesFlat);
  const tally = (day.options || []).map(() => 0);
  Object.values(votes).forEach((i) => { if (tally[Number(i)] !== undefined) tally[Number(i)]++; });
  const keptDates = await store.cmd('SMEMBERS', `user:${day.uid}:days`);
  const streak = streakFor(keptDates, date);

  Object.assign(out, {
    day: publicDay(day, viewer),
    cheers: Number(cheers || 0),
    tally,
    wishes: publicWishes(viewer),
    streak,
    badge: badgeFor(streak),
    keeperDaysTotal: keptDates.length,
  });
  const joins = await readJoins(date);
  out.joins = joins.map((j) => ({ ...publicJoin(j, viewer), keeper: kc[j.username] || 0 }));
  out.joinMax = JOIN_MAX;
  if (viewer) {
    const [cheered, myVote, wished] = await store.pipeline([
      ['SISMEMBER', `cheers:${date}`, viewer.uid],
      ['HGET', `votes:${date}`, viewer.uid],
      ['SISMEMBER', `wished:${date}`, viewer.uid],
    ]);
    out.viewer = {
      isOwner: viewer.uid === day.uid,
      isAdmin: isAdmin(viewer),
      cheered: Boolean(Number(cheered)),
      myVote: myVote === null ? null : Number(myVote),
      wished: Boolean(Number(wished)),
      joined: joins.some((j) => j.uid === viewer.uid),
    };
  }
  res.json(out);
}));

app.get('/api/my-joins', requireUser, wrap(async (req, res) => {
  const dates = ((await store.cmd('SMEMBERS', `user:${req.user.uid}:joined`)) || []).sort();
  const out = [];
  for (const date of dates) {
    const j = (await readJoins(date)).find((x) => x.uid === req.user.uid);
    if (j) out.push({ date, amount: j.amount, message: j.message, org: j.org });
  }
  res.json({ ok: true, joins: out });
}));

app.get('/api/my-days', requireUser, wrap(async (req, res) => {
  const dates = (await store.cmd('SMEMBERS', `user:${req.user.uid}:days`)).sort();
  const raws = dates.length ? await store.cmd('MGET', ...dates.map((d) => `day:${d}`)) : [];
  const days = raws.map((r) => (r ? JSON.parse(r) : null)).filter(Boolean).map((d) => {
    const streak = streakFor(dates, d.date);
    return { ...publicDay(d, req.user), streak, badge: badgeFor(streak) };
  });
  const mds = ((await store.cmd('SMEMBERS', `user:${req.user.uid}:retired`)) || []).sort();
  const retired = [];
  for (const md of mds) {
    const r = await getRetired(md);
    if (r) retired.push({ md, amount: r.amount, message: r.message, serial: r.serial, years: (await retireYears(md)).filter((x) => !x.common && !x.keeper).map((x) => x.y) });
  }
  res.json({ ok: true, days, retired });
}));

// Step 1: hold the date for 10 minutes while the Pi wallet opens.
app.post('/api/adopt/reserve', requireUser, wrap(async (req, res) => {
  const { date } = req.body || {};
  if (!isValidTarget(date)) return fail(res, 400, 'invalid_date');
  if (isValidDate(date) && !(await store.cmd('GET', `day:${date}`)) && !commonFor(date)) {
    if (await getRetired(date.slice(5))) return fail(res, 409, 'already_kept');
    if (await store.cmd('GET', `lock:retire:${date.slice(5)}`)) return fail(res, 409, 'being_adopted');
  }
  const amount = validAmount(req.body.amount);
  if (amount === null) return fail(res, 400, 'invalid_amount', { minPrice: MIN_PRICE, maxPrice: MAX_PRICE });
  if (await store.cmd('GET', `day:${date}`)) return fail(res, 409, 'already_kept');
  if (commonFor(date)) return fail(res, 403, 'common_day');

  const got = await store.cmd('SET', `lock:${date}`, req.user.uid, 'NX', 'EX', '600');
  if (got !== 'OK') {
    const holder = await store.cmd('GET', `lock:${date}`);
    if (holder !== req.user.uid) return fail(res, 409, 'being_adopted');
    await store.cmd('EXPIRE', `lock:${date}`, '600');
  }
  const question = cleanText(req.body.question, LIMITS.question);
  const options = cleanOptions(req.body.options);
  if (question && options.length < 2) return fail(res, 400, 'need_two_options');
  const draft = {
    amount,
    message: cleanText(req.body.message, LIMITS.message),
    question,
    options: question ? options : [],
    capsule: Boolean(req.body.capsule) && isFuture(date),
  };
  const og = cleanOrg(req.body.org);
  if (og.error) return fail(res, 400, og.error);
  draft.org = og.org;
  await store.setJSON(`draft:${req.user.uid}:${date}`, draft, 'EX', '3600');
  const memo = isPiId(date) ? `Daykeeper: keep pi digit #${piNum(date)}` : `Daykeeper: keep ${date}`;
  res.json({ ok: true, amount, memo, metadata: { app: 'daykeeper', date } });
}));

// Join a kept day: the keeper stays the first payer; joiners are listed under them.
app.post('/api/join/reserve', requireUser, wrap(async (req, res) => {
  const { date } = req.body || {};
  if (!isValidTarget(date)) return fail(res, 400, 'invalid_date');
  const amount = validAmount(req.body.amount);
  if (amount === null) return fail(res, 400, 'invalid_amount', { minPrice: MIN_PRICE, maxPrice: MAX_PRICE });
  const day = await getDay(date);
  if (!day) return fail(res, 409, 'not_kept');
  if (day.uid === req.user.uid) return fail(res, 409, 'own_day');
  if (Number(await store.cmd('SISMEMBER', `joiners:${date}`, req.user.uid))) return fail(res, 409, 'already_joined');
  if ((Number(await store.cmd('SCARD', `joiners:${date}`)) || 0) >= JOIN_MAX) return fail(res, 409, 'join_full');
  const og = cleanOrg(req.body.org);
  if (og.error) return fail(res, 400, og.error);
  await store.setJSON(`jdraft:${req.user.uid}:${date}`, { amount, message: cleanText(req.body.message, JOIN_MSG_MAX), org: og.org }, 'EX', '3600');
  const memo = isPiId(date) ? `Daykeeper: join pi digit #${piNum(date)}` : `Daykeeper: join ${date}`;
  res.json({ ok: true, amount, memo, metadata: { app: 'daykeeper', date, kind: 'join' } });
}));

// A joiner can change or clear their own words and ecosystem name (free).
app.put('/api/day/:date/join', requireUser, wrap(async (req, res) => {
  const { date } = req.params;
  if (!isValidTarget(date)) return fail(res, 400, 'invalid_date');
  const raw = (await store.cmd('LRANGE', `joins:${date}`, '0', String(JOIN_MAX + 10))) || [];
  const idx = raw.findIndex((x) => { try { return JSON.parse(x).uid === req.user.uid; } catch { return false; } });
  if (idx < 0) return fail(res, 404, 'not_joined');
  const j = JSON.parse(raw[idx]);
  const og = cleanOrg(req.body && req.body.org);
  if (og.error) return fail(res, 400, og.error);
  j.org = og.org && j.org && sameOrg(og.org, j.org) ? { ...og.org, verified: Boolean(j.org.verified) } : og.org;
  j.message = cleanText(req.body && req.body.message, JOIN_MSG_MAX);
  await store.cmd('LSET', `joins:${date}`, String(idx), JSON.stringify(j));
  res.json({ ok: true, join: publicJoin(j, req.user) });
}));

app.post('/api/day/:date/join/:id/verify', requireUser, wrap(async (req, res) => {
  if (!isAdmin(req.user)) return fail(res, 403, 'not_admin');
  const { date, id } = req.params;
  if (!isValidTarget(date)) return fail(res, 400, 'invalid_date');
  const raw = (await store.cmd('LRANGE', `joins:${date}`, '0', String(JOIN_MAX + 10))) || [];
  const idx = raw.findIndex((x) => { try { return JSON.parse(x).id === id; } catch { return false; } });
  if (idx < 0) return fail(res, 404, 'not_joined');
  const j = JSON.parse(raw[idx]);
  if (!j.org) return fail(res, 404, 'not_joined');
  j.org.verified = !(req.body && req.body.verified === false);
  await store.cmd('LSET', `joins:${date}`, String(idx), JSON.stringify(j));
  res.json({ ok: true, org: j.org });
}));

// Retirement preview: which years would be the retiree's, which stay with their keepers.
app.get('/api/retire/:md', wrap(async (req, res) => {
  const { md } = req.params;
  if (!isMd(md)) return fail(res, 400, 'invalid_date');
  const r = await getRetired(md);
  const years = await retireYears(md);
  res.json({ ok: true, md, min: RETIRE_MIN, max: RETIRE_MAX, retired: r ? { username: r.username, amount: r.amount, message: r.message, serial: r.serial, at: r.at } : null,
    busy: Boolean(await store.cmd('GET', `lock:retire:${md}`)), years: years.map(({ y, common, keeper }) => ({ y, common, keeper })),
    mine: years.filter((x) => !x.common && !x.keeper).length });
}));

app.post('/api/retire/reserve', requireUser, wrap(async (req, res) => {
  const { md } = req.body || {};
  if (!isMd(md)) return fail(res, 400, 'invalid_date');
  const amount = validRetireAmount(req.body.amount);
  if (amount === null) return fail(res, 400, 'invalid_amount', { minPrice: RETIRE_MIN, maxPrice: RETIRE_MAX });
  if (!req.body.confirm1 || !req.body.confirm2) return fail(res, 400, 'need_confirm');
  if (await getRetired(md)) return fail(res, 409, 'already_retired');
  const years = await retireYears(md);
  if (!years.some((x) => !x.common && !x.keeper)) return fail(res, 409, 'nothing_to_retire');
  const got = await store.cmd('SET', `lock:retire:${md}`, req.user.uid, 'NX', 'EX', '600');
  if (got !== 'OK' && (await store.cmd('GET', `lock:retire:${md}`)) !== req.user.uid) return fail(res, 409, 'being_adopted');
  await store.setJSON(`rdraft:${req.user.uid}:${md}`, { amount, message: cleanText(req.body.message, LIMITS.message) }, 'EX', '3600');
  res.json({ ok: true, amount, memo: `Daykeeper: retire ${md} every year`, metadata: { app: 'daykeeper', date: `retire:${md}`, kind: 'retire' } });
}));

app.post('/api/adopt/release', requireUser, wrap(async (req, res) => {
  const { date } = req.body || {};
  if (!isValidTarget(date)) return fail(res, 400, 'invalid_date');
  const holder = await store.cmd('GET', `lock:${date}`);
  if (holder === req.user.uid) await store.cmd('DEL', `lock:${date}`);
  res.json({ ok: true });
}));

// Step 2: Pi asks the server to approve the payment.
app.post('/api/payments/approve', requireUser, wrap(async (req, res) => {
  const { paymentId } = req.body || {};
  if (!paymentId) return fail(res, 400, 'missing_payment');
  const p = await pi.getPayment(paymentId);
  if (!p) return fail(res, 404, 'payment_not_found');
  const date = p.metadata && p.metadata.date;
  if (p.user_uid !== req.user.uid || !p.metadata || p.metadata.app !== 'daykeeper' || !validPayMeta(p.metadata)) {
    return fail(res, 400, 'payment_mismatch');
  }
  if (p.metadata.kind === 'retire') {
    const md = String(p.metadata.date || '').slice(7);
    const [holder, rd] = await Promise.all([store.cmd('GET', `lock:retire:${md}`), store.getJSON(`rdraft:${req.user.uid}:${md}`)]);
    if (holder !== req.user.uid || !rd) return fail(res, 409, 'reservation_expired');
    if (await getRetired(md)) return fail(res, 409, 'already_retired');
    const rp = roundPi(p.amount);
    if (validRetireAmount(rp) === null || Math.abs(rp - rd.amount) > 1e-7) return fail(res, 400, 'amount_mismatch');
    await store.cmd('EXPIRE', `lock:retire:${md}`, '1800');
    await pi.approvePayment(paymentId);
    await store.cmd('SET', `payment:${paymentId}`, JSON.stringify({ uid: req.user.uid, date: `retire:${md}`, md, amount: rp, status: 'approved', kind: 'retire' }));
    return res.json({ ok: true });
  }
  if (p.metadata.kind === 'join') {
    const [jd, day, joined] = await Promise.all([
      store.getJSON(`jdraft:${req.user.uid}:${date}`), getDay(date), store.cmd('SISMEMBER', `joiners:${date}`, req.user.uid)]);
    if (!jd || !day) return fail(res, 409, 'reservation_expired');
    if (Number(joined)) return fail(res, 409, 'already_joined');
    const count = Number(await store.cmd('SCARD', `joiners:${date}`)) || 0;
    if (count >= JOIN_MAX) return fail(res, 409, 'join_full');
    const jp = roundPi(p.amount);
    if (validAmount(jp) === null || Math.abs(jp - jd.amount) > 1e-7) return fail(res, 400, 'amount_mismatch');
    await pi.approvePayment(paymentId);
    await store.cmd('SET', `payment:${paymentId}`, JSON.stringify({ uid: req.user.uid, date, amount: jp, status: 'approved', kind: 'join' }));
    return res.json({ ok: true });
  }
  const [holder, draft] = await Promise.all([store.cmd('GET', `lock:${date}`), store.getJSON(`draft:${req.user.uid}:${date}`)]);
  if (holder !== req.user.uid || !draft) return fail(res, 409, 'reservation_expired');
  const paid = roundPi(p.amount);
  if (validAmount(paid) === null || Math.abs(paid - draft.amount) > 1e-7) return fail(res, 400, 'amount_mismatch');

  await pi.approvePayment(paymentId);
  await store.pipeline([
    ['SET', `payment:${paymentId}`, JSON.stringify({ uid: req.user.uid, date, amount: paid, status: 'approved' })],
    ['EXPIRE', `lock:${date}`, '1800'],
  ]);
  res.json({ ok: true });
}));

// Step 3: the transaction is on the blockchain; complete it and make the user the keeper.
app.post('/api/payments/complete', requireUser, wrap(async (req, res) => {
  const { paymentId, txid } = req.body || {};
  if (!paymentId || !txid) return fail(res, 400, 'missing_payment');
  const rec = await store.getJSON(`payment:${paymentId}`);
  if (!rec || rec.uid !== req.user.uid) return fail(res, 404, 'payment_not_found');
  if (rec.status !== 'completed') await pi.completePayment(paymentId, txid);
  if (rec.kind === 'retire') {
    const rr = await finalizeRetire({ uid: req.user.uid, username: req.user.username, md: rec.md, paymentId, txid, amount: rec.amount });
    if (!rr.ok) return fail(res, 409, rr.error);
    return res.json({ ok: true, retired: { md: rr.retired.md, username: rr.retired.username, amount: rr.retired.amount } });
  }
  if (rec.kind === 'join') {
    const jr = await finalizeJoin({ uid: req.user.uid, username: req.user.username, date: rec.date, paymentId, txid, amount: rec.amount });
    if (!jr.ok) return fail(res, 409, jr.error);
    return res.json({ ok: true, join: publicJoin(jr.join, req.user) });
  }
  const result = await finalizeAdoption({ uid: req.user.uid, username: req.user.username, date: rec.date, paymentId, txid, amount: rec.amount });
  if (!result.ok) return fail(res, 409, result.error);
  res.json({ ok: true, day: publicDay(result.day, req.user) });
}));

// Called when Pi reports an unfinished payment at login.
app.post('/api/payments/incomplete', requireUser, wrap(async (req, res) => {
  const paymentId = req.body && req.body.payment && req.body.payment.identifier;
  if (!paymentId) return fail(res, 400, 'missing_payment');
  const p = await pi.getPayment(paymentId); // trust Pi, not the client copy
  if (!p || p.user_uid !== req.user.uid) return fail(res, 400, 'payment_mismatch');
  const date = p.metadata && p.metadata.date;
  const txid = p.transaction && p.transaction.txid;
  if (txid && validPayMeta(p.metadata)) {
    if (!(p.status && p.status.developer_completed)) await pi.completePayment(paymentId, txid);
    if (p.metadata && p.metadata.kind === 'retire') {
      const rr = await finalizeRetire({ uid: req.user.uid, username: req.user.username, md: String(p.metadata.date).slice(7), paymentId, txid, amount: p.amount });
      return res.json({ ok: rr.ok, resolved: 'completed', date: p.metadata.date, error: rr.error });
    }
    if (p.metadata && p.metadata.kind === 'join') {
      const jr = await finalizeJoin({ uid: req.user.uid, username: req.user.username, date, paymentId, txid, amount: p.amount });
      return res.json({ ok: jr.ok, resolved: 'completed', date, error: jr.error });
    }
    const result = await finalizeAdoption({ uid: req.user.uid, username: req.user.username, date, paymentId, txid, amount: p.amount });
    return res.json({ ok: result.ok, resolved: 'completed', date, error: result.error });
  }
  await pi.cancelPayment(paymentId).catch(() => {});
  if (isValidTarget(date)) {
    const holder = await store.cmd('GET', `lock:${date}`);
    if (holder === req.user.uid) await store.cmd('DEL', `lock:${date}`);
  }
  res.json({ ok: true, resolved: 'cancelled' });
}));

// Keeper (or admin) edits the day's message and question.
app.put('/api/day/:date', requireUser, wrap(async (req, res) => {
  const { date } = req.params;
  if (!isValidTarget(date)) return fail(res, 400, 'invalid_date');
  const day = await getDay(date);
  if (!day) return fail(res, 404, 'not_kept');
  if (day.uid !== req.user.uid && !isAdmin(req.user)) return fail(res, 403, 'not_owner');
  if (day.retired) {
    const r = await getRetired(day.retired);
    r.message = cleanText(req.body.message, LIMITS.message);
    await store.setJSON(`retired:${r.md}`, r);
    return res.json({ ok: true, day: publicDay(await getDay(date), req.user) });
  }
  const question = cleanText(req.body.question, LIMITS.question);
  const options = cleanOptions(req.body.options);
  if (question && options.length < 2) return fail(res, 400, 'need_two_options');
  const changedPoll = question !== day.question || JSON.stringify(options) !== JSON.stringify(day.options || []);
  if ('org' in (req.body || {})) {
    const og = cleanOrg(req.body.org);
    if (og.error) return fail(res, 400, og.error);
    // a changed name or link has to be checked again
    day.org = og.org && sameOrg(og.org, { ...day.org, verified: false }) ? { ...og.org, verified: Boolean(day.org && day.org.verified) } : og.org;
    await syncOrgIndex(date, day.org);
  }
  day.message = cleanText(req.body.message, LIMITS.message);
  day.question = question;
  day.options = question ? options : [];
  if (typeof req.body.capsule === 'boolean' && isFuture(date)) {
    day.capsule = req.body.capsule;
    await store.cmd(day.capsule ? 'SADD' : 'SREM', `capsules:${date.slice(0, 4)}`, date);
  }
  await store.setJSON(`day:${date}`, day);
  if (changedPoll) await store.cmd('DEL', `votes:${date}`);
  res.json({ ok: true, day: publicDay(day, req.user) });
}));

app.post('/api/day/:date/cheer', requireUser, wrap(async (req, res) => {
  const { date } = req.params;
  if (!isValidTarget(date) || !(await getDay(date))) return fail(res, 404, 'not_kept');
  await store.cmd('SADD', `cheers:${date}`, req.user.uid);
  res.json({ ok: true, cheers: Number(await store.cmd('SCARD', `cheers:${date}`)) });
}));

app.post('/api/day/:date/vote', requireUser, wrap(async (req, res) => {
  const { date } = req.params;
  if (!isValidTarget(date)) return fail(res, 400, 'invalid_date');
  const day = await getDay(date);
  const i = Number(req.body && req.body.option);
  if (!day || !day.question || !Number.isInteger(i) || i < 0 || i >= day.options.length) return fail(res, 400, 'invalid_vote');
  await store.cmd('HSET', `votes:${date}`, req.user.uid, String(i));
  res.json({ ok: true });
}));

app.post('/api/day/:date/wish', requireUser, wrap(async (req, res) => {
  const { date } = req.params;
  if (!isValidTarget(date)) return fail(res, 400, 'invalid_date');
  if (!commonFor(date) && !(await getDay(date))) return fail(res, 404, 'not_kept');
  const text = cleanText(req.body && req.body.text, LIMITS.wish);
  if (!text) return fail(res, 400, 'empty_wish');
  const added = await store.cmd('SADD', `wished:${date}`, req.user.uid);
  if (Number(added) === 0) return fail(res, 409, 'already_wished');
  const wish = { id: crypto.randomBytes(6).toString('hex'), uid: req.user.uid, username: req.user.username, text, at: Date.now() };
  await store.pipeline([
    ['LPUSH', `wishes:${date}`, JSON.stringify(wish)],
    ['LTRIM', `wishes:${date}`, '0', '199'],
    ['SADD', `together:${date}`, req.user.username],
  ]);
  res.json({ ok: true });
}));

app.delete('/api/day/:date/wish/:id', requireUser, wrap(async (req, res) => {
  const { date, id } = req.params;
  if (!isValidTarget(date)) return fail(res, 400, 'invalid_date');
  const day = await getDay(date);
  if (!day && !commonFor(date)) return fail(res, 404, 'not_kept');
  const all = await store.cmd('LRANGE', `wishes:${date}`, '0', '-1');
  const raw = all.find((w) => { try { return JSON.parse(w).id === id; } catch { return false; } });
  if (!raw) return fail(res, 404, 'wish_not_found');
  // The day's keeper, an admin, or the person who wrote the wish may remove it.
  const author = JSON.parse(raw).uid;
  if (author !== req.user.uid && !(day && day.uid === req.user.uid) && !isAdmin(req.user)) return fail(res, 403, 'not_owner');
  const w = JSON.parse(raw);
  await store.pipeline([['LREM', `wishes:${date}`, '0', raw], ['SREM', `wished:${date}`, w.uid], ['SREM', `together:${date}`, w.username]]);
  res.json({ ok: true });
}));

// Everyone who kept an everyone's day together (names for the group card).
app.get('/api/day/:date/together', wrap(async (req, res) => {
  const { date } = req.params;
  if (!isValidDate(date) || !commonFor(date)) return fail(res, 404, 'not_common');
  const names = (await store.cmd('SMEMBERS', `together:${date}`)) || [];
  res.json({ ok: true, date, count: names.length, names: names.sort((a, b) => a.localeCompare(b)).slice(0, 600) });
}));

// Local testing only: simulates the Pi wallet (disabled whenever PI_API_KEY is set).
if (pi.FAKE) {
  app.post('/api/dev/fake-payment', requireUser, (req, res) => {
    const id = pi.fakeCreatePayment({ uid: req.user.uid, amount: roundPi(req.body.amount), metadata: req.body.metadata });
    res.json({ ok: true, paymentId: id, txid: 'faketx_' + id.slice(8) });
  });
}

// Domain verification for the Pi Developer Portal: always read the real file (never hard-code the key).
app.get('/validation-key.txt', (req, res) => {
  const f = path.join(__dirname, 'public', 'validation-key.txt');
  if (!fs.existsSync(f)) return res.status(404).send('missing');
  res.type('text/plain').send(fs.readFileSync(f, 'utf8').trim());
});

app.use('/api', (req, res) => fail(res, 404, 'not_found'));
app.use(express.static(path.join(__dirname, 'public')));

app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  console.error(err && err.data ? { message: err.message, data: err.data } : err);
  fail(res, err.status && err.status < 500 ? err.status : 500, 'server_error');
});

if (require.main === module) {
  const port = Number(process.env.PORT || 3000);
  app.listen(port, () => console.log(`Daykeeper on http://localhost:${port} (store: ${store.usingRedis ? 'Upstash Redis' : 'memory'}, pi: ${pi.FAKE ? 'DEV FAKE' : pi.hasKey ? 'live' : 'no key'})`));
}

module.exports = app;
