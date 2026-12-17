// Decodes a video file with ffmpeg at real-time speed and hands raw RGB frames to a callback.
// Used by --input file. Frames stay in this process's memory and are never written anywhere.
import { spawn } from 'node:child_process';
import { setting } from './env.mjs';

export function ffmpegPath() {
  return setting('FFMPEG_PATH', 'ffmpeg');
}

export function feedVideo({ file, start = 0, seconds = 0, width = 1280, height = 720, fps = 30, onFrame, onEnd }) {
  const size = width * height * 3;
  const args = ['-v', 'error', '-re', '-ss', String(start)];
  if (seconds > 0) args.push('-t', String(seconds));
  args.push('-i', file, '-an', '-vf',
    `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,fps=${fps}`,
    '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-');
  const ff = spawn(ffmpegPath(), args, { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
  let pend = Buffer.alloc(0), n = 0;
  ff.stdout.on('data', (d) => {
    pend = pend.length ? Buffer.concat([pend, d]) : d;
    while (pend.length >= size) {
      const frame = Buffer.from(pend.subarray(0, size));
      pend = pend.subarray(size);
      onFrame(frame, n, Math.round(n * 1e6 / fps));
      n++;
    }
  });
  ff.on('error', (e) => onEnd && onEnd(n, e));
  ff.on('close', () => onEnd && onEnd(n, null));
  return { stop: () => { try { ff.kill(); } catch {} }, pid: ff.pid, frames: () => n };
}
