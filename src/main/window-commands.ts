// #1187 — the app passes an order on to its window and waits for the answer (open a panel, arm design mode, read a preference…). Electron-free: `send`
// pushes on `window:command`, the renderer answers on `window:commandReply` (IPC, `reply`).
import { WINDOW_COMMAND_PUSH, WINDOW_COMMAND_REPLY, WINDOW_COMMAND_TIMEOUT_MS, type WindowCommand, type WindowCommandReply, type WindowPrefs } from '../shared/window-verbs.ts';

export const NO_WINDOW_MESSAGE = 'the Orchestra window did not answer — it is loading or frozen; retry, or restart Orchestra';

export interface WindowCommandsDeps {
  /** False = there is no window to send to. */
  send(channel: string, payload: unknown): boolean;
  timeoutMs?: number;
}

export interface WindowCommands {
  /** Resolves with the window's answer; rejects with its refusal, or {@link NO_WINDOW_MESSAGE}. */
  ask(command: WindowCommand): Promise<unknown>;
  reply(id: unknown, reply: unknown): void;
}

export function createWindowCommands(deps: WindowCommandsDeps): WindowCommands {
  let seq = 0;
  const pending = new Map<number, { resolve(v: unknown): void; reject(e: Error): void; timer: ReturnType<typeof setTimeout> }>();
  return {
    ask(command) {
      const id = ++seq;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(NO_WINDOW_MESSAGE));
        }, deps.timeoutMs ?? WINDOW_COMMAND_TIMEOUT_MS);
        pending.set(id, { resolve, reject, timer });
        if (deps.send(WINDOW_COMMAND_PUSH, { id, command })) return;
        clearTimeout(timer);
        pending.delete(id);
        reject(new Error(NO_WINDOW_MESSAGE));
      });
    },
    reply(id, reply) {
      const p = typeof id === 'number' ? pending.get(id) : undefined;
      if (!p) return; // late or unknown: nothing waits for it
      clearTimeout(p.timer);
      pending.delete(id as number);
      const r = (reply ?? {}) as WindowCommandReply;
      if (r.ok === true) p.resolve(r.result === undefined ? null : r.result);
      else p.reject(new Error(typeof r.error === 'string' && r.error ? r.error : 'the window refused'));
    },
  };
}

/** The renderer-facing channels of the preferences and of the orders' answers. */
export function registerWindowCommands(
  ipc: { handle(channel: string, fn: (e: unknown, ...args: any[]) => unknown): void },
  commands: WindowCommands,
): void {
  ipc.handle(WINDOW_COMMAND_REPLY, (_e, id: unknown, reply: unknown) => commands.reply(id, reply));
  ipc.handle('window:prefs', () => commands.ask({ kind: 'prefs-get' }) as Promise<WindowPrefs>);
  ipc.handle('window:setPref', (_e, key: unknown, value: unknown) =>
    commands.ask({ kind: 'prefs-set', key: String(key), value: value as string | number }).then(
      () => ({ ok: true as const }),
      (err: unknown) => ({ ok: false as const, error: err instanceof Error ? err.message : String(err) }),
    ));
}
