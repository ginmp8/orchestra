// An arm's ORCHESTRA_HOME is `<arm dir>/oh` and holds the daemon's socket: sun_path has 107 bytes (#1201). So an arm dir is never named after the worktree.
import path from 'node:path';

/** `<rigDir>/arm[-<arm>]`. Call it at the rig's start: a rig dir too deep for the socket is refused (exit 3) before anything boots. */
export function rigArmDir(rigDir, arm) {
  const dir = path.join(rigDir, arm ? `arm-${arm}` : 'arm');
  const sock = path.join(dir, 'oh', 'hostd-attach.sock');
  const bytes = Buffer.byteLength(sock);
  if (bytes <= 107) return dir;
  console.log(`REFUSED: the daemon's socket path would be ${bytes} bytes (limit 107): ${sock} — set a shorter E2E_RIG_BASE`);
  process.exit(3);
}
