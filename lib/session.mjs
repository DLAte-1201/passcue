// One checklist run: active case, per-case totals, verdicts with their status, and the report.
// Only per-case numbers are kept. Frames are consumed and dropped.
import { AttentionTracker, CaseStats, DriftMonitor, decide } from './attention.mjs';

const VERDICTS = ['pass', 'fail', 'blocked'];

export class Session {
  constructor({ cases, checklistName = '', inputLabel = '', baselineSeconds = 180, windowSeconds = 60, speed = 1, now = () => Date.now() }) {
    this.cases = cases;
    this.checklistName = checklistName;
    this.inputLabel = inputLabel;
    this.speed = speed;            // replay speed, so stale-signal time is measured in signal seconds
    this.now = now;
    this.phase = 'consent';        // consent -> running -> finished
    this.camera = false;           // true once the tester agreed to the camera
    this.tracker = new AttentionTracker();
    this.drift = new DriftMonitor({ baselineSeconds, windowSeconds });
    this.active = 0;
    this.stats = cases.map(() => new CaseStats());
    this.openedAt = cases.map(() => null);
    this.results = cases.map(() => null);
    this.notes = cases.map(() => '');
    this.recent = [];              // last ~1 s of frame states, for the signal line
    this.lastFrameWall = null;
    this.sourceState = 'off';      // off | starting | running | ended | error
    this.sourceMessage = '';
    this.breakSuggested = false;
    this.breakDismissed = false;
    this.lastResult = null;
    this.startedAt = null;
    this.finishedAt = null;
    this.signalSeconds = 0;
  }

  start(camera) {
    if (this.phase !== 'consent') return;
    this.camera = !!camera;
    this.phase = 'running';
    this.startedAt = new Date(this.now()).toISOString();
    this.openedAt[this.active] = this.now();
  }

  setSource(state, message = '') { this.sourceState = state; this.sourceMessage = message; }

  // Called for every event from the signal source while running.
  onEvent(ev) {
    if (this.phase !== 'running' || !this.camera) return;
    const r = this.tracker.push(ev);
    if (!r) return;
    this.lastFrameWall = this.now();
    this.signalSeconds = r.t;
    this.stats[this.active].add(r);
    const wasLow = this.drift.low;
    const low = this.drift.add(r);
    if (low && !wasLow) {
      this.breakSuggested = true;   // shown once; dismissing it keeps it away for the rest of the run
      // The window that drifted started before this moment, so ticks already given inside it are marked too.
      const w = this.drift.windows[this.drift.windows.length - 1];
      for (const res of this.results) {
        if (res && res.numbers && !res.lowAttention && res.signalTime >= w.from) { res.lowAttention = true; res.lowReason = w.reason; }
      }
    }
    this.recent.push(r);
    while (this.recent.length && r.t - this.recent[0].t > 1.0) this.recent.shift();
  }

  staleSeconds() {
    if (!this.camera) return 0;
    if (this.lastFrameWall === null) return this.startedAt ? (this.now() - Date.parse(this.startedAt)) / 1000 * this.speed : 0;
    return (this.now() - this.lastFrameWall) / 1000 * this.speed;
  }

  // The small signal-quality line.
  signal() {
    if (!this.camera) return { key: 'off', label: 'camera off', detail: '' };
    if (this.sourceState === 'error') return { key: 'off', label: 'no signal', detail: this.sourceMessage || 'the camera source stopped with an error' };
    if (this.sourceState === 'ended') return { key: 'off', label: 'no signal', detail: 'the input has ended' };
    if (this.staleSeconds() > 2 || !this.recent.length) return { key: 'settling', label: 'signal settling', detail: this.sourceState === 'starting' ? 'starting the camera' : 'waiting for frames' };
    const share = {};
    for (const r of this.recent) share[r.state] = (share[r.state] || 0) + Math.max(r.dt, 0.001);
    const top = Object.entries(share).sort((a, b) => b[1] - a[1])[0][0];
    const why = this.recent[this.recent.length - 1].why;
    if (top === 'settling') return { key: 'settling', label: 'signal settling', detail: 'look at the screen as you normally do' };
    if (top === 'untrusted') return { key: 'settling', label: 'signal settling', detail: why };
    if (top === 'noface') return { key: 'noface', label: 'no face', detail: '' };
    if (top === 'away') return { key: 'away', label: 'face not forward', detail: why };
    return { key: 'ok', label: 'ok', detail: '' };
  }

  setActive(i) {
    if (this.phase !== 'running') return;
    i = Math.max(0, Math.min(this.cases.length - 1, i));
    if (i === this.active) return;
    this.active = i;
    // A case that already has a verdict starts a fresh count when it is opened again,
    // so a recheck is judged on the second look only.
    if (this.results[i]) this.stats[i] = new CaseStats();
    this.openedAt[i] = this.now();
  }

