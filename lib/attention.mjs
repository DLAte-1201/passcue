// Attention logic. Input: the stream of small numeric frames made by features.mjs plus SDK validation codes.
// Output: a state per frame, per-case totals, a verdict status, and a rolling "low attention window" flag.
// No pixels and no landmark coordinates reach this file.
//
// What "eyes-on" means here, exactly: the SDK found a face, the head is turned toward the place the tester
// was looking during calibration (within the tolerances below), and the eyes are not closed.
// It is a head-pose test. It cannot see a glance made with the eyes alone. See VALIDATION.md.

export const PARAMS = {
  // Allowed distance from the tester's own calibrated pose. Units are those of features.mjs.
  // These four were chosen by grid search over all six labelled clips (validation/evaluate.mjs --loco).
  // VALIDATION.md gives the numbers, including the split and leave-one-out results.
  yawTol: 0.14,    // face widths, left/right turn
  pitchTol: 0.08,  // face heights, up/down
  aspTol: 0.06,    // change of face height/width ratio (head thrown back or bowed)
  rollTol: 11,     // degrees of sideways tilt
  closedRatio: 0.65,       // eyes count as closed below this fraction of the tester's own open-eye value
  holdGap: 0.3,            // seconds without landmarks before the state becomes "no face"
  maxDt: 0.5,              // a longer gap between frames is counted as untrusted time
  calibSeconds: 5,         // seconds of face frames used for the pose baseline
  // SDK validation codes that make the face numbers untrustworthy: 2 multiple faces, 5 too dark,
  // 6 too bright, 10 camera tuning, 11 frame rate too low, 12 excessive motion.
  untrustedCodes: [2, 5, 6, 10, 11, 12],
};

export const STATES = ['on', 'away', 'closed', 'noface', 'untrusted', 'settling'];

const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0; };

export class AttentionTracker {
  constructor(params = {}) {
    this.p = { ...PARAMS, ...params };
    this.reset();
  }

  reset() {
    this.code = 0;
    this.lastT = null;
    this.lastLm = null;
    this.lastLmT = -1e9;
    this.blink = false;
    this.talk = false;
    this.lowRun = 0;
    this.base = null;
    this.calib = { sec: 0, yaw: [], pitch: [], asp: [], roll: [], ear: [] };
  }

  recalibrate() { this.base = null; this.calib = { sec: 0, yaw: [], pitch: [], asp: [], roll: [], ear: [] }; }
  setBaseline(b) { this.base = { ...b }; }

  // ev is either {t, v: code} or a frame {t, lm, ear, yaw, ...}. Returns null for validation events,
  // otherwise {t, dt, state, why, blink, talk}.
  push(ev) {
    if (ev.v !== undefined) { this.code = ev.v; return null; }
    const p = this.p, t = ev.t;
    let dt = this.lastT === null ? 0 : Math.max(0, t - this.lastT);
    this.lastT = t;
    if (ev.lm) { this.lastLm = ev; this.lastLmT = t; }
    // Eye openness below the limit must hold for two landmark frames in a row; single frames are landmark jitter.
    if (ev.lm && this.base) this.lowRun = ev.ear < p.closedRatio * this.base.ear ? this.lowRun + 1 : 0;
    if (ev.bk !== undefined) this.blink = ev.bk === 1;
    if (ev.tk !== undefined) this.talk = ev.tk === 1;
    const f = ev.lm ? ev : (t - this.lastLmT <= p.holdGap ? this.lastLm : null);
    const out = { t, dt, state: 'on', why: '', blink: this.blink, talk: this.talk };

    if (dt > p.maxDt) { out.state = 'untrusted'; out.why = 'signal gap'; return out; }
    if (p.untrustedCodes.includes(this.code)) { out.state = 'untrusted'; out.why = 'code ' + this.code; return out; }
    if (!f) { out.state = 'noface'; out.why = 'no face'; out.talk = false; out.blink = false; return out; }

    if (!this.base) {
      // Calibration: the tester is asked to look at the screen normally for the first seconds.
      if (ev.lm && this.code !== 17) {
        const c = this.calib;
        c.sec += dt; c.yaw.push(f.yaw); c.pitch.push(f.pitch); c.asp.push(f.asp); c.roll.push(f.roll);
        if (!this.blink) c.ear.push(f.ear);
        if (c.sec >= p.calibSeconds && c.ear.length > 10) {
          this.base = { yaw: median(c.yaw), pitch: median(c.pitch), asp: median(c.asp), roll: median(c.roll), ear: median(c.ear) };
        }
      }
      out.state = 'settling'; out.why = 'calibrating';
      return out;
    }

    const b = this.base;
    if (this.code === 17) { out.state = 'away'; out.why = 'face not forward'; }
    else if (Math.abs(f.yaw - b.yaw) > p.yawTol) { out.state = 'away'; out.why = 'head turned'; }
    else if (Math.abs(f.pitch - b.pitch) > p.pitchTol) { out.state = 'away'; out.why = f.pitch > b.pitch ? 'head down' : 'head up'; }
    else if (Math.abs(f.asp - b.asp) > p.aspTol) { out.state = 'away'; out.why = 'head tipped'; }
    else if (Math.abs(f.roll - b.roll) > p.rollTol) { out.state = 'away'; out.why = 'head tilted'; }
    else if (this.blink || this.lowRun >= 2) { out.state = 'closed'; out.why = 'eyes closed'; }

    if (out.state === 'away' || out.state === 'noface') { out.talk = false; }
    return out;
  }
}

