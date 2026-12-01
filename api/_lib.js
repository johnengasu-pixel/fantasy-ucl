// Shared helpers. Files starting with "_" are not exposed as routes by Vercel.
const crypto = require('crypto');
const SEED = require('../data/seed.json');

/* ---------------- Redis (Upstash REST) ---------------- */
const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const mem = globalThis.__mem || (globalThis.__mem = { kv: new Map(), sets: new Map() });
const hasDb = !!(URL_ && TOKEN);

async function redis(cmd) {
  if (!hasDb) { // demo fallback (NOT persistent)
    const [op, k, v, x] = cmd, set = () => mem.sets.get(k) || mem.sets.set(k, new Set()).get(k);
    switch (op) {
      case 'SET': if (x === 'NX' && mem.kv.has(k)) return null; mem.kv.set(k, v); return 'OK';
      case 'GET': return mem.kv.has(k) ? mem.kv.get(k) : null;
      case 'MGET': return cmd.slice(1).map(i => mem.kv.has(i) ? mem.kv.get(i) : null);
      case 'DEL': mem.kv.delete(k); return 1;
      case 'SADD': set().add(v); return 1;
      case 'SREM': set().delete(v); return 1;
      case 'SMEMBERS': return [...set()];
      case 'SCARD': return set().size;
      case 'INCR': { const n = (+mem.kv.get(k) || 0) + 1; mem.kv.set(k, String(n)); return n; }
      default: return 1; // EXPIRE etc.
    }
  }
  const r = await fetch(URL_, { method: 'POST', headers: { Authorization: 'Bearer ' + TOKEN }, body: JSON.stringify(cmd) });
  const j = await r.json();
  if (j.error) throw new Error(j.error);
  return j.result;
}
const parse = r => (r == null ? null : typeof r === 'string' ? JSON.parse(r) : r);
const body = req => (typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {}));

/* ---------------- Game state ---------------- */
const SQUAD = { GK: 1, CB: 2, CM: 2, ST: 1 };
function normalize(g) {
  g.teams ||= []; g.players ||= []; g.matches ||= []; g.rounds ||= [];
  g.results ||= {}; g.stats ||= {};
  g.pts = { play: 1, goal: 4, gkGoal: 6, assist: 3, mvp: 3, cs: 4, og: -2, yc: -1, rc: -3, ...(g.pts || {}) };
  g.arp = { start: 5, floor: 4, budget: 47, step: 0.1, every: 2, ...(g.arp || {}) };
  delete g.arp.perPoint;
  g.rules = { freeTransfers: 1, hitCost: 4, maxPerTeam: 2, qualify: 4, ...(g.rules || {}) };
  g.matches.forEach(m => { if (m.stage !== 'group' && m.stage !== 'ko') m.stage = m.label && !(m.home && m.away) ? 'ko' : 'group'; });
  g.pred = { exact: 3, result: 1, ...(g.pred || {}) };
  g.squad = SQUAD;
  g.rounds.sort((a, b) => Date.parse(a.deadline) - Date.parse(b.deadline));
  g.matches.sort((a, b) => (Date.parse(a.kickoff) || 9e15) - (Date.parse(b.kickoff) || 9e15));
  return g;
}
// When data/seed.json gets a higher "version", bring the stored game up to date once:
// player prices/names, money settings and match stages come from the seed; results, stats and deadlines are kept.
function migrate(g) {
  if (!g || (g.version || 1) >= (SEED.version || 1)) return false;
  const S = Object.fromEntries(SEED.players.map(p => [p.id, p]));
  g.players.forEach(p => { const s = S[p.id]; if (s) { p.price = s.price; p.basePts = s.basePts || 0; p.name = s.name; } });
  g.arp = { ...SEED.arp };
  const SM = Object.fromEntries(SEED.matches.map(m => [m.id, m]));
  g.matches.forEach(m => { if (SM[m.id]) m.stage = SM[m.id].stage; });
  g.rules = { ...(g.rules || {}), qualify: (SEED.rules || {}).qualify ?? 4 };
  g.version = SEED.version;
  return true;
}
async function getGame() {
  const g = parse(await redis(['GET', 'game']));
  if (g && migrate(g)) await saveGame(normalize(g));
  return normalize(g || JSON.parse(JSON.stringify(SEED)));
}
async function saveGame(g) {
  delete g.squad;
  g.updated = new Date().toISOString();
  await redis(['SET', 'game', JSON.stringify(g)]);
  return normalize(g);
}

