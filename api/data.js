// GET /api/data  -> public game data with live points, prices and deadline info
const L = require('./_lib');

function publicGame(G, E) {
  const { next, locked } = L.roundState(G);
  return {
    name: G.name, teams: G.teams,
    players: G.players.map(p => ({ id: p.id, name: p.name, team: p.team, pos: p.pos, pts: E.total[p.id] || 0, price: E.price(p.id), base: E.base(p.id) })),
    matches: G.matches, rounds: G.rounds, results: G.results, stats: G.stats, mp: E.mp,
    pts: G.pts, arp: G.arp, rules: G.rules, pred: G.pred, squad: G.squad,
    next: next && { id: next.id, name: next.name, deadline: next.deadline },
    locked: locked && { id: locked.id, name: locked.name },
    now: new Date().toISOString(),
  };
}

module.exports = async (req, res) => {
  try {
    const G = await L.getGame(), E = L.engine(G);
    const out = publicGame(G, E);
    const users = await L.allUsers(), cnt = {};
    users.forEach(u => L.squadIds(L.latest(u)).forEach(i => { cnt[i] = (cnt[i] || 0) + 1; }));
    out.players.forEach(p => { p.sel = users.length ? Math.round(100 * (cnt[p.id] || 0) / users.length) : 0; });
    out.managers = users.length;
    res.setHeader('Cache-Control', 'public, s-maxage=5, stale-while-revalidate=30');
    return res.json(out);
  } catch (e) { console.error(e); return res.status(500).json({ error: 'Server error.' }); }
};
module.exports.publicGame = publicGame;
