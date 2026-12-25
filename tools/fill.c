// Feasibility test: can a ranked word list of size N fill NYT-style 15x15 symmetric grids?
// usage: fill words.txt N blocks tries seconds_per_try seed
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include <time.h>

#define SM 15
static int S = 15; static int MAXRUN = 15; static int CAP = 12;
#define MAXW 200000
#define MAXL 16
static char *words[MAXW]; static int nw;
static int *bylen[MAXL]; static int nlen[MAXL];
static uint64_t *idx[MAXL][MAXL][26]; // bitsets per length/pos/letter
static int words64[MAXL];
static char grid[SM][SM]; // '#' block, '.' empty, letter
typedef struct { int r, c, dr, dc, len; } Slot;
static Slot slots[200]; static int ns;
static int cellSlot[SM][SM][2];
static int usedWord[MAXW];
static clock_t deadline;
static long nodes;

static int rnd(int n) { return rand() % n; }

static int validPattern(void) {
  int longRun = 0;
  // every run of whites >= 3, connected
  for (int r = 0; r < S; r++) for (int c = 0; c < S; c++) if (grid[r][c] != '#') {
    int h = 0, v = 0;
    int a = c; while (a > 0 && grid[r][a-1] != '#') a--; int b = c; while (b < S-1 && grid[r][b+1] != '#') b++; h = b - a + 1;
    a = r; while (a > 0 && grid[a-1][c] != '#') a--; b = r; while (b < S-1 && grid[b+1][c] != '#') b++; v = b - a + 1;
    if (h < 3 || v < 3) return 0;
    if (h > MAXRUN || v > MAXRUN) longRun = 1;
  }
  static int seen[SM][SM]; memset(seen, 0, sizeof seen);
  int qr[SM*SM], qc[SM*SM], qh = 0, qt = 0, white = 0, sr = -1, sc = -1;
  for (int r = 0; r < S; r++) for (int c = 0; c < S; c++) if (grid[r][c] != '#') { white++; if (sr < 0) { sr = r; sc = c; } }
  qr[qt] = sr; qc[qt++] = sc; seen[sr][sc] = 1; int cnt = 0;
  while (qh < qt) { int r = qr[qh], c = qc[qh++]; cnt++; int d[4][2] = {{1,0},{-1,0},{0,1},{0,-1}};
    for (int k = 0; k < 4; k++) { int y = r + d[k][0], x = c + d[k][1]; if (y>=0&&y<S&&x>=0&&x<S&&!seen[y][x]&&grid[y][x]!='#') { seen[y][x]=1; qr[qt]=y; qc[qt++]=x; } } }
  if (cnt != white) return 0;
  return longRun ? -1 : 1;
}

// find a run longer than MAXRUN; returns 1 and fills r,c,dir,len
static int longRunAt(int *rr, int *cc, int *dd, int *ll) {
  int found = 0;
  for (int r = 0; r < S; r++) for (int c = 0; c < S; c++) if (grid[r][c] != '#') {
    if (c == 0 || grid[r][c-1] == '#') { int l = 0; while (c+l < S && grid[r][c+l] != '#') l++; if (l > MAXRUN && rnd(++found) == 0) { *rr = r; *cc = c; *dd = 0; *ll = l; } }
    if (r == 0 || grid[r-1][c] == '#') { int l = 0; while (r+l < S && grid[r+l][c] != '#') l++; if (l > MAXRUN && rnd(++found) == 0) { *rr = r; *cc = c; *dd = 1; *ll = l; } }
  }
  return found > 0;
}
static int tryBlock(int r, int c) {
  if (grid[r][c] == '#') return 0;
  grid[r][c] = '#'; grid[S-1-r][S-1-c] = '#';
  if (validPattern() == 0) { grid[r][c] = '.'; grid[S-1-r][S-1-c] = '.'; return 0; }
  return (r == S-1-r && c == S-1-c) ? 1 : 2;
}
static int makePattern(int blocks) {
  for (int attempt = 0; attempt < 400; attempt++) {
    memset(grid, '.', sizeof grid);
    int placed = 0, guard = 0;
    while (guard++ < 4000) {
      int r, c, d, l;
      if (longRunAt(&r, &c, &d, &l)) {
        int p = 3 + rnd(l - 6 > 0 ? l - 6 : 1);
        placed += tryBlock(d ? r + p : r, d ? c : c + p);
      } else if (placed < blocks) {
        placed += tryBlock(rnd(S), rnd(S));
      } else break;
    }
    if (placed >= blocks && validPattern() == 1) return 1;
  }
  return 0;
}

static void buildSlots(void) {
  ns = 0;
  for (int r = 0; r < S; r++) for (int c = 0; c < S; c++) cellSlot[r][c][0] = cellSlot[r][c][1] = -1;
  for (int r = 0; r < S; r++) for (int c = 0; c < S; c++) if (grid[r][c] != '#') {
    if ((c == 0 || grid[r][c-1] == '#') && c+1 < S && grid[r][c+1] != '#') { int l = 0; while (c+l < S && grid[r][c+l] != '#') { cellSlot[r][c+l][0] = ns; l++; } slots[ns++] = (Slot){r,c,0,1,l}; }
    if ((r == 0 || grid[r-1][c] == '#') && r+1 < S && grid[r+1][c] != '#') { int l = 0; while (r+l < S && grid[r+l][c] != '#') { cellSlot[r+l][c][1] = ns; l++; } slots[ns++] = (Slot){r,c,1,0,l}; }
  }
}

