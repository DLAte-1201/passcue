// Loads test cases from a Markdown or CSV file.
// Markdown: "## ID | title | watch N" headings, the lines below a heading are the steps.
// CSV: header id,title,steps,watch_seconds ; steps are separated by " ; " inside the cell.
import { readFileSync } from 'node:fs';

export function parseMarkdown(text, defaultWatch = 3) {
  const cases = [];
  let cur = null;
  for (const raw of text.split(/\r?\n/)) {
    const h = /^##\s+(.+)$/.exec(raw);
    if (h) {
      const parts = h[1].split('|').map((s) => s.trim());
      const w = parts.find((x, i) => i >= 2 && /^watch\s+\d+(\.\d+)?$/i.test(x));
      cur = { id: parts[0], title: parts[1] || parts[0], steps: [], watchSeconds: w ? Number(w.split(/\s+/)[1]) : defaultWatch };
      cases.push(cur);
    } else if (cur && raw.trim() && !raw.startsWith('#')) {
      cur.steps.push(raw.trim().replace(/^(\d+[.)]|[-*])\s+/, ''));
    }
  }
  return cases;
}

function csvRows(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim() !== ''));
}

export function parseCsv(text, defaultWatch = 3) {
  const rows = csvRows(text);
  if (!rows.length) return [];
  const head = rows[0].map((s) => s.trim().toLowerCase());
  const col = (n) => head.indexOf(n);
  return rows.slice(1).map((r) => {
    const w = Number(r[col('watch_seconds')]);
    return {
      id: (r[col('id')] || '').trim(), title: (r[col('title')] || '').trim(),
      steps: (r[col('steps')] || '').split(/\s;\s/).map((s) => s.trim()).filter(Boolean),
      watchSeconds: w > 0 ? w : defaultWatch,
    };
  }).filter((c) => c.id);
}

export function loadChecklist(path, defaultWatch = 3) {
  const text = readFileSync(path, 'utf8');
  const cases = /\.csv$/i.test(path) ? parseCsv(text, defaultWatch) : parseMarkdown(text, defaultWatch);
  if (!cases.length) throw new Error(`No test cases found in ${path}`);
  const seen = new Set();
  for (const c of cases) { if (seen.has(c.id)) throw new Error(`Duplicate case id ${c.id} in ${path}`); seen.add(c.id); }
  return cases;
}
