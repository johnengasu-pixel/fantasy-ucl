// Vercel serverless function: POST /api/register
// Storage: Upstash Redis (Vercel Marketplace -> Storage -> Upstash Redis). Falls back to memory if not configured.
const crypto = require('crypto');
const D = require('../public/data.json');
const { redis } = require('./_lib');

function points(id) {
  const P = D.pts; let t = 0;
  const gk = D.players.find(p => p.id === id).pos === 'GK';
  for (const g of Object.values(D.stats)) for (const s of g) if (s.p === id) {
    t += P.play + (s.g || 0) * (gk ? P.gkGoal : P.goal) + (s.a || 0) * P.assist + (s.mvp ? P.mvp : 0) + (s.yc || 0) * P.yc + (s.rc || 0) * P.rc;
  }
  return t;
}
const price = id => Math.max(D.arp.floor, D.arp.start + D.arp.perPoint * points(id));

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  try {
    const b = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    const name = String(b.name || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 60);
    const email = String(b.email || '').trim().toLowerCase();
    const phone = String(b.phone || '').replace(/[^\d+]/g, '');
    if (name.length < 2) return res.status(400).json({ error: 'Enter your name.' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 120) return res.status(400).json({ error: 'Enter a valid email.' });
    if (!/^\+?\d{8,15}$/.test(phone)) return res.status(400).json({ error: 'Enter a valid phone number (8-15 digits).' });

    const byId = Object.fromEntries(D.players.map(p => [p.id, p]));
    const { gk, out, cap } = b;
    const squad = [gk, ...(out || [])];
    if (!byId[gk] || byId[gk].pos !== 'GK') return res.status(400).json({ error: 'Pick one goalkeeper.' });
    if (!Array.isArray(out) || out.length !== 5 || new Set(squad).size !== 6 || out.some(i => !byId[i] || byId[i].pos === 'GK'))
      return res.status(400).json({ error: 'Pick 5 different outfield players.' });
    const cnt = (f) => squad.filter(i => f(byId[i])).length;
    if (cnt(x => x.pos === 'CB') !== 2 || cnt(x => x.pos === 'CM') !== 2 || cnt(x => x.pos === 'ST') !== 1)
      return res.status(400).json({ error: 'Squad must be 1 GK, 2 CB, 2 CM and 1 ST.' });
    const perTeam = {}; squad.forEach(i => { perTeam[byId[i].team] = (perTeam[byId[i].team] || 0) + 1; });
    if (Object.values(perTeam).some(n => n > 2)) return res.status(400).json({ error: 'No more than 2 players from the same team.' });
    if (!squad.includes(cap)) return res.status(400).json({ error: 'Pick a captain from your squad.' });
    if (squad.reduce((s, i) => s + price(i), 0) > D.arp.budget) return res.status(400).json({ error: 'Over budget.' });

    const id = crypto.randomBytes(5).toString('hex');
    const okEmail = await redis(['SET', 'email:' + email, id, 'NX']);
    if (!okEmail) return res.status(409).json({ error: 'This email is already registered.' });
    const okPhone = await redis(['SET', 'phone:' + phone, id, 'NX']);
    if (!okPhone) { await redis(['DEL', 'email:' + email]); return res.status(409).json({ error: 'This phone is already registered.' }); }
    await redis(['SET', 'user:' + id, JSON.stringify({ id, name, email, phone, gk, out, cap, at: new Date().toISOString() })]);
    await redis(['SADD', 'users', id]);
    return res.status(200).json({ ok: true, id });
  } catch (e) {
    return res.status(500).json({ error: 'Server error. Try again.' });
  }
};
