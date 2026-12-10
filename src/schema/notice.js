/**
 * Strict schema normalizer and validator for the Official Tracker Google Sheet.
 * Columns: Category | Scrape Date | Notice Date | headline | pdfPath | Sequence | Template | Type | Hash ID
 */
import { hashNotice } from '../lib/state.js';

/**
 * Decode common HTML entities (e.g. &#038;, &#8216;, &amp;) into clean text.
 * @param {string} str
 * @returns {string}
 */
export function decodeHtmlEntities(str) {
  if (!str) return '';
  return String(str)
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(Number(dec)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

/**
 * Resolve a potentially relative href against a portal's base URL.
 * @param {string} href
 * @param {string} baseUrl
 * @returns {string}
 */
export function resolveUrl(href, baseUrl) {
  if (!href) return '';
  try {
    return new URL(href.trim(), baseUrl).toString();
  } catch {
    return '';
  }
}

/**
 * Format a Date as `YYYY-MM-DD HH:mm:ss` (UTC) for `Scrape Date`.
 * @param {Date} date
 * @returns {string}
 */
export function formatScrapeDate(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ` +
    `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`
  );
}

/**
 * Parse a date string into `DD/MM/YYYY` for `Notice Date`, or '' if unparseable.
 * @param {string|Date|null|undefined} value
 * @returns {string}
 */
export function formatNoticeDate(value) {
  if (!value) return '';
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(value.getUTCDate())}/${pad(value.getUTCMonth() + 1)}/${value.getUTCFullYear()}`;
  }
  const str = String(value).trim();
  if (!str) return '';

  const dmy = str.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})$/);
  if (dmy) {
    const [, d, m, y] = dmy;
    return `${d.padStart(2, '0')}/${m.padStart(2, '0')}/${y}`;
  }

  const parsed = new Date(str);
  if (Number.isNaN(parsed.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(parsed.getUTCDate())}/${pad(parsed.getUTCMonth() + 1)}/${parsed.getUTCFullYear()}`;
}

/**
 * Normalize and validate a raw scraped notice into the 8-column tracker row.
 * Returns null if required fields (Category, headline, pdfPath) are invalid.
 */
export function normalizeNotice(raw, baseUrl = '') {
  const category = String(raw.category || '').trim();
  const headline = decodeHtmlEntities(String(raw.headline || ''))
    .replace(/\s+/g, ' ')
    .trim();
  const pdfPath = resolveUrl(raw.pdfPath || raw.url || '', baseUrl);

  if (!category || !headline || headline.length < 5 || !pdfPath) {
    return null;
  }

  const row = {
    Category: category,
    'Scrape Date': raw.scrapeDate || formatScrapeDate(new Date()),
    'Notice Date': formatNoticeDate(raw.noticeDate),
    headline,
    pdfPath,
    Sequence: raw.sequence ?? '',
    Template: raw.template ?? '',
    Type: raw.type ?? 'Processed',
  };
  row['Hash ID'] = raw.hashId || hashNotice(row);
  return row;
}
