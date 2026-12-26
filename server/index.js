const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');
const Auth = require('./auth');
const Puzzles = require('./puzzles');
const Match = require('./match');
const Sync = require('./sync');
const Notify = require('./notify');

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
    ALTER TABLE matches ADD COLUMN IF NOT EXISTS invitee INT REFERENCES users(id);
    ALTER TABLE matches ADD COLUMN IF NOT EXISTS rematch_of TEXT;
    CREATE INDEX IF NOT EXISTS matches_p1 ON matches(p1);
    CREATE INDEX IF NOT EXISTS matches_invitee ON matches(invitee);
    CREATE INDEX IF NOT EXISTS matches_p2 ON matches(p2);
  `);
  await Notify.init(pool);
  console.log('[db] ready');
}

const rowToMatch = (r) => ({ invitee: r.invitee, rematchOf: r.rematch_of, code: r.code, puzzleId: r.puzzle_id, mode: r.mode, turnSeconds: r.turn_seconds, retries: r.retries, status: r.status, p1: r.p1, p2: r.p2, winner: r.winner, state: r.state, finishedAt: r.finished_at });
async function loadMatch(code) {
  const { rows } = await pool.query('SELECT * FROM matches WHERE code = $1', [String(code || '').toUpperCase()]);
  return rows[0] ? rowToMatch(rows[0]) : null;
}
async function saveMatch(m) {
  await pool.query(`UPDATE matches SET status=$2, p2=$3, winner=$4, state=$5, updated_at=now(), finished_at=$6 WHERE code=$1`,
    [m.code, m.status, m.p2, m.winner || null, m.state, m.status === 'done' ? new Date(m.finishedAt || Date.now()) : null]);
}
async function namesFor(m) {
  const ids = [m.p1, m.p2, m.invitee].filter(Boolean);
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
    if (!cur) return;
    const before = snapshot(cur);
    if (Match.timeout(cur, Date.now())) { await saveMatch(cur); schedule(cur); await push(cur); notifyAfter(cur, before); }
  }).catch(e => console.error('[timer]', e.message)), Math.max(0, d - Date.now()) + 250));
}

// Is this player looking at this match right now? Then skip the phone notification.
async function watching(code, uid) {
  const sockets = await io.in('m:' + code).fetchSockets();
  return sockets.some(s => s.data.uid === uid && s.data.visible !== false);
}
async function notifyAfter(m, before) {
  if (m.mode === 'solo') return;
  try {
    const names = await namesFor(m);
    const url = '/m/' + m.code;
    const tell = async (uid, title, body, tag) => { if (uid && !(await watching(m.code, uid))) Notify.send(uid, { title, body, url, tag: tag || m.code }); };
    if (m.status === 'done' && before.status !== 'done') {
      for (const uid of [m.p1, m.p2]) {
        const opp = uid === m.p1 ? m.p2 : m.p1;
        const a = m.state.scores[uid] || 0, b = m.state.scores[opp] || 0;
        const res = m.winner == null ? 'Draw' : m.winner === uid ? 'You won' : 'You lost';
        await tell(uid, `${res} vs ${names[opp]}`, `${a} \u2013 ${b}. Tap for a rematch.`);
      }
      return;
    }
    if (m.status === 'active' && before.status === 'waiting') {
      await tell(m.p1, `${names[m.p2]} accepted!`, m.state.turn === m.p1 ? 'You go first. Your move.' : `${names[m.p2]} goes first.`);
      return;
    }
    if (m.status === 'active' && m.state.turn !== before.turn) {
      const opp = m.state.turn === m.p1 ? m.p2 : m.p1;
      const last = m.state.log[m.state.log.length - 1] || {};
      const what = last.kind === 'correct' ? `${names[opp]} scored ${last.points}.` : last.kind === 'timeout' ? `${names[opp]} ran out of time.` : last.kind === 'pass' ? `${names[opp]} passed.` : `${names[opp]} missed.`;
      await tell(m.state.turn, `Your move vs ${names[opp]}`, `${what} You ${m.state.scores[m.state.turn] || 0} \u2013 ${m.state.scores[opp] || 0}.`);
    }
  } catch (e) { console.error('[notify]', e.message); }
}
const snapshot = (m) => ({ status: m.status, turn: m.state.turn });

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
     JOIN users u1 ON u1.id = m.p1 LEFT JOIN users u2 ON u2.id = COALESCE(m.p2, m.invitee)
     WHERE (m.p1 = $1 OR m.p2 = $1 OR (m.invitee = $1 AND m.status = 'waiting')) AND (m.status <> 'done' OR m.finished_at > now() - interval '30 days')
     ORDER BY m.updated_at DESC LIMIT 60`, [uid]);
  res.json({
    matches: rows.map(r => {
      if (r.status === 'waiting' && r.invitee === uid) {
        return { code: r.code, status: 'challenge', mode: r.mode, retries: r.retries, turnSeconds: r.turn_seconds, opponent: r.n1, rematch: !!r.rematch_of, updatedAt: r.updated_at };
      }
      const s0 = r.state || {};
      if (r.mode === 'solo') return { code: r.code, status: r.status, mode: 'solo', solo: true, you: (s0.scores || {})[uid] || 0, mistakes: s0.mistakes || 0, activeMs: s0.activeMs || 0, gaveUp: !!s0.gaveUp, updatedAt: r.updated_at };
      const opp = r.p1 === uid ? r.p2 : r.p1;
      const s = r.state || {};
      return {
        code: r.code, status: r.status, mode: r.mode, retries: r.retries, turnSeconds: r.turn_seconds,
        opponent: opp ? (r.p1 === uid ? r.n2 : r.n1) : (r.invitee ? r.n2 : null),
        yourTurn: r.status === 'active' && s.turn === uid,
        you: (s.scores || {})[uid] || 0, them: opp ? ((s.scores || {})[opp] || 0) : 0,
        result: r.status === 'done' ? (r.winner == null ? 'draw' : r.winner === uid ? 'won' : 'lost') : null,
        mine: r.p1 === uid, invitee: r.invitee, updatedAt: r.updated_at
      };
    })
  });
});

