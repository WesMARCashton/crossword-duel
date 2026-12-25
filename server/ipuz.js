// Convert an .ipuz crossword into our puzzle format. Returns null for puzzles we can't play
// (rebus squares, non-letter answers, odd shapes).
const strip = (s) => String(s == null ? '' : s).replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();

function fromIpuz(d, meta) {
  if (!d || !d.solution || !d.clues) return null;
  const kinds = [].concat(d.kind || []).join(' ');
  if (kinds && !/crossword/i.test(kinds)) return null;
  const block = d.block || '#';
  const grid = [];
  for (const row of d.solution) {
    let s = '';
    for (const c0 of row) {
      const c = c0 && typeof c0 === 'object' ? (c0.value != null ? c0.value : c0.cell) : c0;
      if (c === block || c === null || c === '#') s += '#';
      else if (typeof c === 'string' && /^[A-Za-z]$/.test(c)) s += c.toUpperCase();
      else return null; // rebus or blank cell
    }
    grid.push(s);
  }
  const clues = {};
  const add = (dir, list) => (list || []).forEach(x => {
    let num, text;
    if (Array.isArray(x)) { num = x[0]; text = x[1]; }
    else if (x && typeof x === 'object') { num = x.number; text = x.clue; }
    if (num == null || text == null) return;
    clues[dir + String(num)] = strip(text);
  });
  add('A', d.clues.Across || d.clues.across);
  add('D', d.clues.Down || d.clues.down);
  return {
    id: meta.id,
    title: strip(d.title) || meta.title || 'Untitled',
    author: strip(d.author) || meta.author || 'Unknown',
    license: meta.license,
    source: meta.source,
    grid, clues
  };
}

module.exports = { fromIpuz };
