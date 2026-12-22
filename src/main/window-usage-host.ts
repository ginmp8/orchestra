// #1046 — the window's counting, bound to the feature catalogue + store (#1045). Runs in the APP role only: the daemon never counts a forwarded call (#1044, counted once where the act starts).
import { ipcMain } from 'electron';
import { partOf } from '../shared/feature-catalogue';
import { recordAbandon, recordEmploi } from './feature-store';
import { orchestraHome } from './platform';
import { METHOD_IPC_CHANNELS } from './api-handlers';
import { HOST_REGISTRAR_CHANNELS } from '../shared/host-api-split';
import { channelMembers, createWindowUsage, instrumentIpc, type WindowUsage } from '../shared/window-usage';

/** Install the counter on ipcMain — call BEFORE the first registration. */
export function installWindowUsage(): WindowUsage {
  const usage = createWindowUsage({
    partOf,
    emploi: (x) => recordEmploi(orchestraHome(), { ...x, source: 'human' }),
    abandon: (x) => recordAbandon(orchestraHome(), { ...x, source: 'human' }),
  });
  let members: Map<string, string> | null = null;
  instrumentIpc(ipcMain, usage, () => (members ??= channelMembers(METHOD_IPC_CHANNELS, HOST_REGISTRAR_CHANNELS)));
  return usage;
}
