// One left click at (x, y) of a headless compositor's layout, through a zwlr_virtual_pointer_v1 of our own: a headless sway has no pointer device, so
// `swaymsg seat - cursor press` reaches no client. Raw Wayland wire protocol. Only for a rig's OWN compositor: the caller names its runtime dir and display.
import net from 'node:net';
import path from 'node:path';

const u32 = (...v) => { const b = Buffer.alloc(4 * v.length); v.forEach((n, i) => b.writeUInt32LE(n >>> 0, 4 * i)); return b; };
const str = (s) => { const n = Buffer.byteLength(s) + 1; const b = Buffer.alloc((n + 3) & ~3); b.write(s); return Buffer.concat([u32(n), b]); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function wlClick({ runtimeDir, display, x, y, width, height }) {
  const sock = net.createConnection(path.join(runtimeDir, display));
  const globals = new Map();
  const done = new Map();
  let buf = Buffer.alloc(0), failure = null, nextId = 2;
  const send = (obj, opcode, ...args) => { const body = Buffer.concat(args); sock.write(Buffer.concat([u32(obj, ((8 + body.length) << 16) | opcode), body])); };
  const registry = nextId++;
  sock.on('error', (e) => (failure = e));
  sock.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    while (buf.length >= 8) {
      const obj = buf.readUInt32LE(0), word = buf.readUInt32LE(4), size = word >>> 16, opcode = word & 0xffff;
      if (buf.length < size) return;
      const body = buf.subarray(8, size);
      buf = buf.subarray(size);
      if (obj === 1 && opcode === 0) failure = new Error(`wayland protocol error: ${body.subarray(12).toString().replace(/\0.*$/s, '')}`);
      else if (obj === registry && opcode === 0) { const len = body.readUInt32LE(4); globals.set(body.toString('utf8', 8, 8 + len - 1), body.readUInt32LE(0)); }
      else done.get(obj)?.();
    }
  });
  const sync = async () => {
    const id = nextId++;
    const answered = new Promise((r) => done.set(id, r));
    send(1, 0, u32(id));
    await Promise.race([answered, sleep(3000).then(() => { throw failure ?? new Error('wayland: no answer from the compositor'); })]);
    if (failure) throw failure;
  };
  try {
    send(1, 1, u32(registry));
    await sync();
    const name = globals.get('zwlr_virtual_pointer_manager_v1');
    if (name === undefined) throw new Error('the compositor offers no virtual pointer');
    const manager = nextId++, pointer = nextId++;
    send(registry, 0, u32(name), str('zwlr_virtual_pointer_manager_v1'), u32(1, manager));
    send(manager, 0, u32(0, pointer));
    await sync();
    await sleep(400); // clients bind wl_pointer only once the seat says it has one
    const move = async (px, py) => { send(pointer, 1, u32(0, Math.round(px), Math.round(py), width, height)); send(pointer, 4); await sync(); await sleep(60); };
    await move(x - 3, y);
    await move(x, y);
    for (const state of [1, 0]) { send(pointer, 2, u32(0, 0x110, state)); send(pointer, 4); await sync(); await sleep(60); }
    await sleep(200);
  } finally {
    sock.destroy();
  }
}
