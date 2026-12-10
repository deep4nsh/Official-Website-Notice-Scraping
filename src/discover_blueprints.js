import fs from 'node:fs/promises';
import path from 'node:path';
import * as cheerio from 'cheerio';
import { chromium } from 'playwright';
import { fetchText } from './lib/http.js';
import { resolveUrl } from './schema/notice.js';

const PORTALS_PATH = path.resolve('src/config/portals.json');
const BLUEPRINTS_DIR = path.resolve('src/config/blueprints');

const PATH_BUCKETS = {
  notices: /\b(notice|notices|notification|notifications|circular|circulars|announcement|announcements|whats[-_ ]?new|latest[-_ ]?news|press[-_ ]?release|bulletin)\b/i,
  recruitments: /\b(recruit|recruitment|recruitments|career|careers|vacanc|vacancy|vacancies|advt|advertisement|opening|openings|jobs)\b/i,
  results: /\b(result|results|merit[-_ ]?list|score[-_ ]?card|scorecard|cut[-_ ]?off)\b/i,
  admitCards: /\b(admit[-_ ]?card|hall[-_ ]?ticket|call[-_ ]?letter|city[-_ ]?intimation)\b/i,
  answerKeys: /\b(answer[-_ ]?key|response[-_ ]?sheet|question[-_ ]?paper)\b/i,
};

function detectTech(body, portal) {
  if (portal.id === 'mpsc' || portal.id === 'bpsc') return 'CustomAPI';
  if (/ng-version|ng-app|__NEXT_DATA__|data-critters-container/i.test(body)) return 'JS_SPA';
  if (/__VIEWSTATE|__EVENTVALIDATION|\.aspx/i.test(body)) return 'ASP.NET';
  if (/wp-content|wp-json/i.test(body)) return 'WordPress';
  return 'StaticHTML';
}

function classifyLinksAndSchema(html, finalUrl) {
  const $ = cheerio.load(html);
  let baseHost = '';
  try {
    baseHost = new URL(finalUrl).hostname.replace(/^www\./, '');
  } catch {}

  const paths = {
    notices: new Set(),
    recruitments: new Set(),
    results: new Set(),
    admitCards: new Set(),
    answerKeys: new Set(),
  };

  $('a[href]').each((_, a) => {
    const href = $(a).attr('href') || '';
    const text = $(a).text().replace(/\s+/g, ' ').trim();
    if (!href || href.startsWith('javascript:') || href.startsWith('mailto:') || href.startsWith('#')) return;
    if (/\.pdf(\?|$)/i.test(href)) return; // PDFs are leaf notices, not navigation directories

    const abs = resolveUrl(href, finalUrl);
    if (!abs) return;

    let linkHost = '';
    try {
      linkHost = new URL(abs).hostname.replace(/^www\./, '');
    } catch {
      return;
    }
    if (baseHost && linkHost !== baseHost && !linkHost.endsWith('.' + baseHost)) return;

    const combined = `${text} ${abs}`;
    for (const [bucket, regex] of Object.entries(PATH_BUCKETS)) {
      if (regex.test(combined) && paths[bucket].size < 5) {
        paths[bucket].add(abs);
      }
    }
  });

  // Score candidate DOM containers
  const candidates = [
    { selector: 'table tbody tr', count: $('table tbody tr').has('a[href]').length },
    { selector: 'table tr', count: $('table tr').has('a[href]').length },
    { selector: '.views-row', count: $('.views-row').has('a[href]').length },
    { selector: 'marquee a', count: $('marquee a[href]').length },
    { selector: 'ul li', count: $('ul li').has('a[href*=".pdf"]').length },
    { selector: 'a[href*=".pdf"]', count: $('a[href*=".pdf"]').length },
  ].sort((a, b) => b.count - a.count);

  const bestContainer = candidates[0]?.count > 0 ? candidates[0].selector : 'a[href]';
  const pdfCount = $('a[href*=".pdf"]').length;
  const totalLinks = $('a[href]').length;

  return {
    paths: Object.fromEntries(Object.entries(paths).map(([k, set]) => [k, Array.from(set)])),
    schema: {
      bestContainer,
      pdfCount,
      totalLinks,
    },
  };
}

