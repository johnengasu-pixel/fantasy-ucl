// Shared helpers. Files starting with "_" are not exposed as routes by Vercel.
const crypto = require('crypto');
const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const mem = globalThis.__mem || (globalThis.__mem = { kv: new Map(), sets: new Map() });

async function redis(cmd) {
  if (!URL_ || !TOKEN) { // demo fallback (NOT persistent)
    const [op, k, v, x] = cmd, set = () => mem.sets.get(k) || mem.sets.set(k, new Set()).get(k);
    switch (op) {
      case 'SET': if (x === 'NX' && mem.kv.has(k)) return null; mem.kv.set(k, v); return 'OK';
      case 'GET': return mem.kv.has(k) ? mem.kv.get(k) : null;
      case 'MGET': return cmd.slice(1).map(i => mem.kv.has(i) ? mem.kv.get(i) : null);
      case 'DEL': mem.kv.delete(k); return 1;
      case 'SADD': set().add(v); return 1;
      case 'SREM': set().delete(v); return 1;
      case 'SMEMBERS': return [...set()];
      case 'INCR': { const n = (+mem.kv.get(k) || 0) + 1; mem.kv.set(k, String(n)); return n; }
      default: return 1; // EXPIRE etc.
    }
  }
  const r = await fetch(URL_, { method: 'POST', headers: { Authorization: 'Bearer ' + TOKEN }, body: JSON.stringify(cmd) });
  const j = await r.json();
  if (j.error) throw new Error(j.error);
  return j.result;
}

const SECRET = () => process.env.ADMIN_SECRET || '';
const sign = p => crypto.createHmac('sha256', SECRET()).update(p).digest('base64url');
const safeEq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const makeToken = () => { const p = String(Date.now() + 8 * 3600e3); return p + '.' + sign(p); };
function isAdmin(req) {
  if (!SECRET()) return false;
  const m = /(?:^|;\s*)adm=([^;]+)/.exec(req.headers.cookie || '');
  if (!m) return false;
  const [p, sig] = m[1].split('.');
  return !!sig && safeEq(sig, sign(p)) && Number(p) > Date.now();
}
module.exports = { redis, safeEq, makeToken, isAdmin };
