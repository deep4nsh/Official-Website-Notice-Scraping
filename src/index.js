import fs from 'node:fs/promises';
import path from 'node:path';
import { CUSTOM_ADAPTERS } from './adapters/custom_portals.js';
import { scrapeHtmlPortal } from './adapters/generic_html.js';
import { scrapeWithPlaywright, closeBrowser } from './adapters/playwright_scraper.js';
import { hashNotice, loadSeenSet, saveSeenSet } from './lib/state.js';
import { evaluateHealthAndAlert } from './lib/alerts.js';
import { syncNoticesToSheet } from './lib/sheets_sync.js';
import { sendNoticeEmails } from './lib/email_notify.js';

const PORTALS_PATH = path.resolve('src/config/portals.json');
const BLUEPRINTS_DIR = path.resolve('src/config/blueprints');
const HTTP_CONCURRENCY = 15;
const BROWSER_CONCURRENCY = 6;

async function loadBlueprint(id) {
  try {
    return JSON.parse(await fs.readFile(path.join(BLUEPRINTS_DIR, `${id}.json`), 'utf8'));
  } catch {
    return null;
  }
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

async function runGroup(groupName, portals, options) {
  const { dryRun, skipBrowser, useCli } = options;
  const seenPath = path.resolve(`state/seen_${groupName}.json`);
  const latestPath = path.resolve(`state/latest_${groupName}.json`);
  const healthPath = path.resolve(`state/health_${groupName}.json`);

  const seenSet = await loadSeenSet(seenPath);
  const newNotices = [];
  const healthMap = new Map();
  const browserQueue = [];

  const recordItems = (portal, items, method, ms, error = null) => {
    let added = 0;
    for (const item of items) {
      const hash = hashNotice(item);
      if (!seenSet.has(hash)) {
        if (!dryRun) seenSet.add(hash);
        newNotices.push(item);
        added++;
      }
    }
    healthMap.set(portal.id, {
      id: portal.id,
      group: groupName,
      category: portal.category,
      method,
      status: error ? 'ERROR' : items.length > 0 ? 'OK' : 'EMPTY',
      extracted: items.length,
      newCount: added,
      ...(error ? { error } : {}),
      ms,
    });
  };

  console.log(`[${groupName}] Scraping ${portals.length} portals (dryRun=${dryRun})...`);

  await runPool(portals, HTTP_CONCURRENCY, async (portal) => {
    const start = Date.now();
    if (portal.tier === 'browser' && !skipBrowser) {
      browserQueue.push(portal);
      return;
    }
    try {
      const bp = await loadBlueprint(portal.id);
      if (bp?.schema?.customSchema && !portal.schema) {
        portal.schema = bp.schema.customSchema;
      }
      const adapter = CUSTOM_ADAPTERS[portal.id] || scrapeHtmlPortal;
      let items = await adapter(portal);
      if (items.length < 3 && bp && !CUSTOM_ADAPTERS[portal.id]) {
        const extraUrls = [...(bp.paths?.notices || []).slice(0, 1), ...(bp.paths?.recruitments || []).slice(0, 1)].filter(
          (u) => u && u !== portal.url
        );
        if (extraUrls.length > 0) {
          const extraItems = await scrapeHtmlPortal({ ...portal, noticeUrls: extraUrls });
          items = [...items, ...extraItems];
        }
      }
      const ms = Date.now() - start;
      if (items.length === 0 && !skipBrowser) {
        browserQueue.push(portal);
      } else {
        recordItems(portal, items, CUSTOM_ADAPTERS[portal.id] ? 'TIER_1_CUSTOM' : 'TIER_2_HTML', ms);
      }
    } catch (err) {
      const ms = Date.now() - start;
      const isDnsMissing = /ENOTFOUND/i.test(err.message);
      if (!skipBrowser && !isDnsMissing) {
        browserQueue.push(portal);
      } else {
        recordItems(portal, [], 'TIER_2_HTML', ms, err.message);
      }
    }
  });

  if (!skipBrowser && browserQueue.length > 0) {
    console.log(`[${groupName}] Tier 3 Playwright for ${browserQueue.length} portals...`);
    await runPool(browserQueue, BROWSER_CONCURRENCY, async (portal) => {
      const start = Date.now();
      try {
        const items = await scrapeWithPlaywright(portal);
        recordItems(portal, items, 'TIER_3_PLAYWRIGHT', Date.now() - start);
      } catch (err) {
        recordItems(portal, [], 'TIER_3_PLAYWRIGHT', Date.now() - start, err.message);
      }
    });
  }

  const health = Array.from(healthMap.values());
  await fs.mkdir(path.dirname(latestPath), { recursive: true });
  await fs.writeFile(latestPath, JSON.stringify(newNotices, null, 2));
  await fs.writeFile(healthPath, JSON.stringify(health, null, 2));

  let syncResult = { synced: 0, mode: 'DRY_RUN' };
  if (!dryRun) {
    syncResult = await syncNoticesToSheet(newNotices, { useCli });
    await saveSeenSet(seenSet, seenPath);
    if (newNotices.length > 0) {
      const emailResult = await sendNoticeEmails(newNotices);
      if (!emailResult.skipped) {
        console.log(`[${groupName}] Emails sent: ${emailResult.sent}/${emailResult.total}`);
      }
    }
  }
  await evaluateHealthAndAlert(health, groupName);

  const ok = health.filter((h) => h.status === 'OK').length;
  const empty = health.filter((h) => h.status === 'EMPTY').length;
  const error = health.filter((h) => h.status === 'ERROR').length;
  console.log(
    `[${groupName}] Done -> OK:${ok} EMPTY:${empty} ERR:${error} | New:${newNotices.length} | Synced:${syncResult.synced} (${syncResult.mode})`
  );
  return { group: groupName, ok, empty, error, newNotices: newNotices.length, synced: syncResult.synced };
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const dryRun = args.has('--dry-run');
  const skipBrowser = args.has('--no-browser');
  const useCli = args.has('--sync-cli');
  const groupArg = process.argv.find((a) => a.startsWith('--group='));
  const targetGroup = groupArg ? groupArg.split('=')[1] : null;
  const limitArg = process.argv.find((a) => a.startsWith('--limit='));
  const limit = limitArg ? Number(limitArg.split('=')[1]) : null;

  let portals = JSON.parse(await fs.readFile(PORTALS_PATH, 'utf8'));
  if (targetGroup) portals = portals.filter((p) => p.group === targetGroup);
  if (limit && limit > 0) portals = portals.slice(0, limit);

  const grouped = new Map();
  for (const p of portals) {
    const g = p.group || 'default';
    if (!grouped.has(g)) grouped.set(g, []);
    grouped.get(g).push(p);
  }

  try {
    const summaries = await Promise.all(
      Array.from(grouped.entries()).map(([g, list]) =>
        runGroup(g, list, { dryRun, skipBrowser, useCli })
      )
    );
    console.log('\n=== PARALLEL SCRAPE SUMMARY ===');
    console.table(summaries);
  } finally {
    await closeBrowser();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
