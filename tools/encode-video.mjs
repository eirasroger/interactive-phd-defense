// Encodes recorded takes (work/video/takes) into the phone clips in public/video and writes src/assets/video-manifest.json.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const TAKES = 'work/video/takes';
const OUT = 'public/video';
const MANIFEST = 'src/assets/video-manifest.json';
const WIDTH = 1600;
const HEIGHT = 900;
const CRF = 26;
const JOBS = 2;

const local = join(process.env.LOCALAPPDATA ?? '', 'Programs/ffmpeg/ffmpeg.exe');
const FFMPEG = process.env.FFMPEG ?? (existsSync(local) ? local : 'ffmpeg');

const meta = JSON.parse(readFileSync(join(TAKES, 'meta.json'), 'utf8'));
const { fps, hold, overlap } = meta;
mkdirSync(OUT, { recursive: true });

const scale = `scale=${WIDTH}:${HEIGHT}:flags=lanczos`;
const encode = [
  '-c:v', 'libx264', '-preset', 'slower', '-crf', String(CRF), '-x264-params', 'aq-mode=3',
  '-profile:v', 'high', '-level', '4.2', '-pix_fmt', 'yuv420p',
  '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
  '-movflags', '+faststart', '-an',
];

const fresh = (output, input) => existsSync(output) && statSync(output).mtimeMs > statSync(input).mtimeMs;

async function ffmpeg(args) {
  await run(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { maxBuffer: 1 << 24 });
}

/** A travel, played once. */
async function travel(name) {
  const input = join(TAKES, `${name}.mkv`);
  const output = join(OUT, `${name}.mp4`);
  if (fresh(output, input)) return;
  await ffmpeg(['-i', input, '-vf', `${scale},format=yuv420p`, ...encode, output]);
}

/**
 * A seamless loop of `hold` seconds. It starts `overlap` seconds into the
 * take, where the arrival ends, and its last `overlap` seconds blend into the
 * take's first frames, which lead straight into its own start.
 */
async function loop(id) {
  const input = join(TAKES, `hold-${id}.mkv`);
  const output = join(OUT, `hold-${id}.mp4`);
  const poster = join(OUT, `poster-${id}.jpg`);
  if (!fresh(output, input)) {
    const head = Math.round(overlap * fps);
    const end = Math.round((hold + overlap) * fps);
    const graph = [
      `[0:v]${scale},split[a][b]`,
      `[a]trim=start_frame=${head}:end_frame=${end},setpts=PTS-STARTPTS[body]`,
      `[b]trim=end_frame=${head},setpts=PTS-STARTPTS[seam]`,
      `[body][seam]xfade=transition=fade:duration=${overlap}:offset=${hold - overlap},format=yuv420p[out]`,
    ].join(';');
    await ffmpeg(['-i', input, '-filter_complex', graph, '-map', '[out]', '-g', String(fps * 2), ...encode, output]);
  }
  if (!fresh(poster, output)) {
    await ffmpeg(['-i', output, '-frames:v', '1', '-q:v', '3', poster]);
  }
}

async function duration(file) {
  const { stderr } = await run(FFMPEG, ['-hide_banner', '-i', file], { maxBuffer: 1 << 24 }).catch((error) => error);
  const match = /Duration: (\d+):(\d+):([\d.]+)/.exec(stderr ?? '');
  return match ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) : 0;
}

const jobs = [];
for (const [index, scene] of meta.scenes.entries()) {
  if (index === 0 || scene.arrive) jobs.push(() => loop(scene.id));
  if (scene.arrive) jobs.push(() => travel(`arrive-${scene.id}`));
  if (scene.return) jobs.push(() => travel(`return-${scene.id}`));
}

let next = 0;
await Promise.all(
  Array.from({ length: JOBS }, async () => {
    while (next < jobs.length) {
      const job = jobs[next++];
      await job();
      process.stdout.write('.');
    }
  }),
);
process.stdout.write('\n');

const clips = {};
let total = 0;
for (const scene of meta.scenes) {
  for (const name of [`hold-${scene.id}`, `arrive-${scene.id}`, `return-${scene.id}`]) {
    const file = join(OUT, `${name}.mp4`);
    if (!existsSync(file)) continue;
    const bytes = statSync(file).size;
    total += bytes;
    clips[name] = { seconds: Number((await duration(file)).toFixed(3)), bytes };
  }
}

const version = createHash('sha1').update(JSON.stringify(clips)).digest('hex').slice(0, 8);
writeFileSync(MANIFEST, `${JSON.stringify({ version, fps, clips }, null, 2)}\n`);
console.log(`${Object.keys(clips).length} clips, ${(total / 1048576).toFixed(1)} MB`);
