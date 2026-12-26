// A fake 1Password CLI for scripts/e2e-browser-signin.mjs (#1163). NEVER the human's `op`: it serves the vault file of the rig's own directory,
// records every call (argv + the terminal it ran in) and plays the approval — asked once per terminal, like the real one.
// usage: node fake-op.cjs <dir> <op args…>   (dir holds vault.json, mode, gate-open, calls.jsonl)
const fs = require('node:fs');
const path = require('node:path');

const [dir, ...args] = process.argv.slice(2);
const read = (f, d) => { try { return fs.readFileSync(path.join(dir, f), 'utf8'); } catch { return d; } };
const stat = fs.readFileSync('/proc/self/stat', 'utf8').split(') ').pop().split(' ');
const tty = Number(stat[4]); // field 7: the controlling terminal
const terminal = `${stat[3]}-${tty}`; // session + terminal
const mode = read('mode', 'auto').trim();
const call = { t: Date.now(), args, tty, terminal, stdinTty: !!process.stdin.isTTY, prompted: false };
const log = () => fs.appendFileSync(path.join(dir, 'calls.jsonl'), JSON.stringify(call) + '\n');
const die = (message) => { log(); process.stderr.write(`[ERROR] 2026/12/25 00:00:00 ${message}\n`); process.exit(1); };
const flag = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
// like the real op 2.44: coloured JSON on a terminal, unless told not to
const colour = (s) => (process.stdout.isTTY && !args.includes('--no-color') ? s.replace(/[[\]{}]|"[^"]*"/g, '\x1b[1m$&\x1b[0m') : s);
const out = (s) => { log(); process.stdout.write(colour(s)); };
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const vault = JSON.parse(read('vault.json', '{"accounts":[],"items":[]}'));
if (mode === 'locked') die('account is not signed in');
if (args[0] === 'account' && args[1] === 'list') {
  out(JSON.stringify(vault.accounts, null, 2));
  process.exit(0);
}
// the approval: once per terminal
const approved = path.join(dir, `approved-${terminal}`);
if (!fs.existsSync(approved)) {
  call.prompted = true;
  fs.appendFileSync(path.join(dir, 'prompts.jsonl'), JSON.stringify({ t: Date.now(), terminal, args }) + '\n');
  if (mode === 'deny') die('authorization prompt dismissed, please try again');
  if (mode === 'hang') { log(); sleep(10 * 60_000); }
  if (mode === 'gate') while (!fs.existsSync(path.join(dir, 'gate-open'))) sleep(100);
  fs.writeFileSync(approved, '');
}
const account = flag('--account');
const mine = vault.items.filter((i) => i.account === account);
if (args[0] === 'item' && args[1] === 'list') {
  out(JSON.stringify(mine.map((i) => ({ id: i.id, title: i.title, additional_information: i.username, urls: [{ primary: true, href: i.url }] })), null, 2));
  process.exit(0);
}
if (args[0] === 'item' && args[1] === 'get') {
  const item = mine.find((i) => i.id === args[2]);
  if (!item) die(`"${args[2]}" isn't an item`);
  if (args.includes('--otp')) {
    out(`${item.otp}\n`);
    process.exit(0);
  }
  out(JSON.stringify({ id: item.id, title: item.title, fields: [
    { id: 'username', type: 'STRING', purpose: 'USERNAME', value: item.username },
    { id: 'password', type: 'CONCEALED', purpose: 'PASSWORD', value: item.password },
    ...(item.otp ? [{ id: 'otp', type: 'OTP', value: 'otpauth://totp/x?secret=UNUSEDSEED', totp: item.otp }] : []),
  ] }, null, 2));
  process.exit(0);
}
die(`unknown command ${args.join(' ')}`);
