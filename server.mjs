// PassCue: a regression checklist runner that marks the ticks given without looking.
// node server.mjs [--input camera | --input file <video> [--start s --seconds n] | --input replay <fixture.json>]
//                 [--checklist <file.md|.csv>] [--port 8787] [--watch-default 3]
//                 [--baseline-seconds 180] [--window-seconds 60] [--speed 1] [--out runs]
import http from 'node:http';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, resolve, basename, extname } from 'node:path';
import { APP_DIR } from './lib/env.mjs';
import { loadChecklist } from './lib/checklist.mjs';
import { Session, reportMarkdown, reportCsv } from './lib/session.mjs';
import { replaySource, sdkSource } from './lib/sources.mjs';

function parseArgs(argv) {
  const o = { input: 'camera', file: '', start: 0, seconds: 0, checklist: join(APP_DIR, 'checklists', 'sample_regression.md'), port: 8787, watchDefault: 3, baselineSeconds: 180, windowSeconds: 60, speed: 1, out: join(APP_DIR, 'runs') };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], next = () => argv[++i];
    if (a === '--input') { o.input = next(); if (o.input === 'file' || o.input === 'replay') o.file = next(); }
    else if (a === '--start') o.start = Number(next());
    else if (a === '--seconds') o.seconds = Number(next());
    else if (a === '--checklist') o.checklist = next();
    else if (a === '--port') o.port = Number(next());
    else if (a === '--watch-default') o.watchDefault = Number(next());
    else if (a === '--baseline-seconds') o.baselineSeconds = Number(next());
    else if (a === '--window-seconds') o.windowSeconds = Number(next());
    else if (a === '--speed') o.speed = Number(next());
    else if (a === '--out') o.out = next();
    else if (a === '--help' || a === '-h') o.help = true;
    else throw new Error(`Unknown option ${a}`);
  }
  if (!['camera', 'file', 'replay'].includes(o.input)) throw new Error('--input must be camera, file or replay');
  if (o.input !== 'camera' && !o.file) throw new Error(`--input ${o.input} needs a path`);
  if (o.input !== 'camera' && !existsSync(o.file)) throw new Error(`File not found: ${o.file}`);
  return o;
}

let opt;
try { opt = parseArgs(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exit(2); }
if (opt.help) { console.log(readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1, 4).join('\n').replace(/^\/\/ ?/gm, '')); process.exit(0); }

const cases = loadChecklist(opt.checklist, opt.watchDefault);
const inputLabel = opt.input === 'camera' ? 'live camera' : opt.input === 'file' ? `video file ${basename(opt.file)}` : `replay of ${basename(opt.file)}`;
const session = new Session({ cases, checklistName: basename(opt.checklist), inputLabel, baselineSeconds: opt.baselineSeconds, windowSeconds: opt.windowSeconds, speed: opt.input === 'replay' ? opt.speed : 1 });
let source = null, saved = null;

async function startSource() {
  const onEvent = (ev) => session.onEvent(ev);
  const onState = (state, message) => { session.setSource(state, message); if (state === 'error') console.error(message); };
  try {
    if (opt.input === 'replay') source = replaySource({ file: opt.file, speed: opt.speed, onEvent, onState });
    else source = await sdkSource({ mode: opt.input, file: opt.file, start: opt.start, seconds: opt.seconds, onEvent, onState });
  } catch (e) {
    // The checklist keeps working without the signal; ticks become "not observed".
    onState('error', `Could not start the ${opt.input} input: ${e.message}`);
  }
}

async function stopSource() { const s = source; source = null; if (s) await s.stop(); }

function saveReport() {
  const rep = session.report();
  const stamp = rep.finishedAt.replace(/[:.]/g, '-');
  const dir = join(resolve(opt.out), stamp);
  mkdirSync(dir, { recursive: true });
  const md = join(dir, 'report.md'), csv = join(dir, 'report.csv');
  writeFileSync(md, reportMarkdown(rep));
  writeFileSync(csv, reportCsv(rep));
  saved = { dir, md, csv };
  return saved;
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const send = (res, code, body, type = 'application/json; charset=utf-8', extra = {}) => { res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', ...extra }); res.end(body); };
const json = (res, obj, code = 200) => send(res, code, JSON.stringify(obj));
const readBody = (req) => new Promise((ok) => { let b = ''; req.on('data', (d) => { b += d; if (b.length > 1e5) req.destroy(); }); req.on('end', () => { try { ok(b ? JSON.parse(b) : {}); } catch { ok({}); } }); });

const clients = new Set();
const push = () => { const data = `data: ${JSON.stringify(session.snapshot())}\n\n`; for (const c of clients) c.write(data); };
setInterval(push, 200).unref();

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const p = url.pathname;
  // Local tool: refuse requests that another website could make the browser send here.
  const host = (req.headers.host || '').split(':')[0];
  if (host !== '127.0.0.1' && host !== 'localhost') return send(res, 403, 'forbidden', 'text/plain');
  if (req.method === 'POST') {
    const origin = req.headers.origin;
    if (origin && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) return send(res, 403, 'forbidden', 'text/plain');
    const body = await readBody(req);
    if (p === '/api/start') {
      if (session.phase === 'consent') { session.start(!!body.camera); if (session.camera) startSource(); }
    } else if (p === '/api/verdict') session.verdict(body.verdict, Number.isInteger(body.index) ? body.index : undefined);
    else if (p === '/api/active') session.setActive(Number(body.index));
    else if (p === '/api/note') session.note(body.text, Number.isInteger(body.index) ? body.index : undefined);
    else if (p === '/api/recalibrate') session.recalibrate();
    else if (p === '/api/dismiss-break') session.dismissBreak();
    else if (p === '/api/finish') {
      if (session.phase === 'running') { session.finish(); await stopSource(); saveReport(); }
    } else return send(res, 404, 'not found', 'text/plain');
    push();
    return json(res, { ok: true, saved });
  }
  if (p === '/api/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
    res.write(`data: ${JSON.stringify(session.snapshot())}\n\n`);
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }
  if (p === '/api/state') return json(res, session.snapshot());
  if (p === '/api/report') return json(res, { report: session.report(), saved });
  if (p === '/api/report.md') return send(res, 200, reportMarkdown(session.report()), 'text/markdown; charset=utf-8', { 'content-disposition': 'attachment; filename="report.md"' });
  if (p === '/api/report.csv') return send(res, 200, reportCsv(session.report()), 'text/csv; charset=utf-8', { 'content-disposition': 'attachment; filename="report.csv"' });
  const file = p === '/' || p === '/report' ? 'index.html' : basename(p);
  const full = join(APP_DIR, 'public', file);
  if (TYPES[extname(file)] && existsSync(full)) return send(res, 200, readFileSync(full), TYPES[extname(file)]);
  return send(res, 404, 'not found', 'text/plain');
});

server.listen(opt.port, '127.0.0.1', () => {
  console.log(`PassCue is on http://127.0.0.1:${opt.port}  (input: ${inputLabel}, ${cases.length} cases from ${basename(opt.checklist)})`);
  console.log('The camera or input starts only after the Start button on that page.');
});

async function shutdown() {
  if (session.phase === 'running' && session.counts().done > 0) { session.finish(); try { console.log('Saved', saveReport().dir); } catch {} }
  await stopSource();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
