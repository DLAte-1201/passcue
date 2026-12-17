// Reads settings from the environment or from a git-ignored .env file next to server.mjs.
import { readFileSync, existsSync, appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

export const APP_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');

function dotenv() {
  const p = join(APP_DIR, '.env');
  const out = {};
  if (!existsSync(p)) return out;
  for (const line of readFileSync(p, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return out;
}

export function setting(name, fallback = '') {
  return process.env[name] || dotenv()[name] || fallback;
}

export function apiKey() {
  const k = setting('SMARTSPECTRA_API_KEY');
  if (!k) throw new Error('No API key. Set SMARTSPECTRA_API_KEY in the environment or in a .env file next to server.mjs.');
  return k;
}

// Every SDK run is written down, because the SDK bills by measured time (1 credit = 30 s).
export function logCredits(seconds, what) {
  const line = `${new Date().toISOString()}\t${seconds.toFixed(1)} s\t${(seconds / 30).toFixed(2)} credits\t${what}\n`;
  appendFileSync(join(APP_DIR, 'CREDITS.log'), line);
}
