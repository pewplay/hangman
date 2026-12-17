// Hangman by PewPlay — zero-bar notebook HUD (mode top-left, big
// scoreboard top-centre, red fullscreen top-right also in the menu,
// mini ping bottom-left online only). Original word bank and levels,
// revised shell: vs Computer (it hides the word), 2 players on one
// device (hide a word, guess, swap), Online lobby. Turn-based, so no
// pewplay-net.js / latency rule 4a and no lag-test: a guess is one
// reliable event. Online the setter of each round arbitrates that
// round and the word never leaves the setter's device until the
// reveal at round end; the guesser only ever receives the category,
// the length, the revealed letters and the wrong count.
(function () {
  'use strict';
  var GAME_ID = 'hangman';
  var BANK = {
    Animals: 'ELEPHANT GIRAFFE KANGAROO PENGUIN CROCODILE BUTTERFLY SQUIRREL HEDGEHOG FLAMINGO OCTOPUS CHEETAH GORILLA PANTHER RACCOON TORTOISE',
    Food: 'SPAGHETTI SANDWICH PANCAKES AVOCADO BROCCOLI CHOCOLATE PINEAPPLE STRAWBERRY BURRITO DUMPLING LASAGNA PRETZEL MUFFIN POPCORN',
    Countries: 'ARGENTINA AUSTRALIA CANADA EGYPT FINLAND GERMANY ICELAND INDONESIA JAPAN KENYA MEXICO NORWAY PORTUGAL VIETNAM BRAZIL',
    Sports: 'BASKETBALL VOLLEYBALL BADMINTON SWIMMING GYMNASTICS SKATEBOARD MARATHON WRESTLING SNOWBOARD TRIATHLON FENCING BOWLING',
    Science: 'MOLECULE GRAVITY TELESCOPE ELECTRON MAGNET OXYGEN VOLCANO FOSSIL BACTERIA ENERGY CRYSTAL GALAXY EQUATION PROTEIN',
    Home: 'KITCHEN BLANKET WARDROBE CUPBOARD BATHTUB STAIRCASE CURTAIN PILLOW LANTERN CHIMNEY DOORBELL BOOKSHELF CARPET MIRROR',
    Jobs: 'ARCHITECT ASTRONAUT CARPENTER ELECTRICIAN FIREFIGHTER JOURNALIST LIBRARIAN MECHANIC MUSICIAN PHOTOGRAPHER SCIENTIST VETERINARIAN',
    Nature: 'WATERFALL RAINFOREST THUNDERSTORM GLACIER LIGHTNING SUNFLOWER MOUNTAIN HURRICANE MEADOW CANYON AVALANCHE LAGOON'
  };
  var CATS = Object.keys(BANK);
  var LEVELS = ['Easy', 'Normal', 'Hard'];
  var LIVES = [8, 6, 5];
  var DUEL_LIVES = 6, TARGET = 50;
  var ROWS = ['ABCDEFGHI', 'JKLMNOPQR', 'STUVWXYZ'];

  /* ---------- storage (old keys kept: level/streak/bestStreak/wins/muted) ---------- */
  function store(k, v) {
    try {
      if (v === undefined) {
        var raw = localStorage.getItem(GAME_ID + ':' + k);
        return raw === null ? null : JSON.parse(raw);
      }
      localStorage.setItem(GAME_ID + ':' + k, JSON.stringify(v));
    } catch (e) {}
    return v;
  }

  /* ---------- sound (from code) ---------- */
  var muted = store('muted') === true;
  var audio = null;
  function tone(f, d, type, vol, delay, slide) {
    if (muted) return;
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      if (audio.state === 'suspended') audio.resume();
      var t = audio.currentTime + (delay || 0);
      var o = audio.createOscillator(), g = audio.createGain();
      o.type = type || 'sine'; o.frequency.setValueAtTime(f, t);
      if (slide) o.frequency.exponentialRampToValueAtTime(slide, t + d);
      g.gain.setValueAtTime(vol || 0.08, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + d);
      o.connect(g); g.connect(audio.destination);
      o.start(t); o.stop(t + d + 0.02);
    } catch (e) {}
  }
  function sClick() { tone(520, 0.05, 'triangle', 0.05); }
  function sGood(n) { tone(520 + n * 80, 0.09, 'triangle', 0.12); }
  function sBad() { tone(200, 0.15, 'sawtooth', 0.07, 0, 140); }
  function sWin() { [523, 659, 784, 1047].forEach(function (f, i) { tone(f, 0.16, 'triangle', 0.09, i * 0.12); }); }
  function sLose() { [392, 330, 262].forEach(function (f, i) { tone(f, 0.2, 'triangle', 0.08, i * 0.15); }); }

  /* ---------- state ---------- */
  var lv = store('level');
  lv = (lv === 0 || lv === 1 || lv === 2) ? lv : 1;
  var mode = 'cpu';            // cpu | duo | online
  var playing = false, paused = false, panelOpen = false, panelKind = '';
  var timers = [];
  var S = null;
  var lastWords = [];
  var setCat = 'Animals', setWord = '', showWord = false;
  var room = null, mySlot = 0, seq = 0, appliedSeq = -1, gameNo = 0;
  var againMe = false, againPeer = false;
  var lastPeerSeen = 0, lastPeerBeat = 0, beatTimer = 0, waitingShown = false, hiddenSince = 0;

  function after(sec, fn) { timers.push({ t: sec, fn: fn }); }
  function pick(a) { return a[Math.floor(Math.random() * a.length)]; }
  function names() {
    if (mode === 'duo') return ['Player 1', 'Player 2'];
    if (mode === 'online') return mySlot === 0 ? ['You', 'Rival'] : ['Rival', 'You'];
    return ['You', 'Computer'];
  }
  function randomWord(cat) {
    var pool = BANK[cat].split(' ').filter(function (w) { return lastWords.indexOf(w) < 0; });
    if (mode === 'cpu' && lv === 0) {
      var short = pool.filter(function (w) { return w.length <= 8; });
      if (short.length) pool = short;
    }
    var w = pick(pool.length ? pool : BANK[cat].split(' '));
    lastWords.push(w); if (lastWords.length > 20) lastWords.shift();
    return w;
  }
  function newMatch(firstSetter) {
    return {
      phase: 'set', round: 1, setter: firstSetter, firstSetter: firstSetter,
      scores: [0, 0], word: null, cat: '', len: 0, revealed: [],
      guessed: [], wrong: 0, lives: DUEL_LIVES,
      roundWinner: -1, points: 0, over: false, winner: -1, reason: '', reveal: null
    };
  }
  function guesser() { return 1 - S.setter; }

  /* ---------- solo vs Computer (original game) ---------- */
  function startSolo() {
    S = newMatch(1);
    S.cat = pick(CATS);
    S.word = randomWord(S.cat);
    beginGuess(S.word, S.cat, LIVES[lv]);
    if (lv === 0) {           // Easy reveals one letter, as before
      var ch = pick(S.word.split(''));
      S.guessed.push(ch); revealLetter(ch);
    }
    store('played', (store('played') || 0) + 1);
  }
  function beginGuess(word, cat, lives) {
    S.word = word; S.cat = cat; S.len = word.length; S.lives = lives;
    S.revealed = word.split('').map(function () { return ''; });
    S.guessed = []; S.wrong = 0; S.phase = 'guess';
    S.roundWinner = -1; S.points = 0; S.reveal = null;
  }
  function revealLetter(ch) {
    var n = 0;
    S.word.split('').forEach(function (c, i) { if (c === ch) { S.revealed[i] = ch; n++; } });
    return n;
  }
  function solved() { return S.revealed.every(function (c) { return c !== ''; }); }

  function canGuess() {
    if (!playing || !S || S.phase !== 'guess' || panelOpen || paused) return false;
    if (mode === 'cpu' || mode === 'duo') return true;
    return guesser() === mySlot;
  }
  function guess(ch) {
    if (!canGuess() || S.guessed.indexOf(ch) >= 0) return;
    if (mode === 'online' && S.setter !== mySlot) {
      sendMsg({ k: 'guess', ch: ch, n: S.guessed.length, round: S.round, gameNo: gameNo });
      setResult('Guess sent…');
      return;
    }
    applyGuess(ch);
  }
  // Runs on the device that knows the word: solo, duo, online setter.
  function applyGuess(ch) {
    if (!S || S.phase !== 'guess' || !S.word || S.guessed.indexOf(ch) >= 0) return false;
    S.guessed.push(ch);
    if (S.word.indexOf(ch) >= 0) {
      var n = revealLetter(ch);
      sGood(n);
      setResult(ch + ' is in the word' + (n > 1 ? ' ×' + n : '') + '.');
      if (solved()) { endRound(guesser()); return true; }
    } else {
      S.wrong++;
      sBad();
      setResult('No ' + ch + '. ' + (S.lives - S.wrong) + ' guesses left.');
      shakeWord();
      if (S.wrong >= S.lives) { endRound(S.setter); return true; }
    }
    render();
    if (mode === 'online') broadcastState();
    return true;
  }
  function endRound(winner) {
    S.phase = 'roundover'; S.roundWinner = winner; S.reveal = S.word;
    S.revealed = S.word.split('');
    if (mode === 'cpu') {
      var streak = store('streak') || 0;
      if (winner === 0) {
        streak++;
        store('streak', streak);
        store('bestStreak', Math.max(store('bestStreak') || 0, streak));
        store('wins', (store('wins') || 0) + 1);
        sWin();
        setResult('Solved! Streak ' + streak + '.');
      } else {
        store('streak', 0);
        sLose();
        setResult('Out of guesses — the word was ' + S.word + '.');
      }
      render();
      if (winner !== 0) after(0.9, soloOverPanel);
      return;
    }
    // duel scoring: guesser 10 + 2 per guess left; setter 15
    S.points = winner === guesser() ? 10 + 2 * (S.lives - S.wrong) : 15;
    S.scores[winner] += S.points;
    // neutral wording: this text is broadcast to the other device too
    var text = winner === guesser()
      ? 'Solved: ' + S.word + ' for ' + S.points + ' points.'
      : 'Out of guesses — the word was ' + S.word + '. The setter scores ' + S.points + ' points.';
    S.reason = text;
    // match ends only after a full pair of rounds (both have set once)
    if (S.round % 2 === 0 && (S.scores[0] >= TARGET || S.scores[1] >= TARGET) && S.scores[0] !== S.scores[1]) {
      S.over = true; S.phase = 'over';
      S.winner = S.scores[0] > S.scores[1] ? 0 : 1;
      S.reason = text;
      if (mode === 'online' ? S.winner === mySlot : true) sWin(); else sLose();
    } else {
      if (mode !== 'online' || winner === mySlot) sWin(); else sLose();
    }
    setResult(text);
    render();
    if (mode === 'online') broadcastState();
    after(1.1, roundPanel);
  }
  function nextRound() {
    S.round++;
    S.setter = 1 - S.setter;
    S.word = null; S.reveal = null; S.phase = 'set';
    S.guessed = []; S.wrong = 0; S.revealed = []; S.len = 0; S.cat = '';
    setWord = ''; showWord = false;
    hidePanel();
    if (mode === 'online') {
      broadcastState();
      setResult(S.setter === mySlot ? 'Your turn to hide a word.' : 'Rival is hiding a word…');
    } else {
      setResult(names()[S.setter] + ', hide a word. ' + names()[guesser()] + ', look away!');
      showPanel('2 players', 'Pass to ' + names()[S.setter],
        names()[S.setter] + ' hides the next word. ' + names()[guesser()] + ', look away!',
        'I am ' + names()[S.setter], function () { hidePanel(); render(); }, 'Main menu', openMenu, 'pass');
    }
    render();
  }
  function resign() {
    if (!playing || !S || S.phase !== 'guess' || panelOpen) return;
    if (mode === 'online' && S.setter !== mySlot) {
      sendMsg({ k: 'resign', round: S.round, gameNo: gameNo });
      return;
    }
    setResult(names()[guesser()] + ' gave up.');
    endRound(S.setter);
  }

  /* ---------- setting a word (duo / online setter) ---------- */
  function lockWord() {
    var w = (setWord || '').toUpperCase().replace(/[^A-Z]/g, '');
    if (w.length < 3 || w.length > 12) {
      sBad();
      setResult('Pick or type a word of 3 to 12 letters first.');
      return;
    }
    sClick();
    beginGuess(w, setCat === 'Custom' ? 'Mystery' : setCat, DUEL_LIVES);
    setWord = ''; showWord = false;
    if (mode === 'online') {
      setResult('Word locked. Rival is guessing…');
      render(); broadcastState();
    } else {
      render();
      showPanel('2 players', 'Pass to ' + names()[guesser()],
        'The word is locked and hidden. ' + names()[guesser()] + ', guess it letter by letter — ' + DUEL_LIVES + ' wrong guesses and the drawing is complete.',
        'Start guessing', function () { hidePanel(); setResult(names()[guesser()] + ', guess a letter.'); render(); },
        'Main menu', openMenu, 'pass');
    }
  }

  /* ---------- online: setter arbitrates each round ---------- */
  function sendMsg(msg) {
    if (!room) return;
    if (!room.sendDirect(msg, { reliable: true })) room.send(msg.k, msg);
  }
  function publicState() {
    return {
      k: 'state', seq: ++seq, gameNo: gameNo, round: S.round, setter: S.setter,
      firstSetter: S.firstSetter, scores: S.scores.slice(), phase: S.phase,
      cat: S.cat, len: S.len, revealed: S.revealed.slice(),
      guessed: S.guessed.slice(), wrong: S.wrong, lives: S.lives,
      roundWinner: S.roundWinner, points: S.points,
      over: S.over, winner: S.winner, reason: S.reason,
      reveal: S.phase === 'guess' || S.phase === 'set' ? null : S.reveal
    };
  }
  function broadcastState() { if (room && mode === 'online') sendMsg(publicState()); }
  // Firebase RTDB (relay) drops null values and empty arrays/objects and
  // stores arrays as objects: a state sent with guessed: [] arrives with
  // no guessed field at all. Normalize everything array-like on receipt
  // (the direct WebRTC path preserves JSON, the relay path does not).
  function asArray(v) {
    if (Array.isArray(v)) return v;
    if (v && typeof v === 'object') {
      return Object.keys(v).sort(function (a, b) { return a - b; })
        .map(function (k) { return v[k]; });
    }
    return [];
  }
  function applyState(m) {
    if (!m || m.seq <= appliedSeq) return;
    if (m.gameNo !== gameNo) return;
    appliedSeq = m.seq;
    var prevGuessed = S && S.guessed ? S.guessed.length : 0;
    var prevPhase = S ? S.phase : '';
    var keepWord = (S && S.setter === mySlot && m.setter === mySlot) ? S.word : null;
    var scores = asArray(m.scores);
    S = {
      phase: m.phase, round: m.round, setter: m.setter, firstSetter: m.firstSetter,
      scores: [scores[0] || 0, scores[1] || 0], word: keepWord, cat: m.cat || '', len: m.len || 0,
      revealed: asArray(m.revealed), guessed: asArray(m.guessed),
      wrong: m.wrong || 0, lives: m.lives || DUEL_LIVES,
      roundWinner: m.roundWinner, points: m.points || 0,
      over: !!m.over, winner: m.winner, reason: m.reason || '', reveal: m.reveal || null
    };
    if (S.phase === 'set') {
      setWord = ''; showWord = false;
      setResult(S.setter === mySlot ? 'Your turn to hide a word.' : 'Rival is hiding a word…');
      if (panelOpen && panelKind !== 'pause') hidePanel();
    } else if (S.phase === 'guess') {
      if (panelOpen && panelKind !== 'pause') hidePanel();
      if (S.guessed.length > prevGuessed) {
        var ch = S.guessed[S.guessed.length - 1];
        if (S.revealed.indexOf(ch) >= 0) { sGood(1); setResult(ch + ' is in the word.'); }
        else { sBad(); setResult('No ' + ch + '. ' + (S.lives - S.wrong) + ' guesses left.'); shakeWord(); }
      } else if (prevPhase !== 'guess') {
        setResult(S.setter === mySlot ? 'Word locked. Rival is guessing…' : 'Guess the word — category: ' + S.cat + '.');
      }
    } else if ((S.phase === 'roundover' || S.phase === 'over') && prevPhase !== S.phase) {
      setResult(S.reason || '');
      if (S.over ? S.winner === mySlot : S.roundWinner === mySlot) sWin(); else sLose();
      after(1.1, roundPanel);
    }
    render();
  }
  function sendProbe(k, t) {
    if (!room) return;
    try { sendMsg({ k: k, t: t }); } catch (e) { /* ping is best-effort */ }
  }
  function receive(msg) {
    if (!room || mode !== 'online' || !msg) return;
    if (msg.k === 'ping') { sendProbe('pong', msg.t); return; }
    if (msg.k === 'pong') {
      if (msg.t) { var rtt = performance.now() - msg.t; netRtt = netRtt == null ? rtt : netRtt + (rtt - netRtt) * 0.4; syncPing(); }
      return;
    }
    if (msg.k === 'state') { applyState(msg); return; }
    if (msg.k === 'again') { againPeer = true; checkRematch(); return; }
    if (msg.k === 'newmatch') {
      if (room.isHost) return;
      gameNo = msg.gameNo; appliedSeq = -1; againMe = false; againPeer = false;
      S = newMatch(msg.firstSetter);
      hidePanel();
      setResult(S.setter === mySlot ? 'Rematch — hide a word.' : 'Rematch — rival is hiding a word…');
      render();
      return;
    }
    if (!S || msg.gameNo !== gameNo || msg.round !== S.round) return;
    if (S.setter !== mySlot) return;      // only the setter arbitrates
    if (msg.k === 'guess' && S.phase === 'guess' && msg.n === S.guessed.length &&
        /^[A-Z]$/.test(msg.ch || '')) applyGuess(msg.ch);
    else if (msg.k === 'resign' && S.phase === 'guess') {
      setResult('Rival gave up.');
      endRound(S.setter);
    }
  }
  function requestRematch() {
    againMe = true;
    sendMsg({ k: 'again' });
    showPanel('Game over', 'Waiting for your rival', 'Waiting for your rival to accept the rematch…',
      'Waiting…', function () {}, 'Leave match', openMenu, 'again-wait');
    checkRematch();
  }
  function checkRematch() {
    if (!room || !room.isHost || !againMe || !againPeer) return;
    againMe = false; againPeer = false;
    gameNo++; seq = 0; appliedSeq = -1;
    var first = 1 - S.firstSetter;
    S = newMatch(first);
    hidePanel();
    sendMsg({ k: 'newmatch', gameNo: gameNo, firstSetter: first });
    setResult(first === mySlot ? 'Rematch — hide a word.' : 'Rematch — rival is hiding a word…');
    render();
    broadcastState();
  }
  function startOnline(r) {
    room = r; mode = 'online'; mySlot = r.isHost ? 0 : 1;
    playing = true; paused = false; againMe = false; againPeer = false;
    seq = 0; appliedSeq = -1; gameNo = 0; waitingShown = false;
    lastPeerSeen = performance.now(); lastPeerBeat = 0; beatTimer = 0;
    startEl.classList.add('hidden');
    stageEl.classList.remove('hidden'); hudEl.classList.remove('hidden'); scoreEl.classList.remove('hidden');
    hidePanel();
    S = newMatch(0);                    // host hides the first word
    setWord = ''; showWord = false;
    setResult(mySlot === 0 ? 'Hide a word for your rival.' : 'Rival is hiding a word…');
    netRtt = null; syncPing();
    render();
    sendProbe('ping', performance.now());
    if (r.isHost) broadcastState();
    r.on('event', function (e) {
      if (e.mine) return;
      lastPeerSeen = performance.now();
      var msg = e.d || {}; msg.k = msg.k || e.type;
      receive(msg);
    });
    r.on('direct-message', function (msg) {
      lastPeerSeen = performance.now();
      receive(msg);
    });
    r.on('players-data', function (all) {
      Object.keys(all || {}).forEach(function (uid) {
        if (uid !== r.uid && all[uid] && all[uid].t && all[uid].t !== lastPeerBeat) {
          lastPeerBeat = all[uid].t; lastPeerSeen = performance.now();
        }
      });
    });
    r.on('player-left', function () { leftAlone('Your rival left the game.'); });
    r.on('closed', function (ev) { if (ev && ev.reason !== 'left') leftAlone('The game was closed.'); });
  }
  function leftAlone(text) {
    if (!playing || mode !== 'online') return;
    showPanel('Online', 'Match ended', text, 'Main menu', openMenu, 'Main menu', openMenu, 'left');
  }
  function leaveOnline() {
    if (room) { var r = room; room = null; try { r.leave(); } catch (e) {} }
  }

  /* ---------- rendering ---------- */
  var startEl = document.getElementById('start');
  var stageEl = document.getElementById('stage');
  var hudEl = document.getElementById('hud-mode');
  var scoreEl = document.getElementById('scoreboard');
  var hudModeName = document.getElementById('hud-mode-name');
  var hudTurn = document.getElementById('hud-turn');
  var hudCount = document.getElementById('hud-count');
  var hudNote = document.getElementById('hud-note');
  var resultEl = document.getElementById('result');
  var boardEl = document.getElementById('board');
  var overlayEl = document.getElementById('overlay');
  var recordEl = document.getElementById('record');
  var nextBtn = document.getElementById('btn-next');
  var resignBtn = document.getElementById('btn-resign');

  function setResult(t) { resultEl.textContent = t; }
  function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;'); }
  function figureSVG() {
    var parts = Math.round(S.wrong / S.lives * 6);
    var dead = (S.phase === 'roundover' || S.phase === 'over') && S.roundWinner === S.setter;
    var h = '<svg class="figure" viewBox="0 0 210 300" role="img" aria-label="Drawing: ' +
      S.wrong + ' of ' + S.lives + ' wrong guesses">';
    h += '<g stroke-linecap="round" fill="none">' +
      '<path d="M0 290h180M40 290V10h110M40 60 90 10" stroke="#6b4f35" stroke-width="10"/>' +
      '<path d="M150 10v40" stroke="#b08a5a" stroke-width="4"/></g>';
    h += '<g class="' + (S.wrong > 0 && !dead ? 'swing' : '') + '" stroke="#29335c" stroke-width="7" stroke-linecap="round" fill="none">';
    if (parts >= 1) {
      h += '<circle cx="150" cy="78" r="26" fill="#ffe3c9"/>';
      if (dead) h += '<path d="M136 72l10 10M146 72l-10 10M154 72l10 10M164 72l-10 10" stroke-width="3"/>';
      else {
        h += '<circle cx="141" cy="76" r="3.5" fill="#29335c" stroke="none"/><circle cx="159" cy="76" r="3.5" fill="#29335c" stroke="none"/>';
        h += parts >= 4
          ? '<path d="M142 94a9 9 0 0 1 16 0" stroke-width="3"/>'
          : '<path d="M142 86a9 9 0 0 0 16 0" stroke-width="3"/>';
      }
    }
    if (parts >= 2) h += '<path d="M150 104v86"/>';
    if (parts >= 3) h += '<path d="M150 125l-38 35"/>';
    if (parts >= 4) h += '<path d="M150 125l38 35"/>';
    if (parts >= 5) h += '<path d="M150 190l-30 55"/>';
    if (parts >= 6) h += '<path d="M150 190l30 55"/>';
    return h + '</g></svg>';
  }
  function wordHTML() {
    var h = '<div class="word" aria-label="Word: ' +
      S.revealed.map(function (c) { return c || 'blank'; }).join(' ') + '">';
    S.revealed.forEach(function (c, i) {
      var missed = c && S.guessed.indexOf(c) < 0;
      h += '<span class="slot' + (missed ? ' missed' : '') + '">' + (c || '') + '</span>';
    });
    return h + '</div>';
  }
  function keysHTML() {
    var h = '<div class="keys" role="group" aria-label="Letters">';
    ROWS.forEach(function (row) {
      h += '<div class="krow">';
      row.split('').forEach(function (ch) {
        var used = S.guessed.indexOf(ch) >= 0;
        var good = used && S.revealed.indexOf(ch) >= 0;
        h += '<button class="key' + (used ? (good ? ' good' : ' bad') : '') + '" type="button" data-ch="' + ch + '"' +
          ' aria-label="Guess ' + ch + (used ? (good ? ', correct' : ', wrong') : '') + '"' +
          (used || !canGuess() ? ' disabled' : '') + '>' + ch +
          (used ? '<span class="mark" aria-hidden="true">' + (good ? '✓' : '✕') + '</span>' : '') + '</button>';
      });
      h += '</div>';
    });
    return h + '</div>';
  }
  function setCardHTML() {
    var nm = names();
    var who = mode === 'online' ? 'Hide your word' : nm[S.setter] + ', hide a word';
    var h = '<div class="setcard"><h2>' + who + '</h2>' +
      '<p>Pick a category and a word from the notebook, or type your own (3–12 letters). ' +
      nm[guesser()] + ' gets the category as the only clue and ' + DUEL_LIVES + ' wrong guesses.</p>' +
      '<div class="cats" role="group" aria-label="Category">';
    CATS.concat(['Custom']).forEach(function (c) {
      h += '<button class="cat' + (setCat === c ? ' on' : '') + '" type="button" data-cat="' + c +
        '" aria-pressed="' + (setCat === c) + '">' + c + '</button>';
    });
    h += '</div><div class="setrow">' +
      '<button id="btn-random" class="pp-btn small" type="button">Random word</button>' +
      '<input id="custom-word" type="text" maxlength="12" autocomplete="off" autocapitalize="characters" ' +
      'spellcheck="false" placeholder="OR TYPE A WORD" aria-label="Type your own word" value="' +
      (setCat === 'Custom' ? esc(setWord) : '') + '"></div>' +
      '<div class="word-preview" aria-live="polite">' +
      (setWord ? (showWord ? esc(setWord) : setWord.replace(/./g, '•')) : '— — —') + '</div>' +
      '<div class="setrow">' +
      '<button id="btn-show" class="pp-btn small" type="button" aria-pressed="' + showWord + '">' +
      (showWord ? 'Hide word' : 'Show word') + '</button>' +
      '<button id="btn-lock" class="pp-btn small primary" type="button">Lock word</button></div></div>';
    return h;
  }
  function render() {
    if (!S) return;
    var nm = names();
    var turnText, countText;
    if (mode === 'cpu') {
      turnText = S.phase === 'guess' ? 'Guess the word' : (S.roundWinner === 0 ? 'Solved!' : 'Out of guesses');
      countText = LEVELS[lv] + ' · Streak ' + (store('streak') || 0) + ' · Best ' + (store('bestStreak') || 0);
    } else if (S.phase === 'set') {
      turnText = 'Round ' + S.round + ' · ' + nm[S.setter] + (S.setter === mySlot && mode === 'online' ? ' hide' : ' hides') + ' a word';
      countText = nm[0] + ' ' + S.scores[0] + ' · ' + nm[1] + ' ' + S.scores[1] + ' · first to ' + TARGET;
    } else if (S.over) {
      turnText = 'Game over';
      countText = nm[0] + ' ' + S.scores[0] + ' · ' + nm[1] + ' ' + S.scores[1];
    } else {
      turnText = 'Round ' + S.round + ' · ' + nm[guesser()] + (guesser() === mySlot && mode === 'online' ? ' guess' : ' guesses');
      countText = nm[0] + ' ' + S.scores[0] + ' · ' + nm[1] + ' ' + S.scores[1] + ' · first to ' + TARGET;
    }
    hudTurn.textContent = turnText;
    hudCount.textContent = countText;
    hudNote.classList.add('hidden');
    hudModeName.textContent = mode === 'cpu' ? 'vs Computer · ' + LEVELS[lv]
      : mode === 'duo' ? '2 players' : 'Online';
    var sbL = document.getElementById('sb-side-l'), sbR = document.getElementById('sb-side-r');
    if (mode === 'cpu') {
      document.getElementById('sb-name-l').textContent = 'Streak';
      document.getElementById('sb-name-r').textContent = 'Best';
      document.getElementById('sb-score-l').textContent = store('streak') || 0;
      document.getElementById('sb-score-r').textContent = store('bestStreak') || 0;
      document.getElementById('sb-mid-label').textContent = LEVELS[lv].toUpperCase() + ' · ' + S.lives + ' WRONG MAX';
      sbL.classList.toggle('turn', S.phase === 'guess');
      sbR.classList.remove('turn');
    } else {
      document.getElementById('sb-name-l').textContent = nm[0];
      document.getElementById('sb-name-r').textContent = nm[1];
      document.getElementById('sb-score-l').textContent = S.scores[0];
      document.getElementById('sb-score-r').textContent = S.scores[1];
      document.getElementById('sb-mid-label').textContent = 'FIRST TO ' + TARGET;
      var active = S.phase === 'set' ? S.setter : guesser();
      sbL.classList.toggle('turn', !S.over && active === 0);
      sbR.classList.toggle('turn', !S.over && active === 1);
    }
    syncPing();

    if (S.phase === 'set') {
      if (mode === 'online' && S.setter !== mySlot) {
        boardEl.innerHTML = '<div class="waitcard"><div class="big">Rival is hiding a word…</div>' +
          '<p>Round ' + S.round + ' · ' + nm[0] + ' ' + S.scores[0] + ' · ' + nm[1] + ' ' + S.scores[1] + '</p></div>';
      } else {
        var active = document.activeElement;
        var wasCustom = active && active.id === 'custom-word';
        var sel = wasCustom ? active.selectionStart : null;
        boardEl.innerHTML = setCardHTML();
        bindSetCard();
        if (wasCustom) {
          var inp = document.getElementById('custom-word');
          if (inp) { inp.focus(); try { inp.setSelectionRange(sel, sel); } catch (e) {} }
        }
      }
    } else {
      var left = S.lives - S.wrong;
      boardEl.innerHTML =
        '<div class="play">' + figureSVG() +
        '<div class="wordbox"><div class="cat-label">' + esc(S.cat) + '</div>' + wordHTML() +
        '<div class="left' + (left <= 2 && S.phase === 'guess' ? ' danger' : '') + '">' +
        (S.phase === 'guess' ? left + (left === 1 ? ' guess' : ' guesses') + ' left' : 'The word was ' + esc(S.reveal || '')) +
        '</div></div></div>' + keysHTML();
    }
    nextBtn.classList.toggle('hidden', !(mode === 'cpu' && S.phase === 'roundover' && S.roundWinner === 0));
    resignBtn.classList.toggle('hidden', S.phase !== 'guess' || (mode === 'online' && guesser() !== mySlot));
    resignBtn.textContent = mode === 'cpu' ? 'Give up' : 'Give up round';
    document.getElementById('hint').textContent = S.phase === 'set'
      ? 'The guesser only sees the category and the number of letters.'
      : 'Tap a letter or use your keyboard. ✓ right · ✕ wrong.';
  }
  function shakeWord() {
    var w = boardEl.querySelector('.word');
    if (w) { w.classList.remove('shake'); void w.offsetWidth; w.classList.add('shake'); }
  }
  function bindSetCard() {
    boardEl.querySelectorAll('[data-cat]').forEach(function (b) {
      b.addEventListener('click', function () {
        setCat = b.dataset.cat; sClick();
        if (setCat !== 'Custom') setWord = randomWord(setCat);
        render();
      });
    });
    var rnd = document.getElementById('btn-random');
    if (rnd) rnd.addEventListener('click', function (e) {
      e.currentTarget.blur(); sClick();
      if (setCat === 'Custom') setCat = pick(CATS);
      setWord = randomWord(setCat);
      render();
    });
    var inp = document.getElementById('custom-word');
    if (inp) inp.addEventListener('input', function () {
      setCat = 'Custom';
      setWord = inp.value.toUpperCase().replace(/[^A-Z]/g, '');
      inp.value = setWord;
      render();
    });
    var show = document.getElementById('btn-show');
    if (show) show.addEventListener('click', function (e) {
      e.currentTarget.blur(); showWord = !showWord; sClick(); render();
    });
    var lock = document.getElementById('btn-lock');
    if (lock) lock.addEventListener('click', function (e) { e.currentTarget.blur(); lockWord(); });
  }

  /* ---------- panels / screens ---------- */
  var primaryFn = null, secondaryFn = null;
  function showPanel(eyebrow, title, text, primary, pf, secondary, sf, kind) {
    document.getElementById('ov-title').textContent = eyebrow;
    document.getElementById('ov-name').textContent = title;
    document.getElementById('ov-text').textContent = text;
    var p = document.getElementById('ov-primary'), s = document.getElementById('ov-secondary');
    p.textContent = primary; s.textContent = secondary;
    primaryFn = pf; secondaryFn = sf; panelKind = kind || '';
    /* pp-sec-dup: niente secondo pulsante uguale al primo */
    document.getElementById('ov-secondary').style.display = (!secondary || secondary === primary) ? 'none' : '';
    overlayEl.classList.remove('hidden'); panelOpen = true;
    p.focus();
  }
  function hidePanel() {
    overlayEl.classList.add('hidden'); panelOpen = false; panelKind = ''; paused = false;
    if (playing && S) render();
  }
  document.getElementById('ov-primary').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); if (primaryFn) primaryFn(); });
  document.getElementById('ov-secondary').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); if (secondaryFn) secondaryFn(); });

  function soloOverPanel() {
    if (!S || mode !== 'cpu' || S.phase !== 'roundover' || panelOpen) return;
    showPanel('Game over', 'Out of guesses',
      'The word was ' + S.word + ' (' + S.cat + '). Best streak: ' + (store('bestStreak') || 0) +
      ' · Words solved: ' + (store('wins') || 0) + '.',
      'Next word', function () { hidePanel(); startSolo(); setResult('Guess the word — category: ' + S.cat + '.'); render(); },
      'Main menu', openMenu, 'over');
  }
  function roundPanel() {
    if (!S || panelOpen || (S.phase !== 'roundover' && S.phase !== 'over')) return;
    var nm = names();
    if (S.over) {
      var title = mode === 'online'
        ? (S.winner === mySlot ? 'You win the match!' : 'Rival wins the match')
        : nm[S.winner] + ' wins the match!';
      showPanel('Game over', title,
        S.reason + ' Final score: ' + nm[0] + ' ' + S.scores[0] + ' · ' + nm[1] + ' ' + S.scores[1] + '.',
        'Play again', function () {
          hidePanel();
          if (mode === 'online') requestRematch();
          else { S = newMatch(1 - S.firstSetter); setWord = ''; showWord = false;
                 setResult(names()[S.setter] + ', hide a word.'); render(); }
        }, 'Main menu', openMenu, 'over');
      return;
    }
    var title = S.roundWinner === guesser()
      ? nm[S.roundWinner] + (mode === 'online' && S.roundWinner === mySlot ? ' solve it!' : ' solves it!')
      : 'The drawing is complete';
    showPanel('Round ' + S.round, title,
      'The word was ' + S.reveal + ' (' + S.cat + '). ' + nm[S.roundWinner] + ' +' + S.points +
      ' points. Score: ' + nm[0] + ' ' + S.scores[0] + ' · ' + nm[1] + ' ' + S.scores[1] +
      ' (first to ' + TARGET + ' after a full pair of rounds). Next, ' + nm[1 - S.setter] + ' hides a word.',
      'Next round', function () {
        hidePanel();
        if (mode === 'online') {
          if (1 - S.setter === mySlot) nextRound();
          else setResult('Waiting for rival to hide the next word…');
        } else nextRound();
      }, 'Main menu', openMenu, 'round');
  }
  function startLocal(m) {
    leaveOnline();
    mode = m; playing = true; paused = false; timers = [];
    startEl.classList.add('hidden');
    stageEl.classList.remove('hidden'); hudEl.classList.remove('hidden'); scoreEl.classList.remove('hidden');
    hidePanel();
    if (m === 'cpu') {
      startSolo();
      setResult('Guess the word — category: ' + S.cat + '.');
    } else {
      S = newMatch(0);
      setWord = ''; showWord = false;
      setResult('Player 1, hide a word. Player 2, look away!');
    }
    render();
  }
  function openMenu() {
    leaveOnline();
    playing = false; paused = false; timers = [];
    hidePanel();
    stageEl.classList.add('hidden'); hudEl.classList.add('hidden'); scoreEl.classList.add('hidden'); netRtt = null; syncPing();
    startEl.classList.remove('hidden');
    updateRecord();
  }
  function updateRecord() {
    var parts = [];
    var best = store('bestStreak') || 0, wins = store('wins') || 0;
    if (best || wins) parts.push('Best streak: ' + best + ' · Words solved: ' + wins);
    recordEl.textContent = parts.join('   ·   ');
  }
  function pauseGame() {
    if (!playing || panelOpen || (S && S.over)) return;
    if (mode === 'online') {
      showPanel('Paused', 'Hangman', 'Online games keep going — your rival can still play.',
        'Resume', hidePanel, 'Leave game', openMenu, 'pause');
    } else {
      paused = true;
      showPanel('Paused', 'Hangman', hudTurn.textContent + ' · ' + hudCount.textContent,
        'Resume', hidePanel, 'Main menu', openMenu, 'pause');
    }
  }

  /* ---------- input ---------- */
  boardEl.addEventListener('click', function (e) {
    var b = e.target.closest('[data-ch]');
    if (b && !b.disabled) { b.blur(); guess(b.dataset.ch); }
  });
  nextBtn.addEventListener('click', function (e) {
    e.currentTarget.blur(); sClick();
    startSolo(); setResult('Guess the word — category: ' + S.cat + '.'); render();
  });
  resignBtn.addEventListener('click', function (e) { e.currentTarget.blur(); resign(); });
  document.addEventListener('keydown', function (e) {
    var tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') {
      if (e.key === 'Enter' && e.target.id === 'custom-word') { e.preventDefault(); lockWord(); }
      return;
    }
    if (e.key === 'Escape') {
      if (fsElement()) return;   // Esc leaves fullscreen, no pause
      if (panelOpen && panelKind === 'pause') { hidePanel(); e.preventDefault(); return; }
      if (playing && !panelOpen) { pauseGame(); e.preventDefault(); }
      return;
    }
    if (!playing || panelOpen) return;
    if (/^[a-zA-Z]$/.test(e.key)) guess(e.key.toUpperCase());
    else if (e.key === 'Enter' && mode === 'cpu' && S && S.phase === 'roundover' && S.roundWinner === 0) nextBtn.click();
  });
  document.querySelectorAll('.seg-btn.lvl').forEach(function (b) {
    var val = +b.dataset.level;
    b.setAttribute('aria-pressed', String(val === lv));
    b.classList.toggle('on', val === lv);
    b.addEventListener('click', function () {
      lv = val; store('level', val); sClick();
      document.querySelectorAll('.seg-btn.lvl').forEach(function (x) {
        x.classList.toggle('on', +x.dataset.level === val);
        x.setAttribute('aria-pressed', String(+x.dataset.level === val));
      });
      b.blur();
    });
  });
  document.getElementById('btn-cpu').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); startLocal('cpu'); });
  document.getElementById('btn-duo').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); startLocal('duo'); });
  document.getElementById('btn-online').addEventListener('click', function (e) {
    e.currentTarget.blur(); sClick();
    if (!window.PewPlayLobby) return;
    window.PewPlayLobby.open({ game: GAME_ID, max: 2, title: 'Play online', gameTitle: 'Hangman', onReady: startOnline, onCancel: openMenu });
  });
  document.getElementById('btn-pause').addEventListener('click', function (e) { e.currentTarget.blur(); pauseGame(); });
  /* fullscreen: red button inside the game, also in the menu.
     Safari iPhone has no element fullscreen: button hidden.
     If the request is refused (iframe without allowfullscreen) it hides. */
  var btnFs = document.getElementById('btn-fullscreen');
  function fsElement() { return document.fullscreenElement || document.webkitFullscreenElement || null; }
  function fsSupported() {
    var el = document.documentElement;
    return !!((document.fullscreenEnabled || document.webkitFullscreenEnabled) &&
              (el.requestFullscreen || el.webkitRequestFullscreen));
  }
  function syncFs() { btnFs.setAttribute('aria-label', fsElement() ? 'Exit fullscreen' : 'Enter fullscreen'); }
  if (!fsSupported()) btnFs.classList.add('hidden');
  document.addEventListener('fullscreenchange', syncFs);
  document.addEventListener('webkitfullscreenchange', syncFs);
  btnFs.addEventListener('click', function (e) {
    e.currentTarget.blur(); sClick();
    try {
      var pr;
      if (fsElement()) pr = document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen();
      else {
        var el = document.documentElement;
        pr = el.requestFullscreen ? el.requestFullscreen() : el.webkitRequestFullscreen();
      }
      if (pr && pr.catch) pr.catch(function () { btnFs.classList.add('hidden'); });
    } catch (err) { btnFs.classList.add('hidden'); }
  });
  /* mini ping, bottom-left, online only */
  var pingEl = document.getElementById('ping'), pingMs = document.getElementById('ping-ms');
  var netRtt = null;
  function syncPing() {
    var show = playing && mode === 'online' && netRtt != null;
    pingEl.classList.toggle('hidden', !show);
    if (show) {
      var ms = Math.round(netRtt);
      pingMs.textContent = ms + ' ms';
      pingEl.className = ms <= 150 ? '' : ms <= 400 ? 'warn' : 'bad';
    }
  }

  var soundBtn = document.getElementById('btn-sound');
  function syncSound() {
    soundBtn.setAttribute('aria-pressed', String(!muted));
    soundBtn.setAttribute('aria-label', muted ? 'Sound off' : 'Sound on');
  }
  soundBtn.addEventListener('click', function (e) {
    e.currentTarget.blur();
    muted = !muted; store('muted', muted); syncSound();
    if (!muted) sClick();
  });
  syncSound(); updateRecord();

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      hiddenSince = performance.now();
      if (playing && mode !== 'online' && !panelOpen && !(S && S.over)) pauseGame();
    } else hiddenSince = 0;
  });
  window.addEventListener('pagehide', leaveOnline);

  /* ---------- main loop (timers + online heartbeat) ---------- */
  var last = performance.now();
  function frame(now) {
    requestAnimationFrame(frame);
    var dt = Math.min(0.05, (now - last) / 1000); last = now;
    if (playing && (!paused || mode === 'online')) {
      for (var i = timers.length - 1; i >= 0; i--) {
        timers[i].t -= dt;
        if (timers[i].t <= 0) { var fn = timers[i].fn; timers.splice(i, 1); fn(); }
      }
    }
    if (mode === 'online' && room && playing) {
      beatTimer -= dt;
      if (beatTimer <= 0) { beatTimer = 2; try { room.setMine({ t: Date.now() }); } catch (e) {} sendProbe('ping', performance.now()); }
      var silent = (now - lastPeerSeen) / 1000;
      if (silent > 30 && S && !S.over) { leftAlone('Your rival lost the connection or closed the game.'); lastPeerSeen = now; }
      else if (silent > 9 && !panelOpen && S && !S.over && !waitingShown) {
        waitingShown = true;
        showPanel('Online', 'Waiting…', 'Waiting for your rival…', 'Keep waiting', hidePanel, 'Leave game', openMenu, 'waiting');
      }
      if (silent <= 9) { waitingShown = false; if (panelOpen && panelKind === 'waiting') hidePanel(); }
      if (hiddenSince && now - hiddenSince > 15000) openMenu();
    }
  }
  S = newMatch(0);
  requestAnimationFrame(frame);
})();
