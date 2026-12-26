// The POSIX `orchestra` shim body (cli-shim.ts). The CLI is the Electron binary in `cli` mode: Chromium picks its platform from the launch
// ARGUMENTS before the app decides anything, so with no display (a session the daemon host started, #461) it cannot start without the flag.
// The `exec "<bin>" … cli` line keeps its shape: resolveHostdCommand (hostd-unit.ts) reads the binary from it.
import { HEADLESS_OZONE_FLAG } from './ozone-platform.ts';

/** How a shim runs the app binary in CLI mode. */
export function electronCliInvoke(bin: string): string {
  return `"${bin}" ${HEADLESS_OZONE_FLAG} cli`;
}

export function posixCliShimBody(marker: string, invoke: string): string {
  return ['#!/bin/sh', `# ${marker}. Safe to delete.`, `exec ${invoke} "$@"`, ''].join('\n');
}
