// Admin API. POST login|logout ; everything else needs the admin cookie.
// GET  game | users | me
// POST save {section, value}   section = teams | players | matches | rounds | settings
// POST result {mid, result: {hs,as,hp?,ap?} | null, stats: [{p,g,a,og,yc,rc,mvp}]}
// POST delete {id} | resetpw {id} | reset-game
const crypto = require('crypto');
const L = require('./_lib');
const { publicGame } = require('./data');
const COOKIE = 'HttpOnly; Secure; SameSite=Strict; Path=/';

const str = (v, n = 60) => String(v ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, n);
const dec1 = (v, d = 0) => (Number.isFinite(+v) && v !== '' && v != null ? Math.round(+v * 10) / 10 : d);
const int = (v, d = 0) => (Number.isFinite(+v) && v !== '' && v != null ? Math.round(+v) : d);
const iso = v => { const t = Date.parse(v); return Number.isFinite(t) ? new Date(t).toISOString() : ''; };
class Bad extends Error {}
const need = (c, m) => { if (!c) throw new Bad(m); };
const uniq = (arr, what) => need(new Set(arr.map(x => x.id)).size === arr.length, `Duplicate ${what} id.`);

async function usedPlayerIds() {
  const s = new Set();
  for (const u of await L.allUsers()) for (const e of L.history(u)) L.squadIds(e).forEach(i => s.add(i));
  return s;
}

