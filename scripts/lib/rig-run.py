#!/usr/bin/env python3
"""The one supervisor of a rig that opens Electron (#1178).

usage: rig-run.py [--watch-parent] -- <command...>

Runs <command> and, however it ends (success, failure, SIGTERM/SIGINT/SIGKILL of the caller), closes everything it started, in order:
  1. the Electron main processes: SIGTERM, a bounded wait, then SIGKILL (and it says so);
  2. every other process, detached ones included (keepers, loops, browsers);
  3. the compositor and the private bus, LAST.
A Chromium `--type=` process never gets SIGTERM, and nothing gets a group signal: both crash Electron (core dumps of 0.6-3.3 GB).

One rig at a time on a computer (#1180): before <command> starts, the supervisor takes the turn (a file lock it alone holds, so
it goes back the moment it dies). A rig waits its turn before its own timers exist. No queue in CI, nor for a rig that a rig starts.

The supervisor is a subreaper in its own session, so an orphan stays its descendant and a signal to the caller's group does not
reach the rig's processes. Only its own descendants are ever signalled.
"""
import ctypes
import fcntl
import json
import os
import signal
import stat
import sys
import time

PR_SET_PDEATHSIG, PR_SET_CHILD_SUBREAPER = 1, 36
SIGNALS = (signal.SIGTERM, signal.SIGINT, signal.SIGHUP, signal.SIGQUIT)
REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


def say(msg):
    try:
        print(f'[rig-run] {msg}', file=sys.stderr, flush=True)
    except OSError:
        pass  # the caller's pipe is gone: the cleanup still runs


def read(path):
    try:
        with open(path, 'rb') as f:
            return f.read()
    except OSError:
        return b''


def descendants(root):
    """Every process below `root`, from the `children` files only (no scan of unrelated processes)."""
    out, stack = [], [root]
    while stack:
        pid = stack.pop()
        try:
            tasks = os.listdir(f'/proc/{pid}/task')
        except OSError:
            continue
        for task in tasks:
            for kid in read(f'/proc/{pid}/task/{task}/children').split():
                out.append(int(kid))
                stack.append(int(kid))
    return out


def alive(pid):
    stat = read(f'/proc/{pid}/stat')
    return bool(stat) and stat.rsplit(b') ', 1)[-1][:1] != b'Z'


def classify(pid):
    """'compositor' | 'bus' | 'chromium' (a helper of an app) | 'app' (an Electron main) | 'other'."""
    cmd = read(f'/proc/{pid}/cmdline').replace(b'\0', b' ')
    comm = read(f'/proc/{pid}/comm').strip()
    if comm == b'sway':
        return 'compositor'
    if comm.startswith((b'dbus-daemon', b'gnome-keyring', b'p11-kit')):
        return 'bus'
    if b' --type=' in cmd:
        return 'chromium'
    try:
        exe = os.path.basename(os.readlink(f'/proc/{pid}/exe'))
    except OSError:
        return 'other'
    if exe in ('electron', 'orchestra') and b'\0ELECTRON_RUN_AS_NODE=1\0' not in b'\0' + read(f'/proc/{pid}/environ'):
        return 'app'
    return 'other'


def reap(statuses):
    while True:
        try:
            pid, status = os.waitpid(-1, os.WNOHANG)
        except ChildProcessError:
            return
        if pid == 0:
            return
        statuses[pid] = status


def send(pid, sig):
    try:
        os.kill(pid, sig)
    except ProcessLookupError:
        pass


def wait_gone(pids, seconds, statuses):
    deadline = time.monotonic() + seconds
    while True:
        reap(statuses)
        left = [p for p in pids if alive(p)]
        if not left or time.monotonic() >= deadline:
            return left
        time.sleep(0.05)


def close_all(statuses):
    grace = int(os.environ.get('ORCHESTRA_RIG_TERM_MS') or 10000) / 1000
    me = os.getpid()

    def live(*kinds):
        return [p for p in descendants(me) if alive(p) and (not kinds or classify(p) in kinds)]

    apps = live('app')
    for pid in apps:
        send(pid, signal.SIGTERM)
    for pid in wait_gone(apps, grace, statuses):
        cmd = read(f'/proc/{pid}/cmdline').replace(b'\0', b' ')[:160].decode(errors='replace')
        say(f'app pid {pid} ignored SIGTERM for {grace:g} s — SIGKILL ({cmd})')
        send(pid, signal.SIGKILL)
    for pid in apps:
        st = statuses.get(pid)
        if st is not None and os.WIFSIGNALED(st) and os.WTERMSIG(st) not in (signal.SIGTERM, signal.SIGKILL):
            say(f'app pid {pid} CRASHED on close: {signal.Signals(os.WTERMSIG(st)).name}')
    others = live('other')
    for pid in others:
        send(pid, signal.SIGTERM)
    wait_gone(others, min(grace, 2), statuses)
    for kinds, term_first in ((('app', 'other', 'chromium'), False), (('compositor', 'bus'), True)):
        if term_first:
            pids = live(*kinds)
            for pid in pids:
                send(pid, signal.SIGTERM)
            wait_gone(pids, min(grace, 2), statuses)
        for _ in range(20):  # a process may fork while we kill
            pids = live(*kinds)
            if not pids:
                break
            for pid in pids:
                send(pid, signal.SIGKILL)
            wait_gone(pids, 0.5, statuses)
    reap(statuses)


