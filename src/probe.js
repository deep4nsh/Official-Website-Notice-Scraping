import fs from 'node:fs/promises';
import path from 'node:path';
import https from 'node:https';
import http from 'node:http';
import crypto from 'node:crypto';

const PORTALS_PATH = path.resolve('src/config/portals.json');
const REPORT_PATH = path.resolve('state/probe_report.json');
const CONCURRENCY = 12;
const TIMEOUT_MS = 12000;

const insecureHttpsAgent = new https.Agent({
  rejectUnauthorized: false,
  ciphers: 'DEFAULT@SECLEVEL=0',
  secureOptions: crypto.constants.SSL_OP_LEGACY_SERVER_CONNECT,
});

function fetchRaw(targetUrl, redirectsLeft = 5) {
  return new Promise((resolve) => {
    const start = Date.now();
    let parsed;
    try {
      parsed = new URL(targetUrl);
    } catch (err) {
      return resolve({ ok: false, error: `Invalid URL: ${err.message}`, ms: 0 });
    }

    const lib = parsed.protocol === 'https:' ? https : http;
    const req = lib.request(
      parsed,
      {
        method: 'GET',
        timeout: TIMEOUT_MS,
        agent: parsed.protocol === 'https:' ? insecureHttpsAgent : undefined,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.8,*/*;q=0.7',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      },
      (res) => {
        const status = res.statusCode || 0;
        const location = res.headers.location;
        if ([301, 302, 303, 307, 308].includes(status) && location && redirectsLeft > 0) {
          res.resume();
          const nextUrl = new URL(location, parsed).toString();
          return fetchRaw(nextUrl, redirectsLeft - 1).then(resolve);
        }

        const chunks = [];
        let bytes = 0;
        const MAX_BYTES = 512 * 1024;
        res.on('data', (chunk) => {
          if (bytes < MAX_BYTES) {
            chunks.push(chunk);
            bytes += chunk.length;
          }
        });
        res.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8');
          resolve({
            ok: status >= 200 && status < 400,
            status,
            finalUrl: parsed.toString(),
            contentType: String(res.headers['content-type'] || ''),
            body,
            ms: Date.now() - start,
          });
        });
      }
    );

    req.on('timeout', () => {
      req.destroy();
      resolve({ ok: false, error: 'TIMEOUT', ms: Date.now() - start });
    });
    req.on('error', (err) => {
      resolve({ ok: false, error: err.code || err.message, ms: Date.now() - start });
    });
    req.end();
  });
}

function classifyPortal(portal, res) {
  if (!res.ok) {
    return {
      tier: 'BLOCKED_OR_DOWN',
      tech: res.error || `HTTP_${res.status}`,
      pdfLinks: 0,
      noticeLinks: 0,
    };
  }

  const body = res.body || '';
  const ct = res.contentType.toLowerCase();

  if (ct.includes('application/json')) {
    return { tier: 'TIER_1_API', tech: 'JSON_API', pdfLinks: 0, noticeLinks: 0 };
  }

  const pdfMatches = body.match(/href\s*=\s*["'][^"']*\.pdf[^"']*["']/gi) || [];
  const noticeMatches =
    body.match(/<a\b[^>]*>[^<]*(?:notice|notification|result|admit|circular|recruitment|schedule|exam|answer\s*key|advt)[^<]*<\/a>/gi) ||
    [];

  const isAspNet = /__VIEWSTATE|__EVENTVALIDATION|\.aspx/i.test(body);
  const isWordPress = /wp-content|wp-json/i.test(body);
  const isWaf =
    (res.status === 403 || res.status === 429 || res.status === 503 || (pdfMatches.length === 0 && noticeMatches.length === 0)) &&
    /<title>[^<]*(just a moment|attention required|access denied|cloudflare|ddos)[^<]*<\/title>|cf-browser-verification/i.test(body);
  const isSpa =
    (/<div\s+id=["'](?:root|app)["']\s*>\s*<\/div>/i.test(body) || /ng-version|__NEXT_DATA__/i.test(body)) &&
    noticeMatches.length === 0 &&
    pdfMatches.length === 0;

  if (isWaf) {
    return { tier: 'TIER_3_BROWSER_WAF', tech: 'WAF_CHALLENGE', pdfLinks: pdfMatches.length, noticeLinks: noticeMatches.length };
  }
  if (isSpa) {
    return { tier: 'TIER_3_SPA_XHR', tech: 'JS_SPA', pdfLinks: pdfMatches.length, noticeLinks: noticeMatches.length };
  }

  const tech = isAspNet ? 'ASP.NET' : isWordPress ? 'WordPress' : 'StaticHTML';
  return {
    tier: 'TIER_2_HTML',
    tech,
    pdfLinks: pdfMatches.length,
    noticeLinks: noticeMatches.length,
  };
}

async function runPool(items, concurrency, fn) {
  const results = new Array(items.length);
  let idx = 0;
  async function worker() {
    while (idx < items.length) {
      const current = idx++;
      results[current] = await fn(items[current], current);
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  return results;
}

async function main() {
  const portals = JSON.parse(await fs.readFile(PORTALS_PATH, 'utf8'));
  console.log(`Probing ${portals.length} official portals (concurrency=${CONCURRENCY})...`);

  const results = await runPool(portals, CONCURRENCY, async (portal) => {
    const res = await fetchRaw(portal.url);
    const analysis = classifyPortal(portal, res);
    return {
      id: portal.id,
      category: portal.category,
      url: portal.url,
      finalUrl: res.finalUrl || portal.url,
      status: res.status || null,
      ms: res.ms,
      ...analysis,
    };
  });

  await fs.mkdir(path.dirname(REPORT_PATH), { recursive: true });
  await fs.writeFile(REPORT_PATH, JSON.stringify(results, null, 2));

  const counts = {};
  for (const r of results) {
    counts[r.tier] = (counts[r.tier] || 0) + 1;
  }

  console.log('\n=== PROBE SUMMARY ===');
  console.table(counts);

  const needsAttention = results.filter((r) => r.tier !== 'TIER_2_HTML' || (r.pdfLinks === 0 && r.noticeLinks === 0));
  console.log(`\nPortals needing Tier 1 API / Tier 3 Browser / custom inspection: ${needsAttention.length}/${results.length}`);
  console.log(`Full report saved to ${REPORT_PATH}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