async function runPool(items, concurrency, fn) {
  const results = new Array(items.length);
  let idx = 0;
  async function worker() {
    while (idx < items.length) {
      const current = idx++;
      results[current] = await fn(items[current]);
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  return results;
}

async function main() {
  const portals = JSON.parse(await fs.readFile(PORTALS_PATH, 'utf8'));
  await fs.mkdir(BLUEPRINTS_DIR, { recursive: true });

  const httpPortals = portals.filter((p) => p.tier !== 'browser');
  const browserPortals = portals.filter((p) => p.tier === 'browser');
  const blueprints = [];

  console.log(`Discovering blueprints for ${portals.length} portals (HTTP=${httpPortals.length}, Browser=${browserPortals.length})...`);

  await runPool(httpPortals, 12, async (portal) => {
    const targetUrl = (Array.isArray(portal.noticeUrls) && portal.noticeUrls[0]) || portal.url;
    try {
      const { body, finalUrl } = await fetchText(targetUrl, { timeoutMs: 12000 });
      const { paths, schema } = classifyLinksAndSchema(body, finalUrl);
      const bp = {
        id: portal.id,
        category: portal.category,
        group: portal.group,
        baseUrl: portal.url,
        finalUrl,
        fetchTier: 'http',
        tech: detectTech(body, portal),
        paths,
        schema: {
          ...schema,
          xhrEndpoints: [],
          customSchema: portal.schema || null,
        },
        discoveredAt: new Date().toISOString(),
        status: 'OK',
      };
      await fs.writeFile(path.join(BLUEPRINTS_DIR, `${portal.id}.json`), JSON.stringify(bp, null, 2) + '\n');
      blueprints.push(bp);
    } catch (err) {
      const bp = {
        id: portal.id,
        category: portal.category,
        group: portal.group,
        baseUrl: portal.url,
        fetchTier: 'http',
        tech: 'Unknown',
        paths: { notices: [], recruitments: [], results: [], admitCards: [], answerKeys: [] },
        schema: { bestContainer: 'a[href]', pdfCount: 0, totalLinks: 0, xhrEndpoints: [] },
        discoveredAt: new Date().toISOString(),
        status: 'ERROR',
        error: err.message,
      };
      await fs.writeFile(path.join(BLUEPRINTS_DIR, `${portal.id}.json`), JSON.stringify(bp, null, 2) + '\n');
      blueprints.push(bp);
    }
  });

  if (browserPortals.length > 0) {
    const browser = await chromium.launch({ headless: true });
    try {
      await runPool(browserPortals, 4, async (portal) => {
        const context = await browser.newContext({
          ignoreHTTPSErrors: true,
          userAgent:
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        });
        const page = await context.newPage();
        const xhrEndpoints = new Set();
        page.on('response', (res) => {
          const ct = res.headers()['content-type'] || '';
          const u = res.url();
          if (ct.includes('application/json') && !u.includes('google') && xhrEndpoints.size < 10) {
            xhrEndpoints.add(u);
          }
        });
        try {
          await page.goto(portal.url, { waitUntil: 'domcontentloaded', timeout: 30000 });
          await page.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => {});
          await page.waitForTimeout(1500);
          const html = await page.content();
          const finalUrl = page.url();
          const { paths, schema } = classifyLinksAndSchema(html, finalUrl);
          const bp = {
            id: portal.id,
            category: portal.category,
            group: portal.group,
            baseUrl: portal.url,
            finalUrl,
            fetchTier: 'browser',
            tech: detectTech(html, portal),
            paths,
            schema: {
              ...schema,
              xhrEndpoints: Array.from(xhrEndpoints),
              customSchema: portal.schema || null,
            },
            discoveredAt: new Date().toISOString(),
            status: 'OK',
          };
          await fs.writeFile(path.join(BLUEPRINTS_DIR, `${portal.id}.json`), JSON.stringify(bp, null, 2) + '\n');
          blueprints.push(bp);
        } catch (err) {
          const bp = {
            id: portal.id,
            category: portal.category,
            group: portal.group,
            baseUrl: portal.url,
            fetchTier: 'browser',
            tech: 'JS_SPA',
            paths: { notices: [], recruitments: [], results: [], admitCards: [], answerKeys: [] },
            schema: { bestContainer: 'a[href]', pdfCount: 0, totalLinks: 0, xhrEndpoints: Array.from(xhrEndpoints) },
            discoveredAt: new Date().toISOString(),
            status: 'ERROR',
            error: err.message,
          };
          await fs.writeFile(path.join(BLUEPRINTS_DIR, `${portal.id}.json`), JSON.stringify(bp, null, 2) + '\n');
          blueprints.push(bp);
        } finally {
          await context.close();
        }
      });
    } finally {
      await browser.close();
    }
  }

  const indexSummary = blueprints
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((b) => ({
      id: b.id,
      category: b.category,
      group: b.group,
      fetchTier: b.fetchTier,
      tech: b.tech,
      status: b.status,
      noticesPaths: b.paths.notices.length,
      recruitmentPaths: b.paths.recruitments.length,
      resultPaths: b.paths.results.length,
      admitCardPaths: b.paths.admitCards.length,
      answerKeyPaths: b.paths.answerKeys.length,
      xhrCount: b.schema.xhrEndpoints.length,
      bestContainer: b.schema.bestContainer,
    }));

  await fs.writeFile(path.join(BLUEPRINTS_DIR, '_index.json'), JSON.stringify(indexSummary, null, 2) + '\n');
  console.log(`\nSaved ${blueprints.length} blueprints -> ${BLUEPRINTS_DIR}/`);
  console.table({
    TOTAL: blueprints.length,
    OK: blueprints.filter((b) => b.status === 'OK').length,
    WITH_NOTICES_PATH: blueprints.filter((b) => b.paths.notices.length > 0).length,
    WITH_RECRUIT_PATH: blueprints.filter((b) => b.paths.recruitments.length > 0).length,
    WITH_RESULTS_PATH: blueprints.filter((b) => b.paths.results.length > 0).length,
    WITH_XHR_ENDPOINTS: blueprints.filter((b) => b.schema.xhrEndpoints.length > 0).length,
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
