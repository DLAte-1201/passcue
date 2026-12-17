// node --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { AttentionTracker, CaseStats, DriftMonitor, decide, PARAMS } from '../lib/attention.mjs';
import { faceNumbers, frameFromMetrics } from '../lib/features.mjs';
import { parseMarkdown, parseCsv, loadChecklist } from '../lib/checklist.mjs';
import { Session, reportMarkdown, reportCsv, resultLine } from '../lib/session.mjs';

const fx = (name) => JSON.parse(readFileSync(new URL(`../fixtures/${name}.json`, import.meta.url), 'utf8')).events;
const BASE = { yaw: 0.2, pitch: 0.08, asp: 1.18, roll: 1, ear: 0.25 };
const frame = (t, o = {}) => ({ t, lm: 1, ear: 0.25, yaw: 0.2, pitch: 0.08, asp: 1.18, roll: 1, bk: 0, tk: 0, ...o });

// Synthetic stream at 30 fps. spec: list of [seconds, overrides | 'noface'].
function stream(spec, t0 = 0) {
  const ev = []; let t = t0;
  for (const [sec, o] of spec) {
    for (let i = 0; i < Math.round(sec * 30); i++) { t += 1 / 30; ev.push(o === 'noface' ? { t, lm: 0 } : frame(t, o)); }
  }
  return ev;
}
function run(events, tracker = null) {
  const tr = tracker || new AttentionTracker(); if (!tracker) tr.setBaseline(BASE);
  const st = new CaseStats();
  for (const e of events) st.add(tr.push(e));
  return { st, n: st.numbers(), tr };
}
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} expected ${b} +- ${tol}, got ${a}`);

test('facing the screen with eyes open counts as eyes-on', () => {
  const { n } = run(stream([[6, {}]]));
  near(n.eyesOnSeconds, 6, 0.1);
  assert.equal(n.awaySeconds, 0);
  assert.equal(n.blinks, 0);
});

test('head turned, bowed or tilted beyond tolerance counts as away, with a plain reason', () => {
  for (const [o, why] of [[{ yaw: 0.2 + PARAMS.yawTol + 0.02 }, 'head turned'], [{ pitch: 0.08 + PARAMS.pitchTol + 0.02 }, 'head down'],
    [{ pitch: 0.08 - PARAMS.pitchTol - 0.02 }, 'head up'], [{ asp: 1.18 - PARAMS.aspTol - 0.02 }, 'head tipped'], [{ roll: 1 + PARAMS.rollTol + 2 }, 'head tilted']]) {
    const tr = new AttentionTracker(); tr.setBaseline(BASE);
    tr.push(frame(0)); const r = tr.push(frame(0.033, o));
    assert.equal(r.state, 'away'); assert.equal(r.why, why);
  }
  const { n } = run(stream([[2, {}], [5, { yaw: 0.6 }]]));
  near(n.eyesOnSeconds, 2, 0.1); near(n.awaySeconds, 5, 0.1);
});

test('SDK code 17 (face not forward) counts as away; code 5 (too dark) is untrusted', () => {
  const tr = new AttentionTracker(); tr.setBaseline(BASE);
  tr.push(frame(0)); tr.push({ t: 0.01, v: 17 });
  assert.equal(tr.push(frame(0.033)).state, 'away');
  tr.push({ t: 0.04, v: 5 });
  assert.equal(tr.push(frame(0.066)).state, 'untrusted');
  tr.push({ t: 0.07, v: 7 }); // chest not in view: irrelevant for face signals
  assert.equal(tr.push(frame(0.1)).state, 'on');
});

test('no landmarks for longer than the hold gap counts as no face, shorter gaps do not', () => {
  const short = run([...stream([[1, {}]]), ...stream([[0.2, 'noface']], 1), ...stream([[1, {}]], 1.2)]);
  assert.equal(short.n.noFaceSeconds, 0);
  const long = run([...stream([[1, {}]]), ...stream([[4, 'noface']], 1), ...stream([[1, {}]], 5)]);
  near(long.n.noFaceSeconds, 4 - PARAMS.holdGap, 0.15);
});

test('a frame gap longer than maxDt is untrusted time, not eyes-on time', () => {
  const { n } = run([frame(0), frame(0.033), frame(3.0), frame(3.033)]);
  near(n.untrustedSeconds, 3.0, 0.1);
  assert.ok(n.eyesOnSeconds < 0.2);
});

test('blinks: SDK flag and low eye openness both count, one closure is one blink', () => {
  const sdkBlink = run(stream([[2, {}], [0.13, { bk: 1 }], [2, {}], [0.13, { bk: 1 }], [1, {}]]));
  assert.equal(sdkBlink.n.blinks, 2);
  const lidOnly = run(stream([[2, {}], [1.5, { ear: 0.1 }], [2, {}]]));
  assert.equal(lidOnly.n.blinks, 1);
  near(lidOnly.n.longestClosureSeconds, 1.5, 0.1, 'long closure seen through eye openness without any SDK blink flag');
  near(lidOnly.n.closedSeconds, 1.5, 0.1);
});

test('a single low-openness frame is treated as jitter, not as a blink', () => {
  const ev = stream([[2, {}]]); ev[30].ear = 0.1;
  assert.equal(run(ev).n.blinks, 0);
});

test('calibration: first 5 s are "settling", then the baseline is the median pose', () => {
  const tr = new AttentionTracker();
  const ev = stream([[7, { yaw: 0.31, pitch: 0.05, asp: 1.3, roll: -4, ear: 0.3 }]]);
  const states = ev.map((e) => tr.push(e).state);
  assert.equal(states[10], 'settling');
  assert.equal(states[states.length - 1], 'on');
  near(tr.base.yaw, 0.31, 1e-9); near(tr.base.ear, 0.3, 1e-9);
  const { n } = run(ev, new AttentionTracker());
  near(n.untrustedSeconds, 5, 0.2);
});

test('talking time is counted only while the face is forward', () => {
  const { n } = run(stream([[2, { tk: 1 }], [2, { tk: 1, yaw: 0.7 }]]));
  near(n.talkingSeconds, 2, 0.1);
});

test('decision rule: watched enough is observed', () => {
  const d = decide('pass', { activeSeconds: 9, eyesOnSeconds: 6.2, awaySeconds: 2.8, closedSeconds: 0, noFaceSeconds: 0, untrustedSeconds: 0 }, 5);
  assert.deepEqual(d, { status: 'observed', reason: 'looked 6.2 s of the 5 s this case needs' });
});

test('decision rule: too little eyes-on time is recheck with the reason in plain words', () => {
  const d = decide('pass', { activeSeconds: 9, eyesOnSeconds: 1.2, awaySeconds: 7, closedSeconds: 0.3, noFaceSeconds: 0.5, untrustedSeconds: 0 }, 5);
  assert.equal(d.status, 'recheck');
  assert.equal(d.reason, 'looked 1.2 s of the 5 s this case needs; face away for 7.0 of 9.0 s');
  const quick = decide('fail', { activeSeconds: 1.4, eyesOnSeconds: 1.4, awaySeconds: 0, closedSeconds: 0, noFaceSeconds: 0, untrustedSeconds: 0 }, 5);
  assert.equal(quick.status, 'recheck');
  assert.equal(quick.reason, 'looked 1.4 s of the 5 s this case needs; ticked after 1.4 s');
  const gone = decide('pass', { activeSeconds: 8, eyesOnSeconds: 0.5, awaySeconds: 1, closedSeconds: 0, noFaceSeconds: 6.5, untrustedSeconds: 0 }, 3);
  assert.match(gone.reason, /no face for 6\.5 of 8\.0 s/);
});

test('decision rule: untrusted signal gives "not observed", never "recheck"', () => {
  assert.equal(decide('pass', null, 5).status, 'not observed');
  assert.equal(decide('pass', null, 5).reason, 'camera off');
  const d = decide('pass', { activeSeconds: 9, eyesOnSeconds: 1, awaySeconds: 1, closedSeconds: 0, noFaceSeconds: 0, untrustedSeconds: 7 }, 5);
  assert.equal(d.status, 'not observed');
  // little untrusted time cannot explain the missing seconds: this one is a recheck
  const r = decide('pass', { activeSeconds: 9, eyesOnSeconds: 1, awaySeconds: 7, closedSeconds: 0, noFaceSeconds: 0, untrustedSeconds: 1 }, 5);
  assert.equal(r.status, 'recheck');
  assert.equal(decide('pass', { activeSeconds: 0, eyesOnSeconds: 0, untrustedSeconds: 0 }, 3).status, 'not observed');
});

test('decision rule: blocked has no watch requirement and no verdict is ever changed', () => {
  assert.equal(decide('blocked', null, 5).status, 'observed');
  for (const v of ['pass', 'fail']) assert.ok(['observed', 'recheck', 'not observed'].includes(decide(v, null, 3).status));
});

test('fixture clip B (steady on screen): nearly all seconds are eyes-on', () => {
  const { n } = run(fx('clip_B'), new AttentionTracker());
  assert.ok(n.eyesOnSeconds > 36, `eyes-on ${n.eyesOnSeconds}`);
  assert.ok(n.awaySeconds < 1);
  assert.ok(n.untrustedSeconds > 4 && n.untrustedSeconds < 7, 'calibration seconds are untrusted');
});

test('fixture clip E (looks down at the desk from second 6 to 19): that stretch is away', () => {
  const tr = new AttentionTracker(); tr.setBaseline({ yaw: 0.205, pitch: 0.078, asp: 1.18, roll: 1.2, ear: 0.25 });
  const away = new CaseStats(), back = new CaseStats();
  for (const e of fx('clip_E')) { const r = tr.push(e); if (!r) continue; if (r.t >= 8 && r.t < 18) away.add(r); else if (r.t >= 22) back.add(r); }
  assert.ok(away.numbers().eyesOnSeconds < 1, `eyes-on while away ${away.numbers().eyesOnSeconds}`);
  assert.ok(away.numbers().awaySeconds > 8.5);
  assert.ok(back.numbers().eyesOnSeconds > 15);
  assert.equal(decide('pass', away.numbers(), 5).status, 'recheck');
  assert.equal(decide('pass', back.numbers(), 5).status, 'observed');
});

test('fixture clip D (leans out of frame): no-face seconds are found although the SDK never sends code 1 for them', () => {
  const tr = new AttentionTracker(); tr.setBaseline({ yaw: 0.205, pitch: 0.078, asp: 1.18, roll: 1.2, ear: 0.25 });
  const st = new CaseStats(); const codes = new Set();
  for (const e of fx('clip_D')) { if (e.v !== undefined && e.t > 10 && e.t < 20) codes.add(e.v); const r = tr.push(e); if (r && r.t >= 11 && r.t < 20) st.add(r); }
  assert.ok(st.numbers().noFaceSeconds > 8, `no face ${st.numbers().noFaceSeconds}`);
  assert.ok(!codes.has(1), 'SDK reported codes ' + [...codes].join(','));
});

test('drift monitor: no judgement before the baseline, quiet on steady input, flags a blink-rate jump once', () => {
  const tr = new AttentionTracker(); tr.setBaseline(BASE);
  const d = new DriftMonitor({ baselineSeconds: 30, windowSeconds: 20 });
  const blinkEvery = (sec, total, t0) => { const spec = []; for (let t = 0; t < total; t += sec) spec.push([sec - 0.13, {}], [0.13, { bk: 1 }]); return stream(spec, t0); };
  let lows = 0, was = false;
  const feed = (ev) => { for (const e of ev) { const low = d.add(tr.push(e)); if (low && !was) lows++; was = low; } };
  feed(blinkEvery(6, 36, 0));           // 10 blinks per minute; the baseline needs 30 s
  assert.ok(d.baseline, 'baseline taken');
  near(d.baseline.blinkPerMin, 10, 2);
  feed(blinkEvery(6, 36, 36));          // same rate: stays quiet
  assert.equal(lows, 0);
  feed(blinkEvery(1.2, 36, 72));        // 50 blinks per minute
  assert.equal(lows, 1);
  assert.equal(d.windows.length, 1);
  assert.match(d.windows[0].reason, /blinks per minute/);
  feed(blinkEvery(6, 60, 108));         // back to normal: flag clears
  assert.equal(d.low, false);
});

test('drift monitor: one closure of a second or more flags the window', () => {
  const tr = new AttentionTracker(); tr.setBaseline(BASE);
  const d = new DriftMonitor({ baselineSeconds: 20, windowSeconds: 20 });
  for (const e of stream([[45, {}], [1.4, { ear: 0.08 }], [5, {}]])) d.add(tr.push(e));
  assert.equal(d.windows.length, 1);
  assert.match(d.windows[0].reason, /eyes closed for 1\.\d s in one stretch/);
});

test('landmark geometry: a symmetric face gives yaw 0, closing the lids lowers openness', () => {
  const p = Array.from({ length: 478 }, () => ({ x: 500, y: 300 }));
  const set = (i, x, y) => { p[i] = { x, y }; };
  set(234, 400, 300); set(454, 600, 300); set(10, 500, 180); set(152, 500, 420); set(1, 500, 310);
  set(33, 430, 270); set(133, 470, 270); set(160, 442, 265); set(144, 442, 275); set(158, 458, 265); set(153, 458, 275);
  set(263, 570, 270); set(362, 530, 270); set(387, 558, 265); set(373, 558, 275); set(385, 542, 265); set(380, 542, 275);
  const open = faceNumbers(p, 1280, 720);
  assert.equal(open.yaw, 0); near(open.ear, 0.25, 0.001); assert.equal(open.roll, 0); near(open.asp, 1.2, 0.001);
  for (const i of [160, 158, 387, 385]) p[i].y = 273;
  near(faceNumbers(p, 1280, 720).ear, 0.05, 0.001);
  set(1, 540, 310);
  near(faceNumbers(p, 1280, 720).yaw, 0.2, 0.001);
  assert.equal(faceNumbers(p.slice(0, 100), 1280, 720), null);
  const f = frameFromMetrics({ face: { blinking: [{ detected: true, stable: true }], talking: [{ stable: true }] } }, 1.23456, 1280, 720);
  assert.deepEqual(f, { t: 1.235, lm: 0, bk: 1, bst: 1, tk: 0 });
});

test('checklist: markdown and csv parse to the same shape; sample has 25 cases', () => {
  const md = parseMarkdown('# x\n\n## A-1 | First | watch 6\n1. do this\n2. see that\n\n## A-2 | Second\n- only step\n');
  assert.deepEqual(md, [{ id: 'A-1', title: 'First', steps: ['do this', 'see that'], watchSeconds: 6 }, { id: 'A-2', title: 'Second', steps: ['only step'], watchSeconds: 3 }]);
  const csv = parseCsv('id,title,steps,watch_seconds\nA-1,First,"do this ; see, that",6\nA-2,Second,only step,\n');
  assert.deepEqual(csv, [{ id: 'A-1', title: 'First', steps: ['do this', 'see, that'], watchSeconds: 6 }, { id: 'A-2', title: 'Second', steps: ['only step'], watchSeconds: 3 }]);
  const sample = loadChecklist(new URL('../checklists/sample_regression.md', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
  assert.equal(sample.length, 25);
  assert.ok(sample.every((c) => c.id && c.title && c.steps.length >= 2 && c.watchSeconds >= 3));
});

function fakeSession(opts = {}) {
  let now = 1_000_000;
  const cases = [{ id: 'T-1', title: 'one', steps: ['a'], watchSeconds: 3 }, { id: 'T-2', title: 'two', steps: ['a'], watchSeconds: 3 }, { id: 'T-3', title: 'three | pipe', steps: ['a'], watchSeconds: 3 }];
  const s = new Session({ cases, checklistName: 'unit.md', inputLabel: 'unit', baselineSeconds: 20, windowSeconds: 20, now: () => now, ...opts });
  const feed = (ev) => { for (const e of ev) { now = 1_000_000 + e.t * 1000; s.onEvent(e); } };
  return { s, feed, tick: (ms) => { now += ms; } };
}

test('session: watched case is observed, case ticked while away is recheck, verdicts are kept', () => {
  const { s, feed } = fakeSession();
  s.start(true); s.setSource('running'); s.tracker.setBaseline(BASE);
  feed(stream([[5, {}]]));
  const a = s.verdict('pass');
  assert.equal(a.status, 'observed'); assert.equal(resultLine(a), 'pass');
  feed(stream([[1, {}], [6, { yaw: 0.7 }]], 5));
  const b = s.verdict('fail');
  assert.equal(b.verdict, 'fail'); assert.equal(b.status, 'recheck'); assert.equal(resultLine(b), 'fail, recheck');
  assert.match(b.reason, /^looked 1\.0 s of the 3 s this case needs; face away for 6\.0 of 7\.0 s$/);
  assert.equal(s.active, 2);
  const c = s.verdict('blocked');
  assert.equal(c.status, 'observed');
  assert.deepEqual({ ...s.counts() }, { total: 3, done: 3, pass: 1, fail: 1, blocked: 1, recheck: 1, notObserved: 0, lowAttention: 0 });
});

test('session: no-camera mode never blocks a tick and stores "not observed"', () => {
  const { s } = fakeSession();
  s.start(false);
  assert.equal(s.signal().label, 'camera off');
  const a = s.verdict('pass');
  assert.equal(a.verdict, 'pass'); assert.equal(a.status, 'not observed'); assert.equal(a.reason, 'camera off');
  assert.equal(s.counts().recheck, 0);
});

test('session: a tick during calibration or after the signal stops is "not observed", not "recheck"', () => {
  const { s, feed, tick } = fakeSession();
  s.start(true); s.setSource('running');
  feed(stream([[4, {}]]));                       // still calibrating
  assert.equal(s.signal().label, 'signal settling');
  assert.equal(s.verdict('pass').status, 'not observed');
  feed(stream([[3, {}]], 4));                    // calibrated at 5 s, 2 s of eyes-on
  assert.equal(s.signal().label, 'ok');
  tick(9000);                                     // the signal goes silent for 9 s
  assert.equal(s.signal().label, 'signal settling');
  const r = s.verdict('pass');
  assert.equal(r.status, 'not observed');
  assert.match(r.reason, /signal not usable for/);
});

test('session: opening a ticked case again starts a fresh count, and a proper second look clears the recheck', () => {
  const { s, feed } = fakeSession();
  s.start(true); s.setSource('running'); s.tracker.setBaseline(BASE);
  feed(stream([[1, {}]]));
  assert.equal(s.verdict('pass').status, 'recheck');
  s.setActive(0);
  feed(stream([[4, {}]], 1));
  assert.equal(s.verdict('pass').status, 'observed');
  assert.equal(s.counts().recheck, 0);
});

test('session: signal line says face not forward / no face', () => {
  const { s, feed } = fakeSession();
  s.start(true); s.setSource('running'); s.tracker.setBaseline(BASE);
  feed(stream([[2, { yaw: 0.7 }]]));
  assert.deepEqual([s.signal().label, s.signal().detail], ['face not forward', 'head turned']);
  feed(stream([[3, 'noface']], 2));
  assert.equal(s.signal().label, 'no face');
});

test('session: low attention window marks the ticks inside it and suggests a break once', () => {
  const { s, feed } = fakeSession();
  s.start(true); s.setSource('running'); s.tracker.setBaseline(BASE);
  const blinky = (sec, total, t0) => { const spec = []; for (let t = 0; t < total; t += sec) spec.push([sec - 0.13, {}], [0.13, { bk: 1 }]); return stream(spec, t0); };
  feed(blinky(6, 30, 0));
  const first = s.verdict('pass');               // ticked at 30 s
  feed(blinky(6, 12, 30));
  assert.equal(first.lowAttention, false);
  feed(blinky(1.2, 6, 42));
  const second = s.verdict('pass');               // ticked at 48 s, before the window is flagged
  assert.equal(second.lowAttention, false);
  feed(blinky(1.2, 20, 48));
  assert.equal(s.drift.low, true);
  assert.equal(second.lowAttention, true, 'tick given inside the drifted window is marked afterwards');
  assert.equal(first.lowAttention, false);
  assert.ok(s.snapshot().breakNote.length > 0);
  const third = s.verdict('pass');
  assert.equal(third.lowAttention, true);
  assert.equal(third.status, 'observed', 'the low window mark does not change status or verdict');
  s.dismissBreak();
  feed(blinky(1.2, 10, 68));
  assert.equal(s.snapshot().breakNote, '');
  const rep = s.report();
  assert.equal(rep.lowWindows.length, 1);
  assert.deepEqual(rep.lowWindows[0].cases, ['T-2', 'T-3']);
});

test('report: markdown and csv hold totals, the recheck list with reasons, and numbers only', () => {
  const { s, feed } = fakeSession();
  s.start(true); s.setSource('running'); s.tracker.setBaseline(BASE);
  feed(stream([[5, {}]])); s.note('looks fine, "quoted"'); s.verdict('pass');
  feed(stream([[5, { yaw: 0.7 }]], 5)); s.verdict('pass');
  s.finish();
  const rep = s.report(), md = reportMarkdown(rep), csv = reportCsv(rep);
  assert.match(md, /\| 3 \| 2 \| 2 \| 0 \| 0 \| 1 \| 0 \| 0 \|/);
  assert.match(md, /\| T-2 \| two \| pass \| looked 0\.0 s of the 3 s this case needs; face away for 5\.0 of 5\.0 s \|/);
  assert.match(md, /\| T-3 \| not run \|/);
  const lines = csv.trim().split('\r\n');
  assert.equal(lines.length, 4);
  assert.equal(lines[0].split(',').length, 18);
  assert.match(lines[1], /^T-1,one,pass,observed,looked 5\.0 s of the 3 s this case needs,no,3,5,5,0,0,0,0,0,0,0,"looks fine, ""quoted""",/);
  assert.match(lines[2], /^T-2,two,pass,recheck,/);
  for (const text of [md, csv]) assert.ok(!/landmark|\.png|\.jpg|base64/i.test(text));
});
