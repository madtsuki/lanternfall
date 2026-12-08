// Log retention for the relay: match logs, reports and uploads are kept for a while, then the oldest go.
// Without this the log volume only ever grows (and POST /logs takes uploads from anyone).
import { readdirSync, lstatSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

export interface Retention {
  maxBytes: number;
  maxAgeMs: number;
}

/**
 * Delete files older than maxAgeMs, then the oldest remaining until the total fits in maxBytes.
 * Looks one level down: every file directly inside each of `dirs` (links are not followed). Returns what it removed,
 * and `total`: the bytes that are left.
 * A limit that is not a number above zero (NaN from a typo, 0 from an empty setting) is no limit: a bad setting must not
 * delete every log.
 */
export function prune(
  dirs: string[],
  r: Retention,
  now = Date.now(),
): { files: number; bytes: number; total: number } {
  const maxBytes = r.maxBytes > 0 ? r.maxBytes : Infinity,
    maxAgeMs = r.maxAgeMs > 0 ? r.maxAgeMs : Infinity;
  const all: { path: string; size: number; mtime: number }[] = [];
  for (const d of dirs) {
    let names: string[] = [];
    try {
      names = readdirSync(d);
    } catch {
      continue;
    }
    for (const n of names) {
      const path = join(d, n);
      try {
        const st = lstatSync(path);
        if (st.isFile()) all.push({ path, size: st.size, mtime: st.mtimeMs });
      } catch {
        /* gone meanwhile */
      }
    }
  }
  all.sort((a, b) => a.mtime - b.mtime);
  let total = all.reduce((n, f) => n + f.size, 0),
    files = 0,
    bytes = 0;
  for (const f of all) {
    if (now - f.mtime <= maxAgeMs && total <= maxBytes) break;
    try {
      unlinkSync(f.path);
      files++;
      bytes += f.size;
      total -= f.size;
    } catch {
      /* already gone */
    }
  }
  return { files, bytes, total };
}
