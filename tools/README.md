# Puzzle generator

1. `mkbank.py` builds the WordNet clue bank (`wnbank.json`). Needs `nltk` WordNet data and `wordfreq`.
2. Build a ranked word list (most common first) from the bank + Crossbot answers, minus blocked words.
3. `gcc -O3 -march=native -o fill fill.c`, then
   `./fill words.txt 99999 BLOCKS TRIES SECONDS SEED SIZE MAXRUN 10 | grep ^GRID > grids.txt`
   (15x15: 42 blocks, maxrun 8 · 13x13: 30, 8 · 11x11: 20, 7 · 7x7: 8, 7 · 5x5: 3, 5)
4. `BLOCKED=blocked.json assemble.py genmeta.json wnbank.json clues-custom.json data/puzzles grids.txt:f15 ...`

Clue priority: `clues-custom.json` (ours; `null` blocks a word) > Crossbot clues (CC BY-NC 4.0) > WordNet.
