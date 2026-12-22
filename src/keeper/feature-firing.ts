// #1048 — a keeper counts a filet's firing (Docker refusal / Admission-held call): one JSON line the host drains (`keeperFiringsFile`). Never throws.
import fs from 'node:fs';
import path from 'node:path';

export function appendKeeperFiring(file: string, kind: 'dockerLimits' | 'admission', log: (m: string) => void): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify({ kind })}\n`, { mode: 0o600 });
  } catch (e) {
    log(`feature firing not counted (${e instanceof Error ? e.message : String(e)})`);
  }
}
