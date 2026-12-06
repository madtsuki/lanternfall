// Record a video: npx tsx tools/video/record.ts <howto|promo> [--only <shot index>] [--url http://localhost:5173/]
// Needs the vite dev server running (npm run dev), ffmpeg on PATH and Chrome (or CHROME=path). Writes videos/<name>.mp4.
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { record, Film } from './engine';
import { films } from './films';

const args = process.argv.slice(2);
const name = args[0] ?? 'howto';
const opt = (k: string) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const film: Film | undefined = films[name]?.();
if (!film) { console.error(`unknown film ${name}; one of: ${Object.keys(films).join(', ')}`); process.exit(1); }
const only = opt('--only');
await record(film, {
  url: opt('--url') ?? 'http://localhost:5173/',
  outDir: 'videos',
  profile: join(tmpdir(), `lanternfall-film-${process.pid}`),
  only: only === undefined ? undefined : Number(only),
});
process.exit(0);
