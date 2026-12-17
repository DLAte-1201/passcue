// Page logic. The page only shows what the server sends and posts key presses back.
(() => {
  const $ = (id) => document.getElementById(id);
  const post = (path, body) => fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }).then((r) => r.json());
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const f1 = (x) => (Math.round(x * 10) / 10).toFixed(1);
  let state = null, shownCase = -1, listKey = '', reportShown = false, noteOpen = false;

  function show(view) { for (const v of ['consent', 'run', 'report']) $(v).hidden = v !== view; }

  function mark(c) {
    if (!c.verdict) return ['', ''];
    if (c.status === 'recheck') return [c.verdict + ', recheck', 'flag'];
    if (c.status === 'not observed') return [c.verdict + ', not observed', c.verdict];
    return [c.verdict + (c.low ? ' *' : ''), c.verdict];
  }

  function renderList(s) {
    const key = JSON.stringify([s.active.index, s.cases.map((c) => c.verdict + c.status + c.low)]);
    if (key === listKey) return;
    listKey = key;
    const nav = $('caseList');
    nav.textContent = '';
    s.cases.forEach((c, i) => {
      const a = el('a', i === s.active.index ? 'active' : '');
      a.dataset.index = i;
      a.append(el('span', 'id', c.id), el('span', 't', c.title));
      const [text, cls] = mark(c);
      a.append(el('span', 'm ' + cls, text));
      a.addEventListener('click', () => post('/api/active', { index: i }));
      nav.append(a);
    });
    const act = nav.querySelector('.active');
    if (act) act.scrollIntoView({ block: 'nearest' });
  }

  function renderCase(s) {
    const a = s.active;
    if (shownCase !== a.index) {
      shownCase = a.index;
      $('caseId').textContent = `${a.id}  (${a.index + 1} of ${s.cases.length})`;
      $('caseWatch').textContent = `needs ${a.watchSeconds} s of watching`;
      $('caseTitle').textContent = a.title;
      const ol = $('caseSteps'); ol.textContent = '';
      for (const st of a.steps) ol.append(el('li', '', st));
      if (noteOpen) closeNote();
    }
    $('casePrev').textContent = a.previous ? `Already ticked: ${a.previous}. A new tick replaces it and is judged on this look only.` : (a.note ? `Note: ${a.note}` : '');
    const n = a.numbers, meter = $('meter');
    if (!n) {
      meter.className = 'meter off';
      $('meterText').textContent = 'camera off';
      $('numbers').textContent = 'This tick will be stored as "not observed".';
      return;
    }
    const frac = Math.max(0, Math.min(1, n.eyesOnSeconds / a.watchSeconds));
    meter.className = 'meter' + (frac >= 1 ? ' reached' : '');
    $('meterFill').style.width = (frac * 100).toFixed(1) + '%';
    $('meterText').textContent = `${f1(n.eyesOnSeconds)} s of ${a.watchSeconds} s`;
    const nums = $('numbers'); nums.textContent = '';
    for (const [label, value] of [['open for', f1(n.activeSeconds) + ' s'], ['face away', f1(n.awaySeconds) + ' s'], ['no face', f1(n.noFaceSeconds) + ' s'],
      ['eyes closed', f1(n.closedSeconds) + ' s'], ['blinks', n.blinks], ['longest closure', n.longestClosureSeconds.toFixed(2) + ' s'], ['talking', f1(n.talkingSeconds) + ' s'], ['unusable signal', f1(n.untrustedSeconds) + ' s']]) {
      const sp = el('span', '', label + ' '); sp.append(el('b', '', String(value))); nums.append(sp);
    }
  }

  function renderHeader(s) {
    $('checklistName').textContent = s.checklist;
    $('signal').dataset.key = s.signal.key;
    $('signalLabel').textContent = 'Signal: ' + s.signal.label;
    $('signalDetail').textContent = s.signal.detail ? '(' + s.signal.detail + ')' : '';
    const c = s.counts;
    $('nRecheck').textContent = c.recheck;
    $('recheckCount').className = 'recheck-count' + (c.recheck ? ' some' : '');
    const t = $('tally'); t.textContent = '';
    for (const [label, value] of [['done', `${c.done}/${c.total}`], ['pass', c.pass], ['fail', c.fail], ['blocked', c.blocked], ['not observed', c.notObserved], ['low window', c.lowAttention]]) {
      t.append(el('b', '', String(value)), ' ' + label + '   ');
    }
    const lr = $('lastResult'); lr.textContent = '';
    if (s.lastResult) {
      lr.append('Last tick: ' + s.lastResult.id + ' ');
      lr.append(el('span', s.lastResult.status === 'recheck' ? 'flag' : 'plain', s.lastResult.line));
      lr.append(el('span', 'dim', '. ' + s.lastResult.reason + (s.lastResult.low ? '. Ticked in a low attention window.' : '.')));
    }
    $('breakNote').hidden = !s.breakNote;
    $('breakText').textContent = s.breakNote;
  }

  function table(headers, rows, numericFrom = 99) {
    const t = el('table'), th = el('thead'), tr = el('tr');
    headers.forEach((h, i) => tr.append(el('th', i >= numericFrom ? 'num' : '', h)));
    th.append(tr); t.append(th);
    const tb = el('tbody');
    for (const r of rows) {
      const row = el('tr');
      r.forEach((v, i) => {
        const td = el('td', i >= numericFrom ? 'num' : '');
        if (v && typeof v === 'object') td.append(el('span', v.cls, v.text)); else td.textContent = v === undefined || v === null ? '' : String(v);
        row.append(td);
      });
      tb.append(row);
    }
    t.append(tb);
    return t;
  }

  const mmss = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

  async function renderReport() {
    const { report: rep, saved } = await (await fetch('/api/report')).json();
    const c = rep.counts;
    $('repMeta').textContent = `${rep.checklist}. ${rep.camera ? 'Signal: ' + rep.input : 'Camera off'}. ${rep.startedAt} to ${rep.finishedAt}.`;
    const tot = $('repTotals'); tot.textContent = '';
    for (const [label, value, flag] of [['cases', c.total], ['done', c.done], ['pass', c.pass], ['fail', c.fail], ['blocked', c.blocked], ['recheck', c.recheck, true], ['not observed', c.notObserved], ['in a low attention window', c.lowAttention, true]]) {
      const d = el('div', flag && value ? 'flag' : ''); d.append(el('b', '', String(value)), label); tot.append(d);
    }
    const fill = (id, node) => { const h = $(id); h.textContent = ''; h.append(node); };
    fill('repRecheck', rep.recheck.length ? table(['case', 'title', 'verdict', 'why'], rep.recheck.map((r) => [r.id, r.title, r.verdict, r.reason])) : el('p', 'dim', 'None.'));
    fill('repNotObserved', rep.notObserved.length ? table(['case', 'title', 'verdict', 'why'], rep.notObserved.map((r) => [r.id, r.title, r.verdict, r.reason])) : el('p', 'dim', 'None.'));
    const low = el('div');
    low.append(el('p', 'dim', rep.driftBaseline
      ? `Start of session: ${rep.driftBaseline.blinkPerMin.toFixed(1)} blinks per minute, eyes closed ${(rep.driftBaseline.closedShare * 100).toFixed(1)}% of face-forward time.`
      : 'The session was too short to take a blink baseline, so no window was judged.'));
    low.append(rep.lowWindows.length ? table(['from', 'to', 'why', 'cases ticked inside'], rep.lowWindows.map((w) => [mmss(w.from), mmss(w.to), w.reason, w.cases.join(', ') || 'none'])) : el('p', 'dim', 'None.'));
    fill('repLow', low);
    const rows = rep.rows.map((r) => {
      const n = r.numbers || {};
      const status = r.status === 'recheck' ? { cls: 'flag', text: 'recheck' } : r.status;
      return [r.id, r.verdict, status, r.lowAttention ? { cls: 'flag', text: 'yes' } : '', r.note, r.watchSeconds, n.activeSeconds, n.eyesOnSeconds, n.awaySeconds, n.closedSeconds, n.noFaceSeconds, n.untrustedSeconds, n.talkingSeconds, n.blinks, n.longestClosureSeconds];
    });
    fill('repCases', table(['case', 'verdict', 'status', 'low window', 'note', 'watch s', 'open s', 'eyes-on s', 'away s', 'closed s', 'no face s', 'unusable s', 'talking s', 'blinks', 'longest closure s'], rows, 5));
    $('repSaved').textContent = saved ? `Saved to ${saved.md} and ${saved.csv}` : '';
  }

  function render(s) {
    state = s;
    if (s.phase === 'consent') {
      show('consent');
      $('inputLine').textContent = `Input for this run: ${s.input}.` + (s.input === 'live camera' ? '' : ' No camera is switched on in this mode; the button below starts that input.');
      $('startCam').textContent = s.input === 'live camera' ? 'Start with camera' : 'Start with ' + s.input;
      return;
    }
    if (s.phase === 'finished') { show('report'); if (!reportShown) { reportShown = true; renderReport(); } return; }
    show('run');
    renderHeader(s); renderList(s); renderCase(s);
  }

  function openNote() { noteOpen = true; $('noteRow').hidden = false; const i = $('noteInput'); i.value = state.active.note || ''; i.focus(); }
  function closeNote() { noteOpen = false; $('noteRow').hidden = true; $('noteInput').blur(); }

  $('startCam').addEventListener('click', () => post('/api/start', { camera: true }));
  $('startNoCam').addEventListener('click', () => post('/api/start', { camera: false }));
  $('finish').addEventListener('click', () => post('/api/finish'));
  $('noteBtn').addEventListener('click', openNote);
  $('breakOk').addEventListener('click', () => post('/api/dismiss-break'));
  for (const b of document.querySelectorAll('[data-verdict]')) b.addEventListener('click', () => { post('/api/verdict', { verdict: b.dataset.verdict }); b.blur(); });
  $('noteInput').addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { post('/api/note', { text: $('noteInput').value, index: state.active.index }); closeNote(); }
    else if (e.key === 'Escape') closeNote();
  });

  document.addEventListener('keydown', (e) => {
    if (!state || state.phase !== 'running' || e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    const i = state.active.index;
    if (k === 'p') post('/api/verdict', { verdict: 'pass' });
    else if (k === 'f') post('/api/verdict', { verdict: 'fail' });
    else if (k === 'b') post('/api/verdict', { verdict: 'blocked' });
    else if (k === 'n') { e.preventDefault(); openNote(); return; }
    else if (k === 'c') post('/api/recalibrate');
    else if (k === 'arrowdown' || k === 'arrowright') post('/api/active', { index: i + 1 });
    else if (k === 'arrowup' || k === 'arrowleft') post('/api/active', { index: i - 1 });
    else return;
    e.preventDefault();
  });

  const es = new EventSource('/api/events');
  es.onmessage = (m) => render(JSON.parse(m.data));
})();
