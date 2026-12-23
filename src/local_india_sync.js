import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { CUSTOM_ADAPTERS } from './adapters/custom_portals.js';
import { scrapeHtmlPortal } from './adapters/generic_html.js';
import { scrapeWithPlaywright, closeBrowser } from './adapters/playwright_scraper.js';
import { fetchText } from './lib/http.js';
import { syncNoticesToSheet } from './lib/sheets_sync.js';
import { sendNoticeEmails } from './lib/email_notify.js';
import { healBrokenPortals } from './lib/url_healer.js';

const execFileAsync = promisify(execFile);

const DEFAULT_SPREADSHEET_ID = '1Svi75eGhoj0FuvrMWcdvELET6EcfUDq2yjAxOHuQw6E';
const DEFAULT_VELOCITY_ID = '1MMcF2siWax5hJ-Mibjf-WJXo7lrxSpVKclVsKcKTFWo';
const GROUPS = ['central', 'psc_law', 'banking_prof', 'mgmt_tech', 'boards'];

const CONFIG_DIR = path.join(os.homedir(), '.config');
const ENV_FILE = path.join(CONFIG_DIR, 'notice-scraper.env');
const STAMP_FILE = path.join(CONFIG_DIR, 'notice-scraper-last-run.txt');
const LOCAL_SEEN_FILE = path.join(CONFIG_DIR, 'notice-scraper-local-seen.json');
const LOCK_FILE = '/tmp/official-scraper-india.lock';

function getIstDateStr(offsetDays = 0) {
  const d = new Date(Date.now() + offsetDays * 86400_000);
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d); // YYYY-MM-DD
}

function isWithinLastNDays(noticeDateStr, days = 2) {
  const s = String(noticeDateStr || '').trim();
  if (!s) return true; // Keep undated notices; deduplicated against Sheet Hash IDs
  const m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!m) return true;
  const iso = `${m[3]}-${m[2]}-${m[1]}`;
  const cutoff = getIstDateStr(-days);
  return iso >= cutoff;
}

async function loadLocalEnv() {
  try {
    const raw = await fs.readFile(ENV_FILE, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      const val = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
      if (key && !process.env[key]) process.env[key] = val;
    }
  } catch {
    // optional
  }
  if (!process.env.SPREADSHEET_ID) process.env.SPREADSHEET_ID = DEFAULT_SPREADSHEET_ID;
  if (!process.env.VELOCITY_SHEET_ID) process.env.VELOCITY_SHEET_ID = DEFAULT_VELOCITY_ID;
}

