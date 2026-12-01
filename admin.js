// POST /api/admin?action=login|logout|delete   GET /api/admin?action=users|me
const { redis, safeEq, makeToken, isAdmin } = require('./_lib');
const COOKIE = 'HttpOnly; Secure; SameSite=Strict; Path=/';

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!process.env.ADMIN_PASSWORD || !process.env.ADMIN_SECRET)
    return res.status(503).json({ error: 'Admin not configured. Set ADMIN_PASSWORD and ADMIN_SECRET.' });
  const action = req.query.action;
  try {
    if (action === 'login' && req.method === 'POST') {
      const ip = String(req.headers['x-forwarded-for'] || 'x').split(',')[0].trim();
      const key = 'rl:' + ip;
      const n = await redis(['INCR', key]);
      if (n === 1) await redis(['EXPIRE', key, 900]);
      if (n > 10) return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
      const b = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
      if (!safeEq(b.password || '', process.env.ADMIN_PASSWORD)) {
        await new Promise(r => setTimeout(r, 600));
        return res.status(401).json({ error: 'Wrong password.' });
      }
      res.setHeader('Set-Cookie', `adm=${makeToken()}; Max-Age=28800; ${COOKIE}`);
      return res.json({ ok: true });
    }
    if (action === 'logout') { res.setHeader('Set-Cookie', `adm=; Max-Age=0; ${COOKIE}`); return res.json({ ok: true }); }
    if (!isAdmin(req)) return res.status(401).json({ error: 'Not logged in.' });
    if (action === 'me') return res.json({ ok: true });
    if (action === 'users') {
      const ids = await redis(['SMEMBERS', 'users']);
      const rows = ids.length ? await redis(['MGET', ...ids.map(i => 'user:' + i)]) : [];
      const users = rows.filter(Boolean).map(r => (typeof r === 'string' ? JSON.parse(r) : r)).sort((a, b) => b.at.localeCompare(a.at));
      return res.json({ users });
    }
    if (action === 'delete' && req.method === 'POST') {
      const { id } = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
      const raw = await redis(['GET', 'user:' + id]);
      if (!raw) return res.status(404).json({ error: 'Not found.' });
      const u = typeof raw === 'string' ? JSON.parse(raw) : raw;
      await redis(['DEL', 'user:' + id]); await redis(['DEL', 'email:' + u.email]);
      await redis(['DEL', 'phone:' + String(u.phone).replace(/[^\d+]/g, '')]); await redis(['SREM', 'users', id]);
      return res.json({ ok: true });
    }
    return res.status(400).json({ error: 'Bad request.' });
  } catch (e) { return res.status(500).json({ error: 'Server error.' }); }
};
