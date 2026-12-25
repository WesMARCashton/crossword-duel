// Web push: "your move", challenges, results. Needs VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY.
const webpush = require('web-push');

const PUB = process.env.VAPID_PUBLIC_KEY || '';
const PRIV = process.env.VAPID_PRIVATE_KEY || '';
const SUBJECT = process.env.VAPID_SUBJECT || 'mailto:admin@crossword-duel.app';
let pool = null;
let enabled = false;

async function init(dbPool) {
  pool = dbPool;
  await pool.query(`CREATE TABLE IF NOT EXISTS push_subs (
    endpoint TEXT PRIMARY KEY,
    user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    sub JSONB NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now()
  )`);
  if (PUB && PRIV) { webpush.setVapidDetails(SUBJECT, PUB, PRIV); enabled = true; }
  else console.log('[push] VAPID keys not set: notifications off');
}

async function subscribe(uid, sub) {
  if (!sub || !sub.endpoint) return false;
  await pool.query(`INSERT INTO push_subs (endpoint, user_id, sub) VALUES ($1, $2, $3)
    ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, sub = EXCLUDED.sub`, [sub.endpoint, uid, sub]);
  return true;
}
async function unsubscribe(endpoint) { await pool.query('DELETE FROM push_subs WHERE endpoint = $1', [endpoint]); }

// payload: { title, body, url, tag }
async function send(uid, payload) {
  if (!enabled || !pool || !uid) return;
  const { rows } = await pool.query('SELECT endpoint, sub FROM push_subs WHERE user_id = $1', [uid]);
  await Promise.all(rows.map(r => webpush.sendNotification(r.sub, JSON.stringify(payload), { TTL: 6 * 3600 }).catch(e => {
    if (e.statusCode === 404 || e.statusCode === 410) return unsubscribe(r.endpoint);
    console.error('[push]', e.statusCode || e.message);
  })));
}

module.exports = { init, subscribe, unsubscribe, send, publicKey: () => (enabled ? PUB : null) };