  liveNumbers(i = this.active) {
    if (!this.camera) return null;
    const n = this.stats[i].numbers();
    if (i === this.active) {
      const stale = this.staleSeconds();
      if (stale > this.tracker.p.maxDt) { n.untrustedSeconds = Math.round((n.untrustedSeconds + stale) * 10) / 10; n.activeSeconds = Math.round((n.activeSeconds + stale) * 10) / 10; }
    }
    return n;
  }

  verdict(v, i = this.active) {
    if (this.phase !== 'running' || !VERDICTS.includes(v)) return null;
    if (i !== this.active) this.setActive(i);
    const c = this.cases[i];
    const n = this.liveNumbers(i);
    const d = decide(v, n, c.watchSeconds);
    const low = this.camera && this.drift.low;
    const wallSeconds = Math.round((this.now() - (this.openedAt[i] ?? this.now())) / 100) / 10;
    const res = {
      id: c.id, title: c.title, verdict: v, status: d.status, reason: d.reason, lowAttention: !!low,
      lowReason: low ? this.drift.windows[this.drift.windows.length - 1].reason : '',
      watchSeconds: c.watchSeconds, numbers: n, wallSeconds, note: this.notes[i],
      tickedAt: new Date(this.now()).toISOString(), signalTime: Math.round(this.signalSeconds * 10) / 10,
    };
    this.results[i] = res;
    this.lastResult = res;
    this.stats[i] = new CaseStats();
    if (i < this.cases.length - 1) { this.active = i + 1; if (this.results[this.active]) this.stats[this.active] = new CaseStats(); this.openedAt[this.active] = this.now(); }
    else this.openedAt[i] = this.now();
    return res;
  }

  note(text, i = this.active) {
    this.notes[i] = String(text || '').slice(0, 500);
    if (this.results[i]) this.results[i].note = this.notes[i];
  }

  recalibrate() { this.tracker.recalibrate(); }
  dismissBreak() { this.breakDismissed = true; }

  counts() {
    const c = { total: this.cases.length, done: 0, pass: 0, fail: 0, blocked: 0, recheck: 0, notObserved: 0, lowAttention: 0 };
    for (const r of this.results) {
      if (!r) continue;
      c.done++; c[r.verdict]++;
      if (r.status === 'recheck') c.recheck++;
      if (r.status === 'not observed') c.notObserved++;
      if (r.lowAttention) c.lowAttention++;
    }
    return c;
  }

  finish() {
    if (this.phase === 'running') { this.phase = 'finished'; this.finishedAt = new Date(this.now()).toISOString(); }
  }

  // Everything the page needs, small enough to send several times a second.
  snapshot() {
    const c = this.cases[this.active];
    const n = this.phase === 'running' ? this.liveNumbers() : null;
    return {
      phase: this.phase, camera: this.camera, input: this.inputLabel, checklist: this.checklistName,
      signal: this.phase === 'running' ? this.signal() : { key: 'off', label: '', detail: '' },
      calibrated: !!this.tracker.base,
      active: {
        index: this.active, id: c.id, title: c.title, steps: c.steps, watchSeconds: c.watchSeconds, numbers: n,
        note: this.notes[this.active], previous: this.results[this.active] ? resultLine(this.results[this.active]) : '',
      },
      cases: this.cases.map((x, i) => {
        const r = this.results[i];
        return { id: x.id, title: x.title, verdict: r ? r.verdict : '', status: r ? r.status : '', low: r ? r.lowAttention : false };
      }),
      counts: this.counts(),
      lastResult: this.lastResult ? { id: this.lastResult.id, line: resultLine(this.lastResult), reason: this.lastResult.reason, status: this.lastResult.status, low: this.lastResult.lowAttention } : null,
      breakNote: this.breakSuggested && !this.breakDismissed
        ? 'Your blinking has drifted from how this session started. A short break may help. Cases ticked in this stretch are marked.' : '',
      drift: { baseline: this.drift.baseline, low: this.drift.low },
      signalTime: Math.round(this.signalSeconds * 10) / 10,
    };
  }

  report() {
    const rows = this.cases.map((c, i) => this.results[i] || { id: c.id, title: c.title, verdict: 'not run', status: '', reason: '', lowAttention: false, watchSeconds: c.watchSeconds, numbers: null, note: this.notes[i], tickedAt: '' });
    return {
      checklist: this.checklistName, input: this.inputLabel, camera: this.camera,
      startedAt: this.startedAt, finishedAt: this.finishedAt || new Date(this.now()).toISOString(),
      counts: this.counts(), rows,
      recheck: rows.filter((r) => r.status === 'recheck'),
      notObserved: rows.filter((r) => r.status === 'not observed'),
      lowWindows: this.drift.windows.map((w) => ({
        from: Math.round(w.from), to: Math.round(w.to), reason: w.reason,
        cases: rows.filter((r) => r.lowAttention && r.signalTime >= w.from - 0.5 && r.signalTime <= w.to + 0.5).map((r) => r.id),
      })),
      driftBaseline: this.drift.baseline,
    };
  }
}

