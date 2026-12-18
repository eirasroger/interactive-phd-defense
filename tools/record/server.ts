import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Connect, Plugin } from 'vite';

/** Lossless-enough intermediates; `tools/encode-video.mjs` makes the shipped files. */
export const TAKES = 'work/video/takes';

export function ffmpegPath(): string {
  const local = join(process.env['LOCALAPPDATA'] ?? '', 'Programs/ffmpeg/ffmpeg.exe');
  return process.env['FFMPEG'] ?? (existsSync(local) ? local : 'ffmpeg');
}

interface Sink {
  readonly process: ChildProcessWithoutNullStreams;
  readonly done: Promise<number>;
}

/**
 * Receives raw RGBA frames from `tools/record/record.ts` and streams them into
 * one ffmpeg encoder per open clip. A frame goes to every open clip, so clips
 * can overlap.
 */
export function recorder(): Plugin {
  const sinks = new Map<string, Sink>();

  const open = (clip: string, width: number, height: number, fps: number): void => {
    mkdirSync(TAKES, { recursive: true });
    const process = spawn(ffmpegPath(), [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${width}x${height}`, '-r', String(fps), '-i', '-',
      '-vf', 'vflip,scale=1920:1080:flags=lanczos:out_color_matrix=bt709:out_range=tv,format=yuv444p',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '8',
      '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
      join(TAKES, `${clip}.mkv`),
    ]);
    process.stderr.on('data', (chunk: Buffer) => console.error(`[record ${clip}]`, chunk.toString()));
    const done = new Promise<number>((resolve) => process.on('close', (code) => resolve(code ?? 1)));
    sinks.set(clip, { process, done });
  };

  const body = (request: Connect.IncomingMessage): Promise<Buffer> =>
    new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => resolve(Buffer.concat(chunks)));
      request.on('error', reject);
    });

  const write = (sink: Sink, frame: Buffer): Promise<void> =>
    new Promise((resolve) => {
      if (sink.process.stdin.write(frame)) resolve();
      else sink.process.stdin.once('drain', () => resolve());
    });

  const attach = (server: { middlewares: Connect.Server }): void => {
    server.middlewares.use('/__record', (request, response) => {
      const url = new URL(request.url ?? '/', 'http://local');
      const clip = url.searchParams.get('clip') ?? '';
      const reply = (status: number, text = ''): void => {
        response.statusCode = status;
        response.end(text);
      };

      void (async () => {
        const data = await body(request);
        switch (url.pathname) {
          case '/reset':
            for (const sink of sinks.values()) sink.process.kill();
            sinks.clear();
            return reply(204);
          case '/open':
            open(
              clip,
              Number(url.searchParams.get('width')),
              Number(url.searchParams.get('height')),
              Number(url.searchParams.get('fps')),
            );
            return reply(204);
          case '/frame':
            await Promise.all([...sinks.values()].map((sink) => write(sink, data)));
            return reply(204);
          case '/close': {
            const sink = sinks.get(clip);
            if (!sink) return reply(404, clip);
            sinks.delete(clip);
            sink.process.stdin.end();
            const code = await sink.done;
            return reply(code === 0 ? 204 : 500, String(code));
          }
          case '/meta':
            mkdirSync(TAKES, { recursive: true });
            writeFileSync(join(TAKES, `${clip || 'meta'}.json`), data);
            return reply(204);
          case '/read': {
            const file = join(TAKES, `${clip || 'meta'}.json`);
            response.setHeader('content-type', 'application/json');
            return reply(200, existsSync(file) ? readFileSync(file, 'utf8') : 'null');
          }
          case '/log':
            console.log('[record]', data.toString());
            return reply(204);
          default:
            return reply(404);
        }
      })().catch((error: unknown) => reply(500, String(error)));
    });
  };

  return { name: 'recorder', configureServer: attach, configurePreviewServer: attach };
}
