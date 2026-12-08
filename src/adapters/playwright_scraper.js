import { chromium } from 'playwright';
import { extractFromHtml } from './generic_html.js';

let browserPromise = null;

async function getBrowser() {
  if (!browserPromise) {
    browserPromise = chromium.launch({ headless: true });
  }
  return browserPromise;
}

export async function closeBrowser() {
  if (browserPromise) {
    const b = await browserPromise;
    await b.close();
    browserPromise = null;
  }
}

/**
 * Tier 3 Playwright scraper for JS-rendered SPAs, WAF-protected sites,
 * and portals where static HTTP/curl fails or returns empty.
 */
export async function scrapeWithPlaywright(portal) {
  const browser = await getBrowser();
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  });
  const page = await context.newPage();

  try {
    const targetUrl = (Array.isArray(portal.noticeUrls) && portal.noticeUrls[0]) || portal.url;
    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 35000 });
    await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(2500);

    const html = await page.content();
    const finalUrl = page.url();
    const results = [];
    const seenUrls = new Set();

    extractFromHtml(html, finalUrl, portal, results, seenUrls);

    // Also inspect any iframes if main frame yielded nothing
    if (results.length === 0) {
      for (const frame of page.frames()) {
        if (frame === page.mainFrame()) continue;
        try {
          const frameHtml = await frame.content();
          extractFromHtml(frameHtml, frame.url() || finalUrl, portal, results, seenUrls);
        } catch {
          // ignore cross-origin or detached frames
        }
      }
    }

    return results.slice(0, 40);
  } finally {
    await context.close();
  }
}