export function resultLine(r) {
  if (r.verdict === 'not run') return 'not run';
  if (r.verdict === 'blocked') return 'blocked';
  return r.status === 'observed' ? r.verdict : `${r.verdict}, ${r.status}`;
}

const mmss = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const cell = (s) => String(s ?? '').replace(/\|/g, '/').replace(/\r?\n/g, ' ');

export function reportMarkdown(rep) {
  const c = rep.counts, L = [];
  L.push(`# Regression pass report`, '');
  L.push(`- Checklist: ${rep.checklist}`);
  L.push(`- Started: ${rep.startedAt}`, `- Finished: ${rep.finishedAt}`);
  L.push(`- Camera: ${rep.camera ? 'on (' + rep.input + ')' : 'off, every pass or fail tick is "not observed"'}`, '');
  L.push(`## Totals`, '');
  L.push(`| cases | done | pass | fail | blocked | recheck | not observed | in a low attention window |`, `|---|---|---|---|---|---|---|---|`);
  L.push(`| ${c.total} | ${c.done} | ${c.pass} | ${c.fail} | ${c.blocked} | ${c.recheck} | ${c.notObserved} | ${c.lowAttention} |`, '');
  L.push(`The tester's verdicts are unchanged. "recheck" means the result was ticked without the watch time the case asks for. "not observed" means the signal could not say either way.`, '');
  L.push(`## Recheck list`, '');
  if (!rep.recheck.length) L.push('None.');
  else { L.push(`| case | title | verdict | why |`, `|---|---|---|---|`); for (const r of rep.recheck) L.push(`| ${cell(r.id)} | ${cell(r.title)} | ${r.verdict} | ${cell(r.reason)} |`); }
  L.push('', `## Not observed`, '');
  if (!rep.notObserved.length) L.push('None.');
  else { L.push(`| case | title | verdict | why |`, `|---|---|---|---|`); for (const r of rep.notObserved) L.push(`| ${cell(r.id)} | ${cell(r.title)} | ${r.verdict} | ${cell(r.reason)} |`); }
  L.push('', `## Low attention windows`, '');
  if (rep.driftBaseline) L.push(`Start of session: ${rep.driftBaseline.blinkPerMin.toFixed(1)} blinks per minute, eyes closed ${(rep.driftBaseline.closedShare * 100).toFixed(1)}% of face-forward time.`, '');
  else L.push('The session was too short to take a blink baseline, so no window was judged.', '');
  if (!rep.lowWindows.length) L.push('None.');
  else { L.push(`| from | to | why | cases ticked inside |`, `|---|---|---|---|`); for (const w of rep.lowWindows) L.push(`| ${mmss(w.from)} | ${mmss(w.to)} | ${cell(w.reason)} | ${w.cases.join(', ') || 'none'} |`); }
  L.push('', `## Per case`, '');
  L.push(`| case | verdict | status | low window | watch s | active s | eyes-on s | away s | closed s | no face s | untrusted s | talking s | blinks | longest closure s | note |`);
  L.push(`|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|`);
  for (const r of rep.rows) {
    const n = r.numbers || {};
    const v = (x) => (x === undefined ? '' : x);
    L.push(`| ${cell(r.id)} | ${r.verdict} | ${r.status} | ${r.lowAttention ? 'yes' : ''} | ${r.watchSeconds} | ${v(n.activeSeconds)} | ${v(n.eyesOnSeconds)} | ${v(n.awaySeconds)} | ${v(n.closedSeconds)} | ${v(n.noFaceSeconds)} | ${v(n.untrustedSeconds)} | ${v(n.talkingSeconds)} | ${v(n.blinks)} | ${v(n.longestClosureSeconds)} | ${cell(r.note)} |`);
  }
  L.push('');
  return L.join('\n');
}

const q = (s) => { s = String(s ?? ''); return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };

export function reportCsv(rep) {
  const head = ['id', 'title', 'verdict', 'status', 'reason', 'low_attention_window', 'watch_seconds', 'active_seconds', 'eyes_on_seconds', 'away_seconds', 'closed_seconds', 'no_face_seconds', 'untrusted_seconds', 'talking_seconds', 'blinks', 'longest_closure_seconds', 'note', 'ticked_at'];
  const lines = [head.join(',')];
  for (const r of rep.rows) {
    const n = r.numbers || {};
    lines.push([r.id, r.title, r.verdict, r.status, r.reason, r.lowAttention ? 'yes' : 'no', r.watchSeconds, n.activeSeconds, n.eyesOnSeconds, n.awaySeconds, n.closedSeconds, n.noFaceSeconds, n.untrustedSeconds, n.talkingSeconds, n.blinks, n.longestClosureSeconds, r.note, r.tickedAt].map(q).join(','));
  }
  return lines.join('\r\n') + '\r\n';
}
