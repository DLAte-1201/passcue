// Signal sources. Each one calls onEvent with {t, v: code} (SDK validation code changed) or with a numeric
// frame from features.mjs, and onState('starting' | 'running' | 'ended' | 'error', message).
//   replaySource  plays a fixture file; uses no camera, no SDK and no credits
//   sdkSource     SmartSpectra on the default camera, or on a video file decoded by ffmpeg
// In the SDK paths the video stays inside this process: frames go from the camera (or ffmpeg) to the SDK,
// the SDK returns landmarks and flags, features.mjs reduces them to a few ratios, and the rest is dropped.
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { frameFromMetrics } from './features.mjs';
import { apiKey, logCredits } from './env.mjs';
import { feedVideo } from './ffmpeg_feed.mjs';

export function replaySource({ file, speed = 1, onEvent, onState }) {
  const events = JSON.parse(readFileSync(file, 'utf8')).events;
  let i = 0, timer = null, stopped = false;
  const wall0 = Date.now();
  onState('running');
  const tick = () => {
    if (stopped) return;
    const now = (Date.now() - wall0) / 1000 * speed;
    while (i < events.length && events[i].t <= now) onEvent(events[i++]);
    if (i >= events.length) { onState('ended'); return; }
    timer = setTimeout(tick, Math.max(5, Math.min(50, (events[i].t - now) * 1000 / speed)));
  };
  tick();
  return { stop: async () => { stopped = true; clearTimeout(timer); } };
}

export async function sdkSource({ mode, file, start = 0, seconds = 0, width = 1280, height = 720, fps = 30, onEvent, onState }) {
  const sdkMod = await import('@smartspectra/node-sdk');
  const { SmartSpectraSDK, CameraSelection, FrameTransform, PixelFormat, faceMetrics, decodeMetrics } = sdkMod.default || sdkMod;
  // Only the face metrics are requested. Pulse and breathing are not used by this tool (see VALIDATION.md).
  const sdk = new SmartSpectraSDK({ apiKey: apiKey(), requestedMetrics: [...faceMetrics], enableTelemetry: false });
  let t0 = null, lastCode = null, runningSince = null, feeder = null, stopped = false, logged = false;
  const rel = (ts) => { if (t0 === null) t0 = ts; return (ts - t0) / 1e6; };
  const what = mode === 'camera' ? 'server camera' : `server file ${basename(file)} start=${start}`;
  const log = () => {
    if (logged) return; logged = true;
    const sec = mode === 'file' && feeder ? feeder.frames() / fps : (runningSince ? (Date.now() - runningSince) / 1000 : 0);
    if (sec > 0) logCredits(sec, what);
  };

  onState('starting');
  sdk.on('processingStatus', (s) => { if (s === 3) { if (!runningSince) runningSince = Date.now(); onState('running'); } });
  sdk.on('validationStatus', (code, ts) => { if (code !== lastCode) { lastCode = code; onEvent({ t: rel(ts), v: code }); } });
  sdk.on('metrics', (buf, ts) => {
    let decoded; try { decoded = decodeMetrics(buf); } catch { return; }
    onEvent(frameFromMetrics(decoded, rel(ts), width, height));
  });
  sdk.on('error', (code, message) => { onState('error', `SmartSpectra error ${code}: ${message}`); });

  const stop = async () => {
    if (stopped) return; stopped = true;
    if (feeder) feeder.stop();
    log();
    // sdk.stop() was seen to hang on Windows after a 1280x720 run, so it gets 5 seconds and no more.
    await Promise.race([
      (async () => { try { await sdk.stopAsync(); await sdk.destroy(); } catch {} })(),
      new Promise((r) => setTimeout(r, 5000)),
    ]);
  };

  if (mode === 'camera') {
    sdk.useCamera(CameraSelection.default, { width, height, fps });
    sdk.start();
  } else {
    sdk.useCustomInput(FrameTransform.kNone);
    sdk.start();
    const base = Number(process.hrtime.bigint() / 1000n);
    t0 = base;
    feeder = feedVideo({
      file, start, seconds, width, height, fps,
      onFrame: (frame, n, tUs) => { if (!stopped) { try { sdk.sendFrame(frame, width, height, width * 3, PixelFormat.kRGB, base + tUs); } catch {} } },
      onEnd: (n, err) => {
        if (err) onState('error', `ffmpeg could not be started (${err.message}). Set FFMPEG_PATH.`);
        setTimeout(async () => { if (!stopped) { await stop(); if (!err) onState('ended'); } }, 1500);
      },
    });
  }
  return { stop };
}
