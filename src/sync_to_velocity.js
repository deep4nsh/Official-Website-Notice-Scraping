import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { requestRaw } from './lib/http.js';

const execFileAsync = promisify(execFile);

const OFFICIAL_TRACKER_ID = process.env.SPREADSHEET_ID || '';
const VELOCITY_SHEET_ID = process.env.VELOCITY_SHEET_ID || '';
const SHEET_NAME = 'Sheet1';

const CONTENT_TYPE_RULES = [
  { label: 'Result', pattern: /\b(result|merit\s*list|score\s*card|scorecard|marks|shortlist|cutoff|cut-off|frta|allocation)\b/i },
  { label: 'Admit Card', pattern: /\b(admit\s*card|hall\s*ticket|call\s*letter|city\s*intimation|e-admit)\b/i },
  { label: 'Answer Key', pattern: /\b(answer\s*key|response\s*sheet|question\s*paper|objection)\b/i },
  { label: 'Exam Schedule', pattern: /\b(schedule|date\s*sheet|datesheet|time\s*table|timetable|calendar|exam\s*date|postponed|rescheduled)\b/i },
  { label: 'Vacancy', pattern: /\b(vacancy|vacancies|recruitment|advertisement|advt|online\s*form|application\s*form|re-?open|registration)\b/i },
];

export function classifyContentType(headline) {
  for (const r of CONTENT_TYPE_RULES) {
    if (r.pattern.test(headline || '')) return r.label;
  }
  return 'Notification';
}

function toIsoYmd(noticeDate, scrapeDate) {
  // Prefer Notice Date (DD/MM/YYYY -> YYYY-MM-DD), fallback to Scrape Date (YYYY-MM-DD HH:mm:ss -> YYYY-MM-DD)
  const dmy = String(noticeDate || '').trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (dmy) {
    return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
  }
  const ymd = String(scrapeDate || '').trim().match(/^(\d{4}-\d{2}-\d{2})/);
  if (ymd) return ymd[1];
  return new Date().toISOString().slice(0, 10);
}

function safeUrl(rawUrl) {
  try {
    return new URL(String(rawUrl || '').trim()).toString();
  } catch {
    return String(rawUrl || '').trim().replace(/ /g, '%20');
  }
}

async function readSheetViaCli(spreadsheetId, range) {
  const { stdout } = await execFileAsync('gsheets', ['readonly', 'read', '--json', spreadsheetId, range], {
    maxBuffer: 20 * 1024 * 1024,
  });
  const parsed = JSON.parse(stdout);
  return Array.isArray(parsed?.values) ? parsed.values : Array.isArray(parsed) ? parsed : [];
}

async function appendVelocityViaCli(rows) {
  const escapeCell = (val) =>
    String(val ?? '')
      .replace(/,/g, '\\,')
      .replace(/\|/g, '/')
      .replace(/[\r\n]+/g, ' ');

  for (let i = 0; i < rows.length; i += 50) {
    const chunk = rows.slice(i, i + 50);
    const batchArg = chunk.map((r) => r.map(escapeCell).join(',')).join('|');
    await execFileAsync('gsheets', ['mutate', 'append', VELOCITY_SHEET_ID, `${SHEET_NAME}!A:I`, batchArg]);
  }
}

let lastTaskTs = 0;
function nextTaskId() {
  let ts = Date.now();
  if (ts <= lastTaskTs) ts = lastTaskTs + 1;
  lastTaskTs = ts;
  return 'NSR' + ts.toString(36).toUpperCase();
}

/**
 * Map an Official Tracker row (A:I) into Scraper to Velocity (A:I):
 * A: Date | B: Task ID | C: Category | D: Sub Category | E: SEO SPOC |
 * F: Content Type | G: Topic / Primary Keyword | H: Secondary & LongTail KWs | I: Source Link
 */
export function mapToVelocityRow(row) {
  const [category = '', scrapeDate = '', noticeDate = '', headline = '', pdfPath = ''] = row;
  const cleanUrl = safeUrl(pdfPath);
  const taskId = nextTaskId();

  return [
    toIsoYmd(noticeDate, scrapeDate),
    taskId,
    String(category).trim(),
    'Main',
    '',
    classifyContentType(headline),
    String(headline).trim(),
    '',
    cleanUrl,
  ];
}

async function main() {
  if (!OFFICIAL_TRACKER_ID || !VELOCITY_SHEET_ID) {
    throw new Error('SPREADSHEET_ID and VELOCITY_SHEET_ID env vars are required.');
  }
  const dryRun = process.argv.includes('--dry-run');
  const limitArg = process.argv.find((a) => a.startsWith('--limit='));
  const limit = limitArg ? Number(limitArg.split('=')[1]) : null;

  console.log(`Reading Official Tracker (${OFFICIAL_TRACKER_ID})...`);
  const trackerRows = await readSheetViaCli(OFFICIAL_TRACKER_ID, `${SHEET_NAME}!A2:I`);

  console.log(`Reading existing Source Links from Scraper to Velocity (${VELOCITY_SHEET_ID})...`);
  const existingVelRows = await readSheetViaCli(VELOCITY_SHEET_ID, `${SHEET_NAME}!B2:I`);
  const existingLinks = new Set();
  const existingTaskIds = new Set();
  for (const r of existingVelRows) {
    if (r[0]) existingTaskIds.add(String(r[0]).trim().toLowerCase()); // Col B (Task ID)
    if (r[7]) existingLinks.add(safeUrl(r[7]).toLowerCase()); // Col I (Source Link)
  }

  const toAppend = [];
  for (const row of trackerRows) {
    const [, , , headline = '', pdfPath = ''] = row;
    if (!headline || !pdfPath) continue;
    const mapped = mapToVelocityRow(row);
    const taskIdKey = mapped[1].toLowerCase();
    const urlKey = mapped[8].toLowerCase();

    if (existingTaskIds.has(taskIdKey) || existingLinks.has(urlKey)) continue;
    existingTaskIds.add(taskIdKey);
    existingLinks.add(urlKey);
    toAppend.push(mapped);
    if (limit && toAppend.length >= limit) break;
  }

  console.log(`Tracker rows: ${trackerRows.length} | New rows for Velocity (A:I): ${toAppend.length}`);
  if (dryRun) {
    console.log('Dry-run sample (first 3 rows):');
    console.log(JSON.stringify(toAppend.slice(0, 3), null, 2));
    return;
  }

  if (toAppend.length > 0) {
    await appendVelocityViaCli(toAppend);
    console.log(`Appended ${toAppend.length} rows to Scraper to Velocity (A:I).`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
