#!/usr/bin/env python3
"""A virtual keyboard in the RIG's own compositor: one « h » per line read on stdin, routed by the compositor to whatever holds the NATIVE focus.
Usage: wl-type.py <wayland socket path>. Python because the keymap is passed as a file descriptor, which Node cannot send."""
import array, os, socket, struct, sys, tempfile, time

KEYMAP = b'''xkb_keymap {
xkb_keycodes "k" { minimum = 8; maximum = 16; <K1> = 9; };
xkb_types "t" { include "complete" };
xkb_compatibility "c" { include "complete" };
xkb_symbols "s" { name[group1]="rig"; key <K1> { [ h ] }; };
};\0'''

s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
s.connect(sys.argv[1])
buf = b''

def msg(obj, opcode, args=b'', fds=()):
    data = struct.pack('=II', obj, ((8 + len(args)) << 16) | opcode) + args
    anc = [(socket.SOL_SOCKET, socket.SCM_RIGHTS, array.array('i', fds))] if fds else []
    s.sendmsg([data], anc)

def string(v):
    b = v.encode() + b'\0'
    return struct.pack('=I', len(b)) + b + b'\0' * (-len(b) % 4)

def events():
    global buf
    while True:
        while len(buf) >= 8:
            obj, word = struct.unpack_from('=II', buf)
            size = word >> 16
            if len(buf) < size:
                break
            body, buf = buf[8:size], buf[size:]
            yield obj, word & 0xffff, body
        chunk = s.recv(4096)
        if not chunk:
            raise SystemExit('the compositor closed the connection')
        buf += chunk

def sync(callback):
    msg(1, 0, struct.pack('=I', callback))
    for obj, op, body in events():
        if obj == 1 and op == 0:
            raise SystemExit('wayland error: ' + repr(body))
        if obj == 2 and op == 0:
            name, length = struct.unpack_from('=II', body)
            globals_[body[8:8 + length - 1].decode()] = name
        if obj == callback:
            return

globals_ = {}
msg(1, 1, struct.pack('=I', 2))  # wl_display.get_registry -> 2
sync(3)
for iface, new in (('wl_seat', 4), ('zwp_virtual_keyboard_manager_v1', 5)):
    msg(2, 0, struct.pack('=I', globals_[iface]) + string(iface) + struct.pack('=II', 1, new))
msg(5, 0, struct.pack('=II', 4, 6))  # create_virtual_keyboard(seat) -> 6
with tempfile.TemporaryFile() as f:
    f.write(KEYMAP)
    f.flush()
    msg(6, 0, struct.pack('=II', 1, len(KEYMAP)), fds=(f.fileno(),))  # keymap(xkb_v1, fd, size)
    sync(7)
print('ready', flush=True)
next_id = 8
for _ in sys.stdin:
    for state in (1, 0):  # key(time, KEY code 1 = <K1>, pressed / released)
        msg(6, 1, struct.pack('=III', int(time.monotonic() * 1000) & 0xffffffff, 1, state))
        time.sleep(0.01)
    sync(next_id)
    next_id += 1
    print('typed', flush=True)
