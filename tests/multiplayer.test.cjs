// Automated multiplayer test (two simulated remote users, relay path).
// Run: node tests/multiplayer.test.cjs [--delay ms] [--jitter ms] [--duplicate 0..1] [--seed n]
// See tests/README.md.
// Full match to 50+ (setter alternates every round) + rematch with double
// consent, direct WebRTC disabled, fake Firebase with real RTDB semantics:
// the first state carries guessed: [] which Firebase drops in transit.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), http = require('http');
const root = path.join(__dirname, '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]); if (p === '/') p = '/index.html';
  fs.readFile(path.join(root, p), (e, d) => { if (e) { res.writeHead(404); res.end(); } else { res.writeHead(200, { 'Content-Type': types[path.extname(p)] || 'text/plain' }); res.end(d); } });
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
const logs = [];
(async () => {
  await new Promise(r => server.listen(0, r));
  const url = 'http://127.0.0.1:' + server.address().port + '/index.html';
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 700, height: 800 }, reducedMotion: 'reduce' });
  const fake = fs.readFileSync(path.join(__dirname, 'fake-firebase.js'), 'utf8');
  await ctx.addInitScript(() => { delete window.RTCPeerConnection; });
  const __arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i >= 0 ? +process.argv[i + 1] : d; };
  await ctx.addInitScript(o => { window.__FAKE_FB__ = o; }, { delay: __arg('delay', 0), jitter: __arg('jitter', 0), duplicate: __arg('duplicate', 0), seed: __arg('seed', 12345) });
  await ctx.route('https://www.gstatic.com/firebasejs/**', r => r.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' }, body: fake }));
  async function mkPage(name) {
    const p = await ctx.newPage();
    p.on('console', m => { if ((m.type() === 'error' || m.type() === 'warning') && !/AudioContext/.test(m.text())) logs.push(name + ' console.' + m.type() + ': ' + m.text()); });
    p.on('pageerror', e => logs.push(name + ' PAGEERROR: ' + e.message));
    await p.goto(url);
    return p;
  }
  const host = await mkPage('HOST'), guest = await mkPage('GUEST');
  await sleep(500);
  await host.click('#btn-online');
  await host.waitForSelector('.ppl-btn.primary', { timeout: 20000 });
  await host.click('.ppl-btn.primary');
  await host.waitForSelector('.ppl-code', { timeout: 30000 });
  const code = (await host.$eval('.ppl-code', e => e.textContent)).trim();
  console.log('CODE', code);
  await guest.click('#btn-online');
  await guest.waitForSelector('.ppl-box .ppl-btn', { timeout: 20000 });
  const btns = await guest.$$('.ppl-box .ppl-btn');
  await btns[1].click();
  await guest.fill('.ppl-input', code);
  await guest.keyboard.press('Enter');
  await sleep(2000);

  const dom = p => p.evaluate(() => ({
    panel: !document.getElementById('overlay').classList.contains('hidden'),
    panelName: document.getElementById('ov-name').textContent,
    panelText: document.getElementById('ov-text').textContent,
    primary: document.getElementById('ov-primary').textContent,
    result: document.getElementById('result').textContent,
    hud: document.getElementById('hud-count').textContent,
    canSet: !!document.getElementById('btn-lock'),
    keys: [...document.querySelectorAll('.key:not([disabled])')].length,
  }));
  async function waitFor(page, fn, label, timeout = 20000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) { const d = await dom(page); if (fn(d)) return d; await sleep(250); }
    throw new Error('timeout waiting ' + label + ' last=' + JSON.stringify(await dom(page)));
  }
  async function setWord(page, word) {
    await page.waitForSelector('#custom-word', { timeout: 60000 });
    await page.fill('#custom-word', word);
    await sleep(300);
    await page.click('#btn-lock');
  }
  async function guess(page, letters) {
    for (const ch of letters) {
      await page.waitForSelector(`.key[data-ch="${ch}"]:not([disabled])`, { timeout: 20000 });
      await page.click(`.key[data-ch="${ch}"]`);
      await sleep(450);
    }
  }
  // One round: setter hides CAT. Guest solves it (22 pts); host misses 6
  // letters so the setter (guest) scores 15. Pair: host +22, guest +15.
  async function round(setter, guesser, solve) {
    await setWord(setter, 'CAT');
    await waitFor(guesser, d => d.keys > 0, 'guesser keys');
    await guess(guesser, solve ? 'CAT' : 'BDEFGH');
    const h = await waitFor(host, d => d.panel, 'host round panel');
    const g = await waitFor(guest, d => d.panel, 'guest round panel');
    console.log('round panel HOST:', h.panelName, '|', h.panelText.slice(0, 110));
    console.log('round panel GUEST:', g.panelName, '|', g.panelText.slice(0, 110));
    return { h, g };
  }
  async function clickPanel(page) { const d = await dom(page); if (d.panel) await page.click('#ov-primary'); }
  let end = null;
  for (let pair = 0; pair < 3; pair++) {
    await round(host, guest, true);            // guest solves: +22 guest... host is setter
    await clickPanel(host); await clickPanel(guest);
    await sleep(800);
    end = await round(guest, host, false);     // host misses: setter guest +15
    if (/Final score/.test(end.h.panelText + end.g.panelText)) break; // 74 pts: over after 2 pairs
    if (pair < 2) { await clickPanel(host); await clickPanel(guest); await sleep(800); }
  }
  // scores: guest 22*3+15*3=111? no: guest solves as guesser (+22) and sets
  // when host misses (+15) -> guest wins big; match must be over on both.
  const over = /win|Game over/i.test(end.h.panelName + end.g.panelName) ||
               /Final score/.test(end.h.panelText + end.g.panelText);
  console.log('match over panels:', over, '| HOST', end.h.panelName, '| GUEST', end.g.panelName);
  // rematch: double consent, guest accepts first
  await guest.click('#ov-primary');
  await sleep(900);
  console.log('rematch guest waiting:', JSON.stringify(await dom(guest)));
  await host.click('#ov-primary');
  await sleep(1500);
  const rh = await dom(host), rg = await dom(guest);
  console.log('after rematch HOST', JSON.stringify(rh), 'GUEST', JSON.stringify(rg));
  // first setter flips: guest hides, host guesses and solves one round
  const rematchOk = rg.canSet && !rh.panel;
  let rematchRound = null;
  if (rematchOk) rematchRound = await round(guest, host, true);
  const ok = !!(over && rematchOk && rematchRound);
  console.log('complete:', ok, 'errors:', logs.length);
  logs.slice(0, 20).forEach(l => console.log(l));
  await browser.close(); server.close();
  process.exit(ok && logs.length === 0 ? 0 : 1);
})().catch(e => { console.error('FATAL', e.message); logs.slice(0, 20).forEach(l => console.log(l)); process.exit(2); });
