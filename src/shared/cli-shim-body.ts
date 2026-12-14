// The POSIX `orchestra` shim body (cli-shim.ts). The CLI is the Electron binary in `cli` mode: Chromium picks its ozone platform from the LAUNCH env before
// any JS runs, so with no display (a session the daemon host started, #461) it dies "Failed to connect to Wayland display" (exit 139). `headless` needs none.
// The `exec "<bin>" cli` line keeps its shape: resolveHostdCommand (hostd-unit.ts) reads the binary from it.
export const CLI_OZONE_LINE = 'export ELECTRON_OZONE_PLATFORM_HINT=headless';

export function posixCliShimBody(marker: string, invoke: string, electron: boolean): string {
  return ['#!/bin/sh', `# ${marker}. Safe to delete.`, ...(electron ? [CLI_OZONE_LINE] : []), `exec ${invoke} "$@"`, ''].join('\n');
}
