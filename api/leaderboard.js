// GET /api/leaderboard -> ranking of all managers (no emails / phones)
const L = require('./_lib');

module.exports = async (req, res) => {
  try {
    const G = await L.getGame(), E = L.engine(G), now = Date.now();
    const { locked } = L.roundState(G, now);
    const lockT = locked ? Date.parse(locked.deadline) : null;
    const users = await L.allUsers();
    const rows = users.map(u => {
      const { total, per } = L.userScore(G, E, u, now);
      const cur = L.latest(u);
      const bank = L.bankOf(G, E, u), squadValue = L.r1(L.squadIds(cur).reduce((s, i) => s + E.price(i), 0)), value = L.r1(squadValue + bank);
      // only reveal squads that are already locked (like FPL)
      const shown = lockT ? L.squadAt(u, lockT) : null;
      return {
        id: u.id, name: u.name, total, per, value, bank, squadValue,
        last: locked ? (per[locked.id] ?? null) : null,
        squad: shown ? { gk: shown.gk, out: shown.out, cap: shown.cap } : null,
      };
    });
    rows.sort((a, b) => b.total - a.total || b.value - a.value || a.name.localeCompare(b.name));
    let rank = 0, prev = null;
    rows.forEach((r, i) => { if (r.total !== prev) { rank = i + 1; prev = r.total; } r.rank = rank; });
    // predictions table + everyone's picks for matches that already kicked off
    const preds = users.map(u => ({ id: u.id, name: u.name, ...L.predScore(G, u) })).filter(r => r.made > 0)
      .sort((a, b) => b.pts - a.pts || b.exact - a.exact || b.result - a.result || a.name.localeCompare(b.name));
    rank = 0; prev = null;
    preds.forEach((r, i) => { if (r.pts !== prev) { rank = i + 1; prev = r.pts; } r.rank = rank; delete r.made; });
    const picks = {};
    for (const m of G.matches) if (L.started(m, now)) {
      const list = users.filter(u => u.preds && u.preds[m.id]).map(u => ({ name: u.name, h: u.preds[m.id].h, a: u.preds[m.id].a, pts: L.predPoints(G, u.preds[m.id], G.results[m.id]) }));
      if (list.length) picks[m.id] = list.sort((a, b) => (b.pts ?? -1) - (a.pts ?? -1) || a.name.localeCompare(b.name));
    }
    res.setHeader('Cache-Control', 'public, s-maxage=10, stale-while-revalidate=60');
    return res.json({ rows, preds, picks, budget: G.arp.budget, rounds: G.rounds.map(r => ({ id: r.id, name: r.name, deadline: r.deadline })), locked: locked && locked.id });
  } catch (e) { console.error(e); return res.status(500).json({ error: 'Server error.' }); }
};