// ---------- Stats & leaderboard ----------
const scoreOf = (st, uid) => Number(((st || {}).scores || {})[uid] || 0);
async function playerStats(uid) {
  const { rows } = await pool.query(
    `SELECT m.*, u1.name AS n1, u2.name AS n2 FROM matches m JOIN users u1 ON u1.id = m.p1 JOIN users u2 ON u2.id = m.p2
     WHERE m.status = 'done' AND (m.p1 = $1 OR m.p2 = $1) ORDER BY m.finished_at ASC`, [uid]);
  const out = { played: rows.length, wins: 0, losses: 0, draws: 0, points: 0, bestScore: 0, bestWord: null, wordsSolved: 0, streak: 0, bestStreak: 0, live: { w: 0, l: 0 }, free: { w: 0, l: 0 }, vs: {} };
  let run = 0;
  rows.forEach(r => {
    const opp = r.p1 === uid ? r.p2 : r.p1, oppName = r.p1 === uid ? r.n2 : r.n1;
    const mine = scoreOf(r.state, uid);
    const res = r.winner == null ? 'd' : r.winner === uid ? 'w' : 'l';
    out[{ w: 'wins', l: 'losses', d: 'draws' }[res]]++;
    out.points += mine; out.bestScore = Math.max(out.bestScore, mine);
    out.wordsSolved += Number(((r.state || {}).solved || {})[uid] || 0);
    const b = ((r.state || {}).best || {})[uid];
    if (b && (!out.bestWord || b.pts > out.bestWord.pts)) out.bestWord = b;
    if (res === 'w') { run++; out.bestStreak = Math.max(out.bestStreak, run); } else run = 0;
    const mode = r.mode === 'free' ? out.free : out.live; if (res === 'w') mode.w++; if (res === 'l') mode.l++;
    const v = out.vs[opp] || (out.vs[opp] = { id: opp, name: oppName, w: 0, l: 0, d: 0 });
    v[res]++;
  });
  out.streak = run;
  out.winPct = out.played ? Math.round(out.wins / out.played * 100) : 0;
  out.avg = out.played ? Math.round(out.points / out.played) : 0;
  out.vs = Object.values(out.vs).sort((a, b) => (b.w + b.l + b.d) - (a.w + a.l + a.d));
  return out;
}

