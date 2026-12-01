// GET /api/leaderboard -> ranking of all managers (no emails / phones)
const L = require('./_lib');

module.exports = async (req, res) => {
  try {
    const G = await L.getGame(), E = L.engine(G), now = Date.now();
    const { locked } = L.roundState(G, now);
    const lockT = locked ? Date.parse(locked.deadline) : null;
    const rows = (await L.allUsers()).map(u => {
      const { total, per } = L.userScore(G, E, u, now);
      const cur = L.latest(u);
      const value = L.squadIds(cur).reduce((s, i) => s + E.price(i), 0) + L.bankOf(G, E, u);
      // only reveal squads that are already locked (like FPL)
      const shown = lockT ? L.squadAt(u, lockT) : null;
      return {
        id: u.id, name: u.name, total, per, value,
        last: locked ? (per[locked.id] ?? null) : null,
        squad: shown ? { gk: shown.gk, out: shown.out, cap: shown.cap } : null,
      };
    });
    rows.sort((a, b) => b.total - a.total || b.value - a.value || a.name.localeCompare(b.name));
    let rank = 0, prev = null;
    rows.forEach((r, i) => { if (r.total !== prev) { rank = i + 1; prev = r.total; } r.rank = rank; });
    res.setHeader('Cache-Control', 'public, s-maxage=10, stale-while-revalidate=60');
    return res.json({ rows, rounds: G.rounds.map(r => ({ id: r.id, name: r.name, deadline: r.deadline })), locked: locked && locked.id });
  } catch (e) { console.error(e); return res.status(500).json({ error: 'Server error.' }); }
};
