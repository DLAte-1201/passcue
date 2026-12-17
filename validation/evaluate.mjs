// Measures the eyes-on detector against hand labels, one label per second of each clip.
// Labels (validation/labels.json): o = looking at the screen, a = face present but away / covered /
// eyes shut, n = face not visible, u = I could not tell from the still (left out of the scores).
// usage: node validation/evaluate.mjs            report with the shipped thresholds (in-sample)
//        node validation/evaluate.mjs --seconds  the same, plus the per-second label/prediction strings
//        node validation/evaluate.mjs --tune     grid search on clips A, B, D, scored on C, E, F
//        node validation/evaluate.mjs --loco     leave-one-clip-out, and the grid search on all six
//        node validation/evaluate.mjs --cases    the decision rule on fixed-length slices
import { readFileSync } from 'node:fs';
import { AttentionTracker, PARAMS } from '../lib/attention.mjs';

const here = (p) => new URL(p, import.meta.url);
const labels = JSON.parse(readFileSync(here('./labels.json'), 'utf8'));
const load = (c) => JSON.parse(readFileSync(here(`../fixtures/clip_${c}.json`), 'utf8')).events;
const TUNE = ['A', 'B', 'D'], TEST = ['C', 'E', 'F'];
const clips = Object.fromEntries([...TUNE, ...TEST].map((c) => [c, load(c)]));

// The pose baseline comes from the first 5 s of clip B (a steady stretch 20 minutes into the recording),
// the same way the app takes it from the first seconds after Start. It is then held fixed for every clip.
export function baselineFromB(params) {
  const tr = new AttentionTracker(params);
  for (const ev of clips.B) { tr.push(ev); if (tr.base) break; }
  return tr.base;
}

// Per-second prediction: 'o' when at least half of the second's frame time is state "on" or a blink
// shorter than half a second, 'n' when "no face" has the largest share, otherwise 'a'.
export function predict(events, params, base, mode = 'pose') {
  const tr = new AttentionTracker(params);
  tr.setBaseline(base);
  const secs = [];
  for (const ev of events) {
    const r = tr.push(ev);
    if (!r || r.dt <= 0) continue;
    let st = r.state;
    if (mode === 'sdk-only') {
      // Comparison detector that uses no landmark geometry: face found by the SDK and validation code 0.
      st = (ev.lm || r.state !== 'noface') ? (tr.code === 0 ? (r.blink ? 'closed' : 'on') : (r.state === 'noface' ? 'noface' : 'away')) : 'noface';
      if (r.state === 'noface') st = 'noface';
    }
    const s = (secs[Math.floor(r.t)] ||= { on: 0, away: 0, closed: 0, noface: 0, untrusted: 0, settling: 0 });
    s[st] += r.dt;
  }
  return secs.map((s) => {
    if (!s) return '?';
    const tot = s.on + s.away + s.closed + s.noface + s.untrusted;
    if (s.on + Math.min(s.closed, 0.5) >= 0.5 * tot && s.on > 0) return 'o';
    return s.noface >= s.away + s.closed ? 'n' : 'a';
  });
}

export function score(names, params, base, mode) {
  const c = { tp: 0, fp: 0, fn: 0, tn: 0, skipped: 0 };
  const three = {}; const misses = [];
  for (const name of names) {
    const pred = predict(clips[name], params, base, mode), lab = labels[name];
    for (let i = 0; i < lab.length; i++) {
      const L = lab[i], P = pred[i] || '?';
      if (L === 'u' || P === '?') { c.skipped++; continue; }
      three[L + P] = (three[L + P] || 0) + 1;
      const on = L === 'o', pon = P === 'o';
      if (on && pon) c.tp++; else if (!on && pon) { c.fp++; misses.push(`${name}:${i} labelled ${L}, detector said on`); }
      else if (on && !pon) { c.fn++; misses.push(`${name}:${i} labelled o, detector said ${P}`); } else c.tn++;
    }
  }
  const precision = c.tp / Math.max(1, c.tp + c.fp), recall = c.tp / Math.max(1, c.tp + c.fn);
  const specificity = c.tn / Math.max(1, c.tn + c.fp);
  return { ...c, precision, recall, specificity, three, misses };
}

