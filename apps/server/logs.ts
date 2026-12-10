// Where the relay keeps match logs, reports and uploads: gzipped NDJSON (AGENTS.md §4), pruned by retention.ts.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { config } from './config';
import { rootLog } from './observe';
import { prune } from './retention';

const log = rootLog.child({ module: 'logs' });

const gzipAsync = promisify(gzip);

export type LogFolder = 'matches' | 'reports' | 'uploads';
const FOLDERS: LogFolder[] = ['matches', 'reports', 'uploads'];

/** Why the disk refused, as its error code (`EACCES`, `ENOSPC`…). The error itself stays out of the log line:
 *  its message holds the file's path, and a match log's name holds its room code. */
function diskErrorCode(error: unknown): string {
  const code = error instanceof Error && 'code' in error ? error.code : undefined;
  return typeof code === 'string' ? code : 'unknown';
}

/** false when the log folder can't be written (a volume mounted read-only or owned by another user): the game still runs */
let writable = true;
try {
  for (const folder of ['', ...FOLDERS]) mkdirSync(join(config.logDir, folder), { recursive: true });
} catch (error) {
  writable = false;
  log.warn({ errorCode: diskErrorCode(error) }, 'log folder not writable; match logs are not kept');
}

let lastPruned = 0;
/** bytes in the log folders: exact after a prune, plus what was written since */
let bytesOnDisk = 0;

/** Old logs go, then the oldest until all fit. Checked at start, once a minute after a write (for age), and at once
 *  when a write takes the folders past the size limit: they never grow beyond it by more than one file. */
function retain(force = false): void {
  const overSize = bytesOnDisk > config.retention.maxBytes;
  if (!force && !overSize && Date.now() - lastPruned < 60_000) return;
  lastPruned = Date.now();
  if (!writable) return;
  // over the size: go down to 90% of it, so the next write does not have to prune again
  const limits = overSize
    ? { ...config.retention, maxBytes: config.retention.maxBytes * 0.9 }
    : config.retention;
  const removed = prune(
    FOLDERS.map((folder) => join(config.logDir, folder)),
    limits,
  );
  bytesOnDisk = removed.total;
  if (removed.files) {
    log.info({ files: removed.files, bytes: removed.bytes }, 'old logs pruned');
  }
}
retain(true);

/** a file-name-safe timestamp, so names sort by time */
export function timestamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

/** Write one log as `<folder>/<id>.ndjson.gz`. Returns its path, or undefined when it could not be saved: a failure
 *  is reported, never fatal. */
export async function saveLog(folder: LogFolder, id: string, text: string): Promise<string | undefined> {
  if (!writable) return undefined;
  const file = join(config.logDir, folder, `${id}.ndjson.gz`);
  try {
    const zipped = await gzipAsync(text);
    // compressing is the slow part and runs off the event loop; the write is one call, so nobody ever sees half a file
    writeFileSync(file, zipped);
    bytesOnDisk += zipped.length;
  } catch (error) {
    log.error({ folder, errorCode: diskErrorCode(error) }, 'log not saved');
    return undefined;
  }
  retain();
  return file;
}
