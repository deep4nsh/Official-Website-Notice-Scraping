import fs from 'node:fs/promises';
import path from 'node:path';
import * as cheerio from 'cheerio';
import nodemailer from 'nodemailer';
import { fetchText } from './http.js';
import { scrapeHtmlPortal } from '../adapters/generic_html.js';
import { CUSTOM_ADAPTERS } from '../adapters/custom_portals.js';
import { DEFAULT_SENDER } from './email_notify.js';

const PORTALS_PATH = path.resolve('src/config/portals.json');
const ALERT_RECIPIENT = process.env.ALERT_EMAIL_TO || DEFAULT_SENDER;
const GROUPS = ['central', 'psc_law', 'banking_prof', 'mgmt_tech', 'boards'];

const CANDIDATE_LINK_RE =
  /\b(notice|notification|circular|recruitment|career|vacancy|vacancies|announcement|whats[-_ ]?new|latest[-_ ]?news|result|admit|exam|bulletin|tender|press)\b/i;
const BAD_PAGE_RE = /\b(login|sign[-_ ]?in|register|404|not found|access denied|just a moment|cloudflare)\b/i;

function isSameDomain(urlA, urlB) {
  try {
    const a = new URL(urlA).hostname.replace(/^www\./, '').toLowerCase();
    const b = new URL(urlB).hostname.replace(/^www\./, '').toLowerCase();
    return a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);
  } catch {
    return false;
  }
}

async function discoverReplacementUrl(portal) {
  if (CUSTOM_ADAPTERS[portal.id]) return null;

  const candidates = [];
  const seen = new Set();
  const addCandidate = (u) => {
    if (!u || seen.has(u)) return;
    seen.add(u);
    candidates.push(u);
  };

  // 1. If noticeUrls failed, test portal.url and origin root first
  let originUrl = '';
  try {
    originUrl = `${new URL(portal.url).origin}/`;
  } catch {
    return null;
  }
  if (Array.isArray(portal.noticeUrls) && portal.noticeUrls.length > 0) {
    addCandidate(portal.url);
    addCandidate(originUrl);
  }

  // 2. Crawl origin/portal.url for redirect or navigation notice-board links
  for (const seed of [portal.url, originUrl]) {
    try {
      const { status, finalUrl, body } = await fetchText(seed, { timeoutMs: 12000 });
      if (status < 200 || status >= 400 || BAD_PAGE_RE.test(body.slice(0, 1500))) continue;
      if (finalUrl && finalUrl !== seed && isSameDomain(finalUrl, originUrl)) {
        addCandidate(finalUrl);
      }
      const $ = cheerio.load(body);
      $('a[href]').each((_, el) => {
        if (candidates.length >= 8) return;
        const href = $(el).attr('href') || '';
        const text = $(el).text().replace(/\s+/g, ' ').trim();
        if (!href || href.startsWith('#') || href.startsWith('javascript:')) return;
        if (!CANDIDATE_LINK_RE.test(href) && !CANDIDATE_LINK_RE.test(text)) return;
        try {
          const abs = new URL(href, finalUrl || seed).toString();
          if (isSameDomain(abs, originUrl) && !/\.pdf(\?|$)/i.test(abs)) {
            addCandidate(abs);
          }
        } catch {
          // ignore invalid href
        }
      });
    } catch {
      // seed unreachable
    }
  }

function isDirectPdfOrSpecificNotice(noticeUrl) {
  try {
    const u = new URL(noticeUrl);
    const pNorm = u.pathname.replace(/\/+$/, '') || '/';
    if (/\.(pdf|ashx|docx?|xlsx?)(\?|$)/i.test(noticeUrl)) return { ok: true, isPdf: true };
    if (/[?&](id|nid|advt|notice|file|documentId)=/i.test(u.search)) return { ok: true, isPdf: false };
    const isIndexOrHub =
      pNorm === '/' ||
      /\/(index(\.(html|php|aspx|jsp))?|home|page\/\d+|category\/[^/]+|tag\/[^/]+|archive|list|view[-_ ]?all)$/i.test(pNorm);
    if (isIndexOrHub) return { ok: false, isPdf: false };
    // Specific notice detail page must have a deep slug (>= 15 chars in last segment)
    const lastSeg = pNorm.split('/').pop() || '';
    return { ok: lastSeg.length >= 15 && /[-_]/.test(lastSeg), isPdf: false };
  } catch {
    return { ok: false, isPdf: false };
  }
}

  // 3. Validate candidates with scrapeHtmlPortal: require >= 2 direct PDFs or specific notice links
  const currentPrimary = (Array.isArray(portal.noticeUrls) && portal.noticeUrls[0]) || portal.url;
  let best = null;
  for (const candidate of candidates) {
    if (candidate === currentPrimary) continue;
    try {
      const testPortal = { ...portal, url: candidate, noticeUrls: undefined };
      const items = await scrapeHtmlPortal(testPortal);
      if (items.length < 2) continue;

      let pdfCount = 0;
      let validCount = 0;
      for (const it of items) {
        const check = isDirectPdfOrSpecificNotice(it.pdfPath || '');
        if (check.ok) validCount++;
        if (check.isPdf) pdfCount++;
      }

      if (validCount < 2 || validCount < Math.ceil(items.length * 0.5)) continue;
      const score = pdfCount * 10 + validCount;
      if (!best || score > best.score) {
        best = {
          newUrl: candidate,
          extracted: items.length,
          pdfCount,
          validCount,
          score,
          sample: items[0]?.headline || '',
        };
      }
    } catch {
      // candidate failed
    }
  }

  return best;
}

