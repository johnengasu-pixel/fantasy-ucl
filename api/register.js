// POST /api/register  {username,password,gk,out,cap}
const crypto = require('crypto');
const L = require('./_lib');

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  try {
    if (!(await L.rateLimit(req, 'reg', 20, 3600))) return res.status(429).json({ error: 'Too many attempts. Try again later.' });
    const b = L.body(req);
    const name = L.cleanName(b.username);
    const password = String(b.password || '');
    const nErr = L.nameError(name);
    if (nErr) return res.status(400).json({ error: nErr });
    if (password.length < 6 || password.length > 100) return res.status(400).json({ error: 'Password must be at least 6 characters.' });

    const G = await L.getGame(), E = L.engine(G);
    if (!L.roundState(G).next) return res.status(400).json({ error: 'The season is over — registration is closed.' });
    const err = L.validateSquad(G, E, b);
    if (err) return res.status(400).json({ error: err });
    const { gk, out, cap } = b;
    const cost = L.r1([gk, ...out].reduce((s, i) => s + E.price(i), 0));
    if (cost > G.arp.budget + 1e-9) return res.status(400).json({ error: 'Over budget.' });

    const id = crypto.randomBytes(5).toString('hex');
    const ok = await L.redis(['SET', L.unameKey(name), id, 'NX']);
    if (!ok) return res.status(409).json({ error: 'That username is taken. Choose another, or log in from "My team".' });
    const at = new Date().toISOString();
    await L.putUser({ id, name, pw: L.hashPw(password), at, bank: L.r1(G.arp.budget - cost), squads: [{ at, gk, out, cap, hits: 0 }] });
    await L.redis(['SADD', 'users', id]);
    res.setHeader('Set-Cookie', L.userCookie(id));
    return res.status(200).json({ ok: true, id });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'Server error. Try again.' });
  }
};
