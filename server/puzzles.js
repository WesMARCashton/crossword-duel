// Puzzle format + library.
// A puzzle file is a JSON array of { id, title, author, license, source?, grid: [rows, '#' = block], clues }.
// clues may be keyed by answer ("GOOSE": "Honking bird") or by entry ("A5": "...", "D2": "...").
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', 'data', 'puzzles');

// Number the grid and list every entry (across + down, length >= 2).
function entriesOf(grid) {
  const H = grid.length, W = grid[0].length;
  const open = (r, c) => r >= 0 && r < H && c >= 0 && c < W && grid[r][c] !== '#';
  const numbers = [];
  const entries = [];
  let n = 0;
  for (let r = 0; r < H; r++) {
    numbers.push([]);
    for (let c = 0; c < W; c++) {
      let num = 0;
      if (open(r, c)) {
        const a = !open(r, c - 1) && open(r, c + 1);
        const d = !open(r - 1, c) && open(r + 1, c);
        if (a || d) num = ++n;
        if (a) { let l = 0; while (open(r, c + l)) l++; entries.push({ id: 'A' + num, num, dir: 'across', row: r, col: c, len: l, answer: grid[r].slice(c, c + l) }); }
        if (d) { let l = 0, s = ''; while (open(r + l, c)) { s += grid[r + l][c]; l++; } entries.push({ id: 'D' + num, num, dir: 'down', row: r, col: c, len: l, answer: s }); }
      }
      numbers[r].push(num);
    }
  }
  return { numbers, entries };
}

function cellsOf(e) {
  const out = [];
  for (let i = 0; i < e.len; i++) out.push(e.dir === 'across' ? [e.row, e.col + i] : [e.row + i, e.col]);
  return out;
}

function sizeClass(w, h) {
  const n = Math.max(w, h);
  return n <= 7 ? 'mini' : n <= 12 ? 'mid' : 'full';
}

// Validate and normalise one puzzle. Throws with a reason if it is broken.
function normalise(p) {
  const grid = p.grid.map(r => String(r).toUpperCase());
  const W = grid[0].length;
  if (!grid.every(r => r.length === W && /^[A-Z#]+$/.test(r))) throw new Error('bad grid rows');
  const { numbers, entries } = entriesOf(grid);
  const clues = {};
  entries.forEach(e => {
    const c = (p.clues || {})[e.id] || (p.clues || {})[e.answer];
    if (!c) throw new Error('missing clue for ' + e.id + ' ' + e.answer);
    clues[e.id] = String(c);
  });
  return {
    id: String(p.id), title: p.title || 'Untitled', author: p.author || 'Unknown', license: p.license || 'Original', source: p.source || null,
    width: W, height: grid.length, size: sizeClass(W, grid.length), grid, numbers,
    entries: entries.map(e => ({ ...e, clue: clues[e.id] }))
  };
}

let LIB = [];
const BY_ID = new Map();
function load() {
  LIB = []; BY_ID.clear();
  if (!fs.existsSync(DIR)) return LIB;
  fs.readdirSync(DIR).filter(f => f.endsWith('.json')).sort().forEach(f => {
    let list;
    try { list = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')); } catch (e) { console.error('[puzzles] bad file', f, e.message); return; }
    (Array.isArray(list) ? list : [list]).forEach(p => {
      try { const n = normalise(p); if (!BY_ID.has(n.id)) { LIB.push(n); BY_ID.set(n.id, n); } }
      catch (e) { console.error('[puzzles] skipped', f, p && p.id, e.message); }
    });
  });
  console.log(`[puzzles] loaded ${LIB.length}`);
  return LIB;
}

// Add one puzzle at runtime (from the daily sync). Returns false if it's a duplicate or broken.
function add(raw) {
  try {
    const n = normalise(raw);
    if (BY_ID.has(n.id)) return false;
    LIB.push(n); BY_ID.set(n.id, n);
    return true;
  } catch (e) { console.error('[puzzles] add failed', raw && raw.id, e.message); return false; }
}

const get = (id) => BY_ID.get(id) || null;
function counts() { const c = { mini: 0, mid: 0, full: 0 }; LIB.forEach(p => c[p.size]++); return c; }
function pick(size, avoidIds) {
  const avoid = new Set(avoidIds || []);
  let pool = LIB.filter(p => (!size || size === 'any' || p.size === size));
  const fresh = pool.filter(p => !avoid.has(p.id));
  if (fresh.length) pool = fresh;
  return pool.length ? pool[Math.floor(Math.random() * pool.length)] : null;
}

// What a player is allowed to see: the shape, numbers and clues — never unsolved answers.
function publicPuzzle(p) {
  return {
    id: p.id, title: p.title, author: p.author, license: p.license, source: p.source,
    width: p.width, height: p.height, size: p.size, numbers: p.numbers,
    blocks: p.grid.map(r => r.split('').map(ch => ch === '#')),
    entries: p.entries.map(e => ({ id: e.id, num: e.num, dir: e.dir, row: e.row, col: e.col, len: e.len, clue: e.clue }))
  };
}

module.exports = { load, add, get, pick, counts, publicPuzzle, entriesOf, cellsOf, normalise };
