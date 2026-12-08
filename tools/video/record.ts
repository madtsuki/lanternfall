// Record a video:
//   npx tsx tools/video/record.ts <howto|promo> [--only <shot index>] [--url http://localhost:5173/]
// Needs the vite dev server running (npm run dev), ffmpeg on PATH and Chrome (or CHROME=path).
// Writes videos/<name>.mp4.
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { record, Film } from './engine';
import { films } from './films';

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: { only: { type: 'string' }, url: { type: 'string', default: 'http://localhost:5173/' } },
});
const name = positionals[0] ?? 'howto';
const film: Film | undefined = films[name]?.();
if (!film) {
  console.error(`unknown film ${name}; one of: ${Object.keys(films).join(', ')}`);
  process.exit(1);
}
await record(film, {
  url: options.url,
  outDir: 'videos',
  profile: join(tmpdir(), `lanternfall-film-${process.pid}`),
  only: options.only === undefined ? undefined : Number(options.only),
});
process.exit(0);