async function soloStats(uid) {
  const { rows } = await pool.query(`SELECT m.state, m.puzzle_id FROM matches m WHERE m.mode = 'solo' AND m.status = 'done' AND m.p1 = $1`, [uid]);
  const out = { finished: 0, endedEarly: 0, avgMistakes: 0, best: {} };
  let mist = 0;
  rows.forEach(r => {
    const st = r.state || {};
    if (st.gaveUp) { out.endedEarly++; return; }
    out.finished++; mist += st.mistakes || 0;
    const size = (Puzzles.get(r.puzzle_id) || {}).size || 'other';
    const t = st.activeMs || 0;
    if (!out.best[size] || t < out.best[size]) out.best[size] = t;
  });
  out.avgMistakes = out.finished ? Math.round(mist / out.finished * 10) / 10 : 0;
  return out;
}
app.get('/api/stats', Auth.requireUser, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const st = await playerStats(req.user.id);
  st.solo = await soloStats(req.user.id);
  res.json(st);
});
app.get('/api/players/:id', Auth.requireUser, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const id = parseInt(req.params.id, 10);
  const { rows } = await pool.query('SELECT id, name FROM users WHERE id = $1', [id]);
  if (!rows[0]) return res.status(404).json({ error: 'Player not found.' });
  const st = await playerStats(id);
  const vsMe = st.vs.find(v => v.id === req.user.id) || { w: 0, l: 0, d: 0 };
  delete st.vs;
  res.json({ player: rows[0], stats: st, vsYou: { theyWon: vsMe.w, youWon: vsMe.l, draws: vsMe.d } });
});

app.get('/api/leaderboard', Auth.requireUser, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const month = req.query.period === 'month';
  const { rows } = await pool.query(
    `WITH g AS (
       SELECT p1 AS uid, winner, state, finished_at FROM matches WHERE status = 'done' AND p2 IS NOT NULL
       UNION ALL SELECT p2, winner, state, finished_at FROM matches WHERE status = 'done' AND p2 IS NOT NULL
     )
     SELECT u.id, u.name,
       COUNT(*) AS played,
       COUNT(*) FILTER (WHERE g.winner = u.id) AS wins,
       COUNT(*) FILTER (WHERE g.winner IS NOT NULL AND g.winner <> u.id) AS losses,
       COUNT(*) FILTER (WHERE g.winner IS NULL) AS draws,
       COALESCE(SUM((g.state->'scores'->>(u.id::text))::int), 0) AS points
     FROM g JOIN users u ON u.id = g.uid
     ${month ? "WHERE g.finished_at >= date_trunc('month', now())" : ''}
     GROUP BY u.id, u.name`);
  const list = rows.map(r => {
    const played = Number(r.played), wins = Number(r.wins);
    return { id: r.id, name: r.name, played, wins, losses: Number(r.losses), draws: Number(r.draws), points: Number(r.points), winPct: played ? Math.round(wins / played * 100) : 0, you: r.id === req.user.id };
  }).sort((a, b) => b.wins - a.wins || b.winPct - a.winPct || b.points - a.points);
  res.json({ players: list });
});

// People you've played, for one-tap challenges
app.get('/api/opponents', Auth.requireUser, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const { rows } = await pool.query(
    `SELECT u.id, u.name, MAX(m.updated_at) AS last FROM matches m JOIN users u ON u.id = CASE WHEN m.p1 = $1 THEN m.p2 ELSE m.p1 END
     WHERE (m.p1 = $1 OR m.p2 = $1) AND m.p2 IS NOT NULL GROUP BY u.id, u.name ORDER BY last DESC LIMIT 12`, [req.user.id]);
  res.json({ opponents: rows.map(r => ({ id: r.id, name: r.name })) });
});

