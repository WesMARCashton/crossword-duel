// Pull new crosswords from open-licensed feeds on a schedule and keep them in Postgres.
const Puzzles = require('./puzzles');
const { fromIpuz } = require('./ipuz');

const FEEDS = [
  {
    name: 'Crossbot',
    base: 'https://raw.githubusercontent.com/dfrancour/crossbot-puzzles/main/',
    license: 'CC BY-NC 4.0',
    source: 'https://github.com/dfrancour/crossbot-puzzles',
    prefix: 'crossbot-'
  }
];
const EVERY_MS = 6 * 60 * 60 * 1000;

async function loadStored(pool) {
  await pool.query(`CREATE TABLE IF NOT EXISTS extra_puzzles (id TEXT PRIMARY KEY, data JSONB NOT NULL, added_at TIMESTAMPTZ DEFAULT now())`);
  const { rows } = await pool.query('SELECT data FROM extra_puzzles');
  let n = 0; rows.forEach(r => { if (Puzzles.add(r.data)) n++; });
  if (n) console.log(`[sync] loaded ${n} stored puzzles`);
}

async function runFeed(pool, f) {
  const res = await fetch(f.base + 'index.json');
  if (!res.ok) throw new Error('index ' + res.status);
  const idx = await res.json();
  let added = 0;
  for (const it of (idx.puzzles || []).filter(p => p.kind === 'crossword')) {
    const id = f.prefix + it.date;
    if (Puzzles.get(id)) continue;
    const r = await fetch(f.base + it.path);
    if (!r.ok) continue;
    const p = fromIpuz(await r.json(), { id, license: f.license, source: f.source });
    if (!p || !Puzzles.add(p)) continue;
    await pool.query('INSERT INTO extra_puzzles (id, data) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING', [id, p]);
    added++;
  }
  if (added) console.log(`[sync] ${f.name}: +${added}`);
  return added;
}

function start(pool) {
  const tick = () => FEEDS.forEach(f => runFeed(pool, f).catch(e => console.error('[sync]', f.name, e.message)));
  loadStored(pool).then(tick).catch(e => console.error('[sync] init', e.message));
  setInterval(tick, EVERY_MS);
}

module.exports = { start, runFeed, FEEDS };
