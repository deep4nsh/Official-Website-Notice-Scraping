import crypto from 'node:crypto';
import * as cheerio from 'cheerio';
import { fetchJson, fetchText, requestRaw } from '../lib/http.js';
import { normalizeNotice } from '../schema/notice.js';

const MPSC_SECRET_KEY = "S300cr3t!@#Key$%^&*()_+[]{}|;':,.<>?/~`";

function mpscCrc32(str) {
  let c = -1;
  for (let i = 0; i < str.length; i++) {
    let code = str.charCodeAt(i);
    for (let j = 0; j < 8; j++) {
      c = (c ^ code) & 1 ? -306674912 ^ (c >>> 1) : c >>> 1;
      code >>>= 1;
    }
  }
  return ((-1 ^ c) >>> 0).toString(16);
}

function mpscDecrypt(cipherText) {
  const decipher = crypto.createDecipheriv('aes-128-cbc', '1234567812345678', '1234567812345678');
  let decrypted = decipher.update(cipherText, 'base64', 'utf8');
  decrypted += decipher.final('utf8');
  return decrypted;
}

async function fetchMpscContent(mid) {
  const crcVal = mpscCrc32(MPSC_SECRET_KEY);
  const res = await requestRaw(`https://mpsc.gov.in/web/api/v1/getcontentdata/${mid}`, {
    headers: {
      Accept: 'application/json, text/plain, */*',
      Authorization: `|#|#${crcVal}`,
      CRC: crcVal,
    },
  });
  let text = res.body.trim();
  if (text.startsWith('"') && text.endsWith('"')) text = JSON.parse(text);
  const decrypted = JSON.parse(mpscDecrypt(text));
  return decrypted[mid]?.webContentList || [];
}

export async function scrapeMpsc(portal) {
  const [announcements, advertisements] = await Promise.all([
    fetchMpscContent(4).catch(() => []),
    fetchMpscContent(8).catch(() => []),
  ]);

  const tagged = [
    ...announcements.slice(0, 15).map((r) => ({ ...r, _mid: 4 })),
    ...advertisements.slice(0, 10).map((r) => ({ ...r, _mid: 8 })),
  ];

  const results = [];
  for (const raw of tagged) {
    const title = String(raw.descInEnglish || raw.descMr || raw.name || '').trim();
    if (!title || title.length < 10) continue;
    // MPSC's downloadFileImage endpoint requires custom CRC/Authorization headers (direct GET returns HTTP 400),
    // so link to the public Angular page with ?id=<id> for unique Hash ID + browser-accessible 200 OK.
    const pdfPath = raw.id
      ? `https://mpsc.gov.in/adv_notification/${raw._mid}?id=${raw.id}`
      : 'https://mpsc.gov.in/recent_announcements';
    const row = normalizeNotice(
      {
        category: portal.category,
        headline: title,
        pdfPath,
        noticeDate: raw.publicationDate || raw.issueDate || raw.fromDate || raw.createdDate || '',
      },
      portal.url
    );
    if (row) results.push(row);
    if (results.length >= 20) break;
  }
  return results;
}

export async function scrapeBpsc(portal) {
  // BPSC uses WordPress admin-ajax for live notice table
  try {
    const form = new URLSearchParams({ action: 'get_notice_list', page: '1' }).toString();
    const res = await requestRaw('https://bpsc.bihar.gov.in/wp-admin/admin-ajax.php', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
      body: form,
    });
    if (res.status === 200 && res.body.includes('<')) {
      const $ = cheerio.load(res.body);
      const items = [];
      $('tr, li, a').each((_, el) => {
        const $el = $(el);
        const $a = $el.is('a') ? $el : $el.find('a[href]').first();
        const href = $a.attr('href') || '';
        const text = $a.text().trim() || $el.text().trim();
        if (!href || !text || text.length < 10) return;
        const row = normalizeNotice({ category: portal.category, headline: text, pdfPath: href }, portal.url);
        if (row) items.push(row);
      });
      if (items.length > 0) return items.slice(0, 40);
    }
  } catch {
    // Fall through to HTML homepage parse
  }

  const { body, finalUrl } = await fetchText(portal.url);
  const $ = cheerio.load(body);
  const items = [];
  $('a[href*=".pdf"], .notice a, table a').each((_, a) => {
    const href = $(a).attr('href') || '';
    const text = $(a).text().trim();
    const row = normalizeNotice({ category: portal.category, headline: text, pdfPath: href }, finalUrl);
    if (row) items.push(row);
  });
  return items.slice(0, 40);
}

