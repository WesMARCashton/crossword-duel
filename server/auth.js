// Google sign-in + sessions. Needs DATABASE_URL and GOOGLE_CLIENT_ID.
const crypto = require('crypto');
const express = require('express');

const CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
const SESSION_DAYS = 180;

let pool = null;
let verifier = null;

function init(dbPool, opts = {}) {
  pool = dbPool;
  verifier = opts.verify || (async (token) => {
    const { OAuth2Client } = require('google-auth-library');
    const client = new OAuth2Client(CLIENT_ID);
    const ticket = await client.verifyIdToken({ idToken: token, audience: CLIENT_ID });
    return ticket.getPayload();
  });
}

function parseCookies(header) {
  const out = {};
  String(header || '').split(';').forEach(p => { const i = p.indexOf('='); if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); });
  return out;
}
const cleanName = (n) => String(n || '').replace(/\s+/g, ' ').trim().slice(0, 20);

async function userFromCookie(cookieHeader) {
  if (!pool) return null;
  const sid = parseCookies(cookieHeader).sid;
  if (!sid) return null;
  try {
    const { rows } = await pool.query(
      `SELECT u.id, u.email, u.name FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token = $1 AND s.created_at > now() - interval '${SESSION_DAYS} days'`, [sid]);
    if (!rows[0]) return null;
    pool.query('UPDATE users SET last_seen = now() WHERE id = $1', [rows[0].id]).catch(() => {});
    return rows[0];
  } catch (e) { console.error('[auth] lookup failed', e.message); return null; }
}

// Express middleware: req.user or 401
async function requireUser(req, res, next) {
  const u = await userFromCookie(req.headers.cookie);
  if (!u) return res.status(401).json({ error: 'Sign in first' });
  req.user = u; next();
}

function router() {
  const r = express.Router();
  r.use(express.urlencoded({ extended: false }));
  r.use(express.json());

  r.get('/api/config', (req, res) => res.json({ googleClientId: CLIENT_ID || null }));

  // Google posts the sign-in result here (redirect mode works inside home-screen apps).
  r.post('/auth/google', async (req, res) => {
    if (!CLIENT_ID || !pool) return res.redirect('/?signin=off');
    try {
      const cookies = parseCookies(req.headers.cookie);
      if (cookies.g_csrf_token && req.body.g_csrf_token && cookies.g_csrf_token !== req.body.g_csrf_token) return res.redirect('/?signin=failed');
      const p = await verifier(req.body.credential);
      if (!p || !p.email || p.email_verified === false) return res.redirect('/?signin=failed');
      const email = p.email.toLowerCase();
      const { rows } = await pool.query(
        `INSERT INTO users (email, google_sub, name) VALUES ($1, $2, $3)
         ON CONFLICT (email) DO UPDATE SET google_sub = EXCLUDED.google_sub, last_seen = now() RETURNING id`,
        [email, p.sub, cleanName(p.given_name || p.name || email.split('@')[0]) || 'Player']);
      const token = crypto.randomBytes(32).toString('hex');
      await pool.query('INSERT INTO sessions (token, user_id) VALUES ($1, $2)', [token, rows[0].id]);
      res.cookie('sid', token, { httpOnly: true, secure: req.secure || req.headers['x-forwarded-proto'] === 'https', sameSite: 'lax', maxAge: SESSION_DAYS * 864e5, path: '/' });
      res.redirect('/?signin=ok');
    } catch (e) {
      console.error('[auth] sign-in failed', e.message);
      res.redirect('/?signin=failed');
    }
  });

  r.post('/auth/logout', async (req, res) => {
    const sid = parseCookies(req.headers.cookie).sid;
    if (pool && sid) await pool.query('DELETE FROM sessions WHERE token = $1', [sid]).catch(() => {});
    res.clearCookie('sid', { path: '/' });
    res.json({ ok: true });
  });

  r.get('/api/me', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ user: await userFromCookie(req.headers.cookie) });
  });

  r.post('/api/me', requireUser, async (req, res) => {
    const name = cleanName((req.body || {}).name);
    if (!name) return res.status(400).json({ error: 'Enter a name' });
    await pool.query('UPDATE users SET name = $1 WHERE id = $2', [name, req.user.id]);
    res.json({ user: { ...req.user, name } });
  });

  return r;
}

module.exports = { init, router, userFromCookie, requireUser, parseCookies };
