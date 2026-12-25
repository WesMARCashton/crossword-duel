// One-off: bundle Crossbot's current crosswords into data/puzzles/crossbot.json.
// usage: node tools/import-crossbot.js /path/to/crossbot-puzzles
const fs = require('fs');
const path = require('path');
const { fromIpuz } = require('../server/ipuz');
const { normalise } = require('../server/puzzles');
const repo = process.argv[2];
const index = JSON.parse(fs.readFileSync(path.join(repo, 'index.json'), 'utf8'));
const out = [];
for (const it of index.puzzles.filter(p => p.kind === 'crossword')) {
  const d = JSON.parse(fs.readFileSync(path.join(repo, it.path), 'utf8'));
  const p = fromIpuz(d, { id: 'crossbot-' + it.date, license: 'CC BY-NC 4.0', source: 'https://github.com/dfrancour/crossbot-puzzles' });
  if (!p) { console.log('skip (unplayable)', it.date); continue; }
  try { normalise(p); out.push(p); } catch (e) { console.log('skip', it.date, e.message); }
}
fs.writeFileSync(path.join(__dirname, '..', 'data', 'puzzles', 'crossbot.json'), JSON.stringify(out));
console.log('wrote', out.length);
