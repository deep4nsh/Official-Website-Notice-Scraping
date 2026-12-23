import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { requestRaw } from './http.js';

const execFileAsync = promisify(execFile);
const DEFAULT_SHEET_NAME = 'Sheet1';
const BATCH_SIZE = 500;

function toRowArray(n) {
  return [
    n.Category ?? '',
    n['Scrape Date'] ?? '',
    n['Notice Date'] ?? '',
    n.headline ?? '',
    n.pdfPath ?? '',
    n.Sequence ?? '',
    n.Template ?? '',
    n.Type ?? 'Processed',
    n['Hash ID'] ?? '',
  ];
}

function base64Url(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

async function getServiceAccountToken(sa) {
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = base64Url(
    JSON.stringify({
      iss: sa.client_email,
      scope: 'https://www.googleapis.com/auth/spreadsheets',
      aud: 'https://oauth2.googleapis.com/token',
      exp: now + 3600,
      iat: now,
    })
  );
  const unsigned = `${header}.${claim}`;
  const sign = crypto.createSign('RSA-SHA256');
  sign.update(unsigned);
  const signature = base64Url(sign.sign(sa.private_key));
  const jwt = `${unsigned}.${signature}`;

  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion: jwt,
  }).toString();

  const res = await requestRaw('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  if (res.status !== 200) {
    throw new Error(`OAuth token error (${res.status}): ${res.body}`);
  }
  return JSON.parse(res.body).access_token;
}

async function getExistingSheetHashes(spreadsheetId, sheetName, token) {
  const range = encodeURIComponent(`${sheetName}!I2:I`);
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${range}`;
  const res = await requestRaw(url, {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}` },
  });
  const set = new Set();
  if (res.status >= 200 && res.status < 300) {
    const data = JSON.parse(res.body || '{}');
    for (const r of data.values || []) {
      const h = String(r[0] || '').trim().toLowerCase();
      if (h) set.add(h);
    }
  }
  return set;
}

async function appendViaServiceAccount(rows, spreadsheetId, sheetName, saJson) {
  const sa = JSON.parse(saJson);
  const token = await getServiceAccountToken(sa);
  const existingHashes = await getExistingSheetHashes(spreadsheetId, sheetName, token);

  const uniqueRows = [];
  for (const row of rows) {
    const h = String(row[8] || '').trim().toLowerCase();
    if (h && existingHashes.has(h)) continue;
    if (h) existingHashes.add(h);
    uniqueRows.push(row);
  }
  if (uniqueRows.length === 0) return 0;

  const range = encodeURIComponent(`${sheetName}!A:I`);
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${range}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`;

  for (let i = 0; i < uniqueRows.length; i += BATCH_SIZE) {
    const chunk = uniqueRows.slice(i, i + BATCH_SIZE);
    const res = await requestRaw(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ values: chunk }),
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`Sheets API append failed (${res.status}): ${res.body}`);
    }
  }
  return uniqueRows.length;
}

async function appendViaWebhook(rows, webhookUrl) {
  let totalAppended = 0;
  for (let i = 0; i < rows.length; i += BATCH_SIZE) {
    const chunk = rows.slice(i, i + BATCH_SIZE);
    const res = await requestRaw(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rows: chunk }),
    });
    if (res.status < 200 || res.status >= 400) {
      throw new Error(`Sheets webhook failed (${res.status}): ${res.body}`);
    }
    try {
      const parsed = JSON.parse(res.body || '{}');
      if (parsed.ok === false) {
        throw new Error(`Sheets webhook returned error: ${parsed.error || res.body}`);
      }
      totalAppended += Number(parsed.appended ?? chunk.length);
    } catch (err) {
      if (err.message.startsWith('Sheets webhook returned error:')) throw err;
      totalAppended += chunk.length;
    }
  }
  return totalAppended;
}

async function appendViaGsheetsCli(rows, spreadsheetId, sheetName) {
  const escapeCell = (val) =>
    String(val ?? '')
      .replace(/,/g, '\\,')
      .replace(/\|/g, '/')
      .replace(/[\r\n]+/g, ' ');

  for (let i = 0; i < rows.length; i += 50) {
    const chunk = rows.slice(i, i + 50);
    const batchArg = chunk.map((r) => r.map(escapeCell).join(',')).join('|');
    await execFileAsync('gsheets', [
      'mutate',
      'append',
      spreadsheetId,
      `${sheetName}!A:I`,
      batchArg,
    ]);
  }
}

/**
 * Sync normalized notices to Google Sheets.
 * Returns { synced: number, mode: string }.
 */
export async function syncNoticesToSheet(notices, options = {}) {
  if (!notices || notices.length === 0) {
    return { synced: 0, mode: 'NO_NEW_ROWS' };
  }

  const rows = notices.map(toRowArray);
  const spreadsheetId = process.env.SPREADSHEET_ID || '';
  const sheetName = process.env.SHEET_NAME || DEFAULT_SHEET_NAME;

  if (process.env.GOOGLE_SERVICE_ACCOUNT_JSON) {
    if (!spreadsheetId) throw new Error('SPREADSHEET_ID env var is required for Service Account sync');
    const synced = await appendViaServiceAccount(rows, spreadsheetId, sheetName, process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
    return { synced, mode: 'SERVICE_ACCOUNT_API' };
  }

  if (process.env.SHEETS_WEBHOOK_URL) {
    const synced = await appendViaWebhook(rows, process.env.SHEETS_WEBHOOK_URL);
    return { synced, mode: 'APPS_SCRIPT_WEBHOOK' };
  }

  if (options.useCli || process.env.USE_GSHEETS_CLI === '1') {
    if (!spreadsheetId) throw new Error('SPREADSHEET_ID env var is required for gsheets CLI sync');
    await appendViaGsheetsCli(rows, spreadsheetId, sheetName);
    return { synced: rows.length, mode: 'GSHEETS_CLI' };
  }

  return { synced: 0, mode: 'SKIPPED_NO_CREDENTIALS' };
}
