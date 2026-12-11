import fs from 'node:fs/promises';
import path from 'node:path';
import * as cheerio from 'cheerio';
import { fetchText } from './lib/http.js';
import { resolveUrl } from './schema/notice.js';

const PORTALS_PATH = path.resolve('src/config/portals.json');
const BLUEPRINTS_DIR = path.resolve('src/config/blueprints');
const AUDIT_REPORT_PATH = path.resolve('state/portal_audit.json');

function countPdfsAndNotices(html, finalUrl) {
  const $ = cheerio.load(html);
  const pdfs = new Set();
  const datedNotices = new Set();
  $('a[href]').each((_, a) => {
    const href = $(a).attr('href') || '';
    const text = $(a).text().replace(/\s+/g, ' ').trim();
    const abs = resolveUrl(href, finalUrl);
    if (!abs) return;
    if (/\.pdf(\?|$)/i.test(abs)) pdfs.add(abs);
    if (text.length >= 20 && /\b(202\d|notice|result|admit|notification|circular|advt|recruitment)\b/i.test(text)) {
      datedNotices.add(abs);
    }
  });
  return { pdfCount: pdfs.size, noticeCount: datedNotices.size };
}

async function auditPortal(portal) {
  if (portal.tier === 'browser' || ['ssc', 'mpsc', 'bpsc'].includes(portal.id)) {
    return { id: portal.id, skipped: true, reason: portal.tier === 'browser' ? 'browser' : 'custom_api' };
  }

  let bp = null;
  try {
    bp = JSON.parse(await fs.readFile(path.join(BLUEPRINTS_DIR, `${portal.id}.json`), 'utf8'));
  } catch {}

  const currentUrl = (Array.isArray(portal.noticeUrls) && portal.noticeUrls[0]) || portal.url;
  let currentStats = { pdfCount: 0, noticeCount: 0 };
  try {
    const { body, finalUrl } = await fetchText(currentUrl, { timeoutMs: 10000 });
    currentStats = countPdfsAndNotices(body, finalUrl);
  } catch (err) {
    return { id: portal.id, currentUrl, error: err.message };
  }

  // If current URL already has >= 5 PDFs, it's already rich; still check if blueprint has even richer notices/results pages
  const candidateUrls = Array.from(
    new Set([
      ...(bp?.paths?.notices || []).slice(0, 2),
      ...(bp?.paths?.recruitments || []).slice(0, 2),
      ...(bp?.paths?.results || []).slice(0, 2),
      ...(bp?.paths?.admitCards || []).slice(0, 1),
    ])
  ).filter((u) => u && u !== currentUrl && !/\/(login|register|auth|faq|contact|about)/i.test(u));

  const betterSubpages = [];
  for (const subUrl of candidateUrls.slice(0, 5)) {
    try {
      const { body, finalUrl } = await fetchText(subUrl, { timeoutMs: 9000 });
      const stats = countPdfsAndNotices(body, finalUrl);
      if (stats.pdfCount >= 3 || stats.pdfCount > currentStats.pdfCount) {
        betterSubpages.push({ url: finalUrl, ...stats });
      }
    } catch {
      // ignore unreachable subpages
    }
  }

  betterSubpages.sort((a, b) => b.pdfCount - a.pdfCount || b.noticeCount - a.noticeCount);

  return {
    id: portal.id,
    category: portal.category,
    currentUrl,
    currentPdfCount: currentStats.pdfCount,
    currentNoticeCount: currentStats.noticeCount,
    recommendedNoticeUrls: betterSubpages.slice(0, 2).map((s) => s.url),
    bestSubpageStats: betterSubpages[0] || null,
  };
}

async function main() {
  const portals = JSON.parse(await fs.readFile(PORTALS_PATH, 'utf8'));
  const results = [];
  for (let i = 0; i < portals.length; i++) {
    const p = portals[i];
    const r = await auditPortal(p);
    results.push(r);
    if (!r.skipped) {
      const rec = r.recommendedNoticeUrls?.length ? ` -> BETTER: ${r.recommendedNoticeUrls[0]} (pdfs=${r.bestSubpageStats?.pdfCount})` : '';
      console.log(`[${i + 1}/${portals.length}] ${p.id.padEnd(18)} | curPdfs=${r.currentPdfCount ?? 'ERR'}${rec}`);
    }
  }

  await fs.mkdir(path.dirname(AUDIT_REPORT_PATH), { recursive: true });
  await fs.writeFile(AUDIT_REPORT_PATH, JSON.stringify(results, null, 2));

  const upgrades = results.filter((r) => r.recommendedNoticeUrls && r.recommendedNoticeUrls.length > 0);
  console.log(`\nAudit complete. Portals with richer PDF/notice subpages found: ${upgrades.length}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
