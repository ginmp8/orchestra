#!/usr/bin/env python3
"""The one supervisor of a rig that opens Electron (#1178).

usage: rig-run.py [--watch-parent] -- <command...>

Runs <command> and, however it ends (success, failure, SIGTERM/SIGINT/SIGKILL of the caller), closes everything it started, in order:
  1. the Electron main processes: SIGTERM, a bounded wait, then SIGKILL (and it says so);
  2. every other process, detached ones included (keepers, loops, browsers);
  3. the compositor and the private bus, LAST.
A Chromium `--type=` process never gets SIGTERM, and nothing gets a group signal: both crash Electron (core dumps of 0.6-3.3 GB).

The supervisor is a subreaper in its own session, so an orphan stays its descendant and a signal to the caller's group does not
reach the rig's processes. Only its own descendants are ever signalled.
"""
import ctypes
import os
import signal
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


def supervise(command, parent):
    os.setsid()
    libc = ctypes.CDLL(None, use_errno=True)
    libc.prctl(PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0)
    stop = []
    for sig in SIGNALS:
        signal.signal(sig, lambda n, _f: stop.append(n))
    libc.prctl(PR_SET_PDEATHSIG, signal.SIGTERM, 0, 0, 0)
    if os.getppid() != parent:
        return 143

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
    child = os.fork()
    if child == 0:
        signal.signal(signal.SIGPIPE, signal.SIG_DFL)
        code = supervise(argv, wrapper)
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
