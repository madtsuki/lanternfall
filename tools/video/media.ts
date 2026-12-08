// Store media from the gameplay film: screenshots, a GIF and a small mp4, into docs/media (listed in madtsuki.json).
// npx tsx tools/video/record.ts gameplay && npx tsx tools/video/media.ts   (needs ffmpeg on PATH)
// Times are seconds into videos/gameplay.mp4; if the film's shots change, check the frames still show what the names say.
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';

const SRC = 'videos/gameplay.mp4',
  OUT = 'docs/media';
const ff = (...a: string[]) => {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', ...a], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${a.join(' ')}`);
};
mkdirSync(OUT, { recursive: true });

const stills: [number, string][] = [
  [2.5, 'night-garden'],
  [14.5, 'ember-fight'],
  [18, 'lamp-beetle'],
  [22, 'hollow-oak-constellation'],
  [26, 'firefly-steps'],
];
for (const [t, name] of stills)
  ff('-ss', String(t), '-i', SRC, '-frames:v', '1', '-q:v', '2', `${OUT}/${name}.jpg`);

// the dive and the ember fight, 640 px at 12 fps
ff(
  '-ss',
  '9',
  '-t',
  '7.5',
  '-i',
  SRC,
  '-vf',
  'fps=12,scale=640:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle',
  `${OUT}/gameplay.gif`,
);
ff(
  '-i',
  SRC,
  '-vf',
  'scale=1280:-2',
  '-c:v',
  'libx264',
  '-preset',
  'slow',
  '-crf',
  '26',
  '-pix_fmt',
  'yuv420p',
  '-c:a',
  'aac',
  '-b:a',
  '96k',
  '-movflags',
  '+faststart',
  `${OUT}/gameplay.mp4`,
);
ff(
  '-ss',
  '2.5',
  '-i',
  SRC,
  '-frames:v',
  '1',
  '-vf',
  'scale=1280:-2',
  '-q:v',
  '3',
  `${OUT}/gameplay-poster.jpg`,
);
console.log(`wrote ${OUT}`);