// ---------- Push ----------
app.get('/api/push/key', (req, res) => res.json({ key: Notify.publicKey() }));
app.post('/api/push/subscribe', Auth.requireUser, async (req, res) => { res.json({ ok: await Notify.subscribe(req.user.id, req.body && req.body.sub) }); });
app.post('/api/push/unsubscribe', Auth.requireUser, async (req, res) => { if (req.body && req.body.endpoint) await Notify.unsubscribe(req.body.endpoint); res.json({ ok: true }); });

async function createMatch(uid, s, opts = {}) {
  const { rows: played } = await pool.query('SELECT puzzle_id FROM matches WHERE p1 = ANY($1) OR p2 = ANY($1)', [[uid, opts.invitee].filter(Boolean)]);
  const p = Puzzles.pick(s.size, played.map(r => r.puzzle_id));
  if (!p) return { error: 'No puzzles of that size yet.' };
  for (let i = 0; i < 5; i++) {
    const code = newCode();
    try {
      await pool.query(`INSERT INTO matches (code, puzzle_id, mode, turn_seconds, retries, status, p1, invitee, rematch_of, state) VALUES ($1,$2,$3,$4,$5,'waiting',$6,$7,$8,$9)`,
        [code, p.id, s.mode, s.turnSeconds, s.retries, uid, opts.invitee || null, opts.rematchOf || null, Match.newState()]);
      return { code };
    } catch (e) { if (!/duplicate/.test(e.message)) throw e; }
  }
  return { error: 'Could not create a match. Try again.' };
}
async function challengePush(fromUid, toUid, code, rematch) {
  const { rows } = await pool.query('SELECT name FROM users WHERE id = $1', [fromUid]);
  Notify.send(toUid, { title: rematch ? `${rows[0].name} wants a rematch` : `${rows[0].name} challenged you`, body: 'Tap to accept.', url: '/m/' + code, tag: 'ch-' + code });
  io.to('u:' + toUid).emit('matches_changed');
}

app.post('/api/matches', Auth.requireUser, async (req, res) => {
  const s = Match.sanitizeSettings(req.body);
  const opp = parseInt((req.body || {}).opponent, 10);
  if (opp && s.mode !== 'solo') {
    if (opp === req.user.id) return res.status(400).json({ error: 'Pick someone else.' });
    const { rows } = await pool.query('SELECT id FROM users WHERE id = $1', [opp]);
    if (!rows[0]) return res.status(404).json({ error: 'Player not found.' });
    const out = await createMatch(req.user.id, s, { invitee: opp });
    if (out.error) return res.status(400).json(out);
    challengePush(req.user.id, opp, out.code, false);
    return res.json(out);
  }
  const out0 = await createMatch(req.user.id, s);
  if (out0.error) return res.status(400).json(out0);
  if (s.mode === 'solo') {
    const m = await loadMatch(out0.code);
    Match.beginSolo(m, Date.now());
    await saveMatch(m);
  }
  return res.json(out0);
});

// Rematch: same settings, new puzzle. If the other player already asked, accept theirs.
app.post('/api/matches/:code/rematch', Auth.requireUser, async (req, res) => {
  const m = await loadMatch(req.params.code);
  const uid = req.user.id;
  if (!m || (m.p1 !== uid && m.p2 !== uid) || m.status !== 'done') return res.status(400).json({ error: 'Can\u2019t rematch this one.' });
  if (m.mode === 'solo') {
    const out = await createMatch(uid, { mode: 'solo', size: (Puzzles.get(m.puzzleId) || {}).size || 'any', retries: 0, turnSeconds: null });
    if (out.error) return res.status(400).json(out);
    const nm = await loadMatch(out.code); Match.beginSolo(nm, Date.now()); await saveMatch(nm);
    return res.json({ code: out.code, started: true });
  }
  const opp = m.p1 === uid ? m.p2 : m.p1;
  const { rows: existing } = await pool.query(`SELECT code, p1 FROM matches WHERE rematch_of = $1 AND status <> 'done' ORDER BY created_at DESC LIMIT 1`, [m.code]);
  if (existing[0]) {
    if (existing[0].p1 === uid) return res.json({ code: existing[0].code, waiting: true });
    return res.json({ code: existing[0].code, accept: true });
  }
  const size = (Puzzles.get(m.puzzleId) || {}).size || 'any';
  const out = await createMatch(uid, { mode: m.mode, turnSeconds: m.turnSeconds, retries: m.retries, size }, { invitee: opp, rematchOf: m.code });
  if (out.error) return res.status(400).json(out);
  challengePush(uid, opp, out.code, true);
  res.json({ code: out.code, waiting: true });
});

