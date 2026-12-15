import * as cheerio from 'cheerio';
import { fetchText } from '../lib/http.js';
import { normalizeNotice, resolveUrl } from '../schema/notice.js';

const NOISE_LINK_TEXT = /^(home|about(\s+us)?|contact(\s+us)?|login|register|registration|skip to.*|menu|read more|view all|click here|download|more|here|archive|back|next|prev|sitemap|faq|help|privacy|terms|syllabus|exam\s*cities|eligibility(\s+for\s+exam)?|admit\s*card|result|results|career|careers|recruitment|circulars|notifications|notices|important\s*dates|apply\s*online|fee\s*structure|pattern|mock\s*test|previous\s*year.*|career\s*prospects)$/i;
const NOTICE_KEYWORDS = /\b(notice|notification|result|admit|hall\s*ticket|answer\s*key|schedule|date\s*sheet|timetable|exam|recruitment|vacancy|advt|advertisement|circular|merit|counselling|counseling|registration|cut\s*off|score\s*card|corrigendum|addendum|announcement|bulletin|career|latest\s*update|important\s*date|admission|syllabus)\b/i;

/**
 * Schema-aware HTML extractor.
 * Uses portal-specific selectors when configured (`portal.schema`),
 * or falls back to structured notice-link & table-row extraction.
 */
