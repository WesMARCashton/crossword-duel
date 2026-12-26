// Crossword Duel — client
(function () {
  const root = document.getElementById('app');
  const S = {
    user: null, clientId: null, view: 'loading', matches: [], stats: null, library: null,
    match: null, code: null, invite: null, opponents: [], board: null, boardPeriod: 'all', player: null, push: null, sel: null, dir: 'across', typed: '', flash: null, skew: 0, busy: false, error: null
  };
  let socket = null;

  // ---------- helpers ----------
  // Old Samsung browsers lack Array.prototype.flat
  function flatten(a) { return a.reduce((o, x) => o.concat(Array.isArray(x) ? flatten(x) : [x]), []); }
  function el(tag, attrs, kids) {
    const n = document.createElement(tag);
    Object.entries(attrs || {}).forEach(([k, v]) => {
      if (v == null || v === false) return;
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (k === 'style') n.setAttribute('style', v);
      else n.setAttribute(k, v === true ? '' : v);
    });
    flatten(Array.isArray(kids) ? kids : [kids]).forEach(k => { if (k == null || k === false) return; n.appendChild(typeof k === 'string' ? document.createTextNode(k) : k); });
    return n;
  }
  const api = async (url, opts) => {
    const r = await fetch(url, Object.assign({ credentials: 'same-origin', headers: { 'Content-Type': 'application/json' } }, opts || {}));
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.error || 'Request failed'), { status: r.status });
    return j;
  };
  const go = (path) => { if (location.pathname !== path) history.pushState({}, '', path); route(); };
  window.addEventListener('popstate', () => route());
  const toast = (text, kind) => { S.flash = { text, kind, at: Date.now() }; render(); setTimeout(() => { if (S.flash && Date.now() - S.flash.at > 2400) { S.flash = null; render(); } }, 2600); };
  const modeLabel = (m) => m.mode === 'solo' ? 'Solo' : m.mode === 'live' ? `Live \u00b7 ${m.turnSeconds}s turns` : 'Free play';
  const fmtTime = (ms) => { const t = Math.floor((ms || 0) / 1000), h = Math.floor(t / 3600), mi = Math.floor(t % 3600 / 60), se = t % 60; return (h ? h + ':' + (mi < 10 ? '0' : '') : '') + mi + ':' + (se < 10 ? '0' : '') + se; };
  const retryLabel = (n) => n ? `${n} retr${n === 1 ? 'y' : 'ies'} per turn` : 'No retries';
  const SIZE_NAMES = { mini: 'Mini (5\u20137)', mid: 'Mid-size (9\u201312)', full: 'Full (15\u00d715)', any: 'Any size' };

  // ---------- boot ----------
  async function boot() {
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
    const [cfg, me] = await Promise.all([api('/api/config').catch(() => ({})), api('/api/me').catch(() => ({}))]);
    S.clientId = cfg.googleClientId; S.user = me.user || null;
    const q = new URLSearchParams(location.search);
    if (q.get('signin') === 'failed') S.error = 'Sign-in didn\u2019t work. Try again.';
    if (q.get('signin')) {
      const back = localStorage.getItem('xwd_after_signin');
      localStorage.removeItem('xwd_after_signin');
      history.replaceState({}, '', back && S.user ? back : '/');
    }
    if (S.user) { connect(); refreshPush().then(() => { if (S.view === 'home') render(); }); }
    route();
  }

  function connect() {
    if (socket) return;
    socket = io({ transports: ['websocket', 'polling'] });
    socket.on('match', (m) => {
      if (S.code !== m.code) return;
      const prev = S.match;
      if (prev && prev.code === m.code && prev.rematch && !m.rematch) m.rematch = prev.rematch;
      if (m.status === 'done' && (!prev || prev.status !== 'done')) setTimeout(refreshMatch, 300);
      S.match = m; S.skew = m.serverNow - Date.now();
      if (S.sel && m.filled[S.sel]) { S.sel = null; S.typed = ''; }
      if (prev && prev.turn !== m.you && m.turn === m.you && m.status === 'active') { buzz(); }
      render();
    });
    socket.on('match_deleted', (d) => { if (S.code === d.code) { toast(`${d.by} deleted this match`, 'warn'); go('/'); } });
    socket.on('matches_changed', () => { if (S.view === 'home') loadHome(); if (S.view === 'match' && S.match && S.match.status === 'done') refreshMatch(); });
    document.addEventListener('visibilitychange', () => socket.emit('visible', !document.hidden));
    socket.on('connect', () => { socket.emit('visible', !document.hidden); if (S.code && S.view === 'match') socket.emit('watch', { code: S.code }); });
  }
  // ---------- notifications ----------
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  function b64ToBytes(b64) { const p = '='.repeat((4 - b64.length % 4) % 4); const raw = atob((b64 + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from([...raw].map(c => c.charCodeAt(0))); }
  async function pushStatus() {
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return isIOS && !standalone ? 'ios-install' : 'unsupported';
    if (Notification.permission === 'denied') return 'denied';
    try { const reg = await navigator.serviceWorker.ready; const sub = await reg.pushManager.getSubscription(); return sub ? 'on' : 'off'; } catch (e) { return 'off'; }
  }
  async function enablePush() {
    const { key } = await api('/api/push/key');
    if (!key) { toast('Notifications aren\u2019t set up on the server yet', 'warn'); return; }
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') { S.push = 'denied'; render(); return; }
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) });
    await api('/api/push/subscribe', { method: 'POST', body: JSON.stringify({ sub }) });
    S.push = 'on'; toast('Notifications on', 'good'); render();
  }
  async function disablePush() {
    const reg = await navigator.serviceWorker.ready; const sub = await reg.pushManager.getSubscription();
    if (sub) { await api('/api/push/unsubscribe', { method: 'POST', body: JSON.stringify({ endpoint: sub.endpoint }) }).catch(() => {}); await sub.unsubscribe(); }
    S.push = 'off'; render();
  }
  async function refreshPush() {
    S.push = await pushStatus();
    if (S.push === 'on') { try { const reg = await navigator.serviceWorker.ready; const sub = await reg.pushManager.getSubscription(); if (sub) api('/api/push/subscribe', { method: 'POST', body: JSON.stringify({ sub }) }).catch(() => {}); } catch (e) { /* ignore */ } }
  }

  const buzz = () => { try { navigator.vibrate && navigator.vibrate([80, 50, 80]); } catch (e) { /* ignore */ } };

  async function route() {
    const p = location.pathname;
    S.error = S.error || null;
    if (!S.user) { S.view = 'signin'; if (p.startsWith('/m/')) localStorage.setItem('xwd_after_signin', p); return render(); }
    const m = p.match(/^\/m\/([A-Za-z0-9]{4,8})/);
    if (m) return openMatch(m[1].toUpperCase());
    if (p === '/new') { S.view = 'new'; S.library = S.library || await api('/api/library').catch(() => null); return render(); }
    if (p === '/join') { S.view = 'join'; return render(); }
    if (p === '/stats') { S.view = 'stats'; render(); S.stats = await api('/api/stats').catch(() => S.stats); return render(); }
    if (p === '/leaderboard') { S.view = 'board'; render(); return loadBoard(); }
    const pm = p.match(/^\/p\/(\d+)/);
    if (pm) { S.view = 'player'; S.player = null; render(); S.player = await api('/api/players/' + pm[1]).catch(e => ({ error: e.message })); return render(); }
    S.view = 'home'; S.code = null; S.match = null;
    render(); loadHome();
  }

  async function loadHome() {
    try {
      const [ms, st, op] = await Promise.all([api('/api/matches'), api('/api/stats'), api('/api/opponents')]);
      S.matches = ms.matches; S.stats = st; S.opponents = op.opponents;
      const n = S.matches.filter(m => m.yourTurn || m.status === 'challenge').length;
      document.title = (n ? `(${n}) ` : '') + 'Crossword Duel';
      try { if (navigator.setAppBadge) n ? navigator.setAppBadge(n) : navigator.clearAppBadge(); } catch (e) { /* ignore */ }
    } catch (e) { if (e.status === 401) { S.user = null; } }
    if (S.view === 'home' || S.view === 'signin') render();
  }

  async function loadBoard() {
    S.board = await api('/api/leaderboard?period=' + S.boardPeriod).catch(() => ({ players: [] }));
    render();
  }
  async function refreshMatch() {
    try { const r = await api('/api/matches/' + S.code); if (r.match) { S.match = r.match; render(); } } catch (e) { /* ignore */ }
  }

  async function openMatch(code) {
    S.code = code; S.sel = null; S.typed = ''; S.invite = null;
    try {
      const r = await api('/api/matches/' + code);
      if (r.invite) { S.invite = r.invite; S.view = 'invite'; S.match = null; return render(); }
      S.match = r.match; S.skew = r.match.serverNow - Date.now(); S.view = 'match';
      render();
      socket && socket.emit('watch', { code });
    } catch (e) { S.error = e.message; S.view = 'home'; history.replaceState({}, '', '/'); render(); loadHome(); }
  }

  // ---------- views ----------
  function header(extra) {
    return el('header', { class: 'top' }, [
      el('a', { class: 'brand', href: '/', onclick: (e) => { e.preventDefault(); go('/'); } }, [el('span', { class: 'brand-mark' }), 'Crossword Duel']),
      extra || null
    ]);
  }

  function signinView() {
    const box = el('div', { class: 'gsi-box' });
    if (S.clientId) {
      const sc = document.createElement('script');
      sc.src = 'https://accounts.google.com/gsi/client'; sc.async = true;
      sc.onload = () => {
        try {
          google.accounts.id.initialize({ client_id: S.clientId, ux_mode: 'redirect', login_uri: location.origin + '/auth/google' });
          google.accounts.id.renderButton(box, { theme: 'filled_black', size: 'large', shape: 'pill', text: 'signin_with', width: 280 });
        } catch (e) { /* ignore */ }
      };
      document.head.appendChild(sc);
    }
    return el('main', { class: 'screen center' }, [
      el('div', { class: 'hero-grid', 'aria-hidden': 'true' }, heroCells()),
      el('h1', { class: 'display', text: 'Crossword Duel' }),
      el('p', { class: 'lede', text: 'Same puzzle. Two players. Every word you get right is worth its length in points. Miss and your turn is over.' }),
      S.clientId ? box : el('p', { class: 'muted', text: 'Sign-in isn\u2019t set up on this server yet.' }),
      S.error ? el('p', { class: 'error', text: S.error }) : null,
      localStorage.getItem('xwd_after_signin') ? el('p', { class: 'muted', text: 'Sign in to accept your invite.' }) : null
    ]);
  }
  function heroCells() {
    const pat = ['....#', '.#.#.', '.....', '.#.#.', '#....'];
    const out = [];
    for (let r = 0; r < 5; r++) for (let c = 0; c < 5; c++) {
      const ch = (pat[r] || '')[c] || '#';
      out.push(el('div', { class: 'hc' + (ch === '#' ? ' blk' : '') + ((r + c) % 4 === 0 && ch !== '#' ? ' me' : (r * c) % 5 === 3 && ch !== '#' ? ' them' : '') }));
    }
    return out;
  }

  function homeView() {
    const mine = S.matches || [];
    const yourTurn = mine.filter(m => m.status === 'active' && m.yourTurn && !m.solo);
    const theirTurn = mine.filter(m => m.status === 'active' && !m.yourTurn && !m.solo);
    const waiting = mine.filter(m => m.status === 'waiting');
    const done = mine.filter(m => m.status === 'done').slice(0, 10);
    const challenges = mine.filter(m => m.status === 'challenge');
    const solos = mine.filter(m => m.solo && m.status === 'active');
    const soloCard = (m) => el('button', { class: 'mcard solo', onclick: () => go('/m/' + m.code) }, [
      el('div', { class: 'mcard-top' }, [el('b', { text: 'Solo puzzle' }), el('span', { class: 'tag', text: m.status === 'done' ? (m.gaveUp ? 'Ended' : 'Solved') : 'In progress' })]),
      el('div', { class: 'mcard-sub', text: `${fmtTime(m.activeMs)} \u00b7 ${m.mistakes} mistake${m.mistakes === 1 ? '' : 's'}` })
    ]);
    const card = (m) => m.solo ? soloCard(m) : el('button', { class: 'mcard' + (m.yourTurn || m.status === 'challenge' ? ' hot' : ''), onclick: () => go('/m/' + m.code) }, [
      el('div', { class: 'mcard-top' }, [
        el('b', { text: m.status === 'challenge' ? `${m.opponent} ${m.rematch ? 'wants a rematch' : 'challenged you'}` : m.opponent ? 'vs ' + m.opponent : 'Waiting for opponent' }),
        el('span', { class: 'tag', text: m.status === 'challenge' ? 'Accept?' : m.status === 'done' ? ({ won: 'Won', lost: 'Lost', draw: 'Draw' })[m.result] : m.yourTurn ? 'Your turn' : m.status === 'waiting' ? (m.invitee ? 'Challenge sent' : 'Invite sent') : 'Their turn' })
      ]),
      el('div', { class: 'mcard-sub', text: (m.status === 'challenge' || m.status === 'waiting' ? (m.invitee || m.status === 'challenge' ? '' : `Code ${m.code} \u00b7 `) : `${m.you} \u2013 ${m.them} \u00b7 `) + modeLabel(m) })
    ]);
    const section = (title, list) => list.length ? el('section', {}, [el('h3', { class: 'sec', text: title }), ...list.map(card)]) : null;
    const st = S.stats;
    return el('main', { class: 'screen' }, [
      header(el('button', { class: 'link', text: 'Sign out', onclick: async () => { await api('/auth/logout', { method: 'POST' }); location.href = '/'; } })),
      el('h2', { class: 'hello', text: `Hi ${S.user.name}` }),
      st ? el('button', { class: 'statline plain', onclick: () => go('/stats') }, [stat('Wins', st.wins), stat('Losses', st.losses), stat('Streak', st.streak)]) : null,
      el('div', { class: 'navrow' }, [
        el('button', { class: 'chip', text: '\ud83d\udcca My stats', onclick: () => go('/stats') }),
        el('button', { class: 'chip', text: '\ud83c\udfc6 Leaderboard', onclick: () => go('/leaderboard') })
      ]),
      pushCard(),
      el('div', { class: 'actions' }, [
        el('button', { class: 'primary', text: 'New match', onclick: () => go('/new') }),
        el('button', { class: 'secondary', text: 'Join with a code', onclick: () => go('/join') })
      ]),
      S.error ? el('p', { class: 'error', text: S.error }) : null,
      section('Challenges', challenges),
      section('Your turn', yourTurn),
      section('Solo in progress', solos),
      section('Waiting on them', theirTurn),
      section('Invites out', waiting),
      section('Finished', done),
      (S.opponents || []).length ? el('section', {}, [el('h3', { class: 'sec', text: 'Challenge someone you\u2019ve played' }), el('div', { class: 'chips' }, S.opponents.map(o => el('button', { class: 'chip', text: o.name, onclick: () => { NEW.opponent = o; go('/new'); } })))]) : null,
      !mine.length ? el('p', { class: 'muted center-text', text: 'No matches yet. Start one and send the link to someone.' }) : null
    ]);
  }

  function pushCard() {
    const st = S.push;
    if (!st || st === 'on' || st === 'unsupported') return st === 'on' ? el('div', { class: 'pushline' }, [el('span', { text: '\ud83d\udd14 Notifications on' }), el('button', { class: 'link', text: 'Turn off', onclick: () => disablePush() })]) : null;
    if (st === 'ios-install') return el('div', { class: 'pushcard' }, [el('b', { text: '\ud83d\udd14 Get "your move" alerts' }), el('div', { class: 'hint', text: 'On iPhone: tap Share \u2192 Add to Home Screen, open Crossword Duel from there, then turn notifications on.' })]);
    if (st === 'denied') return el('div', { class: 'pushcard' }, [el('b', { text: '\ud83d\udd15 Notifications are blocked' }), el('div', { class: 'hint', text: 'Allow them for this site in your browser or phone settings.' })]);
    return el('div', { class: 'pushcard' }, [
      el('div', {}, [el('b', { text: '\ud83d\udd14 Get "your move" alerts' }), el('div', { class: 'hint', text: 'Know when it\u2019s your turn, when someone challenges you, and how matches end.' })]),
      el('button', { class: 'primary', text: 'Turn on', onclick: () => enablePush().catch(e => toast(e.message, 'warn')) })
    ]);
  }

  function statsBlock(st) {
    return el('div', { class: 'statgrid' }, [
      stat('Played', st.played), stat('Win %', st.winPct + '%'), stat('Wins', st.wins), stat('Losses', st.losses),
      stat('Draws', st.draws), stat('Streak', st.streak), stat('Best streak', st.bestStreak), stat('Avg score', st.avg),
      stat('Best score', st.bestScore), stat('Words solved', st.wordsSolved),
      stat('Live W\u2013L', `${st.live.w}\u2013${st.live.l}`), stat('Free play W\u2013L', `${st.free.w}\u2013${st.free.l}`)
    ]);
  }
  function statsView() {
    const st = S.stats;
    return el('main', { class: 'screen' }, [
      header(), el('h2', { text: 'My stats' }),
      !st ? el('p', { class: 'muted', text: 'Loading\u2026' }) : el('div', {}, [
        statsBlock(st),
        st.bestWord ? el('div', { class: 'bestword' }, [el('span', { text: 'Biggest word: ' }), el('b', { text: st.bestWord.word }), el('span', { text: ` (+${st.bestWord.pts})` })]) : null,
        st.solo ? el('div', {}, [
          el('h3', { class: 'sec', text: 'Solo' }),
          el('div', { class: 'statgrid' }, [stat('Solved', st.solo.finished), stat('Ended early', st.solo.endedEarly), stat('Avg mistakes', st.solo.avgMistakes),
            stat('Best mini', st.solo.best.mini != null ? fmtTime(st.solo.best.mini) : '\u2013'), stat('Best mid', st.solo.best.mid != null ? fmtTime(st.solo.best.mid) : '\u2013'), stat('Best full', st.solo.best.full != null ? fmtTime(st.solo.best.full) : '\u2013')])
        ]) : null,
        el('h3', { class: 'sec', text: 'Head to head' }),
        st.vs && st.vs.length ? el('div', {}, st.vs.map(v => el('button', { class: 'row', onclick: () => go('/p/' + v.id) }, [el('b', { text: v.name }), el('span', { text: `${v.w}\u2013${v.l}${v.d ? '\u2013' + v.d : ''}` })]))) : el('p', { class: 'muted', text: 'Finish a match to start your record.' })
      ])
    ]);
  }
  function boardView() {
    const b = S.board;
    const tab = (k, label) => el('button', { class: S.boardPeriod === k ? 'on' : '', text: label, onclick: () => { S.boardPeriod = k; S.board = null; render(); loadBoard(); } });
    return el('main', { class: 'screen' }, [
      header(), el('h2', { text: 'Leaderboard' }),
      el('div', { class: 'seg' }, [tab('all', 'All time'), tab('month', 'This month')]),
      !b ? el('p', { class: 'muted', text: 'Loading\u2026' }) : !b.players.length ? el('p', { class: 'muted', text: 'No finished matches yet.' }) :
        el('div', { class: 'board' }, [
          el('div', { class: 'brow head' }, [el('span', { text: '#' }), el('span', { text: 'Player' }), el('span', { text: 'W\u2013L' }), el('span', { text: 'Win %' }), el('span', { text: 'Pts' })]),
          ...b.players.map((p, i) => el('button', { class: 'brow' + (p.you ? ' you' : ''), onclick: () => go('/p/' + p.id) }, [
            el('span', { text: String(i + 1) }), el('b', { text: p.name }), el('span', { text: `${p.wins}\u2013${p.losses}` }), el('span', { text: p.winPct + '%' }), el('span', { text: String(p.points) })
          ]))
        ])
    ]);
  }
  function playerView() {
    const d = S.player;
    if (!d) return el('main', { class: 'screen' }, [header(), el('p', { class: 'muted', text: 'Loading\u2026' })]);
    if (d.error) return el('main', { class: 'screen' }, [header(), el('p', { class: 'error', text: d.error })]);
    const me = d.player.id === S.user.id;
    return el('main', { class: 'screen' }, [
      header(), el('h2', { text: d.player.name + (me ? ' (you)' : '') }),
      statsBlock(d.stats),
      d.stats.bestWord ? el('div', { class: 'bestword' }, [el('span', { text: 'Biggest word: ' }), el('b', { text: d.stats.bestWord.word }), el('span', { text: ` (+${d.stats.bestWord.pts})` })]) : null,
      !me ? el('div', { class: 'h2h' }, [el('div', { class: 'sec', text: 'You vs ' + d.player.name }), el('div', { class: 'h2h-score', text: `${d.vsYou.youWon} \u2013 ${d.vsYou.theyWon}` + (d.vsYou.draws ? ` (${d.vsYou.draws} draw${d.vsYou.draws > 1 ? 's' : ''})` : '') })]) : null,
      !me ? el('button', { class: 'primary big', text: `Challenge ${d.player.name}`, onclick: () => { NEW.opponent = { id: d.player.id, name: d.player.name }; go('/new'); } }) : null
    ]);
  }
  const stat = (k, v) => el('div', { class: 'stat' }, [el('b', { text: String(v) }), el('span', { text: k })]);

  const NEW = { mode: 'free', turnSeconds: 90, retries: 0, size: 'full' };
  function newView() {
    const counts = (S.library && S.library.counts) || {};
    const seg = (key, opts) => el('div', { class: 'seg' }, opts.map(([v, label, disabled]) => el('button', {
      class: NEW[key] === v ? 'on' : '', disabled: disabled ? true : null, text: label, onclick: () => { NEW[key] = v; render(); }
    })));
    return el('main', { class: 'screen' }, [
      header(),
      el('h2', { text: NEW.opponent ? `Challenge ${NEW.opponent.name}` : 'New match' }),
      NEW.opponent ? el('div', { class: 'hint' }, [`They\u2019ll get a notification and can accept from their home screen. `, el('button', { class: 'link', text: 'Use an invite link instead', onclick: () => { NEW.opponent = null; render(); } })]) : null,
      el('label', { class: 'field-label', text: 'Mode' }),
      seg('mode', NEW.opponent ? [['free', 'Free play'], ['live', 'Live (timed turns)']] : [['free', 'Free play'], ['live', 'Live (timed turns)'], ['solo', 'Solo']]),
      el('p', { class: 'hint', text: NEW.mode === 'solo' ? 'Just you and the puzzle. No turns, unlimited guesses. Wrong answers count as mistakes. Your time only runs while you\u2019re playing.' : NEW.mode === 'live' ? 'Both of you play at the same time. If the clock runs out, your turn passes.' : 'No clock. Take your turn whenever. Good for playing over a day or two.' }),
      NEW.mode === 'live' ? el('div', {}, [el('label', { class: 'field-label', text: 'Turn timer' }), seg('turnSeconds', [[30, '30s'], [60, '1m'], [90, '1m30'], [120, '2m'], [180, '3m'], [300, '5m']])]) : null,
      NEW.mode !== 'solo' ? el('div', {}, [
        el('label', { class: 'field-label', text: 'Retries per turn' }),
        seg('retries', [[0, 'Off'], [1, '1'], [2, '2'], [3, '3']]),
        el('p', { class: 'hint', text: NEW.retries ? `Miss a word and you can try again, up to ${NEW.retries} time${NEW.retries > 1 ? 's' : ''} in the same turn.` : 'One miss and your turn is over.' })
      ]) : null,
      el('label', { class: 'field-label', text: 'Puzzle size' }),
      seg('size', [['any', 'Any'], ['mini', `Mini (${counts.mini || 0})`, !counts.mini], ['mid', `Mid (${counts.mid || 0})`, !counts.mid], ['full', `Full (${counts.full || 0})`, !counts.full]]),
      S.error ? el('p', { class: 'error', text: S.error }) : null,
      el('button', {
        class: 'primary big', text: S.busy ? 'Creating\u2026' : NEW.mode === 'solo' ? 'Start solo puzzle' : NEW.opponent ? 'Send challenge' : 'Create & get invite link', disabled: S.busy || null, onclick: async () => {
          S.busy = true; S.error = null; render();
          try { const body = Object.assign({}, NEW, { opponent: NEW.opponent && NEW.mode !== 'solo' ? NEW.opponent.id : null }); const r = await api('/api/matches', { method: 'POST', body: JSON.stringify(body) }); S.busy = false; NEW.opponent = null; go('/m/' + r.code); }
          catch (e) { S.busy = false; S.error = e.message; render(); }
        }
      })
    ]);
  }

  function joinView() {
    const inp = el('input', { class: 'code-input', maxlength: '8', placeholder: 'CODE', autocapitalize: 'characters', autocomplete: 'off', spellcheck: 'false' });
    const submit = () => { const c = inp.value.trim().toUpperCase(); if (c) go('/m/' + c); };
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
    setTimeout(() => inp.focus(), 50);
    return el('main', { class: 'screen' }, [
      header(), el('h2', { text: 'Join a match' }), el('p', { class: 'hint', text: 'Type the code your opponent sent you.' }), inp,
      el('button', { class: 'primary big', text: 'Join', onclick: submit })
    ]);
  }

  function inviteView() {
    const i = S.invite;
    return el('main', { class: 'screen center' }, [
      header(),
      el('h2', { text: `${i.from} challenged you` }),
      el('div', { class: 'invite-meta' }, [
        el('div', { text: i.mode === 'live' ? `Live \u00b7 ${i.turnSeconds}s turns` : 'Free play (no clock)' }),
        el('div', { text: retryLabel(i.retries) }),
        el('div', { text: SIZE_NAMES[i.size] || '' })
      ]),
      S.error ? el('p', { class: 'error', text: S.error }) : null,
      el('button', {
        class: 'primary big', text: 'Accept & play', onclick: async () => {
          try { await api(`/api/matches/${i.code}/join`, { method: 'POST' }); openMatch(i.code); }
          catch (e) { S.error = e.message; render(); }
        }
      }),
      el('button', { class: 'link', text: 'Not now', onclick: () => go('/') }),
      el('button', { class: 'link danger', text: 'Decline', onclick: async () => { await api('/api/matches/' + i.code, { method: 'DELETE' }).catch(() => {}); go('/'); } })
    ]);
  }

  // ---------- the match ----------
  const P = () => S.match.puzzle;
  const entryById = (id) => P().entries.find(e => e.id === id);
  const cellsOf = (e) => Array.from({ length: e.len }, (_, i) => e.dir === 'across' ? [e.row, e.col + i] : [e.row + i, e.col]);
  function entryAt(r, c, dir) { return P().entries.find(e => e.dir === dir && cellsOf(e).some(([y, x]) => y === r && x === c)); }
  function patternOf(e) { return cellsOf(e).map(([r, c]) => (S.match.letters[r][c] || {}).ch || null); }
  const myTurn = () => S.match && S.match.status === 'active' && S.match.turn === S.match.you;
  const opp = () => (S.match.you === S.match.p1 ? S.match.p2 : S.match.p1);
  const nameOf = (uid) => uid === S.match.you ? 'You' : (S.match.names[uid] || 'Opponent');

  function selectEntry(e) {
    if (!e) return;
    S.sel = e.id; S.dir = e.dir;
    const pat = patternOf(e);
    S.typed = S.match.filled[e.id] ? '' : pat.map(ch => ch || '').join('').length === e.len ? '' : '';
    render();
    focusInput();
  }
  function focusInput() { setTimeout(() => { const i = document.getElementById('guess'); if (i && myTurn()) i.focus({ preventScroll: true }); }, 30); }

  function tapCell(r, c) {
    if (P().blocks[r][c]) return;
    const cur = S.sel && entryById(S.sel);
    const onCur = cur && cellsOf(cur).some(([y, x]) => y === r && x === c);
    let dir = onCur ? (S.dir === 'across' ? 'down' : 'across') : S.dir;
    let e = entryAt(r, c, dir) || entryAt(r, c, dir === 'across' ? 'down' : 'across');
    // Prefer an unsolved entry through this cell
    const alt = entryAt(r, c, e && e.dir === 'across' ? 'down' : 'across');
    if (e && S.match.filled[e.id] && alt && !S.match.filled[alt.id]) e = alt;
    selectEntry(e);
  }

  function submitGuess() {
    const e = S.sel && entryById(S.sel);
    if (!e || !myTurn()) return;
    const pat = patternOf(e);
    // Known letters fill themselves in: what you type goes into the blanks
    let word = '', k = 0;
    const typed = S.typed.toUpperCase().replace(/[^A-Z]/g, '');
    const full = typed.length === e.len;
    for (let i = 0; i < e.len; i++) word += full ? typed[i] : (pat[i] || typed[k++] || '');
    if (word.length !== e.len) { toast(`Needs ${e.len} letters`, 'warn'); return; }
    S.busy = true;
    socket.emit('guess', { code: S.code, entry: e.id, word }, (r) => {
      S.busy = false;
      if (!r || !r.ok) { toast((r && r.error) || 'Try again', 'warn'); return; }
      S.typed = '';
      if (r.result === 'correct') { toast(`+${r.points}! ${e.num}-${e.dir === 'across' ? 'Across' : 'Down'}`, 'good'); S.sel = null; }
      else if (r.result === 'miss') { toast(`Not it. Mistake #${r.mistakes}`, 'bad'); focusInput(); }
      else if (r.result === 'retry') { toast(`Nope. ${r.left} retr${r.left === 1 ? 'y' : 'ies'} left`, 'bad'); focusInput(); }
      else { toast('Wrong. Turn over.', 'bad'); S.sel = null; }
      render();
    });
  }

  function timerText() {
    const m = S.match;
    if (!m.deadline || m.status !== 'active') return '';
    const s = Math.max(0, Math.ceil((m.deadline - (Date.now() + S.skew)) / 1000));
    return Math.floor(s / 60) + ':' + (s % 60 < 10 ? '0' : '') + (s % 60);
  }
  setInterval(() => { const n = document.getElementById('clock'); if (n && S.match) { n.textContent = timerText(); const s = (S.match.deadline - (Date.now() + S.skew)) / 1000; n.classList.toggle('low', s < 10); } }, 250);

  function soloElapsed() {
    const so = S.match.solo; if (!so) return 0;
    if (S.match.status !== 'active' || !so.lastActive) return so.activeMs;
    return so.activeMs + Math.min(120000, Math.max(0, Date.now() + S.skew - so.lastActive));
  }
  setInterval(() => { const n = document.getElementById('soloclock'); if (n && S.match && S.match.solo) n.textContent = fmtTime(soloElapsed()); }, 500);
  function soloBoard() {
    const m = S.match;
    return el('div', { class: 'scoreboard solo' }, [
      el('div', { class: 'sb me' }, [el('div', { class: 'sb-name', text: 'Time' }), el('div', { id: 'soloclock', class: 'sb-pts', text: fmtTime(soloElapsed()) })]),
      el('div', { class: 'sb-mid' }, [el('div', { class: 'sb-left', text: `${m.remaining} letters left` })]),
      el('div', { class: 'sb them' }, [el('div', { class: 'sb-name', text: 'Mistakes' }), el('div', { class: 'sb-pts', text: String(m.solo.mistakes) })])
    ]);
  }
  function scoreboard() {
    if (S.match.mode === 'solo') return soloBoard();
    const m = S.match, o = opp();
    const box = (uid, cls) => el('div', { class: 'sb ' + cls + (m.status === 'active' && m.turn === uid ? ' turn' : '') }, [
      el('div', { class: 'sb-name', text: uid ? nameOf(uid) : 'Waiting\u2026' }),
      el('div', { class: 'sb-pts', text: String((m.scores || {})[uid] || 0) })
    ]);
    return el('div', { class: 'scoreboard' }, [
      box(m.you, 'me'),
      el('div', { class: 'sb-mid' }, [
        m.status === 'active' && m.deadline ? el('div', { id: 'clock', class: 'clock', text: timerText() }) : null,
        el('div', { class: 'sb-left', text: `${m.remaining} pts left` })
      ]),
      box(o, 'them')
    ]);
  }

  function gridView() {
    const m = S.match, p = P();
    const sel = S.sel && entryById(S.sel);
    const selCells = new Set(sel ? cellsOf(sel).map(([r, c]) => r + ',' + c) : []);
    const pat = sel ? patternOf(sel) : null;
    // Preview what's being typed into the blanks
    const preview = {};
    if (sel && myTurn()) {
      const typed = S.typed.toUpperCase().replace(/[^A-Z]/g, '');
      const full = typed.length === sel.len;
      let k = 0;
      cellsOf(sel).forEach(([r, c], i) => { const ch = full ? typed[i] : (pat[i] ? null : typed[k++]); if (ch && !pat[i]) preview[r + ',' + c] = ch; if (full && ch && pat[i] && ch !== pat[i]) preview[r + ',' + c] = ch; });
    }
    const g = el('div', { class: 'grid', style: `grid-template-columns: repeat(${p.width}, 1fr); --n:${Math.max(p.width, p.height)}` });
    for (let r = 0; r < p.height; r++) for (let c = 0; c < p.width; c++) {
      if (p.blocks[r][c]) { g.appendChild(el('div', { class: 'cell blk' })); continue; }
      const L = m.letters[r][c];
      const sol = m.solution && !L ? m.solution[r][c] : null;
      const key = r + ',' + c;
      const who = L ? (L.by === m.you ? 'me' : 'them') : '';
      g.appendChild(el('div', {
        class: 'cell' + (selCells.has(key) ? ' sel' : '') + (who ? ' ' + who : '') + (preview[key] ? ' ghost' : '') + (sol ? ' sol' : ''),
        onclick: () => tapCell(r, c)
      }, [
        p.numbers[r][c] ? el('span', { class: 'num', text: String(p.numbers[r][c]) }) : null,
        el('span', { class: 'ch', text: preview[key] || (L && L.ch) || sol || '' })
      ]));
    }
    return g;
  }

  function entryBar() {
    const m = S.match;
    const e = S.sel && entryById(S.sel);
    if (m.status !== 'active') return null;
    if (!myTurn()) return el('div', { class: 'bar wait' }, [el('div', { class: 'bar-clue', text: `${nameOf(m.turn)}\u2019s turn\u2026` }), e ? el('div', { class: 'bar-sub', text: `${e.num}-${e.dir === 'across' ? 'Across' : 'Down'}: ${e.clue}` }) : null]);
    if (!e) return el('div', { class: 'bar' }, [el('div', { class: 'bar-clue', text: 'Your turn: tap a square or a clue.' }), retriesPill()]);
    if (m.filled[e.id]) return el('div', { class: 'bar' }, [el('div', { class: 'bar-clue', text: `${e.num}-${e.dir === 'across' ? 'Across' : 'Down'}: ${e.clue}` }), el('div', { class: 'bar-sub', text: m.filled[e.id] === 'auto' ? 'Filled in by crossing words (no points)' : `Solved by ${nameOf(m.filled[e.id])}` })]);
    const pat = patternOf(e);
    const blanks = pat.filter(x => !x).length;
    const inp = el('input', { id: 'guess', class: 'guess', value: S.typed, maxlength: String(e.len), autocapitalize: 'characters', autocomplete: 'off', autocorrect: 'off', spellcheck: 'false', enterkeyhint: 'send', placeholder: pat.map(x => x || '_').join(' ') });
    inp.addEventListener('input', () => { S.typed = inp.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, e.len); updateGridPreview(); });
    inp.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') submitGuess(); });
    return el('div', { class: 'bar' }, [
      el('div', { class: 'bar-clue' }, [el('b', { text: `${e.num}-${e.dir === 'across' ? 'Across' : 'Down'} (${e.len}) ` }), e.clue]),
      el('div', { class: 'bar-sub', text: (m.mode === 'solo' ? '' : `Worth ${blanks} point${blanks === 1 ? '' : 's'} (only new letters count). `) + (blanks < e.len ? `Type the ${blanks} missing letter${blanks === 1 ? '' : 's'}, or the whole word.` : 'Type the whole word.') }),
      el('div', { class: 'bar-row' }, [inp, el('button', { class: 'primary', text: 'Submit', disabled: S.busy || null, onclick: submitGuess })]),
      retriesPill()
    ]);
  }
  function updateGridPreview() {
    // Light re-render of just the grid so the keyboard stays open
    const old = document.querySelector('.grid');
    if (old) old.replaceWith(gridView());
  }
  function retriesPill() {
    const m = S.match;
    if (!m.retries || !myTurn()) return null;
    return el('div', { class: 'retries', text: `${m.retriesLeft} of ${m.retries} retr${m.retries === 1 ? 'y' : 'ies'} left this turn` });
  }

  function clueLists() {
    const m = S.match;
    const list = (dir) => el('div', { class: 'clues' }, [
      el('h4', { text: dir === 'across' ? 'Across' : 'Down' }),
      ...P().entries.filter(e => e.dir === dir).map(e => {
        const by = m.filled[e.id];
        return el('button', { class: 'clue' + (S.sel === e.id ? ' on' : '') + (by ? ' done ' + (by === 'auto' ? 'auto' : by === m.you ? 'me' : 'them') : ''), onclick: () => selectEntry(e) }, [
          el('span', { class: 'cn', text: String(e.num) }), el('span', { class: 'ct', text: e.clue }), el('span', { class: 'cl', text: by ? '' : m.mode === 'solo' ? String(e.len) : String(patternOf(e).filter(x => !x).length) + ' pt' })
        ]);
      })
    ]);
    return el('div', { class: 'cluecols' }, [list('across'), list('down')]);
  }

  function logLines() {
    const m = S.match;
    const label = (id) => { const e = entryById(id); return e ? `${e.num}-${e.dir === 'across' ? 'Across' : 'Down'}` : id; };
    const lines = m.log.slice().reverse().slice(0, 6).map(l => {
      const who = nameOf(l.by);
      const t = { start: `${who} ${l.by === m.you ? 'go' : 'goes'} first.`, correct: `${who} solved ${label(l.entry)} (+${l.points})`, retry: `${who} missed ${label(l.entry)}, retrying`, wrong: `${who} missed ${label(l.entry)}. Turn over.`, pass: `${who} passed.`, timeout: `${who} ran out of time.`, end: l.reason === 'resigned' ? `${who} resigned.` : 'Puzzle complete!' }[l.kind];
      return t ? el('li', { text: t }) : null;
    });
    return el('ul', { class: 'log' }, lines);
  }

  function waitingView() {
    const m = S.match;
    const link = location.origin + '/m/' + m.code;
    return el('main', { class: 'screen center' }, [
      header(),
      el('h2', { text: m.invitee ? `Waiting for ${m.names[m.invitee] || 'them'}` : 'Invite your opponent' }),
      el('p', { class: 'hint', text: m.invitee ? 'They\u2019ve been notified. The match starts the moment they accept. You can also send them the link.' : 'Send them this link. The match starts the moment they accept.' }),
      el('div', { class: 'invite-code', text: m.code }),
      el('div', { class: 'invite-link', text: link }),
      el('div', { class: 'actions' }, [
        navigator.share ? el('button', { class: 'primary', text: 'Share link', onclick: () => navigator.share({ title: 'Crossword Duel', text: `${S.user.name} challenged you to a crossword duel`, url: link }).catch(() => {}) }) : null,
        el('button', { class: 'secondary', text: 'Copy link', onclick: () => { navigator.clipboard.writeText(link).then(() => toast('Copied', 'good')); } })
      ]),
      el('div', { class: 'invite-meta' }, [el('div', { text: modeLabel(m) }), el('div', { text: retryLabel(m.retries) }), el('div', { text: SIZE_NAMES[m.puzzle.size] })]),
      el('button', { class: 'link', text: 'Cancel invite', onclick: async () => { await api('/api/matches/' + m.code, { method: 'DELETE' }).catch(() => {}); go('/'); } })
    ]);
  }

  function rematchButton() {
    const m = S.match, r = m.rematch, o = nameOf(opp());
    if (r && r.started) return el('button', { class: 'primary', text: 'Go to the rematch', onclick: () => go('/m/' + r.code) });
    if (r && r.mine) return el('div', { class: 'hint', text: `Rematch sent. Waiting for ${o} to accept\u2026` });
    if (r && !r.mine) return el('button', { class: 'primary', text: `${o} wants a rematch: Accept`, onclick: async () => { try { await api(`/api/matches/${r.code}/join`, { method: 'POST' }); go('/m/' + r.code); } catch (e) { toast(e.message, 'warn'); } } });
    return el('button', { class: 'primary', text: '\u21bb Rematch', onclick: async () => {
      try {
        const out = await api(`/api/matches/${m.code}/rematch`, { method: 'POST' });
        if (out.accept) { await api(`/api/matches/${out.code}/join`, { method: 'POST' }); go('/m/' + out.code); }
        else { m.rematch = { code: out.code, mine: true }; render(); }
      } catch (e) { toast(e.message, 'warn'); }
    } });
  }

  function matchView() {
    const m = S.match;
    if (m.status === 'waiting') return waitingView();
    const banner = m.status === 'done' && m.mode === 'solo' ? el('div', { class: 'banner ' + (m.solo.gaveUp ? 'draw' : 'win') }, [
      el('div', { class: 'banner-big', text: m.solo.gaveUp ? 'Puzzle ended' : 'Solved!' }),
      el('div', { text: `${fmtTime(m.solo.activeMs)} \u00b7 ${m.solo.mistakes} mistake${m.solo.mistakes === 1 ? '' : 's'}` + (m.solo.gaveUp ? ' \u00b7 answers revealed in grey' : '') }),
      el('button', { class: 'primary', text: 'Next solo puzzle', onclick: async () => { try { const out = await api(`/api/matches/${m.code}/rematch`, { method: 'POST' }); go('/m/' + out.code); } catch (e) { toast(e.message, 'warn'); } } })
    ]) : m.status === 'done' ? el('div', { class: 'banner ' + (m.winner === m.you ? 'win' : m.winner ? 'lose' : 'draw') }, [
      el('div', { class: 'banner-big', text: m.winner === m.you ? 'You win!' : m.winner ? `${nameOf(m.winner)} wins` : 'It\u2019s a draw' }),
      el('div', { text: `${m.scores[m.you] || 0} \u2013 ${m.scores[opp()] || 0}` }),
      m.best ? el('div', { class: 'banner-sub', text: [[m.you, 'Your'], [opp(), `${nameOf(opp())}\u2019s`]].filter(([u]) => m.best[u]).map(([u, who]) => `${who} biggest word: ${m.best[u].word} (+${m.best[u].pts})`).join(' \u00b7 ') }) : null,
      rematchButton()
    ]) : null;
    return el('main', { class: 'screen game' }, [
      header(el('span', { class: 'mode-pill', text: modeLabel(m) + (m.retries ? ` \u00b7 ${m.retries} retr${m.retries === 1 ? 'y' : 'ies'}` : '') })),
      scoreboard(),
      banner,
      entryBar(),
      gridView(),
      m.status === 'active' && myTurn() && m.mode !== 'solo' ? el('div', { class: 'turn-actions' }, [el('button', { class: 'link', text: 'Pass my turn', onclick: () => socket.emit('pass', { code: S.code }, () => { S.sel = null; render(); }) })]) : null,
      clueLists(),
      m.mode !== 'solo' ? logLines() : null,
      el('div', { class: 'foot' }, [
        el('span', { class: 'muted' }, [`${P().title} \u00b7 ${P().author}`, P().source ? el('a', { href: P().source, target: '_blank', rel: 'noopener', text: ` \u00b7 ${P().license}` }) : (P().license && P().license !== 'Original' ? ' \u00b7 ' + P().license : '')]),
        m.status === 'active' && m.mode === 'solo' ? el('button', { class: 'link danger', text: 'End puzzle & show answers', onclick: () => { if (confirm('End this puzzle and reveal the answers?')) socket.emit('giveup', { code: S.code }); } }) :
        m.status === 'active' ? el('button', { class: 'link danger', text: 'Resign', onclick: () => { if (confirm('Resign this match? Your opponent wins.')) socket.emit('resign', { code: S.code }); } }) : el('button', { class: 'primary', text: 'New match', onclick: () => go('/new') })
      ]),
      el('div', { class: 'foot' }, [
        el('span'),
        el('button', { class: 'link danger', text: 'Delete match', onclick: async () => {
          if (!confirm('Delete this match for both players? It won\u2019t count in anyone\u2019s stats. This can\u2019t be undone.')) return;
          try { await api('/api/matches/' + S.code, { method: 'DELETE' }); toast('Match deleted', 'good'); go('/'); } catch (e) { toast(e.message, 'warn'); }
        } })
      ])
    ]);
  }

  function render() {
    const active = document.activeElement && document.activeElement.id === 'guess';
    root.innerHTML = '';
    const v = { stats: statsView, board: boardView, player: playerView, loading: () => el('main', { class: 'screen center' }, [el('p', { class: 'muted', text: 'Loading\u2026' })]), signin: signinView, home: homeView, new: newView, join: joinView, invite: inviteView, match: () => S.match ? matchView() : null }[S.view];
    const node = v && v();
    if (node) root.appendChild(node);
    if (S.flash) root.appendChild(el('div', { class: 'toast ' + (S.flash.kind || ''), text: S.flash.text }));
    if (active) focusInput();
  }

  boot();
})();
