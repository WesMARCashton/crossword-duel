#!/usr/bin/env python3
"""Turn generated grids into puzzle files.
usage: assemble.py genmeta.json wnbank.json custom.json OUTDIR grids1.txt[:prefix] ...
Clue priority: our own custom clues > Crossbot clues (CC BY-NC 4.0) > WordNet definitions."""
import json, sys, random, re, hashlib, os
meta = json.load(open(sys.argv[1])); wn = json.load(open(sys.argv[2])); custom = json.load(open(sys.argv[3]))
BLOCK = set(json.load(open(os.environ['BLOCKED']))) if os.environ.get('BLOCKED') else set()
out_dir = sys.argv[4]
Z, CB = meta['z'], meta['cb']
random.seed(7)

def entries(rows):
    H, W = len(rows), len(rows[0]); out = []
    for r in range(H):
        c = 0
        while c < W:
            if rows[r][c] != '#':
                s = c
                while c < W and rows[r][c] != '#': c += 1
                if c - s >= 2: out.append(rows[r][s:c])
            else: c += 1
    for c in range(W):
        r = 0
        while r < H:
            if rows[r][c] != '#':
                s = r
                while r < H and rows[r][c] != '#': r += 1
                if r - s >= 2: out.append(''.join(rows[y][c] for y in range(s, r)))
            else: r += 1
    return out

def clue_for(w, used_sources):
    if w in BLOCK: return None
    if w in custom:
        c = custom[w]
        if c is None: return None  # blocked word
        return random.choice(c) if isinstance(c, list) else c
    if w in CB:
        used_sources.add('crossbot'); return random.choice(CB[w])
    if w in wn:
        used_sources.add('wordnet'); return wn[w]['clue']
    return None

made = {}; seen = set(); stats = {'grids': 0, 'dup': 0, 'lowq': 0, 'noclue': 0}
for arg in sys.argv[5:]:
    path, _, prefix = arg.partition(':')
    prefix = prefix or os.path.basename(path).split('.')[0]
    for line in open(path):
        if not line.startswith('GRID'): continue
        rows = line.split()[1].split('/'); stats['grids'] += 1
        key = '/'.join(rows)
        if key in seen: stats['dup'] += 1; continue
        seen.add(key)
        ws = entries(rows)
        if len(set(ws)) != len(ws): stats['dup'] += 1; continue
        # Quality: not too many rare words
        rare = sum(1 for w in ws if Z.get(w, 0) < 2.75)
        if rare > max(1, len(ws) * 0.15): stats['lowq'] += 1; continue
        srcs = set(); clues = {}
        for w in ws:
            c = clue_for(w, srcs)
            if not c: break
            clues[w] = c
        else:
            h = hashlib.sha1(key.encode()).hexdigest()[:8]
            lic = 'CC BY-NC 4.0' if 'crossbot' in srcs else 'Original + WordNet'
            made.setdefault(prefix, []).append({
                'id': f'gen-{prefix}-{h}', 'title': '', 'author': 'Crossword Duel', 'license': lic, 'source': '/credits.html',
                'grid': rows, 'clues': clues })
            continue
        stats['noclue'] += 1
names = {'s5': 'Quick Mini', 's7': 'Mini', 'm11': 'Midsize', 'f13': 'Big Grid', 'f15': 'Full Grid'}
for prefix, ps in made.items():
    for i, p in enumerate(ps, 1): p['title'] = f"{names.get(prefix, 'Puzzle')} #{i}"
    json.dump(ps, open(os.path.join(out_dir, f'gen-{prefix}.json'), 'w'), separators=(',', ':'))
    print(prefix, len(ps))
print(stats)
