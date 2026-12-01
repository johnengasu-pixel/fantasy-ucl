// /api/user?action=login|logout|me|save|password
const L = require('./_lib');

function transferInfo(G, E, u, now, next) {
  const { locked } = L.roundState(G, now);
  const base = locked ? L.squadAt(u, Date.parse(locked.deadline)) : null; // squad that is locked in
  return { base, free: base ? G.rules.freeTransfers : null, cost: G.rules.hitCost, next };
}

function meView(G, E, u, now = Date.now()) {
  const { next } = L.roundState(G, now);
  const cur = L.latest(u), bank = L.bankOf(G, E, u);
  const t = transferInfo(G, E, u, now, next);
  const { total, per } = L.userScore(G, E, u, now);
  const pending = t.base ? L.squadIds(cur).filter(i => !L.squadIds(t.base).includes(i)).length : 0;
  return {
    id: u.id, name: u.name, email: u.email, total, per, bank,
    value: L.squadIds(cur).reduce((s, i) => s + E.price(i), 0) + bank,
    squad: { gk: cur.gk, out: cur.out, cap: cur.cap, hits: cur.hits || 0 },
    base: t.base && { gk: t.base.gk, out: t.base.out, cap: t.base.cap },
    freeTransfers: t.free, hitCost: t.cost, pendingTransfers: pending,
    next: next && { id: next.id, name: next.name, deadline: next.deadline },
    preds: u.preds || {}, pred: L.predScore(G, u),
  };
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const action = req.query.action;
  try {
    if (action === 'login' && req.method === 'POST') {
      if (!(await L.rateLimit(req, 'ulogin', 15))) return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
      const b = L.body(req);
      const email = String(b.email || '').trim().toLowerCase();
      const id = await L.redis(['GET', 'email:' + email]);
      const u = id && await L.getUser(id);
      if (u && !u.pw) return res.status(403).json({ error: 'No password set for this account yet. Ask the admin for a login code.' });
      if (!u || !L.checkPw(b.password || '', u.pw)) { await new Promise(r => setTimeout(r, 500)); return res.status(401).json({ error: 'Wrong email or password.' }); }
      res.setHeader('Set-Cookie', L.userCookie(u.id));
      return res.json({ ok: true });
    }
    if (action === 'logout') { res.setHeader('Set-Cookie', L.clearUserCookie); return res.json({ ok: true }); }

    const uid = L.sessionUserId(req);
    const u = uid && await L.getUser(uid);
    if (!u) { if (uid) res.setHeader('Set-Cookie', L.clearUserCookie); return res.status(401).json({ error: 'Not logged in.' }); }
    const G = await L.getGame(), E = L.engine(G), now = Date.now();

    if (action === 'me') return res.json({ user: meView(G, E, u, now) });

    if (action === 'save' && req.method === 'POST') {
      const { next, locked } = L.roundState(G, now);
      if (!next) return res.status(400).json({ error: 'The season is over — no more changes.' });
      const b = L.body(req);
      const err = L.validateSquad(G, E, b);
      if (err) return res.status(400).json({ error: err });
      const neu = { gk: b.gk, out: [...b.out], cap: b.cap };
      const cur = L.latest(u), curIds = L.squadIds(cur), newIds = L.squadIds(neu);
      // money: sell at current price, buy at current price
      const sold = curIds.filter(i => !newIds.includes(i)), bought = newIds.filter(i => !curIds.includes(i));
      const bank = L.bankOf(G, E, u) + sold.reduce((s, i) => s + E.price(i), 0) - bought.reduce((s, i) => s + E.price(i), 0);
      if (bank < 0) return res.status(400).json({ error: `Over budget by ${(-bank).toLocaleString('en-US')} ARP.` });
      // transfers vs the squad locked at the last deadline
      const t = transferInfo(G, E, u, now, next);
      let hits = 0;
      if (t.base) {
        const n = newIds.filter(i => !L.squadIds(t.base).includes(i)).length;
        hits = Math.max(0, n - G.rules.freeTransfers) * G.rules.hitCost;
      }
      const entry = { at: new Date(now).toISOString(), ...neu, hits };
      const h = L.history(u).slice();
      const lockT = locked ? Date.parse(locked.deadline) : -Infinity;
      if (Date.parse(h[h.length - 1].at) > lockT) h[h.length - 1] = entry; else h.push(entry);
      u.squads = h; u.bank = bank; delete u.gk; delete u.out; delete u.cap;
      await L.putUser(u);
      return res.json({ ok: true, user: meView(G, E, u, now) });
    }

    if (action === 'predict' && req.method === 'POST') {
      // body: { preds: { [matchId]: {h, a} | null } } — only matches that haven't kicked off can change
      const b = L.body(req), inp = b.preds && typeof b.preds === 'object' ? b.preds : {};
      const M = Object.fromEntries(G.matches.map(m => [m.id, m])), preds = { ...(u.preds || {}) };
      let changed = 0;
      for (const [mid, p] of Object.entries(inp)) {
        const m = M[mid];
        if (!m) return res.status(400).json({ error: 'Unknown match.' });
        const old = preds[mid];
        const same = p && old ? +p.h === +old.h && +p.a === +old.a : !p && !old;
        if (same) continue;
        if (!L.openForPred(m, now)) return res.status(400).json({ error: 'Predictions are closed for a match that already kicked off.' });
        if (p == null) { delete preds[mid]; changed++; continue; }
        const blank = v => v === '' || v == null;
        const h = blank(p.h) ? NaN : Number(p.h), a = blank(p.a) ? NaN : Number(p.a);
        if (!Number.isInteger(h) || !Number.isInteger(a) || h < 0 || a < 0 || h > 50 || a > 50) return res.status(400).json({ error: 'Enter a score for both teams (whole numbers).' });
        preds[mid] = { h, a, at: new Date(now).toISOString() }; changed++;
      }
      u.preds = preds; await L.putUser(u);
      return res.json({ ok: true, changed, user: meView(G, E, u, now) });
    }

    if (action === 'password' && req.method === 'POST') {
      const b = L.body(req);
      if (u.pw && !L.checkPw(b.old || '', u.pw)) return res.status(401).json({ error: 'Current password is wrong.' });
      if (String(b.password || '').length < 6) return res.status(400).json({ error: 'New password must be at least 6 characters.' });
      u.pw = L.hashPw(b.password); await L.putUser(u);
      return res.json({ ok: true });
    }
    return res.status(400).json({ error: 'Bad request.' });
  } catch (e) { console.error(e); return res.status(500).json({ error: 'Server error.' }); }
};