/* ---------------- Scoring engine ---------------- */
function statPoints(G, p, s, m, r) {
  const P = G.pts, gk = p.pos === 'GK';
  let t = P.play + (s.g || 0) * (gk ? P.gkGoal : P.goal) + (s.a || 0) * P.assist + (s.mvp ? P.mvp : 0)
    + (s.og || 0) * P.og + (s.yc || 0) * P.yc + (s.rc || 0) * P.rc;
  const team = s.t || p.team;
  if (r && m && (gk || p.pos === 'CB') && (team === m.home || team === m.away)) {
    const conceded = team === m.home ? r.as : r.hs;
    if (Number(conceded) === 0) t += P.cs;
  }
  return t;
}
function engine(G) {
  const P = Object.fromEntries(G.players.map(p => [p.id, p]));
  const M = Object.fromEntries(G.matches.map(m => [m.id, m]));
  const mp = {}, total = {};
  G.players.forEach(p => { total[p.id] = 0; });
  for (const [mid, list] of Object.entries(G.stats)) {
    mp[mid] = {};
    for (const s of list || []) {
      const p = P[s.p]; if (!p) continue;
      const v = statPoints(G, p, s, M[mid], G.results[mid]);
      mp[mid][s.p] = v; total[s.p] += v;
    }
  }
  // price = base price (set by admin) + step for every `every` points earned since the base was set
  const base = id => { const p = P[id]; return p && p.price != null && p.price !== '' ? Number(p.price) : G.arp.start; };
  // prices only move once a gameweek is complete (every match in it has a result)
  const roundOf = {}; G.rounds.forEach(r => (r.matches || []).forEach(m => { roundOf[m] = r; }));
  const done = mid => { const r = roundOf[mid]; return r ? (r.matches || []).every(m => G.results[m]) : !!G.results[mid]; };
  const pricePts = {}; G.players.forEach(p => { pricePts[p.id] = 0; });
  for (const [mid, list] of Object.entries(mp)) if (done(mid)) for (const [pid, v] of Object.entries(list)) pricePts[pid] = (pricePts[pid] || 0) + v;
  const price = id => {
    const p = P[id]; if (!p) return 0;
    const gained = (pricePts[id] || 0) - (p.basePts || 0);
    const steps = G.arp.every > 0 ? Math.trunc(gained / G.arp.every) : 0;
    return Math.round(10 * Math.max(G.arp.floor, base(id) + steps * G.arp.step)) / 10;
  };
  return { P, M, mp, total, price, base, pricePts };
}
function roundState(G, now = Date.now()) {
  const rs = G.rounds;
  const next = rs.find(r => Date.parse(r.deadline) > now) || null;
  let locked = null; for (const r of rs) if (Date.parse(r.deadline) <= now) locked = r;
  return { next, locked };
}

/* ---------------- Squads & users ---------------- */
const r1 = n => Math.round(n * 10) / 10; // money is kept to one decimal (e.g. 9.5)
const squadIds = e => [e.gk, ...e.out];
const history = u => (u.squads && u.squads.length ? u.squads : [{ at: u.at, gk: u.gk, out: u.out, cap: u.cap }]);
const latest = u => { const h = history(u); return h[h.length - 1]; };
function squadAt(u, t) { let e = null; for (const s of history(u)) if (Date.parse(s.at) <= t) e = s; return e; }