const pct = (x) => (x * 100).toFixed(1) + '%';
function show(title, r) {
  console.log(`${title}: on-screen seconds ${r.tp + r.fn}, not-on seconds ${r.tn + r.fp}, unlabelled ${r.skipped}`);
  console.log(`  eyes-on precision ${pct(r.precision)}  recall ${pct(r.recall)}  | not-on caught ${pct(r.specificity)}`);
  console.log(`  confusion  on->on ${r.tp}  on->not ${r.fn}  not->on ${r.fp}  not->not ${r.tn}`);
  console.log(`  by label (label+prediction): ${JSON.stringify(r.three)}`);
}

const GRID = { yawTol: [0.07, 0.09, 0.115, 0.14, 0.17, 0.2], pitchTol: [0.025, 0.03, 0.04, 0.05, 0.065, 0.08], aspTol: [0.06, 0.085, 0.11, 0.15], rollTol: [8, 11, 15, 25] };
// Grid search. Objective: recall of on-screen seconds + share of not-on seconds caught.
// Ties go to the wider tolerances (fewer needless rechecks).
export function tune(names) {
  const rows = [];
  for (const yawTol of GRID.yawTol) for (const pitchTol of GRID.pitchTol) for (const aspTol of GRID.aspTol) for (const rollTol of GRID.rollTol) {
    const p = { ...PARAMS, yawTol, pitchTol, aspTol, rollTol };
    const r = score(names, p, baselineFromB(p));
    rows.push({ yawTol, pitchTol, aspTol, rollTol, j: r.recall + r.specificity, width: yawTol / 0.2 + pitchTol / 0.08 + aspTol / 0.15 + rollTol / 25, r });
  }
  rows.sort((a, b) => b.j - a.j || b.width - a.width);
  return rows;
}
const fmt = (x) => `yaw ${x.yawTol} pitch ${x.pitchTol} asp ${x.aspTol} roll ${x.rollTol}`;

// Case-level check of the decision rule. Every clip is cut into "cases" of a fixed length, one starting
// each second. Truth: the hand labels have at least `watch` on-screen seconds in the case.
// Detector: eyes-on seconds summed over the same frames reach `watch`. Cases with unlabelled seconds are left out.
export function caseLevel(names, params, base, len, watch) {
  const c = { recheckCaught: 0, recheckMissed: 0, needlessRecheck: 0, observedOk: 0 };
  for (const name of names) {
    const tr = new AttentionTracker(params); tr.setBaseline(base);
    const onSec = [];
    for (const ev of clips[name]) { const r = tr.push(ev); if (r && r.dt > 0 && r.state === 'on') onSec[Math.floor(r.t)] = (onSec[Math.floor(r.t)] || 0) + r.dt; }
    const lab = labels[name];
    for (let s = 0; s + len <= lab.length; s++) {
      const seg = lab.slice(s, s + len);
      if (seg.includes('u')) continue;
      const truthOn = [...seg].filter((x) => x === 'o').length;
      let det = 0; for (let i = s; i < s + len; i++) det += onSec[i] || 0;
      const truthRecheck = truthOn < watch, detRecheck = det < watch;
      if (truthRecheck && detRecheck) c.recheckCaught++; else if (truthRecheck) c.recheckMissed++;
      else if (detRecheck) c.needlessRecheck++; else c.observedOk++;
    }
  }
  return c;
}