const sections = {
  async teams(G, v) {
    need(Array.isArray(v), 'Bad teams.');
    const teams = v.map(t => ({ id: str(t.id, 20).toLowerCase().replace(/[^a-z0-9_-]/g, '') || 't' + crypto.randomBytes(2).toString('hex'), name: str(t.name, 40), c: /^#[0-9a-f]{6}$/i.test(t.c) ? t.c : '#888888' }));
    teams.forEach(t => need(t.name, 'Every team needs a name.')); uniq(teams, 'team');
    const ids = new Set(teams.map(t => t.id));
    const orphan = G.players.find(p => !ids.has(p.team));
    need(!orphan, `Can't remove a team that still has players (${orphan && orphan.name}).`);
    G.teams = teams;
  },
  async players(G, v) {
    need(Array.isArray(v), 'Bad players.');
    const teamIds = new Set(G.teams.map(t => t.id));
    let max = Math.max(0, ...G.players.map(p => +String(p.id).replace(/\D/g, '') || 0));
    const players = v.map(p => {
      const o = { id: str(p.id, 20) || 'p' + String(++max).padStart(2, '0'), name: str(p.name), team: str(p.team, 20), pos: str(p.pos, 2) };
      o.price = p.price === '' || p.price == null ? null : dec1(p.price, null);
      need(o.name, 'Every player needs a name.');
      need(teamIds.has(o.team), `Unknown team for ${o.name}.`);
      need(['GK', 'CB', 'CM', 'ST'].includes(o.pos), `Bad position for ${o.name}.`);
      need(o.price == null || o.price > 0, `Bad price for ${o.name}.`);
      return o;
    });
    const E = L.engine(G), old = Object.fromEntries(G.players.map(p => [p.id, p]));
    players.forEach(p => {   // a new or changed base price starts counting points from now
      const o = old[p.id];
      p.basePts = o && String(o.price ?? '') === String(p.price ?? '') ? (o.basePts || 0) : (E.pricePts[p.id] || 0);
    });
    uniq(players, 'player');
    const keep = new Set(players.map(p => p.id));
    const removed = G.players.filter(p => !keep.has(p.id));
    if (removed.length) {
      const used = await usedPlayerIds();
      const r = removed.find(p => used.has(p.id));
      need(!r, `Can't delete ${r && r.name} — he is in a manager's squad. Change his details instead.`);
      const inStats = removed.find(p => Object.values(G.stats).some(l => l.some(s => s.p === p.id)));
      need(!inStats, `Can't delete ${inStats && inStats.name} — he has match stats.`);
    }
    G.players = players;
  },
  async matches(G, v) {
    need(Array.isArray(v), 'Bad matches.');
    const teamIds = new Set(G.teams.map(t => t.id));
    let max = Math.max(0, ...G.matches.map(m => +String(m.id).replace(/\D/g, '') || 0));
    const matches = v.map(m => {
      const o = { id: str(m.id, 20) || 'm' + (++max), kickoff: iso(m.kickoff), home: str(m.home, 20), away: str(m.away, 20), label: str(m.label, 80), stage: m.stage === 'ko' ? 'ko' : 'group' };
      need(!o.home || teamIds.has(o.home), 'Unknown home team.');
      need(!o.away || teamIds.has(o.away), 'Unknown away team.');
      need(!o.home || o.home !== o.away, 'A team cannot play itself.');
      return o;
    });
    uniq(matches, 'match');
    const ids = new Set(matches.map(m => m.id));
    for (const k of Object.keys(G.results)) if (!ids.has(k)) delete G.results[k];
    for (const k of Object.keys(G.stats)) if (!ids.has(k)) delete G.stats[k];
    G.rounds.forEach(r => { r.matches = r.matches.filter(id => ids.has(id)); });
    G.matches = matches;
  },
  async rounds(G, v) {
    need(Array.isArray(v), 'Bad rounds.');
    const mids = new Set(G.matches.map(m => m.id)), seen = new Set();
    let max = Math.max(0, ...G.rounds.map(r => +String(r.id).replace(/\D/g, '') || 0));
    const rounds = v.map(r => {
      const o = { id: str(r.id, 20) || 'r' + (++max), name: str(r.name, 40), deadline: iso(r.deadline), matches: (r.matches || []).filter(m => mids.has(m)) };
      need(o.name, 'Every round needs a name.');
      need(o.deadline, `Set a deadline for ${o.name}.`);
      o.matches.forEach(m => { need(!seen.has(m), 'A match can only be in one round.'); seen.add(m); });
      return o;
    });
    uniq(rounds, 'round');
    G.rounds = rounds;
  },
  async settings(G, v) {
    need(v && typeof v === 'object', 'Bad settings.');
    if (v.name != null) { G.name = str(v.name, 80); need(G.name, 'League name required.'); }
    for (const k of Object.keys(G.pts)) if (v.pts && k in v.pts) G.pts[k] = int(v.pts[k], G.pts[k]);
    for (const k of Object.keys(G.arp)) if (v.arp && k in v.arp) G.arp[k] = dec1(v.arp[k], G.arp[k]);
    for (const k of Object.keys(G.pred)) if (v.pred && k in v.pred) G.pred[k] = Math.max(0, int(v.pred[k], G.pred[k]));
    for (const k of Object.keys(G.rules)) if (v.rules && k in v.rules) G.rules[k] = Math.max(0, int(v.rules[k], G.rules[k]));
    need(G.arp.budget > 0 && G.arp.floor >= 0, 'Bad money settings.');
    need(G.rules.maxPerTeam >= 1, 'Max players per team must be at least 1.');
  },
};

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!process.env.ADMIN_PASSWORD || !process.env.ADMIN_SECRET)
    return res.status(503).json({ error: 'Admin not configured. Set ADMIN_PASSWORD and ADMIN_SECRET in Vercel, then redeploy.' });
  const action = req.query.action;
  try {
    if (action === 'login' && req.method === 'POST') {
      if (!(await L.rateLimit(req, 'admin', 10))) return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
      const b = L.body(req);
      if (!L.safeEq(b.password || '', process.env.ADMIN_PASSWORD)) {
        await new Promise(r => setTimeout(r, 600));
        return res.status(401).json({ error: 'Wrong password.' });
      }
      res.setHeader('Set-Cookie', `adm=${L.makeToken()}; Max-Age=28800; ${COOKIE}`);
      return res.json({ ok: true });
    }
    if (action === 'logout') { res.setHeader('Set-Cookie', `adm=; Max-Age=0; ${COOKIE}`); return res.json({ ok: true }); }
    if (!L.isAdmin(req)) return res.status(401).json({ error: 'Not logged in.' });
    if (action === 'me') return res.json({ ok: true, db: L.hasDb });

    if (action === 'game') {
      const G = await L.getGame(), E = L.engine(G);
      const out = publicGame(G, E);
      out.players = G.players.map(p => ({ ...p, pts: E.total[p.id] || 0, since: (E.pricePts[p.id] || 0) - (p.basePts || 0), live: E.price(p.id) }));
      out.db = L.hasDb;
      return res.json(out);
    }
    if (action === 'users') {
      const G = await L.getGame(), E = L.engine(G);
      const users = (await L.allUsers()).map(u => {
        const { total } = L.userScore(G, E, u), cur = L.latest(u);
        return { id: u.id, name: u.name, email: u.email || '', at: u.at, hasPw: !!u.pw, total, predPts: L.predScore(G, u).pts, bank: L.bankOf(G, E, u), gk: cur.gk, out: cur.out, cap: cur.cap };
      }).sort((a, b) => b.total - a.total || String(b.at).localeCompare(String(a.at)));
      return res.json({ users });
    }
    if (req.method !== 'POST') return res.status(400).json({ error: 'Bad request.' });
    const b = L.body(req);

    if (action === 'save') {
      const fn = sections[b.section]; need(fn, 'Unknown section.');
      const G = await L.getGame();
      await fn(G, b.value);
      await L.saveGame(G);
      return res.json({ ok: true });
    }
    if (action === 'result') {
      const G = await L.getGame();
      const m = G.matches.find(x => x.id === b.mid); need(m, 'Unknown match.');
      if (!b.result) { delete G.results[m.id]; delete G.stats[m.id]; await L.saveGame(G); return res.json({ ok: true }); }
      need(m.home && m.away, 'Set both teams for this match first.');
      const r = { hs: Math.max(0, int(b.result.hs)), as: Math.max(0, int(b.result.as)) };
      if (b.result.hp !== '' && b.result.hp != null) r.hp = Math.max(0, int(b.result.hp));
      if (b.result.ap !== '' && b.result.ap != null) r.ap = Math.max(0, int(b.result.ap));
      const P = Object.fromEntries(G.players.map(p => [p.id, p])), seen = new Set();
      const stats = (b.stats || []).map(s => {
        const p = P[s.p]; need(p && !seen.has(s.p), 'Bad player in stats.'); seen.add(s.p);
        need(p.team === m.home || p.team === m.away, `${p.name} is not in this match's teams.`);
        const o = { p: s.p, t: p.team };
        for (const k of ['g', 'a', 'og', 'yc', 'rc']) { const n = Math.max(0, int(s[k])); if (n) o[k] = n; }
        if (s.mvp) o.mvp = true;
        return o;
      });
      need(stats.filter(s => s.mvp).length <= 1, 'Only one MVP per match.');
      G.results[m.id] = r; G.stats[m.id] = stats;
      await L.saveGame(G);
      return res.json({ ok: true });
    }
    if (action === 'delete') {
      const u = await L.getUser(b.id); if (!u) return res.status(404).json({ error: 'Not found.' });
      await L.redis(['DEL', 'user:' + u.id]); await L.redis(['DEL', L.unameKey(u.name)]);
      if (u.email) await L.redis(['DEL', 'email:' + u.email]);
      if (u.phone) await L.redis(['DEL', 'phone:' + String(u.phone).replace(/[^\d+]/g, '')]);
      await L.redis(['SREM', 'users', u.id]);
      return res.json({ ok: true });
    }
    if (action === 'resetpw') {
      const u = await L.getUser(b.id); if (!u) return res.status(404).json({ error: 'Not found.' });
      const code = crypto.randomBytes(6).toString('base64url').replace(/[-_]/g, 'x').slice(0, 8);
      u.pw = L.hashPw(code); await L.putUser(u);
      return res.json({ ok: true, code });
    }
    if (action === 'reset-game') { // restore the original seed data (users are kept)
      need(b.confirm === 'RESET', 'Type RESET to confirm.');
      await L.redis(['DEL', 'game']);
      return res.json({ ok: true });
    }
    return res.status(400).json({ error: 'Bad request.' });
  } catch (e) {
    if (e instanceof Bad) return res.status(400).json({ error: e.message });
    console.error(e); return res.status(500).json({ error: 'Server error.' });
  }
};