export async function scrapeSsc(portal) {
  const apiUrl =
    'https://ssc.gov.in/api/general-website/portal/notice-boards?page=1&limit=20&contentType=notice-boards&key=createdAt&order=DESC&isAttachment=true&language=english&attributes=id,headline,examId,contentType,redirectUrl,startDate,endDate,language,createdAt';
  const { data } = await fetchJson(apiUrl);
  const rows = Array.isArray(data?.data) ? data.data : Array.isArray(data) ? data : [];
  const results = [];
  for (const item of rows) {
    const headline = item.headline || item.title || '';
    const rawPath = item.redirectUrl || item.attachmentUrl || item.filePath || (item.attachments?.[0]?.path) || 'https://ssc.gov.in/for-candidates/notice-board';
    if (/QuestionPapers\/(console\.html|ssccmd\.html|passwd)/i.test(rawPath)) continue;
    const pdfPath = rawPath.startsWith('http')
      ? rawPath
      : `https://ssc.gov.in/api/attachment/${rawPath.replace(/^\/+/, '')}`;
    const row = normalizeNotice(
      {
        category: portal.category,
        headline,
        pdfPath,
        noticeDate: item.startDate || item.createdAt || '',
      },
      portal.url
    );
    if (row) results.push(row);
  }
  return results;
}

export async function scrapePfrda(portal) {
  const { body: html, finalUrl } = await fetchText(portal.url);
  const $ = cheerio.load(html);
  const seen = new Set();
  const detailLinks = [];

  $('a[href*="/w/"]').each((_, el) => {
    const href = $(el).attr('href') || '';
    const fallbackTitle = $(el).text().replace(/\s+/g, ' ').trim();
    if (!href) return;
    let absUrl;
    try {
      absUrl = new URL(href, finalUrl).href;
    } catch {
      return;
    }
    if (!/\/w\/[^/?#]+/i.test(absUrl) || seen.has(absUrl)) return;
    seen.add(absUrl);
    detailLinks.push({ absUrl, fallbackTitle });
  });

  const targets = detailLinks.slice(0, 15);
  const settled = await Promise.allSettled(
    targets.map(async ({ absUrl, fallbackTitle }) => {
      const { body: detailHtml, finalUrl: detailFinalUrl } = await fetchText(absUrl);
      const $d = cheerio.load(detailHtml);

      const h1 = $d('h1').first().text().replace(/\s+/g, ' ').trim();
      const pageTitle = $d('title').text().replace(/\s+/g, ' ').replace(/\s*-\s*PFRDA\s*$/i, '').trim();
      const headline = h1 || pageTitle || fallbackTitle;

      const bodyText = $d('.font-resized').text() || $d('body').text();
      const pubMatch = bodyText.match(/Published\s*on\s*:\s*([0-9]{1,2}[-\/][0-9]{1,2}[-\/][0-9]{2,4})/i);
      const noticeDate = pubMatch ? pubMatch[1] : '';

      const rawPdfHref =
        $d('a#dynamicFileURL').attr('href') ||
        $d('a[href*="/documents/"][href*=".pdf"]').first().attr('href') ||
        $d('a[href*=".pdf"]').first().attr('href') ||
        '';

      let pdfPath = detailFinalUrl;
      if (rawPdfHref) {
        try {
          pdfPath = new URL(rawPdfHref, detailFinalUrl).href;
        } catch {
          pdfPath = detailFinalUrl;
        }
      }

      return normalizeNotice(
        {
          category: portal.category,
          headline,
          pdfPath,
          noticeDate,
        },
        detailFinalUrl
      );
    })
  );

  return settled
    .filter((r) => r.status === 'fulfilled' && r.value)
    .map((r) => r.value);
}

export const CUSTOM_ADAPTERS = {
  mpsc: scrapeMpsc,
  bpsc: scrapeBpsc,
  ssc: scrapeSsc,
  pfrda: scrapePfrda,
};