def is_supervisor(pid):
    """True for a rig-run.py process: the SCRIPT python runs, not a command line that only names it."""
    argv = read(f'/proc/{pid}/cmdline').split(b'\0')
    return os.path.basename(argv[0]).startswith(b'python') and any(os.path.basename(a) == b'rig-run.py' for a in argv[1:4])


def nested(pid):
    """A rig started by a rig (through `env -i`, a shell, a detached child): its ancestor already holds the turn."""
    while pid > 1:
        if is_supervisor(pid):
            return True
        fields = read(f'/proc/{pid}/stat').rsplit(b') ', 1)[-1].split()
        pid = int(fields[1]) if len(fields) > 1 else 0
    return False


def turn_dir():
    d = os.environ.get('ORCHESTRA_RIG_TURN_DIR') or f'/var/tmp/orchestra-rig-turn-{os.getuid()}'
    try:
        os.makedirs(d, 0o700)
    except FileExistsError:
        pass
    st = os.lstat(d)
    if not stat.S_ISDIR(st.st_mode) or st.st_uid != os.getuid():
        raise SystemExit(f'[rig-turn] {d} is not a directory of mine — refusing to queue through it')
    return d


def span(seconds):
    s = int(seconds)
    return f'{s // 60}m{s % 60:02d}s' if s >= 60 else f'{s}s'


def take_turn(command, stop):
    """Waits for the computer's one rig turn. Returns the lock fd (held until this process dies), or None when told to stop."""
    d = turn_dir()
    record = os.path.join(d, 'holder.json')
    fd = os.open(os.path.join(d, 'turn.lock'), os.O_RDWR | os.O_CREAT, 0o600)  # not inheritable: no process of the rig keeps the turn
    every = int(os.environ.get('ORCHESTRA_RIG_TURN_REPORT_MS') or 30000) / 1000
    began = time.monotonic()
    said = None
    while not stop:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            break
        except BlockingIOError:
            pass
        if said is None or time.monotonic() - said >= every:
            said = time.monotonic()
            try:
                h = json.loads(read(record))
                who = f"{h['name']} (workspace {(h.get('ws') or 'none')[:8]}) for {span(time.time() - h['since'])} — {h['cmd']}"
            except (ValueError, KeyError, TypeError):
                who = 'a rig that has not written its name yet'
            say_turn(f'waiting: the turn is held by {who}; waited {span(time.monotonic() - began)}. Run this in the background if your call has a time limit.')
        if not os.path.isdir(os.path.join(REPO, 'scripts')):
            stop.append(signal.SIGTERM)
        time.sleep(0.2)
    if stop:
        return None
    if said is not None:
        say_turn(f'got the turn after {span(time.monotonic() - began)}')
    with open(record + '.new', 'w') as f:
        json.dump({'pid': os.getpid(), 'name': os.path.basename(REPO), 'ws': os.environ.get('ORCHESTRA_WS_ID'), 'cmd': ' '.join(command)[-160:], 'since': time.time()}, f)
    os.replace(record + '.new', record)
    return fd


def say_turn(msg):
    try:
        print(f'[rig-turn] {msg}', file=sys.stderr, flush=True)
    except OSError:
        pass


def supervise(command, parent, queue):
    os.setsid()
    libc = ctypes.CDLL(None, use_errno=True)
    libc.prctl(PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0)
    stop = []
    for sig in SIGNALS:
        signal.signal(sig, lambda n, _f: stop.append(n))
    libc.prctl(PR_SET_PDEATHSIG, signal.SIGTERM, 0, 0, 0)
    if os.getppid() != parent:
        return 143
    if queue and take_turn(command, stop) is None:
        return 128 + stop[0]

    env = dict(os.environ, ORCHESTRA_RIG_SUPERVISOR_PID=str(os.getpid()))
    rig = os.fork()
    if rig == 0:
        for sig in SIGNALS:
            signal.signal(sig, signal.SIG_DFL)
        try:
            os.execvpe(command[0], command, env)
        except OSError as e:
            say(f'cannot run {command[0]}: {e}')
            os._exit(127)
    statuses = {}
    checked = time.monotonic()
    while rig not in statuses and not stop:
        reap(statuses)
        time.sleep(0.05)
        if time.monotonic() - checked > 2:
            checked = time.monotonic()
            if not os.path.isdir(os.path.join(REPO, 'scripts')):
                say(f'{REPO} is gone: closing this rig')
                stop.append(signal.SIGTERM)
    close_all(statuses)
    if stop:
        return 128 + stop[0]
    return os.waitstatus_to_exitcode(statuses[rig]) if rig in statuses else 1


def main(argv):
    watch_parent = False
    if argv and argv[0] == '--watch-parent':
        watch_parent, argv = True, argv[1:]
    if argv and argv[0] == '--':
        argv = argv[1:]
    if not argv:
        print(__doc__, file=sys.stderr)
        return 2
    signal.signal(signal.SIGPIPE, signal.SIG_IGN)
    caller = os.getppid()
    wrapper = os.getpid()
    queue = not os.environ.get('CI') and not nested(caller)
    child = os.fork()
    if child == 0:
        signal.signal(signal.SIGPIPE, signal.SIG_DFL)
        code = supervise(argv, wrapper, queue)
        os._exit(code if code >= 0 else 128 - code)
    for sig in SIGNALS:
        signal.signal(sig, lambda n, _f: send(child, n))
    while True:
        pid, status = os.waitpid(child, os.WNOHANG)
        if pid:
            code = os.waitstatus_to_exitcode(status)
            return code if code >= 0 else 128 - code
        if watch_parent and os.getppid() != caller:
            send(child, signal.SIGTERM)
        time.sleep(0.05)


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
