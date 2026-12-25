// Storage layer.
// - On Vercel: Upstash Redis over its REST API (connect "Upstash for Redis" in Vercel > Storage).
//   Env vars used (either pair works): KV_REST_API_URL + KV_REST_API_TOKEN,
//   or UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN.
// - Locally (no env vars): a small in-memory Redis stand-in, so the app can be tried without setup.
//
// Why Redis and not Blob: "SET ... NX" lets exactly one person lock a date at a time,
// so the same day can never be sold twice.

const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '';
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '';
const useRedis = Boolean(URL_ && TOKEN);

async function restCall(path, body) {
  const res = await fetch(URL_.replace(/\/$/, '') + path, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error('Redis error: ' + JSON.stringify(data));
  return data;
}

// ---------- in-memory stand-in (local testing only) ----------
const mem = { kv: new Map(), exp: new Map() };
function memAlive(k) {
  const e = mem.exp.get(k);
  if (e && e < Date.now()) { mem.kv.delete(k); mem.exp.delete(k); return false; }
  return mem.kv.has(k);
}
function memGet(k, type) {
  if (!memAlive(k)) {
    const v = type === 'set' ? new Set() : type === 'hash' ? new Map() : type === 'list' ? [] : null;
    if (v !== null) mem.kv.set(k, v);
    return v;
  }
  return mem.kv.get(k);
}
function memCmd(args) {
  const [cmdRaw, ...a] = args;
  const cmd = String(cmdRaw).toUpperCase();
  switch (cmd) {
    case 'GET': return memAlive(a[0]) ? mem.kv.get(a[0]) : null;
    case 'SET': {
      const [k, v, ...opts] = a;
      const up = opts.map((o) => String(o).toUpperCase());
      if (up.includes('NX') && memAlive(k)) return null;
      mem.kv.set(k, String(v));
      const exI = up.indexOf('EX');
      if (exI >= 0) mem.exp.set(k, Date.now() + Number(opts[exI + 1]) * 1000); else mem.exp.delete(k);
      return 'OK';
    }
    case 'DEL': { let n = 0; a.forEach((k) => { if (mem.kv.delete(k)) n++; mem.exp.delete(k); }); return n; }
    case 'EXPIRE': if (memAlive(a[0])) { mem.exp.set(a[0], Date.now() + Number(a[1]) * 1000); return 1; } return 0;
    case 'INCRBY': { const v = Number(memAlive(a[0]) ? mem.kv.get(a[0]) : 0) + Number(a[1]); mem.kv.set(a[0], String(v)); return v; }
    case 'INCR': { const v = Number(memAlive(a[0]) ? mem.kv.get(a[0]) : 0) + 1; mem.kv.set(a[0], String(v)); return v; }
    case 'MGET': return a.map((k) => (memAlive(k) ? mem.kv.get(k) : null));
    case 'SADD': { const s = memGet(a[0], 'set'); let n = 0; a.slice(1).forEach((m) => { if (!s.has(String(m))) { s.add(String(m)); n++; } }); return n; }
    case 'SREM': { const s = memGet(a[0], 'set'); let n = 0; a.slice(1).forEach((m) => { if (s.delete(String(m))) n++; }); return n; }
    case 'SMEMBERS': return [...memGet(a[0], 'set')];
    case 'SISMEMBER': return memGet(a[0], 'set').has(String(a[1])) ? 1 : 0;
    case 'SCARD': return memGet(a[0], 'set').size;
    case 'HSET': { const h = memGet(a[0], 'hash'); let n = 0; for (let i = 1; i < a.length; i += 2) { if (!h.has(String(a[i]))) n++; h.set(String(a[i]), String(a[i + 1])); } return n; }
    case 'HGET': { const h = memGet(a[0], 'hash'); return h.has(String(a[1])) ? h.get(String(a[1])) : null; }
    case 'HDEL': { const h = memGet(a[0], 'hash'); let n = 0; a.slice(1).forEach((f) => { if (h.delete(String(f))) n++; }); return n; }
    case 'HGETALL': { const h = memGet(a[0], 'hash'); const out = []; h.forEach((v, k) => out.push(k, v)); return out; }
    case 'LPUSH': { const l = memGet(a[0], 'list'); a.slice(1).forEach((v) => l.unshift(String(v))); return l.length; }
    case 'LRANGE': { const l = memGet(a[0], 'list'); const s = Number(a[1]); const e = Number(a[2]); return l.slice(s, e < 0 ? l.length + e + 1 : e + 1); }
    case 'LTRIM': { const l = memGet(a[0], 'list'); const s = Number(a[1]); const e = Number(a[2]); mem.kv.set(a[0], l.slice(s, e < 0 ? l.length + e + 1 : e + 1)); return 'OK'; }
    case 'LREM': { const l = memGet(a[0], 'list'); const before = l.length; mem.kv.set(a[0], l.filter((x) => x !== String(a[2]))); return before - mem.kv.get(a[0]).length; }
    case 'LSET': { const l = memGet(a[0], 'list'); const i = Number(a[1]); if (i < 0 || i >= l.length) throw new Error('ERR index out of range'); l[i] = String(a[2]); return 'OK'; }
    default: throw new Error('memory store: unsupported command ' + cmd);
  }
}

// ---------- public API ----------
async function cmd(...args) {
  if (!useRedis) return memCmd(args);
  const data = await restCall('', args.map(String));
  if (data.error) throw new Error(data.error);
  return data.result;
}

// Run several commands in one round trip. Returns an array of results.
async function pipeline(commands) {
  if (!commands.length) return [];
  if (!useRedis) return commands.map((c) => memCmd(c));
  const data = await restCall('/pipeline', commands.map((c) => c.map(String)));
  return data.map((d) => {
    if (d.error) throw new Error(d.error);
    return d.result;
  });
}

function hashToObject(flat) {
  const o = {};
  if (!flat) return o;
  for (let i = 0; i < flat.length; i += 2) o[flat[i]] = flat[i + 1];
  return o;
}

async function getJSON(key) {
  const v = await cmd('GET', key);
  if (!v) return null;
  try { return JSON.parse(v); } catch { return null; }
}
async function setJSON(key, obj, ...opts) {
  return cmd('SET', key, JSON.stringify(obj), ...opts);
}

module.exports = { cmd, pipeline, hashToObject, getJSON, setJSON, usingRedis: useRedis };
