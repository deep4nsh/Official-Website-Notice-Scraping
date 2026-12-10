import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

const DEFAULT_STATE_PATH = path.resolve('state/seen_hashes.json');

export function normalizePdfKey(pdfPath) {
  try {
    const u = new URL(String(pdfPath || '').trim());
    u.hash = '';
    return u.toString().toLowerCase();
  } catch {
    return String(pdfPath || '').trim().toLowerCase();
  }
}

export function hashNotice(notice) {
  const key = normalizePdfKey(notice.pdfPath) || `${notice.Category}|${notice.headline}`.toLowerCase();
  return crypto.createHash('sha256').update(key).digest('hex').slice(0, 16);
}

export async function loadSeenSet(statePath = DEFAULT_STATE_PATH) {
  try {
    const raw = await fs.readFile(statePath, 'utf8');
    const arr = JSON.parse(raw);
    return new Set(Array.isArray(arr) ? arr : []);
  } catch {
    return new Set();
  }
}

export async function saveSeenSet(seenSet, statePath = DEFAULT_STATE_PATH) {
  await fs.mkdir(path.dirname(statePath), { recursive: true });
  const arr = Array.from(seenSet).slice(-20000);
  await fs.writeFile(statePath, JSON.stringify(arr, null, 2));
}
