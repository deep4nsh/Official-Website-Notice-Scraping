import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

const DEFAULT_STATE_PATH = path.resolve('state/seen_hashes.json');

export function hashNotice(notice) {
  const key = `${notice.Category}|${notice.pdfPath}|${notice.headline}`.toLowerCase();
  return crypto.createHash('sha256').update(key).digest('hex');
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