export async function scrapeHtmlPortal(portal) {
  const urls = Array.isArray(portal.noticeUrls) && portal.noticeUrls.length > 0
    ? portal.noticeUrls
    : [portal.url];

  const results = [];
  const seenUrls = new Set();

  for (const targetUrl of urls) {
    let { body, finalUrl } = await fetchText(targetUrl);
    let $ = cheerio.load(body);

    // Follow <meta http-equiv="refresh" content="0;url=..."> redirect pages (up to 2 hops)
    for (let hop = 0; hop < 2; hop++) {
      const refreshContent = $('meta[http-equiv="refresh" i]').attr('content') || '';
      const urlMatch = refreshContent.match(/url\s*=\s*['"]?([^'">\s]+)/i);
      if (!urlMatch) break;
      const nextUrl = resolveUrl(urlMatch[1], finalUrl);
      if (!nextUrl || nextUrl === finalUrl) break;
      const nextRes = await fetchText(nextUrl);
      body = nextRes.body;
      finalUrl = nextRes.finalUrl;
      $ = cheerio.load(body);
    }

    // Follow <frame src="..."> if the page is a frameset (e.g. RBSE)
    const frames = $('frame[src]')
      .map((_, el) => resolveUrl($(el).attr('src'), finalUrl))
      .get()
      .filter(Boolean);

    const pagesToParse = frames.length > 0
      ? (await Promise.allSettled(frames.slice(0, 4).map((u) => fetchText(u))))
          .filter((r) => r.status === 'fulfilled')
          .map((r) => ({ body: r.value.body, finalUrl: r.value.finalUrl }))
      : [{ body, finalUrl }];

    for (const page of pagesToParse) {
      extractFromHtml(page.body, page.finalUrl, portal, results, seenUrls);
    }
  }

  return results.slice(0, 15);
}

export function extractFromHtml(body, finalUrl, portal, results, seenUrls) {
  const $ = cheerio.load(body);
  const schema = portal.schema || {};

  const pushItem = (headline, href, noticeDate = '') => {
    const cleanTitle = String(headline || '').replace(/\s+/g, ' ').trim();
    const absUrl = resolveUrl(href, finalUrl);
    if (!cleanTitle || NOISE_LINK_TEXT.test(cleanTitle)) return;
    const isPdf = /\.pdf(\?|$)/i.test(absUrl);
    const hasYearOrNumber = /\b(202\d|\d{2}[\/\-]\d{2}|advt|no\.)\b/i.test(cleanTitle);
    // Filter out short static menu labels unless it's a descriptive PDF or dated notice
    if (cleanTitle.length < 18 && !(isPdf && cleanTitle.length >= 10 && hasYearOrNumber)) return;
    if (!absUrl || absUrl.startsWith('javascript:') || absUrl.startsWith('mailto:') || absUrl.endsWith('#')) return;
    // Reject bare homepage links, directory/hub listing pages, internal ports, and utility/login pages
    try {
      const u = new URL(absUrl);
      const pNorm = u.pathname.replace(/\/+$/, '') || '/';
      if (pNorm === '/' || /^\/(home|en|hi|index\.(html|php|aspx))$/i.test(pNorm)) return;
      if (u.port && u.port !== '80' && u.port !== '443') return;
      if (/\/(auth\/login|login|register|investor-complaint)|mynps\.nsdl\.com|mynps360direct\.nps-proteantech\.in|cra\.kfintech\.com|doListing=yes|cfainstitute\.org\/programs\/cfa-program\/career/i.test(absUrl)) return;
      // Reject generic listing/directory pages (e.g. /recruitment.html, /notices, /whats-new) unless they have a query ID or are a PDF
      const isFileOrId = /\.(pdf|ashx|docx?|xlsx?)(\?|$)/i.test(absUrl) || /[?&](id|nid|advt|notice|file|documentId)=/i.test(u.search);
      const isDirectoryHub = /\/(notices?|notifications?|circulars?|announcements?|whats[-_ ]?new|latest[-_ ]?news|recruitments?|recruitment[-_ ]?results([-_ ]?archive)?|download[-_ ]?notification|careers?|results?|admit[-_ ]?cards?|answer[-_ ]?keys?|press[-_ ]?releases?|examinations?|bulletins?|archives?)(\.(html|php|aspx))?$/i.test(pNorm);
      if (!isFileOrId && isDirectoryHub) return;
      if (/click\s*here/i.test(cleanTitle) && !isFileOrId) return;
    } catch {
      return;
    }
    if (seenUrls.has(absUrl + '|' + cleanTitle)) return;
    seenUrls.add(absUrl + '|' + cleanTitle);

    const normalized = normalizeNotice(
      {
        category: portal.category,
        headline: cleanTitle,
        pdfPath: absUrl,
        noticeDate,
      },
      finalUrl
    );
    if (normalized) results.push(normalized);
  };

  if (schema.itemSelector) {
    $(schema.itemSelector).each((_, el) => {
      const $el = $(el);
      const $link = schema.linkSelector ? $el.find(schema.linkSelector).first() : $el.is('a') ? $el : $el.find('a').first();
      const href = $link.attr('href') || '';
      const title = schema.titleSelector ? $el.find(schema.titleSelector).text() : $link.text() || $el.text();
      const dateText = schema.dateSelector ? $el.find(schema.dateSelector).text() : '';
      pushItem(title, href, dateText);
    });
    return results;
  }

  // Fallback 1: Table rows containing PDF or notice links (common in .gov.in/.nic.in)
  $('table tr').each((_, tr) => {
    const $tr = $(tr);
    const $links = $tr.find('a[href]');
    if ($links.length === 0) return;
    const $pdfLink = $links.filter((_, a) => /\.pdf(\?|$)/i.test($(a).attr('href') || '')).first();
    const $targetLink = $pdfLink.length ? $pdfLink : $links.first();
    const href = $targetLink.attr('href') || '';
    const rowText = $tr.text().replace(/\s+/g, ' ').trim();
    const linkText = $targetLink.text().replace(/\s+/g, ' ').trim();
    const title = linkText.length >= 12 && !NOISE_LINK_TEXT.test(linkText) ? linkText : rowText;
    const dateMatch = rowText.match(/\b(\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{4})\b/);
    if (/\.pdf(\?|$)/i.test(href) || NOTICE_KEYWORDS.test(title)) {
      pushItem(title, href, dateMatch ? dateMatch[1] : '');
    }
  });

  // Fallback 2: Marquee / list / card notice links
  $('a[href]').each((_, a) => {
    const $a = $(a);
    const href = $a.attr('href') || '';
    const text = $a.text().replace(/\s+/g, ' ').trim();
    const isPdfOrHandler = /\.(pdf|ashx)(\?|$)/i.test(href) || /getImageHandler/i.test(href);
    const isBareDate = /^\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{4}$/.test(text);
    if ((isPdfOrHandler && !isBareDate) || NOTICE_KEYWORDS.test(text)) {
      pushItem(text, href, '');
    }
  });
}