static int filled[200]; static int slotWord[200];

// count candidates for slot; optionally write bitset
static int candidates(int s, uint64_t *out) {
  Slot *sl = &slots[s]; int L = sl->len, W = words64[L];
  uint64_t tmp[MAXW/64+1]; uint64_t *bs = out ? out : tmp;
  int full = nlen[L] / 64, rem = nlen[L] % 64;
  for (int i = 0; i < W; i++) bs[i] = i < full ? ~0ULL : (i == full && rem ? (1ULL << rem) - 1 : 0ULL);
  for (int k = 0; k < L; k++) { char ch = grid[sl->r + sl->dr*k][sl->c + sl->dc*k]; if (ch >= 'A' && ch <= 'Z') { uint64_t *b = idx[L][k][ch-'A']; for (int i = 0; i < W; i++) bs[i] &= b[i]; } }
  int n = 0; for (int i = 0; i < W; i++) n += __builtin_popcountll(bs[i]);
  return n;
}

static int solve(int depth) {
  if (clock() > deadline) return 0;
  nodes++;
  int best = -1, bestN = 1 << 30;
  for (int s = 0; s < ns; s++) if (!filled[s]) {
    int n = candidates(s, NULL);
    if (n == 0) return 0;
    if (n < bestN) { bestN = n; best = s; }
  }
  if (best < 0) return 1;
  Slot *sl = &slots[best]; int L = sl->len, W = words64[L];
  uint64_t *bs = malloc(sizeof(uint64_t) * W); candidates(best, bs);
  char save[MAXL]; for (int k = 0; k < L; k++) save[k] = grid[sl->r + sl->dr*k][sl->c + sl->dc*k];
  int tried = 0;
  // Collect candidates, keep frequency order but jitter it so restarts explore differently
  int cand[4096]; int nc = 0;
  for (int i = 0; i < W && nc < 4096; i++) { uint64_t m = bs[i]; while (m && nc < 4096) { int b = __builtin_ctzll(m); m &= m - 1; int wi = bylen[L][i*64 + b]; if (!usedWord[wi]) cand[nc++] = wi; } }
  for (int i = 0; i < nc; i++) { int j = i + rnd(nc - i < 6 ? nc - i : 6); int t = cand[i]; cand[i] = cand[j]; cand[j] = t; }
  for (int ci = 0; ci < nc && tried < CAP; ci++) { { int wi = cand[ci]; tried++;
      for (int k = 0; k < L; k++) grid[sl->r + sl->dr*k][sl->c + sl->dc*k] = words[wi][k];
      usedWord[wi] = 1; filled[best] = 1; slotWord[best] = wi;
      // mark slots that became fully filled implicitly
      if (solve(depth + 1)) { free(bs); return 1; }
      usedWord[wi] = 0; filled[best] = 0;
      for (int k = 0; k < L; k++) grid[sl->r + sl->dr*k][sl->c + sl->dc*k] = save[k];
      if (clock() > deadline) { free(bs); return 0; } } }
  free(bs); return 0;
}

int main(int argc, char **argv) {
  int N = atoi(argv[2]), blocks = atoi(argv[3]), tries = atoi(argv[4]); double secs = atof(argv[5]); srand(atoi(argv[6])); if (argc > 7) S = atoi(argv[7]); if (argc > 8) MAXRUN = atoi(argv[8]); if (argc > 9) CAP = atoi(argv[9]);
  FILE *f = fopen(argv[1], "r"); char buf[64];
  while (fgets(buf, sizeof buf, f) && nw < N) { buf[strcspn(buf, "\n")] = 0; int L = strlen(buf); if (L < 3 || L > 15) continue; words[nw++] = strdup(buf); }
  for (int i = 0; i < nw; i++) nlen[strlen(words[i])]++;
  for (int L = 3; L < MAXL; L++) { bylen[L] = malloc(sizeof(int) * (nlen[L] + 1)); words64[L] = (nlen[L] + 63) / 64 + 1; for (int k = 0; k < L; k++) for (int a = 0; a < 26; a++) idx[L][k][a] = calloc(words64[L], 8); }
  int cnt[MAXL] = {0};
  for (int i = 0; i < nw; i++) { int L = strlen(words[i]); int j = cnt[L]++; bylen[L][j] = i; for (int k = 0; k < L; k++) idx[L][k][words[i][k]-'A'][j/64] |= 1ULL << (j%64); }
  int ok = 0;
  for (int t = 0; t < tries; t++) {
    if (!makePattern(blocks)) { printf("no pattern\n"); ns = 0; continue; }
    buildSlots(); memset(filled, 0, sizeof filled); memset(usedWord, 0, sizeof usedWord); nodes = 0;
    deadline = clock() + (clock_t)(secs * CLOCKS_PER_SEC);
    int r = solve(0);
    ok += r;
    if (r) { printf("GRID "); for (int y = 0; y < S; y++) { for (int x = 0; x < S; x++) putchar(grid[y][x]); if (y < S-1) putchar('/'); } putchar('\n'); fflush(stdout); }
  }
  printf("N=%d blocks=%d solved %d/%d (slots=%d)\n", N, blocks, ok, tries, ns);
  return 0;
}
