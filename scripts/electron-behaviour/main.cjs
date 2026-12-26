// #1159: bare-Electron probe of the behaviours the code relies on. One scenario per start (PROBE_SCEN), one JSON line `PROBE {…}` on stdout.
// No product code: it measures the Electron binary that runs it. Asserted by criterion 7 of scripts/electron-upgrade/upgrade.rig.test.mjs.
'use strict';
const { app, BrowserWindow, WebContentsView, View, session, safeStorage, nativeImage } = require('electron');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const SCEN = process.env.PROBE_SCEN;
const DIR = process.env.PROBE_DIR; // userData + scratch, private to this run
app.setPath('userData', path.join(DIR, 'userData'));
const out = (o) => { process.stdout.write(`PROBE ${JSON.stringify(o)}\n`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 5000) => { const t0 = Date.now(); for (;;) { const v = await f(); if (v) return v; if (Date.now() - t0 > ms) return v; await sleep(50); } };

const serve = (handler) => new Promise((resolve) => {
  const s = http.createServer(handler);
  s.listen(Number(process.env.PROBE_PORT || 0), '127.0.0.1', () => resolve(`http://127.0.0.1:${s.address().port}`));
});
const page = (body) => (_q, res) => { res.setHeader('content-type', 'text/html'); res.end(`<!doctype html><title>probe</title>${body}`); };
const mkWin = (opts = {}) => new BrowserWindow({ width: 900, height: 700, ...opts });
const PART = 'persist:probe';

const scenarios = {
  async platform() {
    const base = await serve(page('<p>x</p>'));
    const w = mkWin();
    await w.loadURL(base);
    let backend = null, available = null, roundtrip = null;
    try { available = safeStorage.isEncryptionAvailable(); backend = safeStorage.getSelectedStorageBackend?.() ?? null; if (available) roundtrip = safeStorage.decryptString(safeStorage.encryptString('s3cret')) === 's3cret'; } catch (e) { roundtrip = String(e.message); }
    return {
      versions: { electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node, modules: process.versions.modules },
      ozone: app.commandLine.getSwitchValue('ozone-platform'),
      hint: process.env.ELECTRON_OZONE_PLATFORM_HINT ?? null,
      xdgCurrentDesktop: process.env.XDG_CURRENT_DESKTOP ?? null,
      originalXdgCurrentDesktop: process.env.ORIGINAL_XDG_CURRENT_DESKTOP ?? null,
      dbusAddress: process.env.DBUS_SESSION_BUS_ADDRESS ?? null,
      backend, available, roundtrip,
      userAgent: session.fromPartition(PART).getUserAgent(),
      viewGetVisible: typeof View.prototype.getVisible,
    };
  },

  async 'cookies-write'() {
    const base = await serve(page('<p>x</p>'));
    const ses = session.fromPartition(PART);
    const events = [];
    ses.cookies.on('changed', (_e, c, cause, removed) => events.push({ name: c.name, cause, removed, partitionKey: c.partitionKey ?? null, session: c.session }));
    await ses.cookies.set({ url: base, name: 'sess', value: 'session-value-PLAINTEXT-MARK' });
    await ses.cookies.set({ url: base, name: 'kept', value: 'persistent-value-PLAINTEXT-MARK', expirationDate: Math.floor(Date.now() / 1000) + 86400 });
    // a partitioned (CHIPS) cookie can only be made by a secure context: a loopback http page is one
    const w = mkWin({ webPreferences: { session: ses } });
    await w.loadURL(base);
    const chips = await w.webContents.executeJavaScript(`(async()=>{ document.cookie='chips=1; Secure; SameSite=None; Partitioned; Path=/'; return document.cookie })()`);
    await ses.cookies.set({ url: base, name: 'kept', value: 'persistent-value-PLAINTEXT-MARK', expirationDate: Math.floor(Date.now() / 1000) + 999999 });
    await sleep(200);
    const all = (await ses.cookies.get({})).map((c) => ({ name: c.name, session: c.session, partitionKey: c.partitionKey ?? null }));
    await ses.cookies.flushStore();
    return { port: new URL(base).port, events, all, documentCookie: chips };
  },

  async 'cookies-read'() {
    const ses = session.fromPartition(PART);
    const names = (await ses.cookies.get({})).map((c) => c.name).sort();
    const root = path.join(DIR, 'userData', 'Partitions', 'probe');
    const db = ['Cookies', 'Network/Cookies'].filter((p) => fs.existsSync(path.join(root, p)));
    const bytes = db.length ? fs.readFileSync(path.join(root, db[0])) : Buffer.alloc(0);
    return { names, db, plaintextOnDisk: bytes.includes('persistent-value-PLAINTEXT-MARK') };
  },

  async popups() {
    let childUrlSeen = false;
    const base = await serve((q, res) => { if (q.url === '/child') childUrlSeen = true; page('<p>x</p>')(q, res); });
    const w = mkWin();
    const details = [];
    const given = [];
    let didCreate = 0;
    let child = null;
    let mode = 'factory';
    w.webContents.setWindowOpenHandler((d) => {
      details.push({ features: d.features, disposition: d.disposition, frameName: d.frameName });
      if (mode === 'default') return { action: 'allow' };
      return {
        action: 'allow',
        overrideBrowserWindowOptions: { webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true } },
        createWindow: (options) => {
          given.push({
            keys: Object.keys(options).sort(),
            hasGuest: !!options.webContents, guestType: typeof options.webContents,
            width: options.width, height: options.height, frame: options.frame, alwaysOnTop: options.alwaysOnTop, resizable: options.resizable, fullscreen: options.fullscreen, kiosk: options.kiosk, modal: options.modal, transparent: options.transparent, closable: options.closable,
            webPreferences: options.webPreferences,
          });
          // resizable:false as the product builds it (sway floats it, so a size read is the window's own)
          child = new BrowserWindow({ width: 500, height: 400, resizable: false, webContents: options.webContents, webPreferences: options.webPreferences });
          return child.webContents;
        },
      };
    });
    w.webContents.on('did-create-window', () => { didCreate += 1; });
    await w.loadURL(base);
    const opened = await w.webContents.executeJavaScript(`window.__p = window.open('/child', 'named', 'popup,webContents=x,width=4000,height=300,alwaysOnTop,frame=no,transparent,fullscreen,kiosk,modal,closable=no,resizable=no'); window.__p !== null`, true);
    await until(() => childUrlSeen);
    const opener = await until(async () => child && (await child.webContents.executeJavaScript('window.opener !== null').catch(() => false)));
    const factoryDidCreate = didCreate;
    // page-driven bounds: applied by default? vetoed by preventDefault on content-bounds-updated?
    const size = () => child.getSize().join('x');
    const before = size();
    await child.webContents.executeJavaScript('window.resizeTo(640, 480)', true).catch(() => {});
    await sleep(400);
    const afterDefault = size();
    child.webContents.on('content-bounds-updated', (e) => e.preventDefault());
    await child.webContents.executeJavaScript('window.resizeTo(777, 555)', true).catch(() => {});
    await sleep(400);
    const afterVeto = size();
    mode = 'default';
    await w.webContents.executeJavaScript(`window.open('/child', 'other', 'popup'); 1`, true);
    await until(() => didCreate > factoryDidCreate);
    return { opened, opener: !!opener, details, given, factoryDidCreate, defaultDidCreate: didCreate - factoryDidCreate, resize: { before, afterDefault, afterVeto } };
  },

  async 'dead-view'() {
    const base = await serve(page('<p>x</p>'));
    const w = mkWin();
    const view = new WebContentsView();
    w.contentView.addChildView(view);
    await view.webContents.loadURL(base);
    const wc = view.webContents;
    wc.close();
    await until(() => wc.isDestroyed());
    await sleep(100);
    let viewWebContents;
    try { viewWebContents = view.webContents === undefined ? 'undefined' : view.webContents === null ? 'null' : view.webContents.isDestroyed() ? 'destroyed' : 'alive'; } catch (e) { viewWebContents = `throws ${e.message}`; }
    return { viewWebContents };
  },

  // a hidden view unthrottled for an action, then navigated: taken out of the window and re-throttled at navigation start, as browser-panel.ts does
  async 'nav-rethrottle'() {
    const base = await serve(page('<script>window.__t = 0; setInterval(() => window.__t++, 50)</script><p>x</p>'));
    const other = base.replace('127.0.0.1', 'localhost'); // a cross-site navigation gets a new renderer process
    const ticks = async (wc) => { const a = await wc.executeJavaScript('window.__t'); await sleep(2000); return ((await wc.executeJavaScript('window.__t')) - a) / 2; };
    const run = async (target, when) => {
      const w = mkWin();
      const view = new WebContentsView({ webPreferences: { backgroundThrottling: true } });
      w.contentView.addChildView(view);
      view.setBounds({ x: 0, y: 0, width: 800, height: 600 });
      const wc = view.webContents;
      await wc.loadURL(base);
      view.setVisible(false);
      await sleep(1500);
      const idle = await ticks(wc);
      wc.setBackgroundThrottling(false);
      await sleep(300);
      const leased = await ticks(wc);
      wc.once('did-start-navigation', () => {
        w.contentView.removeChildView(view);
        wc.setBackgroundThrottling(true);
      });
      if (when === 'again-at-commit') wc.once('did-navigate', () => wc.setBackgroundThrottling(true));
      await wc.loadURL(`${target}/next?${Math.random()}`);
      await sleep(3000);
      const after = await ticks(wc);
      return { idle, leased, after };
    };
    const out = {};
    for (const [name, target] of [['same', base], ['cross', other]]) {
      for (const when of ['at-start', 'again-at-commit']) out[`${name}-${when}`] = Promise.all([run(target, when), run(target, when), run(target, when)]);
    }
    for (const k of Object.keys(out)) out[k] = await out[k];
    return out;
  },

  // the app's hidden-tab path (under a visible cover view, throttled when idle, unthrottled for an action), displayed then on an undisplayed workspace
  async 'hidden-tab'() {
    const { execFileSync } = require('node:child_process');
    const sway = (...a) => execFileSync('swaymsg', a, { encoding: 'utf8' });
    const base = await serve(page('<style>body{margin:0;height:3000px;background:#c81e8a}</style><script>window.__c = 0; window.__t = 0; setInterval(() => window.__t++, 50); addEventListener("mousedown", () => window.__c++)</script>'));
    const w = mkWin();
    const bounded = (p, ms = 3000) => Promise.race([p.catch((e) => `error ${e.message}`), sleep(ms).then(() => 'hangs')]);
    const make = async (visible, under) => {
      const view = new WebContentsView({ webPreferences: { backgroundThrottling: true } });
      w.contentView.addChildView(view, under ? 0 : undefined);
      view.setBounds({ x: 0, y: 0, width: 800, height: 600 });
      await view.webContents.loadURL(base);
      if (!visible) { await sleep(600); view.setVisible(false); }
      return view;
    };
    const cover = await make(true);
    const rate = async (wc) => { const a = await wc.executeJavaScript('window.__t'); await sleep(2000); return Math.round(((await wc.executeJavaScript('window.__t')) - a) / 2); };
    let n = 0;
    const act = async (wc) => {
      const green = (n++ % 2) === 0, want = green ? [30, 138, 60] : [30, 60, 200];
      await wc.executeJavaScript(`document.body.style.background = '${green ? '#1e8a3c' : '#1e3cc8'}'; scrollTo(0, 0); window.__c = 0`);
      await sleep(600);
      const capture = await bounded(wc.capturePage().then((img) => { const b = img.toBitmap(); const px = [b[2], b[1], b[0]]; return px.every((v, i) => Math.abs(v - want[i]) < 30) ? 'fresh' : `stale ${px}`; }, (e) => e.message));
      const mouse = (type, extra) => wc.debugger.sendCommand('Input.dispatchMouseEvent', { type, x: 100, y: 100, ...extra });
      await bounded(mouse('mousePressed', { button: 'left', clickCount: 1 }));
      await bounded(mouse('mouseReleased', { button: 'left', clickCount: 1 }));
      await bounded(mouse('mouseWheel', { deltaX: 0, deltaY: 200 }));
      await sleep(700);
      const { clicks, scrolled } = await wc.executeJavaScript('({ clicks: window.__c, scrolled: scrollY > 0 })');
      return { capture, clicks, scrolled };
    };
    const lease = async (view, again) => {
      const wc = view.webContents;
      const idle = await rate(wc);
      wc.setBackgroundThrottling(false);
      await bounded(wc.capturePage(), 900); // the wake capture
      const done = await act(wc);
      wc.setBackgroundThrottling(true);
      await sleep(1500);
      const afterFlip = await rate(wc); // no further capture: is the page throttled again by the flip alone?
      let afterUnpin = null;
      if (again && afterFlip > 3) { await bounded(wc.capturePage(), 900); await sleep(1500); afterUnpin = await rate(wc); }
      return { idle, ...done, afterFlip, afterUnpin };
    };
    const hidden = await make(false, true);
    hidden.webContents.debugger.attach('1.3');
    const out = { displayed: [await lease(hidden, true), await lease(hidden, true)] };
    sway('workspace', '9');
    await sleep(1500);
    out.undisplayed = [await lease(hidden, true), await lease(hidden, true)];
    // never composited: navigated out of the window, then put under the cover (the surface pulse)
    const fresh = new WebContentsView({ webPreferences: { backgroundThrottling: true } });
    fresh.setBounds({ x: 0, y: 0, width: 800, height: 600 });
    await fresh.webContents.loadURL(base);
    w.contentView.addChildView(fresh, 0);
    await sleep(600);
    fresh.setVisible(false);
    fresh.webContents.debugger.attach('1.3');
    out.undisplayedNewTab = await lease(fresh, true);
    sway('workspace', '1');
    return out;
  },

  // every override an agent can leave: set each one, detach(), and see which is still in force (same document, then new ones)
  async 'detach-overrides'() {
    let hits = 0;
    const seen = [];
    const base = await serve((q, res) => {
      if (q.url === '/sw.js') { res.setHeader('content-type', 'text/javascript'); res.end("self.addEventListener('install', () => self.skipWaiting()); self.addEventListener('activate', (e) => e.waitUntil(clients.claim())); self.addEventListener('fetch', (e) => { if (e.request.url.includes('/sw-probe')) e.respondWith(new Response('worker')); });"); return; }
      if (q.url.startsWith('/sw-probe')) { res.end('network'); return; }
      if (q.url.startsWith('/cached')) { hits += 1; res.setHeader('cache-control', 'max-age=600'); res.end('c'); return; }
      seen.push(q.headers['x-probe'] ?? null);
      res.setHeader('content-type', 'text/html');
      if (q.url.startsWith('/csp')) res.setHeader('content-security-policy', "script-src 'none'");
      res.end('<!doctype html><title>probe</title><script>window.__ran = true</script><p>x</p>');
    });
    const w = mkWin();
    const view = new WebContentsView();
    w.contentView.addChildView(view);
    view.setBounds({ x: 0, y: 0, width: 800, height: 600 });
    const wc = view.webContents;
    await wc.loadURL(base);
    const js = (code) => wc.executeJavaScript(code).catch((e) => { throw new Error(`${code.slice(0, 60)}: ${e.message}`); });
    const normalUa = wc.getUserAgent();
    const spin = () => js(`Array.from({ length: 9 }, () => { const t = performance.now(); let x = 0; for (let i = 0; i < 1e7; i++) x += i; return performance.now() - t }).sort((a, b) => a - b)[4]`); // the median: a single short loop can slip between two throttle slices, a load spike slows a few
    const state = async () => ({
      width: await js('window.innerWidth'),
      touch: await js('navigator.maxTouchPoints'),
      dark: await js(`matchMedia('(prefers-color-scheme: dark)').matches`),
      ua: await js(`navigator.userAgent.startsWith('ProbeUA')`),
      geo: await js(`new Promise((r) => navigator.geolocation.getCurrentPosition((p) => r(p.coords.latitude), () => r(null), { timeout: 1500, maximumAge: 0 }))`),
      zone: await js('Intl.DateTimeFormat().resolvedOptions().timeZone'),
      locale: await js('new Intl.NumberFormat().resolvedOptions().locale'),
      focus: await js('document.hasFocus()'),
      worker: await js(`fetch('/sw-probe', { cache: 'no-store' }).then((r) => r.text(), () => 'failed')`),
      online: await js(`fetch('/o?' + Math.random(), { cache: 'no-store' }).then(() => true, () => false)`),
      header: await js(`fetch('/h?' + Math.random(), { cache: 'no-store' }).then(() => true, () => false)`).then(() => seen[seen.length - 1]),
      cached: await (async () => { await js(`fetch('/cached').then((r) => r.text())`); const n = hits; await js(`fetch('/cached').then((r) => r.text())`); return hits === n; })(),
      intercepted: await js(`Promise.race([fetch('/i?' + Math.random(), { cache: 'no-store' }).then(() => false, () => true), new Promise((r) => setTimeout(() => r(true), 1500))])`),
    });
    const onNewDocument = async () => {
      await wc.loadURL(`${base}/plain?${Math.random()}`); const scripts = await js('window.__ran === true');
      await wc.loadURL(`${base}/csp?${Math.random()}`); const cspBypassed = await js('window.__ran === true');
      await wc.loadURL(base);
      return { scripts, cspBypassed };
    };
    const snapshot = async () => ({ ...(await state()), ...(await onNewDocument()), spinMs: await spin() });
    await js(`navigator.serviceWorker.register('/sw.js').then(() => navigator.serviceWorker.ready).then(() => true)`);
    await wc.loadURL(base); // now controlled by the worker
    const clean = await snapshot();
    wc.debugger.attach('1.3');
    const send = (m, p) => wc.debugger.sendCommand(m, p);
    await send('Network.enable');
    await send('Page.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 333, height: 444, deviceScaleFactor: 1, mobile: false });
    await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 3 });
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    await send('Emulation.setUserAgentOverride', { userAgent: 'ProbeUA/1' });
    await send('Emulation.setGeolocationOverride', { latitude: 12.5, longitude: 3, accuracy: 1 });
    await send('Emulation.setTimezoneOverride', { timezoneId: 'Pacific/Chatham' });
    await send('Emulation.setLocaleOverride', { locale: 'eu' });
    await send('Emulation.setCPUThrottlingRate', { rate: 20 });
    await send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await send('Network.setExtraHTTPHeaders', { headers: { 'x-probe': 'yes' } });
    await send('Network.setCacheDisabled', { cacheDisabled: true });
    await send('Network.setBypassServiceWorker', { bypass: true });
    await send('Page.setBypassCSP', { enabled: true });
    await send('Fetch.enable', { patterns: [{ urlPattern: '*/i?*' }] });
    const overridden = { ...(await state()), ...(await onNewDocument()), spinMs: await spin() };
    await send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    const offline = await js(`fetch('/o?' + Math.random(), { cache: 'no-store' }).then(() => false, () => true)`);
    await send('Emulation.setScriptExecutionDisabled', { value: true });
    const scriptsDisabled = await onNewDocument().then((r) => !r.scripts, () => true); // a disabled page also refuses executeJavaScript
    wc.debugger.detach();
    await sleep(500);
    await wc.loadURL(base);
    return { clean, overridden, offline, scriptsDisabled, left: await snapshot(), uaRestored: wc.getUserAgent() === normalUa };
  },

  // a view that is not composited: what settles, on a never-attached view and on one removed after it was shown
  async uncomposited() {
    const html = `<input id=i style="position:fixed;left:10px;top:10px;width:200px;height:30px"><div style="height:3000px;background:#c81e8a"></div>`;
    const base = await serve(page(html));
    const w = mkWin();
    const bounded = (p, ms = 3000) => Promise.race([Promise.resolve(p).then((v) => ({ settled: true, v }), (e) => ({ settled: true, error: String(e.message) })), sleep(ms).then(() => ({ settled: false }))]);
    const capture = async (wc) => { const r = await bounded(wc.capturePage()); return r.settled ? (r.v ? `${r.v.getSize().width}x${r.v.getSize().height}` : r.error) : 'hangs'; };
    const cdp = async (wc, method, params) => { const r = await bounded(wc.debugger.sendCommand(method, params)); return r.settled ? (r.error ?? 'settles') : 'hangs'; };
    const measure = async (view) => {
      const wc = view.webContents;
      wc.debugger.attach('1.3');
      const capturePage = await capture(wc);
      const screenshot = await cdp(wc, 'Page.captureScreenshot', {});
      await wc.executeJavaScript('document.getElementById("i").focus()');
      const insert = await cdp(wc, 'Input.insertText', { text: 'typed' });
      const press = await cdp(wc, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: 20, y: 20, button: 'left', clickCount: 1 });
      const wheel = await cdp(wc, 'Input.dispatchMouseEvent', { type: 'mouseWheel', x: 20, y: 200, deltaX: 0, deltaY: 100 });
      const typed = await wc.executeJavaScript('document.getElementById("i").value');
      wc.debugger.detach();
      return { capturePage, screenshot, insert, press, wheel, typed };
    };
    const never = new WebContentsView();
    await never.webContents.loadURL(base);
    const shown = new WebContentsView();
    w.contentView.addChildView(shown);
    shown.setBounds({ x: 0, y: 0, width: 800, height: 600 });
    await shown.webContents.loadURL(base);
    await sleep(800);
    const attached = await capture(shown.webContents);
    w.contentView.removeChildView(shown);
    await sleep(300);
    return { attached, neverAttached: await measure(never), detachedAfterShown: await measure(shown) };
  },

  // a secret sealed by one Electron, opened by another (same app name, same keyring)
  async 'ss-write'() {
    app.setName('orchestra');
    const backend = safeStorage.getSelectedStorageBackend?.() ?? null;
    const sealed = safeStorage.encryptString('sealed-s3cret');
    fs.writeFileSync(path.join(DIR, 'ss.bin'), sealed);
    return { backend, prefix: sealed.subarray(0, 3).toString() };
  },

  async 'ss-read'() {
    app.setName('orchestra');
    const sealed = fs.readFileSync(path.join(DIR, 'ss.bin'));
    const read = (f) => f().then((v) => ({ ok: v }), (e) => ({ error: e.message }));
    return {
      backend: safeStorage.getSelectedStorageBackend?.() ?? null,
      sync: await read(async () => safeStorage.decryptString(sealed)),
      async: safeStorage.decryptStringAsync ? await read(async () => (await safeStorage.decryptStringAsync(sealed))) : null,
    };
  },

  async 'mv3-extension'() {
    const ext = path.join(DIR, 'ext');
    fs.mkdirSync(ext, { recursive: true });
    const base = await serve(page('<p>x</p>'));
    fs.writeFileSync(path.join(ext, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'probe', version: '1', background: { service_worker: 'sw.js' }, action: { default_title: 'x' }, permissions: ['storage', 'offscreen', 'privacy'], host_permissions: ['<all_urls>'], content_scripts: [{ matches: ['<all_urls>'], js: ['cs.js'], run_at: 'document_end' }] }));
    fs.writeFileSync(path.join(ext, 'sw.js'), `chrome.runtime.onMessage.addListener((_m, _s, reply) => { reply({ sw: true, action: typeof chrome.action, offscreen: typeof chrome.offscreen, privacy: typeof chrome.privacy, tabs: typeof chrome.tabs, windows: typeof chrome.windows }); return true; });`);
    fs.writeFileSync(path.join(ext, 'cs.js'), `chrome.runtime.sendMessage({}, (r) => { document.title = 'ext:' + JSON.stringify(r ?? { err: chrome.runtime.lastError?.message }); });`);
    const ses = session.fromPartition('persist:ext');
    await (ses.extensions?.loadExtension ? ses.extensions.loadExtension(ext) : ses.loadExtension(ext));
    const w = mkWin({ webPreferences: { session: ses } });
    await w.loadURL(base);
    const title = await until(() => w.webContents.getTitle().startsWith('ext:') && w.webContents.getTitle(), 8000);
    return { reply: title ? JSON.parse(String(title).slice(4)) : null };
  },
};

app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  try {
    out({ scen: SCEN, ...(await scenarios[SCEN]()) });
    app.exit(0);
  } catch (e) {
    out({ scen: SCEN, error: String(e && e.stack || e) });
    app.exit(1);
  }
});
setTimeout(() => { out({ scen: SCEN, error: 'timeout 90s' }); app.exit(1); }, 90_000);