async function sendHealerEmail(subject, htmlBody, textBody) {
  const smtpUser = process.env.SMTP_USER || DEFAULT_SENDER;
  const smtpPass = (process.env.SMTP_APP_PASSWORD || '').replace(/\s+/g, '');
  if (!smtpPass) {
    console.log(`[healer] SMTP_APP_PASSWORD not set; skipping alert email: ${subject}`);
    return false;
  }

  const transporter = nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    auth: { user: smtpUser, pass: smtpPass },
  });

  await transporter.sendMail({
    from: `"Official Scraper Guard" <${smtpUser}>`,
    to: ALERT_RECIPIENT,
    subject,
    text: textBody,
    html: htmlBody,
  });
  return true;
}

/**
 * Check health_history_*.json for previously-working portals that are now broken
 * (>= 2 consecutive failures). Attempt to auto-discover a working replacement URL
 * in src/config/portals.json and email ALERT_EMAIL_TO (deepansh.gupta@pw.live).
 */
export async function healBrokenPortals(options = {}) {
  const targetIds = options.onlyIds ? new Set(options.onlyIds) : null;
  const portals = JSON.parse(await fs.readFile(PORTALS_PATH, 'utf8'));
  const portalMap = new Map(portals.map((p) => [p.id, p]));

  const updated = [];
  const stillBroken = [];
  let portalsModified = false;

  for (const g of GROUPS) {
    const histPath = path.resolve(`state/health_history_${g}.json`);
    let history;
    try {
      history = JSON.parse(await fs.readFile(histPath, 'utf8'));
    } catch {
      continue;
    }

    let histModified = false;
    for (const [id, h] of Object.entries(history)) {
      if (targetIds && !targetIds.has(id)) continue;
      if (!h.everOk || (h.consecutiveFailures || 0) < 2) continue;

      const portal = portalMap.get(id);
      if (!portal) continue;

      const oldUrl = (Array.isArray(portal.noticeUrls) && portal.noticeUrls[0]) || portal.url;
      const found = await discoverReplacementUrl(portal);

      if (found) {
        if (Array.isArray(portal.noticeUrls) && portal.noticeUrls.length > 0) {
          portal.noticeUrls = [found.newUrl];
        } else {
          portal.url = found.newUrl;
        }
        portalsModified = true;
        h.consecutiveFailures = 0;
        h.lastStatus = 'HEALED';
        h.lastHealedAt = new Date().toISOString();
        histModified = true;

        updated.push({
          id,
          category: portal.category,
          oldUrl,
          newUrl: found.newUrl,
          extracted: found.extracted,
          sample: found.sample,
        });
      } else {
        const lastAlertMs = h.lastBrokenAlertAt ? Date.parse(h.lastBrokenAlertAt) : 0;
        const hoursSinceAlert = (Date.now() - lastAlertMs) / 36e5;
        if (hoursSinceAlert >= 24) {
          h.lastBrokenAlertAt = new Date().toISOString();
          histModified = true;
          stillBroken.push({
            id,
            category: portal.category,
            url: oldUrl,
            failures: h.consecutiveFailures,
            error: h.lastError || h.lastStatus,
          });
        }
      }
    }

    if (histModified) {
      await fs.writeFile(histPath, JSON.stringify(history, null, 2));
    }
  }

  if (portalsModified) {
    await fs.writeFile(PORTALS_PATH, `${JSON.stringify(portals, null, 2)}\n`);
  }

  if (updated.length > 0) {
    const tag = new Date().toISOString().slice(0, 16).replace('T', ' ');
    const subject = `[Portal URL Auto-Updated] ${updated.length} portal(s) fixed (${tag} UTC)`;
    const text = updated
      .map((u) => `${u.id} (${u.category})\n  Old: ${u.oldUrl}\n  New: ${u.newUrl} (${u.extracted} notices)`)
      .join('\n\n');
    const rowsHtml = updated
      .map(
        (u) =>
          `<tr>
            <td style="padding:10px;border-bottom:1px solid #E2E8F0;"><strong>${u.category}</strong><br/><small>${u.id}</small></td>
            <td style="padding:10px;border-bottom:1px solid #E2E8F0;word-break:break-all;color:#B91C1C;">${u.oldUrl}</td>
            <td style="padding:10px;border-bottom:1px solid #E2E8F0;word-break:break-all;color:#15803D;"><a href="${u.newUrl}">${u.newUrl}</a><br/><small>${u.extracted} notices found</small></td>
          </tr>`
      )
      .join('');
    const html = `<div style="font-family:sans-serif;max-width:720px;margin:0 auto;padding:20px;">
      <h2 style="color:#0F172A;">Portal URL Auto-Updated in portals.json</h2>
      <p>The URL Guard detected broken/moved links on previously working portals and automatically updated them:</p>
      <table style="width:100%;border-collapse:collapse;border:1px solid #E2E8F0;font-size:13px;">
        <thead><tr style="background:#F8FAFC;text-align:left;"><th style="padding:10px;">Portal</th><th style="padding:10px;">Old URL</th><th style="padding:10px;">Updated URL</th></tr></thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </div>`;
    await sendHealerEmail(subject, html, text);
  }

  if (stillBroken.length > 0) {
    const tag = new Date().toISOString().slice(0, 16).replace('T', ' ');
    const subject = `[Portal Broken Alert] ${stillBroken.length} portal(s) failing (${tag} UTC)`;
    const text = stillBroken
      .map((b) => `${b.id} (${b.category}) — ${b.failures} failures\n  URL: ${b.url}\n  Error: ${b.error}`)
      .join('\n\n');
    const html = `<div style="font-family:sans-serif;max-width:680px;margin:0 auto;padding:20px;">
      <h2 style="color:#B91C1C;">Broken Portal Alert (Auto-Recovery Failed)</h2>
      <p>These previously working portals have failed 2+ consecutive runs and no replacement URL was found:</p>
      <ul>${stillBroken.map((b) => `<li><strong>${b.category} (${b.id})</strong>: <a href="${b.url}">${b.url}</a><br/><code>${b.error}</code></li>`).join('')}</ul>
    </div>`;
    await sendHealerEmail(subject, html, text);
  }

  console.log(`[healer] Done -> updated: ${updated.length}, brokenAlerts: ${stillBroken.length}`);
  return { updated, stillBroken };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  healBrokenPortals().catch((err) => {
    console.error('[healer] Error:', err);
    process.exit(1);
  });
}