// Totals for one test case while it is the active case.
export class CaseStats {
  constructor() {
    this.sec = { on: 0, away: 0, closed: 0, noface: 0, untrusted: 0, settling: 0 };
    this.talkSec = 0;
    this.blinks = 0;
    this.longestClosure = 0;
    this._run = 0;
    this._wasClosed = false;
  }

  add(r) {
    if (!r) return;
    this.sec[r.state] += r.dt;
    if (r.talk && (r.state === 'on' || r.state === 'closed')) this.talkSec += r.dt;
    if (r.state === 'closed') {
      if (!this._wasClosed) { this.blinks++; this._run = 0; }
      this._run += r.dt;
      if (this._run > this.longestClosure) this.longestClosure = this._run;
    }
    this._wasClosed = r.state === 'closed';
  }

  get total() { const s = this.sec; return s.on + s.away + s.closed + s.noface + s.untrusted + s.settling; }

  numbers() {
    const r1 = (x) => Math.round(x * 10) / 10;
    const s = this.sec;
    return {
      activeSeconds: r1(this.total), eyesOnSeconds: r1(s.on), awaySeconds: r1(s.away), closedSeconds: r1(s.closed),
      noFaceSeconds: r1(s.noface), untrustedSeconds: r1(s.untrusted + s.settling), talkingSeconds: r1(this.talkSec),
      blinks: this.blinks, longestClosureSeconds: Math.round(this.longestClosure * 100) / 100,
    };
  }
}

const f1 = (x) => (Math.round(x * 10) / 10).toFixed(1);

// The decision rule. verdict is 'pass' | 'fail' | 'blocked'. n is CaseStats.numbers() or null (no camera).
// Returns {status, reason}. status is one of: observed, recheck, not observed.
//   observed      eyes-on seconds reached the case's watch requirement
//   recheck       they did not, and would not have even if every untrusted second had been eyes-on
//   not observed  camera off, no signal, or too much untrusted time to say either way
// The tester's verdict is never changed; the status is stored next to it.
export function decide(verdict, n, watchSeconds) {
  if (verdict === 'blocked') return { status: 'observed', reason: 'blocked cases have no watch requirement' };
  if (!n) return { status: 'not observed', reason: 'camera off' };
  const total = n.activeSeconds;
  if (total <= 0) return { status: 'not observed', reason: 'no signal received while this case was open' };
  const looked = `looked ${f1(n.eyesOnSeconds)} s of the ${watchSeconds} s this case needs`;
  if (n.eyesOnSeconds >= watchSeconds) return { status: 'observed', reason: looked };
  if (n.eyesOnSeconds + n.untrustedSeconds >= watchSeconds) {
    return { status: 'not observed', reason: `signal not usable for ${f1(n.untrustedSeconds)} of ${f1(total)} s` };
  }
  let reason = looked;
  const causes = [
    [n.awaySeconds, `face away for ${f1(n.awaySeconds)} of ${f1(total)} s`],
    [n.noFaceSeconds, `no face for ${f1(n.noFaceSeconds)} of ${f1(total)} s`],
    [n.closedSeconds, `eyes closed for ${f1(n.closedSeconds)} of ${f1(total)} s`],
  ].sort((x, y) => y[0] - x[0]);
  if (total < watchSeconds) reason += `; ticked after ${f1(total)} s`;
  else if (causes[0][0] >= 0.5) reason += '; ' + causes[0][1];
  return { status: 'recheck', reason };
}

