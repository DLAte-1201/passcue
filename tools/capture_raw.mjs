// Development tool. Runs the SDK once over a slice of a recorded video and writes everything the SDK
// returned (including landmarks) to a PRIVATE file outside the repository. tools/make_fixture.mjs then
// reduces that file to the small numeric fixture kept in fixtures/. This costs credits.
// usage: node tools/capture_raw.mjs <video> <startSec> <seconds> <outFile.ndjson> [width height] [face|all]
import { createWriteStream } from 'node:fs';
import { basename } from 'node:path';
import { SmartSpectraSDK, FrameTransform, PixelFormat, breathingMetrics, cardioMetrics, faceMetrics, decodeMetrics } from '@smartspectra/node-sdk';
import { apiKey, logCredits } from '../lib/env.mjs';
import { feedVideo } from '../lib/ffmpeg_feed.mjs';

const [file, start, secs, outFile, w = '1280', h = '720', which = 'all'] = process.argv.slice(2);
if (!outFile) { console.error('usage: capture_raw.mjs <video> <startSec> <seconds> <out.ndjson> [w h] [face|all]'); process.exit(2); }
const base = basename(file);
const W = +w, H = +h, FPS = 30;
const out = createWriteStream(outFile);
const put = (o) => out.write(JSON.stringify(o) + '\n');
const sdk = new SmartSpectraSDK({
  apiKey: apiKey(),
  requestedMetrics: which === 'face' ? [...faceMetrics] : [...breathingMetrics, ...cardioMetrics, ...faceMetrics],
  enableTelemetry: false,
});
let nMetrics = 0, nErr = 0, rejected = 0;
put({ k: 'head', file: file.split(/[\\/]/).pop(), start: +start, seconds: +secs, width: W, height: H, fps: FPS, metrics: which });
sdk.on('processingStatus', (s) => put({ k: 's', status: s, wall: Date.now() }));
sdk.on('validationStatus', (code, ts, hint) => put({ k: 'v', code, ts, hint }));
sdk.on('metrics', (buf, ts) => { nMetrics++; try { put({ k: 'm', ts, d: decodeMetrics(buf) }); } catch (e) { put({ k: 'e', message: 'decode ' + e.message }); } });
sdk.on('error', (code, message, retryable) => { nErr++; put({ k: 'e', code, message, retryable }); });
sdk.useCustomInput(FrameTransform.kNone);
sdk.start();
const t0 = Number(process.hrtime.bigint() / 1000n);
put({ k: 't0', t0 });
const wall0 = Date.now();
feedVideo({
  file, start: +start, seconds: +secs, width: W, height: H, fps: FPS,
  onFrame: (frame, n, tUs) => { try { if (!sdk.sendFrame(frame, W, H, W * 3, PixelFormat.kRGB, t0 + tUs)) rejected++; } catch (e) { rejected++; } },
  onEnd: (n, err) => setTimeout(async () => {
    const fed = n / FPS;
    logCredits(fed, `capture_raw ${base} start=${start} ${W}x${H} metrics=${which}`);
    put({ k: 'tail', frames: n, nMetrics, nErr, rejected });
    console.log(JSON.stringify({ frames: n, fedSeconds: fed, nMetrics, nErr, rejected, wallSeconds: (Date.now() - wall0) / 1000, ffErr: err && err.message }));
    // sdk.stop() was seen to hang on this PC after a 1280x720 run, so stop is given 5 s and then the process exits.
    const done = () => out.end(() => process.exit(0));
    setTimeout(done, 5000);
    try { await sdk.stopAsync(); } catch (e) { put({ k: 'e', message: 'stop ' + e.message }); }
    done();
  }, 3000),
});