const args = process.argv.slice(2);
if (args.includes('--loco')) {
  console.log('Leave-one-clip-out: thresholds tuned on five clips, scored on the sixth.');
  const tot = { tp: 0, fp: 0, fn: 0, tn: 0 };
  for (const held of [...TUNE, ...TEST]) {
    const best = tune([...TUNE, ...TEST].filter((c) => c !== held))[0];
    const p = { ...PARAMS, yawTol: best.yawTol, pitchTol: best.pitchTol, aspTol: best.aspTol, rollTol: best.rollTol };
    const r = score([held], p, baselineFromB(p));
    for (const k of Object.keys(tot)) tot[k] += r[k];
    console.log(`  held out ${held}: tuned ${fmt(best)} -> on->on ${r.tp} on->not ${r.fn} not->on ${r.fp} not->not ${r.tn}`);
  }
  console.log(`  total: precision ${pct(tot.tp / (tot.tp + tot.fp))} recall ${pct(tot.tp / (tot.tp + tot.fn))} not-on caught ${pct(tot.tn / (tot.tn + tot.fp))}  (on->on ${tot.tp} on->not ${tot.fn} not->on ${tot.fp} not->not ${tot.tn})`);
  const all = tune([...TUNE, ...TEST]);
  console.log('Tuned on all six clips, top 5:');
  for (const x of all.slice(0, 5)) console.log(`  ${fmt(x)} -> recall ${pct(x.r.recall)} not-on caught ${pct(x.r.specificity)} precision ${pct(x.r.precision)}`);
} else if (args.includes('--cases')) {
  const base = baselineFromB(PARAMS);
  for (const [len, watch] of [[8, 3], [10, 5], [15, 8]]) {
    for (const [title, names] of [['tuning A+B+D', TUNE], ['held-out C+E+F', TEST], ['all six', [...TUNE, ...TEST]]]) {
      const c = caseLevel(names, PARAMS, base, len, watch);
      console.log(`case ${len} s, watch ${watch} s, ${title}: recheck caught ${c.recheckCaught}, recheck missed ${c.recheckMissed}, needless recheck ${c.needlessRecheck}, observed ok ${c.observedOk}`);
    }
  }
} else if (args.includes('--tune')) {
  const rows = tune(TUNE);
  console.log('Tuning clips A, B, D. Top 12:');
  for (const x of rows.slice(0, 12)) console.log(`  ${fmt(x)}  ->  recall ${pct(x.r.recall)} not-on caught ${pct(x.r.specificity)} precision ${pct(x.r.precision)} (fp ${x.r.fp}, fn ${x.r.fn})`);
  const best = rows[0], p = { ...PARAMS, yawTol: best.yawTol, pitchTol: best.pitchTol, aspTol: best.aspTol, rollTol: best.rollTol };
  show(`Best A+B+D thresholds (${fmt(best)}) on HELD-OUT clips C+E+F`, score(TEST, p, baselineFromB(p)));
  for (const c of TEST) show(`  clip ${c}`, score([c], p, baselineFromB(p)));
} else {
  const base = baselineFromB(PARAMS);
  console.log('Pose baseline from the first 5 s of clip B:', JSON.stringify(base));
  console.log('The shipped thresholds were chosen on all six clips, so the numbers below are in-sample.');
  console.log('Out-of-sample numbers: --tune (A+B+D -> C+E+F) and --loco (leave one clip out).');
  console.log('Thresholds:', JSON.stringify({ yawTol: PARAMS.yawTol, pitchTol: PARAMS.pitchTol, aspTol: PARAMS.aspTol, rollTol: PARAMS.rollTol, closedRatio: PARAMS.closedRatio }));
  for (const [title, names] of [['all six clips', [...TUNE, ...TEST]], ['clips A+B+D', TUNE], ['clips C+E+F', TEST], ...[...TUNE, ...TEST].map((c) => [`  clip ${c}`, [c]])]) {
    show(title, score(names, PARAMS, base));
  }
  console.log('\nComparison detector without landmark geometry (face found + SDK validation code 0):');
  show('all six clips', score([...TUNE, ...TEST], PARAMS, base, 'sdk-only'));
  console.log('\nSeconds where detector and label disagree (held-out clips):');
  for (const m of score(TEST, PARAMS, base).misses) console.log('  ' + m);
  if (args.includes('--seconds')) {
    for (const c of [...TUNE, ...TEST]) console.log(`${c} label ${labels[c]}\n${c} pred  ${predict(clips[c], PARAMS, base).join('')}`);
  }
}
