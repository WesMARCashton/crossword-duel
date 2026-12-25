"""Re-clue generated puzzles in place: our clues (custom + nyt batches) first, Crossbot second,
tightened WordNet definitions last. Puzzles containing a blocked word are dropped."""
import json, glob, random, sys, os
sys.path.insert(0, os.path.dirname(__file__))
from tighten import tighten
here = os.path.dirname(__file__)
ours = {}
for f in ['clues-custom.json'] + sorted(glob.glob(os.path.join(here, 'clues-nyt-*.json'))):
    ours.update(json.load(open(os.path.join(here, os.path.basename(f)))))
meta = json.load(open(sys.argv[1])); wn = json.load(open(sys.argv[2]))
CB = meta['cb']
EXTRA_BLOCK = ('DEMENT', 'SUPREMAC', 'BIGOT')
random.seed(11)
kept = dropped = 0; src = {'ours': 0, 'crossbot': 0, 'wordnet': 0}
for f in sorted(glob.glob('data/puzzles/gen-*.json')):
    out = []
    for p in json.load(open(f)):
        ok = True; uses_cb = False
        for w in list(p['clues']):
            if (w in ours and ours[w] is None) or any(s in w for s in EXTRA_BLOCK): ok = False; break
            if w in ours: c = ours[w]; p['clues'][w] = random.choice(c) if isinstance(c, list) else c; src['ours'] += 1
            elif w in CB: p['clues'][w] = random.choice(CB[w]); uses_cb = True; src['crossbot'] += 1
            elif w in wn: p['clues'][w] = tighten(wn[w]['clue']); src['wordnet'] += 1
        if not ok: dropped += 1; continue
        p['license'] = 'CC BY-NC 4.0' if uses_cb else 'Original + WordNet'
        out.append(p); kept += 1
    # renumber titles
    base = out[0]['title'].rsplit('#', 1)[0] if out else ''
    for i, p in enumerate(out, 1): p['title'] = f'{base}#{i}'
    json.dump(out, open(f, 'w'), separators=(',', ':'))
print('kept', kept, 'dropped', dropped, src)
