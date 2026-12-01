// POST /api/register  {name,email,phone,password,gk,out,cap}
const crypto = require('crypto');
const L = require('./_lib');

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  try {
    if (!(await L.rateLimit(req, 'reg', 20, 3600))) return res.status(429).json({ error: 'Too many attempts. Try again later.' });
    const b = L.body(req);
    const name = String(b.name || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 60);
    const email = String(b.email || '').trim().toLowerCase();
    const phone = String(b.phone || '').replace(/[^\d+]/g, '');
    const password = String(b.password || '');
    if (name.length < 2) return res.status(400).json({ error: 'Enter your name.' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 120) return res.status(400).json({ error: 'Enter a valid email.' });
    if (!/^\+?\d{8,15}$/.test(phone)) return res.status(400).json({ error: 'Enter a valid phone number (8-15 digits).' });
    if (password.length < 6 || password.length > 100) return res.status(400).json({ error: 'Password must be at least 6 characters.' });

    const G = await L.getGame(), E = L.engine(G);
    if (!L.roundState(G).next) return res.status(400).json({ error: 'The season is over — registration is closed.' });
    const err = L.validateSquad(G, E, b);
    if (err) return res.status(400).json({ error: err });
    const { gk, out, cap } = b;
    const cost = [gk, ...out].reduce((s, i) => s + E.price(i), 0);
    if (cost > G.arp.budget) return res.status(400).json({ error: 'Over budget.' });

    const id = crypto.randomBytes(5).toString('hex');
    const okEmail = await L.redis(['SET', 'email:' + email, id, 'NX']);
    if (!okEmail) return res.status(409).json({ error: 'This email is already registered. Log in from the "My team" tab.' });
    const okPhone = await L.redis(['SET', 'phone:' + phone, id, 'NX']);
    if (!okPhone) { await L.redis(['DEL', 'email:' + email]); return res.status(409).json({ error: 'This phone is already registered.' }); }
    const at = new Date().toISOString();
    await L.putUser({ id, name, email, phone, pw: L.hashPw(password), at, bank: G.arp.budget - cost, squads: [{ at, gk, out, cap, hits: 0 }] });
    await L.redis(['SADD', 'users', id]);
    res.setHeader('Set-Cookie', L.userCookie(id));
    return res.status(200).json({ ok: true, id });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'Server error. Try again.' });
  }
};
