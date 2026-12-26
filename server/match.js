// Game rules for one head-to-head match. Pure functions over a match object; index.js persists them.
//
// match = { code, puzzleId, mode: 'live'|'free', turnSeconds, retries, status: 'waiting'|'active'|'done',
//           p1, p2, winner, state: { filled: {entryId: userId}, scores: {userId: n}, turn, turnStartedAt, retriesLeft, log: [] } }
const Puzzles = require('./puzzles');

const TURN_OPTIONS = [30, 60, 90, 120, 180, 300];
const MAX_RETRIES = 3;
const LOG_KEEP = 60;

function sanitizeSettings(b) {
  b = b || {};
  const mode = b.mode === 'free' ? 'free' : b.mode === 'solo' ? 'solo' : 'live';
  const t = parseInt(b.turnSeconds, 10);
  const r = parseInt(b.retries, 10);
  return {
    mode,
    turnSeconds: mode === 'live' ? (TURN_OPTIONS.includes(t) ? t : 90) : null,
    retries: mode === 'solo' ? 0 : (r >= 0 && r <= MAX_RETRIES ? r : 0),
    size: ['mini', 'mid', 'full', 'any'].includes(b.size) ? b.size : 'any'
  };
}

function newState() { return { filled: {}, cells: {}, scores: {}, turn: null, turnStartedAt: null, retriesLeft: 0, log: [] }; }

function other(m, uid) { return uid === m.p1 ? m.p2 : m.p1; }

function startTurn(m, uid, now) {
  m.state.turn = uid;
  m.state.turnStartedAt = now;
  m.state.retriesLeft = m.retries;
}

// Solo: one player, no turns, unlimited guesses. Time counts only while you're actually playing
// (gaps over 2 minutes between moves count as 2 minutes).
const IDLE_CAP = 2 * 60 * 1000;
function beginSolo(m, now) {
  m.status = 'active';
  m.state.scores = { [m.p1]: 0 };
  m.state.turn = m.p1;
  m.state.mistakes = 0;
  m.state.activeMs = 0;
  m.state.lastActive = now;
  log(m, { t: now, kind: 'start', by: m.p1 });
}
function tickSolo(m, now) {
  if (m.mode !== 'solo') return;
  m.state.activeMs = (m.state.activeMs || 0) + Math.min(IDLE_CAP, Math.max(0, now - (m.state.lastActive || now)));
  m.state.lastActive = now;
}
function giveUp(m, uid, now) {
  if (m.mode !== 'solo' || m.status !== 'active' || uid !== m.p1) return { ok: false, error: 'Can\u2019t end this one.' };
  tickSolo(m, now);
  m.status = 'done'; m.state.gaveUp = true; m.finishedAt = now;
  log(m, { t: now, kind: 'end', reason: 'gaveup', by: uid });
  return { ok: true };
}

function begin(m, now) {
  m.status = 'active';
  m.state.scores = { [m.p1]: 0, [m.p2]: 0 };
  startTurn(m, Math.random() < 0.5 ? m.p1 : m.p2, now);
  log(m, { t: now, kind: 'start', by: m.state.turn });
}

function log(m, item) {
  m.state.log.push(item);
  if (m.state.log.length > LOG_KEEP) m.state.log = m.state.log.slice(-LOG_KEEP);
}

function deadline(m) {
  if (m.status !== 'active' || m.mode !== 'live' || !m.turnSeconds) return null;
  return m.state.turnStartedAt + m.turnSeconds * 1000;
}

function finishIfDone(m, now) {
  const p = Puzzles.get(m.puzzleId);
  if (!p) return false;
  if (p.entries.every(e => m.state.filled[e.id])) {
    if (m.mode === 'solo') {
      m.status = 'done'; m.winner = null; m.finishedAt = now;
      log(m, { t: now, kind: 'end', reason: 'solved' });
      return true;
    }
    const a = m.state.scores[m.p1] || 0, b = m.state.scores[m.p2] || 0;
    m.status = 'done';
    m.winner = a === b ? null : a > b ? m.p1 : m.p2;
    m.finishedAt = now;
    log(m, { t: now, kind: 'end', reason: 'solved' });
    return true;
  }
  return false;
}

// Cells already showing a letter (from any solved entry)
function revealedCells(m) { return new Set(Object.keys(m.state.cells || {})); }
// An entry whose every letter is already showing is worth 0, so it fills itself in (no points to anyone)
function autoComplete(m, p) {
  const known = revealedCells(m);
  p.entries.forEach(e => { if (!m.state.filled[e.id] && Puzzles.cellsOf(e).every(([r, c]) => known.has(r + ',' + c))) m.state.filled[e.id] = 'auto'; });
}

const normalise = (w) => String(w || '').toUpperCase().replace(/[^A-Z]/g, '');

