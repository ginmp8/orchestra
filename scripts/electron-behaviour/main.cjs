// #1159: bare-Electron probe of the behaviours the code relies on. One scenario per start (PROBE_SCEN), one JSON line `PROBE {…}` on stdout.
// No product code: it measures the Electron binary that runs it. The assertions live in behaviour.rig.test.mjs.
'use strict';
const { app, BrowserWindow, WebContentsView, View, session, safeStorage } = require('electron');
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

  async 'emulation-detach'() {
    const base = await serve(page('<p>x</p>'));
    const w = mkWin();
    const view = new WebContentsView();
    w.contentView.addChildView(view);
    view.setBounds({ x: 0, y: 0, width: 800, height: 600 });
    await view.webContents.loadURL(base);
    const wc = view.webContents;
    const width = () => wc.executeJavaScript('window.innerWidth');
    const before = await width();
    wc.debugger.attach('1.3');
    await wc.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width: 333, height: 444, deviceScaleFactor: 1, mobile: false });
    const emulated = await until(async () => (await width()) === 333 && 333, 3000);
    wc.debugger.detach();
    await sleep(500);
    const afterDetach = await width();
    wc.debugger.attach('1.3');
    await wc.debugger.sendCommand('Emulation.clearDeviceMetricsOverride');
    await sleep(500);
    const afterClear = await width();
    return { before, emulated, afterDetach, afterClear };
  },

  async 'mv3-extension'() {
    const ext = path.join(DIR, 'ext');
    fs.mkdirSync(ext, { recursive: true });
    const base = await serve(page('<p>x</p>'));
    fs.writeFileSync(path.join(ext, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'probe', version: '1', background: { service_worker: 'sw.js' }, action: { default_title: 'x' }, permissions: ['storage'], host_permissions: ['<all_urls>'], content_scripts: [{ matches: ['<all_urls>'], js: ['cs.js'], run_at: 'document_end' }] }));
    fs.writeFileSync(path.join(ext, 'sw.js'), `chrome.runtime.onMessage.addListener((_m, _s, reply) => { reply({ sw: true, action: typeof chrome.action, onClicked: typeof chrome.action?.onClicked, tabs: typeof chrome.tabs, windows: typeof chrome.windows }); return true; });`);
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
setTimeout(() => { out({ scen: SCEN, error: 'timeout 40s' }); app.exit(1); }, 40_000);