async function waitForNetwork(retries = 6) {
  for (let i = 0; i < retries; i++) {
    try {
      await fetchText('https://www.google.com/generate_204', { timeoutMs: 5000 });
      return true;
    } catch {
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
  return false;
}

async function loadLocalSeenHashes() {
  try {
    const arr = JSON.parse(await fs.readFile(LOCAL_SEEN_FILE, 'utf8'));
    return new Set(Array.isArray(arr) ? arr.map((x) => String(x).toLowerCase()) : []);
  } catch {
    return new Set();
  }
}

async function saveLocalSeenHashes(set) {
  await fs.mkdir(CONFIG_DIR, { recursive: true });
  const arr = Array.from(set).slice(-20000);
  await fs.writeFile(LOCAL_SEEN_FILE, JSON.stringify(arr, null, 2));
}

async function fetchExistingSheetHashes(spreadsheetId) {
  const localSeen = await loadLocalSeenHashes();
  if (process.env.GOOGLE_SERVICE_ACCOUNT_JSON || process.env.SHEETS_WEBHOOK_URL) {
    return localSeen;
  }
  try {
    const { stdout } = await execFileAsync('gsheets', [
      'readonly',
      'read',
      spreadsheetId,
      'Sheet1!I2:I',
    ]);
    for (const line of stdout.split(/\r?\n/)) {
      const h = line.trim().toLowerCase();
      if (h && !h.startsWith('hash')) localSeen.add(h);
    }
  } catch (err) {
    console.warn('[india-sync] gsheets read skipped:', err.message.split('\n')[0]);
  }
  return localSeen;
}

async function sortSheetNewestFirst(spreadsheetId) {
  const sortFile = '/tmp/official_scraper_sort.json';
  await fs.writeFile(
    sortFile,
    JSON.stringify({
      requests: [
        {
          sortRange: {
            range: { sheetId: 0, startRowIndex: 1, startColumnIndex: 0, endColumnIndex: 9 },
            sortSpecs: [{ dimensionIndex: 1, sortOrder: 'DESCENDING' }],
          },
        },
      ],
    })
  );
  await execFileAsync('gsheets', ['mutate', 'raw-batch', spreadsheetId, '-f', sortFile]);
}

async function getBlockedPortalIdsFromCi() {
  try {
    await execFileAsync('git', ['pull', '--rebase', '--autostash', 'origin', 'main']);
  } catch (err) {
    console.warn('[india-sync] git pull warning:', err.message);
  }

  const blockedIds = new Set();
  for (const g of GROUPS) {
    try {
      const arr = JSON.parse(await fs.readFile(path.resolve(`state/health_${g}.json`), 'utf8'));
      for (const h of arr) {
        if (h.status !== 'OK') blockedIds.add(h.id);
      }
    } catch {
      // ignore missing file
    }
  }
  return blockedIds;
}

async function scrapePortalWithFallback(portal) {
  const adapter = CUSTOM_ADAPTERS[portal.id] || scrapeHtmlPortal;
  if (portal.tier !== 'browser') {
    try {
      const items = await adapter(portal);
      if (items.length > 0) return { items, error: null };
    } catch {
      // fall through to Playwright
    }
  }
  try {
    const items = await scrapeWithPlaywright(portal);
    return { items, error: null };
  } catch (err) {
    return { items: [], error: err.message };
  }
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const force = args.has('--force');
  const dryRun = args.has('--dry-run');

  await loadLocalEnv();
  const todayIst = getIstDateStr(0);

  if (!force) {
    try {
      const last = (await fs.readFile(STAMP_FILE, 'utf8')).trim();
      if (last === todayIst) {
        console.log(`[india-sync] Already ran today (${todayIst} IST). Skipping.`);
        return;
      }
    } catch {
      // first run
    }
  }

  try {
    await fs.writeFile(LOCK_FILE, String(process.pid), { flag: 'wx' });
  } catch {
    console.log('[india-sync] Another instance is already running. Exiting.');
    return;
  }

  try {
    const online = await waitForNetwork();
    if (!online) {
      console.warn('[india-sync] Offline after waiting; will retry on next wake/tick.');
      return;
    }

    const blockedIds = await getBlockedPortalIdsFromCi();
    const portals = JSON.parse(await fs.readFile(path.resolve('src/config/portals.json'), 'utf8'));
    const targets = portals.filter((p) => blockedIds.has(p.id));
    console.log(`[india-sync] Found ${targets.length} CI-blocked/non-OK portals to scrape locally (${todayIst} IST)...`);

    const sheetHashes = await fetchExistingSheetHashes(process.env.SPREADSHEET_ID);
    const toSync = [];
    const failedLocalIds = [];

    for (const portal of targets) {
      const { items, error } = await scrapePortalWithFallback(portal);
      if (items.length === 0) {
        failedLocalIds.push(portal.id);
        if (error) console.warn(`[india-sync] ${portal.id}: 0 items (${error.split('\n')[0]})`);
        continue;
      }
      for (const item of items) {
        if (!isWithinLastNDays(item['Notice Date'], 2)) continue;
        const h = String(item['Hash ID'] || '').trim().toLowerCase();
        if (!h || sheetHashes.has(h)) continue;
        sheetHashes.add(h);
        toSync.push(item);
      }
    }

    console.log(`[india-sync] New D-2 / unseen notices to sync: ${toSync.length}`);

    if (!dryRun && toSync.length > 0) {
      const useCli = !process.env.GOOGLE_SERVICE_ACCOUNT_JSON && !process.env.SHEETS_WEBHOOK_URL;
      const syncRes = await syncNoticesToSheet(toSync, { useCli });
      console.log('[india-sync] Sheet sync:', JSON.stringify(syncRes));
      if (syncRes.synced > 0) {
        await saveLocalSeenHashes(sheetHashes);
        if (useCli) {
          await sortSheetNewestFirst(process.env.SPREADSHEET_ID);
          console.log('[india-sync] Sorted Sheet1 newest-first.');
        }
        const emailRes = await sendNoticeEmails(toSync);
        if (!emailRes.skipped) {
          console.log(`[india-sync] Team emails sent: ${emailRes.sent}/${emailRes.total}`);
        }
      }
    } else if (!dryRun) {
      await saveLocalSeenHashes(sheetHashes);
    }

    // Run URL self-healer on any portals that failed both in CI and locally
    if (!dryRun && failedLocalIds.length > 0) {
      const healRes = await healBrokenPortals({ onlyIds: failedLocalIds });
      if (healRes.updated.length > 0) {
        try {
          await execFileAsync('git', ['add', 'src/config/portals.json', 'state/health_history_*.json']);
          await execFileAsync('git', ['commit', '-m', `fix(healer): auto-update ${healRes.updated.length} broken portal URL(s)`]);
          await execFileAsync('git', ['pull', '--rebase', 'origin', 'main']);
          await execFileAsync('git', ['push', 'origin', 'main']);
        } catch (err) {
          console.warn('[india-sync] Failed to push healed portals.json:', err.message);
        }
      }
    }

    if (!dryRun) {
      await fs.mkdir(CONFIG_DIR, { recursive: true });
      await fs.writeFile(STAMP_FILE, todayIst);
    }
  } finally {
    await closeBrowser();
    await fs.unlink(LOCK_FILE).catch(() => {});
  }
}

main().catch((err) => {
  console.error('[india-sync] Fatal:', err);
  process.exit(1);
});
