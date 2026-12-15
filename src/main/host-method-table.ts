// #904 — the host's FULL method table for `/call`: `apiHandlers` (the METHOD_IPC_CHANNELS table) PLUS the members whose ipcMain channel a REGISTRAR owns (HOST_REGISTRAR_CHANNELS: bus*, pause*,
// resolveHumanGate, memoryBanner, watchersStatus, appUpdate*, claudeCodeUpdate*, vague*). index.ts runs registerHostChannels() through `recordHostChannels`, so the SAME handler the window
// (app role) or the attach socket (daemon role, buildHostMethods) would run answers a CLI call too. Pure: no electron.
import { HOST_REGISTRAR_CHANNELS } from '../shared/host-api-split.ts';

type IpcHandler = (event: any, ...args: any[]) => unknown;
type IpcLike = { handle: (channel: string, fn: IpcHandler) => void };

const recorded = new Map<string, IpcHandler>();

/** Run `register` (the host's ipcMain registrations) with every `ipc.handle(channel, fn)` also recorded; the original `handle` still runs, so the window / the daemon capture is untouched. */
export function recordHostChannels(ipc: IpcLike, register: () => void): void {
  const original = ipc.handle;
  ipc.handle = (channel, fn) => {
    recorded.set(channel, fn);
    return original.call(ipc, channel, fn);
  };
  try {
    register();
  } finally {
    ipc.handle = original;
  }
}

/** The handler of a host method: the table's, else the registrar's recorded channel handler (event = undefined: a CLI call has no renderer). */
export function resolveHostHandler(method: string, table: Readonly<Record<string, unknown>>, channels: ReadonlyMap<string, IpcHandler> = recorded): ((...args: unknown[]) => unknown) | undefined {
  const fromTable = table[method];
  if (typeof fromTable === 'function') return fromTable as (...args: unknown[]) => unknown;
  const channel = HOST_REGISTRAR_CHANNELS[method];
  const h = channel ? channels.get(channel) : undefined;
  return h ? (...args) => h(undefined, ...args) : undefined;
}
