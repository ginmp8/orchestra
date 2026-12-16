// #457 — how index.ts wires the two roles over #455/#456's lock decision (source-level pins; the transport itself is driven in hostd-transport.test.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');
const index = fs.readFileSync(path.join(root, 'src/main/index.ts'), 'utf8');
const between = (a: string, b: string): string => index.slice(index.indexOf(a), index.indexOf(b, index.indexOf(a) + 1));

test('#457 — the daemon role captures ipcMain BEFORE it registers the host channels, then serves them once the hooks socket is bound', () => {
  const capture = index.indexOf("ROLE === 'hostd' ? captureIpcHandle(ipcMain)");
  const reg = index.indexOf("if (ROLE === 'hostd') registerHostChannels();");
  assert.ok(capture > 0 && reg > capture, 'capture is installed before registerHostChannels() runs');
  assert.match(index, /await hostdBoot\.bootHostd\(\{ attachHandlers: hostdIpc\?\.handlers \?\? null,/, 'the daemon boot is handed the captured handlers');
  const hostd = fs.readFileSync(path.join(root, 'src/main/hostd.ts'), 'utf8');
  assert.match(hostd, /runHostd\(\{[\s\S]{0,200}afterSocketBound: async \(\) => \{\s*if \(o\.attachHandlers\) await startHostdAttachServer\(o\.attachHandlers\)/);
  assert.match(hostd, /hostdSocketBound\(\)\)\) return;\n\s*await opts\.afterSocketBound\?\.\(\);/, 'the attach server starts only once the hooks socket is ours');
  assert.match(hostd, /void stopHostdAttachServer\(\);\n\s*stopHostServices\(\);/, 'the daemon quit stops the attach server, then every host service');
  // #462: the app registers NO host channel (it forwards them to the daemon); the daemon never registers frontend-only ones
  assert.doesNotMatch(between('function registerFrontend()', 'if (ROLE === \'app\') registerFrontend()'), /registerHostChannels\(\)/);
  const host = between('function registerHostChannels()', 'if (ROLE === \'hostd\') registerHostChannels()');
  for (const must of ['METHOD_IPC_CHANNELS', 'registerBusPaneIpc()', 'registerPauseUiIpc()', 'registerWatchersIpc()', "'bus:setSwitches'", "'bus:resolveHumanGate'"]) assert.ok(host.includes(must), `${must} is a host channel`);
  for (const never of ['initVoice', 'initBrowserPanels', 'registerBlocNavigationIpc', 'dialog:pickDir']) assert.ok(!host.includes(never), `${never} stays frontend-only`);
});

test('#457/#462 — the app ATTACHES to the daemon (started when none runs) and never hosts: no host boot, forwarded channels, quit touches nothing host-side', () => {
  assert.match(index, /const d = ensureDaemonForApp\(\{[\s\S]{0,400}if \(d\.ok\) \{\s*attachAsClient = true;/);
  assert.doesNotMatch(between('const d = ensureDaemonForApp(', "} else {\n    // The windowless host without its lock"), /exitBeforeReady|acquireHostRole/);
  const ready = between("if (ROLE === 'app') {\n        // #462", "hostdBoot = await import('./hostd')");
  assert.match(ready, /if \(!attachAsClient\) \{[\s\S]{0,700}app\.exit\(1\);\s*return;/, 'no daemon (none running, none startable): ONE line, then exit — no hosting fallback');
  assert.match(ready, /hostdLink = await attachHostdClient\(/);
  assert.match(ready, /createClientWindow\(hostdLink\);[\s\S]{0,120}return;/, 'the client returns before the daemon\'s boot');
  assert.doesNotMatch(ready, /createMainWindow|startHostServices|hostPreBoot|bootHostd/);
  assert.match(index, /if \(!hostdLink\) shutdownSubsystems\(\)/);
  assert.match(index, /if \(hostdLink\) \{\n\s*stopAppUpdate\(\);\n\s*hostdLink\.close\(\);\n\s*shutdownFrontend\(\);\n\s*\} else shutdownSubsystems\(\)/);
  const at = index.indexOf('async function createClientWindow');
  const fn = index.slice(at, index.indexOf('\n}\n', at));
  assert.match(fn, /installForwarders\(ipcMain, link, METHOD_IPC_CHANNELS, \{ \.\.\.terminals, \.\.\.appLocal \}\)/);
  assert.match(fn, /link\.onPush\(\(channel, args\) => \{[\s\S]{0,500}runHostOpen\([\s\S]{0,400}send\(channel, \.\.\.args\);/);
  assert.match(fn, /link\.call\(PARKED_METHOD, \[\]\)/, 'parked requests are pulled once the window has loaded');
  assert.match(fn, /webContents\.reload\(\)/, 'a reattach reloads the window so every slice is re-pulled');
  assert.doesNotMatch(fn, /store\.|startHooksServer|initBus|startHostServices/);
});

test('#457 — a refused / unreachable attach tells the human, frees the client lock and exits', () => {
  assert.match(index, /dialog\.showErrorBox\('Orchestra', msg\);\n\s*releaseClientLock\(lockDeps\);\n\s*app\.exit\(0\)/);
});
