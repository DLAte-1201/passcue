// Development tool. Joins clip fixtures end to end into one longer replay session.
// The result is a splice of separate clips from one recording, not one continuous take.
// usage: node tools/make_session.mjs <out.json> <clip.json> [<clip.json> ...]
import { readFileSync, writeFileSync } from 'node:fs';
const [out, ...files] = process.argv.slice(2);
const events = [], parts = [];
let offset = 0;
for (const f of files) {
  const fx = JSON.parse(readFileSync(f, 'utf8'));
  parts.push({ clip: fx.meta.clip, from: Math.round(offset * 10) / 10, startInRecording: fx.meta.startInRecording, seconds: fx.meta.seconds });
  for (const e of fx.events) events.push({ ...e, t: Math.round((e.t + offset) * 1000) / 1000 });
  offset += fx.meta.seconds;
}
const meta = { source: 'splice of clip fixtures (numbers only, no image data); not a continuous take', parts, seconds: offset };
writeFileSync(out, JSON.stringify({ meta, events }).replace(/\},\{/g, '},\n{'));
console.log(out, events.length, 'events', offset, 's', JSON.stringify(parts));