function validateSquad(G, E, b) {
  const { gk, out, cap } = b || {}, byId = E.P;
  const squad = [gk, ...(Array.isArray(out) ? out : [])];
  if (!byId[gk] || byId[gk].pos !== 'GK') return 'Pick one goalkeeper.';
  const nOut = Object.values(SQUAD).reduce((a, b) => a + b, 0) - SQUAD.GK;
  if (!Array.isArray(out) || out.length !== nOut || new Set(squad).size !== squad.length || out.some(i => !byId[i] || byId[i].pos === 'GK'))
    return `Pick ${nOut} different outfield players.`;
  for (const [pos, n] of Object.entries(SQUAD))
    if (squad.filter(i => byId[i].pos === pos).length !== n) return 'Squad must be ' + Object.entries(SQUAD).map(([k, v]) => `${v} ${k}`).join(', ') + '.';
  const perTeam = {}; squad.forEach(i => { perTeam[byId[i].team] = (perTeam[byId[i].team] || 0) + 1; });
  if (Object.values(perTeam).some(n => n > G.rules.maxPerTeam)) return `No more than ${G.rules.maxPerTeam} players from the same team.`;
  if (!squad.includes(cap)) return 'Pick a captain from your squad.';
  return null;
}

function userScore(G, E, u, now = Date.now()) {
  let total = 0; const per = {};
  G.rounds.forEach((r, i) => {
    const D = Date.parse(r.deadline); if (D > now) return;
    const e = squadAt(u, D); if (!e) return;
    let pts = 0;
    for (const mid of r.matches || []) for (const pid of squadIds(e)) pts += (E.mp[mid]?.[pid] || 0) * (pid === e.cap ? 2 : 1);
    const prevD = i ? Date.parse(G.rounds[i - 1].deadline) : -Infinity;
    if (e.hits && Date.parse(e.at) > prevD) pts -= e.hits;
    per[r.id] = pts; total += pts;
  });
  return { total, per };
}
function bankOf(G, E, u) {
  if (u.bank != null) return r1(u.bank);
  return Math.max(0, r1(G.arp.budget - squadIds(latest(u)).reduce((s, i) => s + E.price(i), 0)));
}
async function allUsers() {
  const ids = await redis(['SMEMBERS', 'users']);
  const rows = ids.length ? await redis(['MGET', ...ids.map(i => 'user:' + i)]) : [];
  return rows.map(parse).filter(Boolean);
}
const getUser = async id => parse(await redis(['GET', 'user:' + id]));
const putUser = u => redis(['SET', 'user:' + u.id, JSON.stringify(u)]);

/* ---------------- Match predictions ---------------- */
// u.preds = { [matchId]: { h, a, at } }. Exact score -> pred.exact, right winner/draw -> pred.result.
const sgn = n => (n > 0 ? 1 : n < 0 ? -1 : 0);
function predPoints(G, p, r) {
  if (!p || !r) return null;
  if (+p.h === +r.hs && +p.a === +r.as) return G.pred.exact;
  return sgn(p.h - p.a) === sgn(r.hs - r.as) ? G.pred.result : 0;
}
function predScore(G, u) {
  let pts = 0, exact = 0, result = 0, made = 0;
  for (const [mid, p] of Object.entries(u.preds || {})) {
    made++;
    const r = G.results[mid]; if (!r) continue;
    if (+p.h === +r.hs && +p.a === +r.as) { exact++; pts += G.pred.exact; }
    else if (sgn(p.h - p.a) === sgn(r.hs - r.as)) { result++; pts += G.pred.result; }
  }
  return { pts, exact, result, made };
}
const started = (m, now = Date.now()) => !!m && Number.isFinite(Date.parse(m.kickoff)) && Date.parse(m.kickoff) <= now;
const openForPred = (m, now = Date.now()) => !!m && m.home && m.away && Number.isFinite(Date.parse(m.kickoff)) && Date.parse(m.kickoff) > now;

