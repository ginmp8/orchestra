// #1164 — one mechanism arm per fresh Electron: can a page NEVER shown be clicked, typed and captured, whatever the window does?
// Scenarios in order: displayed · away (the window's sway workspace not shown) · dpms (output off) · lock (swaylock). Run by measure-offscreen-drive.mjs.
'use strict';
const { app, BrowserWindow, WebContentsView, nativeImage } = require('electron');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');

const ARM = process.env.OSD_ARM;
const OUT = process.env.OSD_OUT;
const SCENARIOS = (process.env.OSD_SCENARIOS || 'displayed,away,dpms,lock').split(',');
app.commandLine.appendSwitch('ozone-platform', 'wayland');
for (const s of (process.env.OSD_SWITCHES || '').split(';').filter(Boolean)) {
  const [k, v] = s.split('=');
  app.commandLine.appendSwitch(k, v);
}
app.on('window-all-closed', () => {});

const SIZE = { width: 1000, height: 700 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const withT = (p, ms) =>
  Promise.race([
    Promise.resolve(p).then((v) => ({ v }), (e) => ({ error: String((e && e.message) || e).slice(0, 120) })),
    sleep(ms).then(() => ({ timeout: true })),
  ]);
const sh = (cmd, args) => cp.execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

const PAGE = (c) => `<!doctype html><meta charset=utf-8><body style="margin:0;background:#${c}">
<input id=i style="position:absolute;left:20px;top:20px;width:300px;height:40px;font-size:24px">
<button id=b style="position:absolute;left:20px;top:100px;width:200px;height:60px" onclick="window.clicks=(window.clicks||0)+1">b</button>
<div style="position:absolute;top:200px;height:3000px;width:1px"></div>
<script>window.t=0;window.r=0;setInterval(()=>t++,50);(function f(){r++;requestAnimationFrame(f)})()</script>`;

let serverUrl = '';
const startServer = () =>
  new Promise((res) => {
    const srv = http.createServer((q, r) => {
      const c = new URL(q.url, 'http://x').searchParams.get('c') || '00ff00';
      r.setHeader('content-type', 'text/html');
      r.end(PAGE(c.replace(/[^0-9a-f]/g, '')));
    });
    srv.listen(0, '127.0.0.1', () => {
      serverUrl = `http://127.0.0.1:${srv.address().port}`;
      res();
    });
  });

// distinct colours, never magenta (the human's UI) — every capture must show the one just set
let colorSeq = 0;
const nextColor = () => {
  colorSeq += 1;
  const r = (colorSeq * 37) % 200;
  const g = 40 + ((colorSeq * 71) % 200);
  const b = (colorSeq * 13) % 120;
  return [r, g, b].map((x) => x.toString(16).padStart(2, '0')).join('');
};
const near = (px, hex) => {
  const want = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return px.every((v, i) => Math.abs(v - want[i]) <= 6);
};
const pixel = (img, x, y) => {
  const { width, height } = img.getSize();
  if (!width || !height) return null;
  const sx = Math.min(width - 1, Math.round((x * width) / SIZE.width));
  const sy = Math.min(height - 1, Math.round((y * height) / SIZE.height));
  const bm = img.toBitmap();
  const o = (sy * width + sx) * 4;
  return [bm[o + 2], bm[o + 1], bm[o]];
};
const classify = (res, want) => {
  if (res.timeout) return 'timeout';
  if (res.error) return `error:${res.error.slice(0, 50)}`;
  const img = res.v;
  if (!img || img.isEmpty()) return 'empty';
  const px = pixel(img, 600, 500);
  return near(px, want) ? 'fresh' : `stale:${px}`;
};

let win; // the human's window
let result_children = null;
let keep = []; // strong refs: a GC'd view/window takes its webContents with it
function makeTarget() {
  const view = (webPreferences) => new WebContentsView({ webPreferences: webPreferences || {} });
  const bounds = { x: 0, y: 0, ...SIZE };
  if (ARM === 'view-hidden' || ARM === 'view-hidden-switches' || ARM === 'view-hidden-bt0') {
    const v = view();
    v.setBounds(bounds);
    win.contentView.addChildView(v, 0);
    v.setVisible(false);
    keep.push(v);
    return { wc: v.webContents, view: v };
  }
  // below the window's own UI page: Chromium counts it visible (it paints), the human never sees it
  if (ARM === 'view-under' || ARM === 'view-under-bt0' || ARM === 'view-under-switches') {
    const v = view();
    v.setBounds(bounds);
    win.contentView.addChildView(v, 0);
    keep.push(v);
    return { wc: v.webContents, view: v };
  }
  // outside the window: visible to Chromium, never on the human's screen
  if (ARM.startsWith('off-')) {
    const v = view();
    const off = ARM.startsWith('off-px') ? { x: 1399, y: 869, ...SIZE } : ARM.startsWith('off-neg') ? { x: -SIZE.width - 50, y: 0, ...SIZE } : { x: 4000, y: 0, ...SIZE };
    v.setBounds(off);
    win.contentView.addChildView(v, 0);
    keep.push(v);
    result_children = win.contentView.children.length;
    if (ARM.includes('-wake')) v.setVisible(false);
    return { wc: v.webContents, view: v };
  }
  if (ARM === 'view-detached') {
    const v = view();
    v.setBounds(bounds);
    keep.push(v);
    return { wc: v.webContents, view: v };
  }
  if (ARM === 'hidden-window') {
    const host = new BrowserWindow({ show: false, ...SIZE, paintWhenInitiallyHidden: true });
    const v = view();
    host.contentView.addChildView(v);
    v.setBounds(bounds);
    keep.push(host, v);
    return { wc: v.webContents, view: v };
  }
  if (ARM === 'osr-window') {
    const host = new BrowserWindow({ show: false, ...SIZE, webPreferences: { offscreen: true } });
    keep.push(host);
    return { wc: host.webContents, host, osr: true };
  }
  if (ARM === 'osr-view' || ARM === 'osr-view-attached') {
    const v = view({ offscreen: true });
    v.setBounds(bounds);
    if (ARM === 'osr-view-attached') win.contentView.addChildView(v);
    keep.push(v);
    return { wc: v.webContents, view: v, osr: true };
  }
  if (ARM === 'osr-host') {
    const host = new BrowserWindow({ show: false, ...SIZE, webPreferences: { offscreen: true } });
    const v = view();
    host.contentView.addChildView(v);
    v.setBounds(bounds);
    keep.push(host, v);
    return { wc: v.webContents, view: v };
  }
  throw new Error(`unknown arm ${ARM}`);
}

async function main() {
  await app.whenReady();
  await startServer();
  win = new BrowserWindow({ width: 1400, height: 900, show: true, webPreferences: {} });
  await win.loadURL(`data:text/html,<body style="margin:0;background:%23ff00ff">human`);
  await sleep(800);

  const target = makeTarget();
  const wc = target.wc;
  let lastPaint = null;
  let paints = 0;
  if (target.osr) {
    wc.on('paint', (_e, _d, image) => {
      lastPaint = image;
      paints += 1;
    });
    wc.setFrameRate(30);
  }
  if (/bt0|switches/.test(ARM)) wc.setBackgroundThrottling(false);
  wc.debugger.attach('1.3');
  const send = (m, p) => withT(wc.debugger.sendCommand(m, p), 3000);
  const js = (s) => withT(wc.executeJavaScript(s, true), 2000);
  // two page frames (bounded): the change has had a chance to be drawn
  const settle = () => js('new Promise(r=>{let d=false;const f=()=>{if(!d){d=true;r()}};requestAnimationFrame(()=>requestAnimationFrame(f));setTimeout(f,300)})');
  const focusBefore = win.webContents.isFocused();

  const load = async (c) => withT(wc.loadURL(`${serverUrl}/p?c=${c}`), 8000);

  const wake = ARM.includes('-wake');
  const show = async () => { if (wake) { target.view.setVisible(true); wc.setBackgroundThrottling(false); await sleep(120); } };
  const park = async () => { if (wake) { wc.setBackgroundThrottling(true); target.view.setVisible(false); await sleep(120); } };
  const captures = async (label) => {
    await show();
    const out = {};
    const methods = {
      capturePage: async () => withT(wc.capturePage(), 3000),
      twice: async () => {
        await withT(wc.capturePage(), 3000);
        return withT(wc.capturePage(), 3000);
      },
      stayHidden: async () => withT(wc.capturePage({ x: 0, y: 0, ...SIZE }, { stayHidden: true }), 3000),
      cdp: async () => {
        const r = await send('Page.captureScreenshot', { format: 'png' });
        return r.v ? { v: nativeImage.createFromBuffer(Buffer.from(r.v.data, 'base64')) } : r;
      },
    };
    if (target.osr) {
      methods.paint = async () => {
        const before = paints;
        wc.invalidate();
        for (let i = 0; i < 60 && paints === before; i++) await sleep(25);
        return paints === before ? { timeout: true } : { v: lastPaint };
      };
    }
    for (const [name, fn] of Object.entries(methods)) {
      const c = nextColor();
      await js(`document.body.style.background='#${c}'`);
      await settle();
      const t0 = Date.now();
      out[name] = classify(await fn(), c);
      out[`${name}_ms`] = Date.now() - t0;
    }
    await park();
    return out;
  };

  const input = async () => {
    await show();
    await js('window.clicks=0;document.getElementById("i").value="";document.activeElement.blur();window.scrollTo(0,0)');
    const click = async (x, y) => {
      const a = await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
      const b = await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
      return [a, b].map((r) => (r.timeout ? 'timeout' : r.error ? 'error' : 'ok')).join('+');
    };
    const dispatch = { button: await click(100, 130), field: await click(100, 40) };
    const typed = await send('Input.insertText', { text: 'hello' });
    const wheel = await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 500, y: 400, deltaX: 0, deltaY: 200 });
    await sleep(700);
    const state = await js('[window.clicks||0,document.getElementById("i").value,Math.round(scrollY)]');
    const [clicks, value, scrollY] = state.v || [null, null, null];
    await park();
    return { dispatch, typed: typed.timeout ? 'timeout' : typed.error ? 'error' : 'ok', wheel: wheel.timeout ? 'timeout' : wheel.error ? 'error' : 'ok', clicks, value, scrollY };
  };

  // a capture that shows the TYPED text: the field's white box changes when text is in it — compare the value the page reports instead (read above)
  const screen = () => {
    const f = path.join(OUT, `screen-${ARM}.png`);
    try {
      sh('grim', [f]);
    } catch (e) {
      return { error: String(e.message).slice(0, 80) };
    }
    const img = nativeImage.createFromPath(f);
    const { width, height } = img.getSize();
    const bm = img.toBitmap();
    let magenta = 0;
    let other = 0;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const o = (y * width + x) * 4;
        if (bm[o + 2] > 240 && bm[o + 1] < 16 && bm[o] > 240) magenta += 1;
        else other += 1;
      }
    }
    return { magentaShare: +(magenta / (magenta + other)).toFixed(3), nonMagentaPx: other };
  };

  const result = { arm: ARM, electron: process.versions.electron, chrome: process.versions.chrome, scenarios: {} };
  let lock = null;
  const scenario = {
    displayed: { enter: async () => {}, leave: async () => {} },
    away: {
      enter: async () => sh('swaymsg', ['workspace', 'number', '2']),
      leave: async () => sh('swaymsg', ['workspace', 'number', '1']),
    },
    dpms: {
      enter: async () => sh('swaymsg', ['output', 'HEADLESS-1', 'dpms', 'off']),
      leave: async () => sh('swaymsg', ['output', 'HEADLESS-1', 'dpms', 'on']),
    },
    lock: {
      enter: async () => {
        lock = cp.spawn('swaylock', ['-c', '000000'], { stdio: 'ignore' });
      },
      leave: async () => {
        try {
          process.kill(lock.pid, 'SIGUSR1');
        } catch {
          /* gone */
        }
      },
    },
  };

  const first = nextColor();
  const l0 = await load(first);
  result.firstLoad = l0.timeout ? 'timeout' : l0.error ? l0.error : 'ok';
  await sleep(600);
  for (const name of SCENARIOS) {
    const sc = scenario[name];
    await sc.enter();
    await sleep(700);
    const row = {};
    row.capture = await captures('a');
    row.input = await input();
    // navigation while hidden, then capture
    const navColor = nextColor();
    if (ARM.includes('-navshown')) await show();
    const n = await load(navColor);
    await settle();
    await sleep(300);
    await show();
    const cpr = classify(await withT(wc.capturePage(), 3000), navColor);
    await park();
    const after = target.osr
      ? await (async () => {
          const before = paints;
          wc.invalidate();
          for (let i = 0; i < 60 && paints === before; i++) await sleep(25);
          return paints === before ? 'timeout' : classify({ v: lastPaint }, navColor);
        })()
      : undefined;
    row.navigate = { load: n.timeout ? 'timeout' : n.error ? 'error' : 'ok', capturePage: cpr, ...(after ? { paint: after } : {}) };
    row.navigateInput = await input();
    if (name === 'displayed') row.screen = screen();
    row.focusKept = win.webContents.isFocused() === focusBefore;
    await sc.leave();
    await sleep(700);
    result.scenarios[name] = row;
  }

  // idle cost: what a parked page costs when nothing acts (OSR: painting stopped)
  if (target.osr) wc.stopPainting();
  if (/bt0|switches/.test(ARM)) wc.setBackgroundThrottling(true);
  await sleep(1500);
  const a = await js('[window.t,window.r]');
  await sleep(5000);
  const b = await js('[window.t,window.r]');
  result.idle = a.v && b.v ? { timersPerS: +((b.v[0] - a.v[0]) / 5).toFixed(1), rafPerS: +((b.v[1] - a.v[1]) / 5).toFixed(1) } : { unreadable: true };
  const pid = wc.getOSProcessId();
  const metrics = app.getAppMetrics();
  result.memoryKB = {
    renderer: metrics.find((m) => m.pid === pid)?.memory.workingSetSize ?? null,
    gpu: metrics.find((m) => m.type === 'GPU')?.memory.workingSetSize ?? null,
    total: metrics.reduce((s, m) => s + m.memory.workingSetSize, 0),
  };
  result.paints = paints;
  result.children = result_children;
  result.humanFocusKept = win.webContents.isFocused() === focusBefore;
  process.stdout.write(`OSD_RESULT ${JSON.stringify(result)}\n`);
  app.exit(0);
}
main().catch((e) => {
  process.stdout.write(`OSD_ERROR ${e.stack || e}\n`);
  app.exit(1);
});