// Rolling window over eye behaviour, compared with the tester's own first minutes.
// A window is "low attention" when at least half of it had the face forward, and one of:
//   (a) eyes-closed share of face-forward time > max(4 x baseline share, baseline share + 0.06)
//   (b) one closure lasted 1.0 s or longer
//   (c) blink rate > max(3 x baseline rate, baseline rate + 15 per minute)
// Where the numbers come from: VALIDATION.md, section "Low attention window".
export const WINDOW_RULE = { closedFactor: 4, closedPlus: 0.06, longClosure: 1.0, blinkFactor: 3, blinkPlus: 15, minCoverage: 0.5 };

export class DriftMonitor {
  constructor({ baselineSeconds = 180, windowSeconds = 60, rule = {} } = {}) {
    this.baselineSeconds = baselineSeconds;
    this.windowSeconds = windowSeconds;
    this.rule = { ...WINDOW_RULE, ...rule };
    this.buckets = [];           // one per second: {s, on, closed, blinks, longest}
    this.baseAcc = { fwd: 0, closed: 0, blinks: 0 };
    this.baseline = null;        // {blinkPerMin, closedShare}
    this._wasClosed = false;
    this._run = 0;
    this.low = false;
    this.holdSeconds = 10;       // the flag stays this long after the rule last held, so it does not flicker
    this.windows = [];           // finished and current low-attention windows: {from, to, reason}
    this.last = null;
  }

  add(r) {
    if (!r) return this.low;
    const s = Math.floor(r.t);
    let b = this.buckets[this.buckets.length - 1];
    if (!b || b.s !== s) { b = { s, on: 0, closed: 0, blinks: 0, longest: 0 }; this.buckets.push(b); }
    while (this.buckets.length && this.buckets[0].s <= s - this.windowSeconds) this.buckets.shift();
    let newBlink = 0;
    if (r.state === 'closed') {
      if (!this._wasClosed) { newBlink = 1; this._run = 0; }
      this._run += r.dt;
      b.closed += r.dt; b.blinks += newBlink;
      if (this._run > b.longest) b.longest = this._run;
    } else if (r.state === 'on') b.on += r.dt;
    this._wasClosed = r.state === 'closed';

    if (!this.baseline) {
      const a = this.baseAcc;
      if (r.state === 'on' || r.state === 'closed') { a.fwd += r.dt; if (r.state === 'closed') a.closed += r.dt; a.blinks += newBlink; }
      if (a.fwd >= this.baselineSeconds) {
        this.baseline = { blinkPerMin: a.blinks / a.fwd * 60, closedShare: a.closed / a.fwd };
      }
      return false;
    }
    const w = this.windowStats();
    this.last = w;
    const R = this.rule, B = this.baseline;
    let reason = '';
    const span = this.buckets.length ? this.buckets[this.buckets.length - 1].s - this.buckets[0].s + 1 : 0;
    if (span >= this.windowSeconds && w.fwd >= R.minCoverage * this.windowSeconds) {
      if (w.longest >= R.longClosure) reason = `eyes closed for ${w.longest.toFixed(1)} s in one stretch`;
      else if (w.closedShare > Math.max(R.closedFactor * B.closedShare, B.closedShare + R.closedPlus)) {
        reason = `eyes closed ${(w.closedShare * 100).toFixed(0)}% of the last ${this.windowSeconds} s (your start: ${(B.closedShare * 100).toFixed(0)}%)`;
      } else if (w.blinkPerMin > Math.max(R.blinkFactor * B.blinkPerMin, B.blinkPerMin + R.blinkPlus)) {
        reason = `${w.blinkPerMin.toFixed(0)} blinks per minute (your start: ${B.blinkPerMin.toFixed(0)})`;
      }
    }
    if (reason && !this.low) {
      this.low = true;
      const from = Math.max(0, r.t - this.windowSeconds), last = this.windows[this.windows.length - 1];
      // A window that starts before the previous one ended is the same stretch.
      if (last && from <= last.to) last.to = r.t; else this.windows.push({ from, to: r.t, reason });
    }
    else if (reason && this.low) { this.windows[this.windows.length - 1].to = r.t; }
    else if (!reason && this.low && r.t - this.windows[this.windows.length - 1].to >= this.holdSeconds) { this.low = false; }
    return this.low;
  }

  windowStats() {
    let on = 0, closed = 0, blinks = 0, longest = 0;
    for (const b of this.buckets) { on += b.on; closed += b.closed; blinks += b.blinks; if (b.longest > longest) longest = b.longest; }
    const fwd = on + closed;
    return { fwd, closedShare: fwd > 0 ? closed / fwd : 0, blinkPerMin: fwd > 0 ? blinks / fwd * 60 : 0, longest };
  }
}