/* ---------------- Usernames ---------------- */
const cleanName = v => String(v || '').replace(/[\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim();
const unameKey = v => 'uname:' + cleanName(v).toLowerCase();
function nameError(n) {
  if (n.length < 3 || n.length > 30) return 'Username must be 3–30 characters.';
  if (!/^[\p{L}\p{N} ._-]+$/u.test(n)) return 'Username can use letters, numbers, spaces, dots, dashes and underscores.';
  return null;
}
async function findUserByLogin(login) {
  let id = await redis(['GET', unameKey(login)]);
  if (!id && /@/.test(login)) id = await redis(['GET', 'email:' + String(login).trim().toLowerCase()]); // accounts made before usernames
  return id ? getUser(id) : null;
}

/* ---------------- Passwords & sessions ---------------- */
function hashPw(pw) { const salt = crypto.randomBytes(16).toString('hex'); return salt + ':' + crypto.scryptSync(String(pw), salt, 32).toString('hex'); }
function checkPw(pw, stored) {
  if (!stored) return false;
  const [salt, h] = stored.split(':');
  const x = crypto.scryptSync(String(pw), salt, 32), y = Buffer.from(h, 'hex');
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
const devSecret = globalThis.__devSecret || (globalThis.__devSecret = crypto.randomBytes(32).toString('hex'));
const SECRET = () => process.env.SESSION_SECRET || process.env.ADMIN_SECRET || devSecret;
const sign = p => crypto.createHmac('sha256', SECRET()).update(p).digest('base64url');
const safeEq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const cookie = (req, name) => { const m = new RegExp('(?:^|;\\s*)' + name + '=([^;]+)').exec(req.headers.cookie || ''); return m ? m[1] : null; };

// admin token: "<exp>.<sig(exp)>" ; user token: "<id>.<exp>.<sig('u|'+id+'|'+exp)>"
const makeToken = () => { const p = String(Date.now() + 8 * 3600e3); return p + '.' + sign(p); };
function isAdmin(req) {
  if (!process.env.ADMIN_SECRET) return false;
  const c = cookie(req, 'adm'); if (!c) return false;
  const [p, sig] = c.split('.');
  return !!sig && /^\d+$/.test(p) && safeEq(sig, sign(p)) && Number(p) > Date.now();
}
const USER_DAYS = 60;
function userCookie(id) {
  const exp = String(Date.now() + USER_DAYS * 864e5);
  return `uid=${id}.${exp}.${sign('u|' + id + '|' + exp)}; Max-Age=${USER_DAYS * 86400}; HttpOnly; Secure; SameSite=Lax; Path=/`;
}
const clearUserCookie = 'uid=; Max-Age=0; HttpOnly; Secure; SameSite=Lax; Path=/';
function sessionUserId(req) {
  const c = cookie(req, 'uid'); if (!c) return null;
  const [id, exp, sig] = c.split('.');
  return id && sig && safeEq(sig, sign('u|' + id + '|' + exp)) && Number(exp) > Date.now() ? id : null;
}
async function rateLimit(req, bucket, max = 10, secs = 900) {
  const ip = String(req.headers['x-forwarded-for'] || 'x').split(',')[0].trim();
  const key = `rl:${bucket}:${ip}`;
  const n = await redis(['INCR', key]);
  if (n === 1) await redis(['EXPIRE', key, secs]);
  return n <= max;
}

module.exports = {
  redis, parse, body, hasDb, SQUAD,
  getGame, saveGame, engine, roundState,
  r1, squadIds, history, latest, squadAt, validateSquad, userScore, bankOf, predPoints, predScore, started, openForPred, allUsers, getUser, putUser, cleanName, unameKey, nameError, findUserByLogin,
  hashPw, checkPw, safeEq, makeToken, isAdmin, userCookie, clearUserCookie, sessionUserId, rateLimit,
};
