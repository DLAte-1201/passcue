// Development check that spends credits: runs the real server with --input file (SmartSpectra on a video
// slice), ticks three cases over HTTP at fixed signal times, and prints the per-case numbers next to the
// same ticks replayed offline from a fixture of the same slice.
// usage: node tools/file_mode_check.mjs <video> <startSec> <seconds> <fixture.json>
import { spawn } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { APP_DIR } from '../lib/env.mjs';
import { loadChecklist } from '../lib/checklist.mjs';
import { Session } from '../lib/session.mjs';

const [video, start, seconds, fixture] = process.argv.slice(2);
const PORT = 8795, base = `http://127.0.0.1:${PORT}`;
const TICKS = [[6.2, 'pass'], [17, 'pass'], [30, 'fail']];
const out = join(APP_DIR, 'runs', '_filecheck');
rmSync(out, { recursive: true, force: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const get = async (p) => (await fetch(base + p)).json();
const post = async (p, b) => (await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b || {}) })).json();

const srv = spawn(process.execPath, ['server.mjs', '--input', 'file', video, '--start', start, '--seconds', seconds, '--port', String(PORT), '--out', out], { cwd: APP_DIR, stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true });
try {
  for (let i = 0; i < 50; i++) { try { await get('/api/state'); break; } catch { await sleep(100); } }
  await post('/api/start', { camera: true });
  const signals = new Set();
  for (const [t, v] of TICKS) {
    for (;;) { const s = await get('/api/state'); signals.add(s.signal.label + (s.signal.detail ? ' (' + s.signal.detail + ')' : '')); if (s.signalTime >= t) break; if (s.signal.label === 'no signal') throw new Error('input stopped: ' + s.signal.detail); await sleep(50); }
    await post('/api/verdict', { verdict: v });
  }
  await sleep(1500);
  await post('/api/finish');
  const live = (await get('/api/report')).report.rows.slice(0, 3);

  // the same ticks, offline, from the fixture
  const cases = loadChecklist(join(APP_DIR, 'checklists', 'sample_regression.md'));
  let now = 0; const s = new Session({ cases, now: () => now });
  s.start(true); s.setSource('running');
  let k = 0;
  for (const e of JSON.parse(readFileSync(fixture, 'utf8')).events) { now = e.t * 1000; s.onEvent(e); if (k < TICKS.length && s.signalSeconds >= TICKS[k][0]) { s.verdict(TICKS[k][1]); k++; } }
  const replay = s.report().rows.slice(0, 3);
  const pick = (r) => ({ id: r.id, verdict: r.verdict, status: r.status, reason: r.reason, ...r.numbers });
  console.log(JSON.stringify({ signalsSeen: [...signals], live: live.map(pick), replay: replay.map(pick) }, null, 1));
} finally {
  srv.kill();
}
