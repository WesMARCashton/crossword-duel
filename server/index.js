const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');
const Auth = require('./auth');
const Puzzles = require('./puzzles');
const Match = require('./match');
const Sync = require('./sync');

const PORT = process.env.PORT || 3000;
const app = express();
app.set('trust proxy', 1);
const server = http.createServer(app);
const io = new Server(server);

// ---------- Database ----------
let pool = null;
async function initDb(opts = {}) {
  const url = opts.databaseUrl !== undefined ? opts.databaseUrl : process.env.DATABASE_URL;
  if (opts.pool) pool = opts.pool;
  else if (url) {
    const { Pool } = require('pg');
    pool = new Pool({ connectionString: url, ssl: /localhost|127\.0\.0\.1|railway\.internal/.test(url) ? false : { rejectUnauthorized: false } });
  }
  if (!pool) { console.error('[db] DATABASE_URL not set: accounts and matches are disabled'); return; }
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      google_sub TEXT,
      name TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT now(),
      last_seen TIMESTAMPTZ DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS matches (
      code TEXT PRIMARY KEY,
      puzzle_id TEXT NOT NULL,
      mode TEXT NOT NULL,
      turn_seconds INT,
      retries INT NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      p1 INT NOT NULL REFERENCES users(id),
      p2 INT REFERENCES users(id),
      winner INT,
      state JSONB NOT NULL,
      created_at TIMESTAMPTZ DEFAULT now(),
      updated_at TIMESTAMPTZ DEFAULT now(),
      finished_at TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS matches_p1 ON matches(p1);
    CREATE INDEX IF NOT EXISTS matches_p2 ON matches(p2);
  `);
  console.log('[db] ready');
}

const rowToMatch = (r) => ({ code: r.code, puzzleId: r.puzzle_id, mode: r.mode, turnSeconds: r.turn_seconds, retries: r.retries, status: r.status, p1: r.p1, p2: r.p2, winner: r.winner, state: r.state, finishedAt: r.finished_at });
async function loadMatch(code) {
  const { rows } = await pool.query('SELECT * FROM matches WHERE code = $1', [String(code || '').toUpperCase()]);
  return rows[0] ? rowToMatch(rows[0]) : null;
}
async function saveMatch(m) {
  await pool.query(`UPDATE matches SET status=$2, p2=$3, winner=$4, state=$5, updated_at=now(), finished_at=$6 WHERE code=$1`,
    [m.code, m.status, m.p2, m.winner || null, m.state, m.status === 'done' ? new Date(m.finishedAt || Date.now()) : null]);
}
async function namesFor(m) {
  const ids = [m.p1, m.p2].filter(Boolean);
  const { rows } = await pool.query('SELECT id, name FROM users WHERE id = ANY($1)', [ids]);
  return Object.fromEntries(rows.map(r => [r.id, r.name]));
}

// One change at a time per match (moves, timeouts, joins)
const locks = new Map();
function withLock(code, fn) {
  const prev = locks.get(code) || Promise.resolve();
  const next = prev.then(fn, fn);
  locks.set(code, next.catch(() => {}));
  return next;
}

// ---------- Live turn timers ----------
const timers = new Map();
function schedule(m) {
  clearTimeout(timers.get(m.code)); timers.delete(m.code);
  const d = Match.deadline(m);
  if (!d) return;
  timers.set(m.code, setTimeout(() => withLock(m.code, async () => {
    const cur = await loadMatch(m.code);
    if (cur && Match.timeout(cur, Date.now())) { await saveMatch(cur); schedule(cur); await push(cur); }
  }).catch(e => console.error('[timer]', e.message)), Math.max(0, d - Date.now()) + 250));
}

async function push(m) {
  const names = await namesFor(m);
  const sockets = await io.in('m:' + m.code).fetchSockets();
  sockets.forEach(s => s.emit('match', Match.view(m, names, s.data.uid)));
  [m.p1, m.p2].filter(Boolean).forEach(uid => io.to('u:' + uid).emit('matches_changed'));
}

function newCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = ''; for (let i = 0; i < 5; i++) s += A[crypto.randomInt(A.length)];
  return s;
}

// ---------- HTTP ----------
app.use(express.json());
app.use(Auth.router());

app.get('/api/library', (req, res) => res.json({ counts: Puzzles.counts() }));

app.get('/api/matches', Auth.requireUser, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const uid = req.user.id;
  const { rows } = await pool.query(
    `SELECT m.*, u1.name AS n1, u2.name AS n2 FROM matches m
     JOIN users u1 ON u1.id = m.p1 LEFT JOIN users u2 ON u2.id = m.p2
     WHERE (m.p1 = $1 OR m.p2 = $1) AND (m.status <> 'done' OR m.finished_at > now() - interval '30 days')
     ORDER BY m.updated_at DESC LIMIT 60`, [uid]);
  res.json({
    matches: rows.map(r => {
      const opp = r.p1 === uid ? r.p2 : r.p1;
      const s = r.state || {};
      return {
        code: r.code, status: r.status, mode: r.mode, retries: r.retries, turnSeconds: r.turn_seconds,
        opponent: opp ? (r.p1 === uid ? r.n2 : r.n1) : null,
        yourTurn: r.status === 'active' && s.turn === uid,
        you: (s.scores || {})[uid] || 0, them: opp ? ((s.scores || {})[opp] || 0) : 0,
        result: r.status === 'done' ? (r.winner == null ? 'draw' : r.winner === uid ? 'won' : 'lost') : null,
        mine: r.p1 === uid, updatedAt: r.updated_at
      };
    })
  });
});

app.get('/api/stats', Auth.requireUser, async (req, res) => {
  const uid = req.user.id;
  const { rows } = await pool.query(
    `SELECT COUNT(*) FILTER (WHERE winner = $1) AS wins,
            COUNT(*) FILTER (WHERE winner IS NOT NULL AND winner <> $1) AS losses,
            COUNT(*) FILTER (WHERE winner IS NULL) AS draws
     FROM matches WHERE status = 'done' AND (p1 = $1 OR p2 = $1)`, [uid]);
  res.json(Object.fromEntries(Object.entries(rows[0]).map(([k, v]) => [k, Number(v)])));
});

app.post('/api/matches', Auth.requireUser, async (req, res) => {
  const s = Match.sanitizeSettings(req.body);
  const { rows: played } = await pool.query('SELECT puzzle_id FROM matches WHERE p1 = $1 OR p2 = $1', [req.user.id]);
  const p = Puzzles.pick(s.size, played.map(r => r.puzzle_id));
  if (!p) return res.status(400).json({ error: 'No puzzles of that size yet.' });
  for (let i = 0; i < 5; i++) {
    const code = newCode();
    try {
      await pool.query(`INSERT INTO matches (code, puzzle_id, mode, turn_seconds, retries, status, p1, state) VALUES ($1,$2,$3,$4,$5,'waiting',$6,$7)`,
        [code, p.id, s.mode, s.turnSeconds, s.retries, req.user.id, Match.newState()]);
      return res.json({ code });
    } catch (e) { if (!/duplicate/.test(e.message)) throw e; }
  }
  res.status(500).json({ error: 'Could not create a match. Try again.' });
});

app.post('/api/matches/:code/join', Auth.requireUser, async (req, res) => {
  const code = String(req.params.code).toUpperCase();
  const out = await withLock(code, async () => {
    const m = await loadMatch(code);
    if (!m) return { status: 404, error: 'No match with that code.' };
    const uid = req.user.id;
    if (m.p1 === uid || m.p2 === uid) return { ok: true };
    if (m.status !== 'waiting' || m.p2) return { status: 409, error: 'That match already has two players.' };
    m.p2 = uid;
    Match.begin(m, Date.now());
    await saveMatch(m);
    schedule(m);
    await push(m);
    return { ok: true };
  });
  if (out.error) return res.status(out.status).json({ error: out.error });
  res.json({ ok: true, code });
});

app.delete('/api/matches/:code', Auth.requireUser, async (req, res) => {
  // Cancel an invite nobody has accepted yet
  const r = await pool.query(`DELETE FROM matches WHERE code = $1 AND p1 = $2 AND status = 'waiting'`, [String(req.params.code).toUpperCase(), req.user.id]);
  res.json({ ok: r.rowCount > 0 });
});

app.get('/api/matches/:code', Auth.requireUser, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const m = await loadMatch(req.params.code);
  if (!m) return res.status(404).json({ error: 'No match with that code.' });
  const uid = req.user.id;
  if (m.p1 !== uid && m.p2 !== uid) {
    if (m.status === 'waiting') {
      const names = await namesFor(m);
      return res.json({ invite: { code: m.code, from: names[m.p1], mode: m.mode, turnSeconds: m.turnSeconds, retries: m.retries, size: (Puzzles.get(m.puzzleId) || {}).size } });
    }
    return res.status(403).json({ error: 'This match is between two other players.' });
  }
  res.json({ match: Match.view(m, await namesFor(m), uid) });
});

app.use(express.static(path.join(__dirname, '..', 'public'), { extensions: ['html'] }));
app.get(['/m/:code', '/new', '/join'], (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));

// ---------- Sockets ----------
io.use(async (socket, next) => {
  const u = await Auth.userFromCookie(socket.handshake.headers.cookie);
  if (!u) return next(new Error('signin'));
  socket.data.uid = u.id;
  socket.join('u:' + u.id);
  next();
});

io.on('connection', (socket) => {
  const uid = socket.data.uid;
  socket.on('watch', async ({ code }) => {
    const m = await loadMatch(code).catch(() => null);
    if (!m || (m.p1 !== uid && m.p2 !== uid)) return;
    [...socket.rooms].filter(r => r.startsWith('m:')).forEach(r => socket.leave(r));
    socket.join('m:' + m.code);
    socket.emit('match', Match.view(m, await namesFor(m), uid));
  });
  const act = (fn) => async (d, ack) => {
    const code = String((d && d.code) || '').toUpperCase();
    const reply = typeof ack === 'function' ? ack : () => {};
    try {
      const out = await withLock(code, async () => {
        const m = await loadMatch(code);
        if (!m || (m.p1 !== uid && m.p2 !== uid)) return { ok: false, error: 'Match not found.' };
        const r = fn(m, d, Date.now());
        if (r.ok) { await saveMatch(m); schedule(m); await push(m); }
        return r;
      });
      reply(out);
    } catch (e) { console.error('[move]', e.message); reply({ ok: false, error: 'Something went wrong.' }); }
  };
  socket.on('guess', act((m, d, now) => Match.guess(m, uid, d.entry, d.word, now)));
  socket.on('pass', act((m, d, now) => Match.pass(m, uid, now)));
  socket.on('resign', act((m, d, now) => Match.resign(m, uid, now)));
});

// ---------- Boot ----------
async function start(opts = {}) {
  Puzzles.load();
  await initDb(opts).catch(e => { console.error('[db] init failed', e.message); pool = null; });
  Auth.init(pool, opts);
  if (pool && !opts.noSync) Sync.start(pool);
  if (pool) {
    const { rows } = await pool.query(`SELECT * FROM matches WHERE status = 'active' AND mode = 'live'`);
    rows.forEach(r => { const m = rowToMatch(r); if (!Match.timeout(m, Date.now())) schedule(m); else saveMatch(m).then(() => schedule(m)); });
  }
  server.listen(opts.port || PORT, () => console.log('Crossword Duel on port ' + (opts.port || PORT)));
}

if (require.main === module) start();
module.exports = { start };