// Returns { ok, error?, result: 'correct'|'retry'|'wrong', points? }
function guess(m, uid, entryId, word, now) {
  if (m.status !== 'active') return { ok: false, error: 'This match isn\u2019t active.' };
  if (m.state.turn !== uid) return { ok: false, error: 'Not your turn.' };
  const p = Puzzles.get(m.puzzleId);
  const e = p && p.entries.find(x => x.id === entryId);
  if (!e) return { ok: false, error: 'Pick a clue first.' };
  if (m.state.filled[e.id]) return { ok: false, error: 'That one\u2019s already solved.' };
  const w = normalise(word);
  if (w.length !== e.len) return { ok: false, error: `That answer needs ${e.len} letters.` };
  tickSolo(m, now);
  if (w === e.answer) {
    // You only score the letters that weren't already on the board
    const owners = m.state.cells || (m.state.cells = {});
    const fresh = Puzzles.cellsOf(e).filter(([r, c]) => !owners[r + ',' + c]);
    const pts = fresh.length;
    fresh.forEach(([r, c]) => { owners[r + ',' + c] = uid; });
    m.state.filled[e.id] = uid;
    m.state.scores[uid] = (m.state.scores[uid] || 0) + pts;
    log(m, { t: now, kind: 'correct', by: uid, entry: e.id, points: pts });
    const best = m.state.best || (m.state.best = {});
    if (!best[uid] || pts > best[uid].pts) best[uid] = { pts, word: e.answer };
    const solved = m.state.solved || (m.state.solved = {});
    solved[uid] = (solved[uid] || 0) + 1;
    autoComplete(m, p);
    if (!finishIfDone(m, now) && m.mode !== 'solo') startTurn(m, other(m, uid), now);
    return { ok: true, result: 'correct', points: pts };
  }
  if (m.mode === 'solo') {
    m.state.mistakes = (m.state.mistakes || 0) + 1;
    log(m, { t: now, kind: 'miss', by: uid, entry: e.id });
    return { ok: true, result: 'miss', mistakes: m.state.mistakes };
  }
  if (m.state.retriesLeft > 0) {
    m.state.retriesLeft--;
    log(m, { t: now, kind: 'retry', by: uid, entry: e.id, left: m.state.retriesLeft });
    return { ok: true, result: 'retry', left: m.state.retriesLeft };
  }
  log(m, { t: now, kind: 'wrong', by: uid, entry: e.id });
  startTurn(m, other(m, uid), now);
  return { ok: true, result: 'wrong' };
}

function pass(m, uid, now) {
  if (m.mode === 'solo') return { ok: false, error: 'No turns in solo.' };
  if (m.status !== 'active' || m.state.turn !== uid) return { ok: false, error: 'Not your turn.' };
  log(m, { t: now, kind: 'pass', by: uid });
  startTurn(m, other(m, uid), now);
  return { ok: true };
}

function timeout(m, now) {
  const d = deadline(m);
  if (!d || now < d) return false;
  log(m, { t: now, kind: 'timeout', by: m.state.turn });
  startTurn(m, other(m, m.state.turn), now);
  return true;
}

function resign(m, uid, now) {
  if (m.mode === 'solo') return giveUp(m, uid, now);
  if (m.status !== 'active' || (uid !== m.p1 && uid !== m.p2)) return { ok: false, error: 'Can\u2019t resign this match.' };
  m.status = 'done';
  m.winner = other(m, uid);
  m.finishedAt = now;
  log(m, { t: now, kind: 'end', reason: 'resigned', by: uid });
  return { ok: true };
}

// What both players see. Letters appear only for solved entries.
function view(m, names, forUid) {
  const p = Puzzles.get(m.puzzleId);
  const letters = p ? p.grid.map(r => r.split('').map(() => null)) : [];
  if (p) {
    // A cell belongs to whoever revealed it first (that's who got its point)
    Object.entries(m.state.cells || {}).forEach(([k, by]) => { const [r, c] = k.split(',').map(Number); letters[r][c] = { ch: p.grid[r][c], by }; });
  }
  const showAll = m.status === 'done';
  return {
    code: m.code, mode: m.mode, turnSeconds: m.turnSeconds, retries: m.retries, status: m.status,
    p1: m.p1, p2: m.p2, invitee: m.invitee || null, names, you: forUid, winner: m.winner || null,
    best: m.status === 'done' ? (m.state.best || {}) : null,
    puzzle: p ? Puzzles.publicPuzzle(p) : null,
    solution: showAll && p ? p.grid : null,
    letters,
    filled: m.state.filled,
    scores: m.state.scores,
    turn: m.state.turn,
    retriesLeft: m.state.turn === forUid ? m.state.retriesLeft : null,
    deadline: deadline(m),
    serverNow: Date.now(),
    log: m.state.log.slice(-20),
    solo: m.mode === 'solo' ? { mistakes: m.state.mistakes || 0, activeMs: m.state.activeMs || 0, lastActive: m.state.lastActive || null, gaveUp: !!m.state.gaveUp } : null,
    remaining: p ? (() => { const k = revealedCells(m); let n = 0; p.grid.forEach((row, r) => row.split('').forEach((ch, c) => { if (ch !== '#' && !k.has(r + ',' + c)) n++; })); return n; })() : 0
  };
}

module.exports = { beginSolo, giveUp, tickSolo, sanitizeSettings, newState, begin, guess, pass, timeout, resign, view, deadline, other, TURN_OPTIONS, MAX_RETRIES };
