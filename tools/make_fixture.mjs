// Development tool. Reduces a private raw capture (see capture_raw.mjs) to the fixture kept in the repository.
// A fixture holds per-frame numbers only (eye openness, head turn ratios, blink/talk flags, validation codes).
// It holds no image data and no landmark coordinates.
// usage: node tools/make_fixture.mjs <raw.ndjson> <fixture.json> [clipName]
import { readFileSync, writeFileSync } from 'node:fs';
import { frameFromMetrics } from '../lib/features.mjs';

const [rawFile, outFile, clip = ''] = process.argv.slice(2);
const L = readFileSync(rawFile, 'utf8').split('\n').filter(Boolean).map((s) => JSON.parse(s));
const head = L.find((x) => x.k === 'head'), t0 = L.find((x) => x.k === 't0').t0;
const events = [];
let lastCode = null;
for (const x of L) {
  if (x.k === 'v') {
    if (x.code !== lastCode) { events.push({ t: Math.round((x.ts - t0) / 1000) / 1000, v: x.code }); lastCode = x.code; }
  } else if (x.k === 'm') {
    events.push(frameFromMetrics(x.d, (x.ts - t0) / 1e6, head.width, head.height));
  }
}
events.sort((a, b) => a.t - b.t);
const fixture = {
  meta: {
    clip, source: 'recorded face-cam footage of the author, processed once by SmartSpectra; numbers only',
    startInRecording: head.start, seconds: head.seconds, width: head.width, height: head.height, fps: head.fps,
    requestedMetrics: head.metrics, sdk: '@smartspectra/node-sdk 3.5',
  },
  events,
};
writeFileSync(outFile, JSON.stringify(fixture).replace(/\},\{/g, '},\n{'));
console.log(outFile, events.length, 'events');