app.post('/api/matches/:code/join', Auth.requireUser, async (req, res) => {
  const code = String(req.params.code).toUpperCase();
  const out = await withLock(code, async () => {
    const m = await loadMatch(code);
    if (!m) return { status: 404, error: 'No match with that code.' };
    const uid = req.user.id;
    if (m.p1 === uid || m.p2 === uid) return { ok: true };
    if (m.status !== 'waiting' || m.p2) return { status: 409, error: 'That match already has two players.' };
    if (m.invitee && m.invitee !== uid) return { status: 403, error: 'This challenge was sent to someone else.' };
    const before = snapshot(m);
    m.p2 = uid;
    Match.begin(m, Date.now());
    await saveMatch(m);
    schedule(m);
    await push(m);
    notifyAfter(m, before);
    return { ok: true };
  });
  if (out.error) return res.status(out.status).json({ error: out.error });
  res.json({ ok: true, code });
});

// Delete a match (either player, any status) or decline a challenge sent to you.
// Deleted matches disappear from both players' lists, stats and the leaderboard.
app.delete('/api/matches/:code', Auth.requireUser, async (req, res) => {
  const code = String(req.params.code).toUpperCase();
  const out = await withLock(code, async () => {
    const m = await loadMatch(code);
    const uid = req.user.id;
    if (!m) return { ok: false, status: 404, error: 'Match not found.' };
    if (m.p1 !== uid && m.p2 !== uid && m.invitee !== uid) return { ok: false, status: 403, error: 'Not your match.' };
    await pool.query('DELETE FROM matches WHERE code = $1', [code]);
    clearTimeout(timers.get(code)); timers.delete(code);
    io.to('m:' + code).emit('match_deleted', { code, by: req.user.name });
    [m.p1, m.p2, m.invitee].filter(Boolean).forEach(u => io.to('u:' + u).emit('matches_changed'));
    return { ok: true };
  });
  if (!out.ok) return res.status(out.status).json({ error: out.error });
  res.json({ ok: true });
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
  const view = Match.view(m, await namesFor(m), uid);
  if (m.status === 'done') {
    const { rows } = await pool.query(`SELECT code, p1 FROM matches WHERE rematch_of = $1 AND status = 'waiting' LIMIT 1`, [m.code]);
    if (rows[0]) view.rematch = { code: rows[0].code, mine: rows[0].p1 === uid };
    const { rows: started } = await pool.query(`SELECT code FROM matches WHERE rematch_of = $1 AND status <> 'waiting' LIMIT 1`, [m.code]);
    if (started[0]) view.rematch = { code: started[0].code, started: true };
  }
  res.json({ match: view });
});

app.use(express.static(path.join(__dirname, '..', 'public'), { extensions: ['html'] }));
app.get(['/m/:code', '/new', '/join', '/stats', '/leaderboard', '/p/:id'], (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));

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
  socket.on('visible', (v) => { socket.data.visible = !!v; });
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
        const before = snapshot(m);
        const r = fn(m, d, Date.now());
        if (r.ok) { await saveMatch(m); schedule(m); await push(m); notifyAfter(m, before); }
        return r;
      });
      reply(out);
    } catch (e) { console.error('[move]', e.message); reply({ ok: false, error: 'Something went wrong.' }); }
  };
  socket.on('guess', act((m, d, now) => Match.guess(m, uid, d.entry, d.word, now)));
  socket.on('pass', act((m, d, now) => Match.pass(m, uid, now)));
  socket.on('resign', act((m, d, now) => Match.resign(m, uid, now)));
  socket.on('giveup', act((m, d, now) => Match.giveUp(m, uid, now)));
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
