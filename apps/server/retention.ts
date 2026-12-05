// Log retention for the relay: match logs, reports and uploads are kept for a while, then the oldest go.
// Without this the log volume only ever grows (and POST /logs takes uploads from anyone).
import { readdirSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

export interface Retention { maxBytes: number; maxAgeMs: number }

/**
 * Delete files older than maxAgeMs, then the oldest remaining until the total fits in maxBytes.
 * Looks one level down: every file directly inside each of `dirs`. Returns what it removed.
 */
export function prune(dirs: string[], r: Retention, now = Date.now()): { files: number; bytes: number } {
  const all: { path: string; size: number; mtime: number }[] = [];
  for (const d of dirs) {
    let names: string[] = [];
    try { names = readdirSync(d); } catch { continue; }
    for (const n of names) {
      const path = join(d, n);
      try { const st = statSync(path); if (st.isFile()) all.push({ path, size: st.size, mtime: st.mtimeMs }); } catch { /* gone meanwhile */ }
    }
  }
  all.sort((a, b) => a.mtime - b.mtime);
  let total = all.reduce((n, f) => n + f.size, 0), files = 0, bytes = 0;
  for (const f of all) {
    if (now - f.mtime <= r.maxAgeMs && total <= r.maxBytes) break;
    try { unlinkSync(f.path); files++; bytes += f.size; total -= f.size; } catch { /* already gone */ }
  }
  return { files, bytes };
}
