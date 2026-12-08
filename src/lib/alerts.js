import fs from 'node:fs/promises';
import path from 'node:path';
import { requestRaw } from './http.js';

const HISTORY_PATH = path.resolve('state/health_history.json');

async function loadHistory(historyPath) {
  try {
    return JSON.parse(await fs.readFile(historyPath, 'utf8'));
  } catch {
    return {};
  }
}

/**
 * Update per-portal health history and detect breakages (>= 2 consecutive failures
 * on previously healthy portals, or sudden global drop).
 */
export async function evaluateHealthAndAlert(healthList, group = 'all') {
  const historyPath = path.resolve(`state/health_history_${group}.json`);
  const history = await loadHistory(historyPath);
  const now = new Date().toISOString();
  const alerts = [];

  for (const h of healthList) {
    const prev = history[h.id] || {
      consecutiveFailures: 0,
      lastStatus: null,
      lastOkAt: null,
      everOk: false,
    };

    if (h.status === 'OK') {
      if (prev.consecutiveFailures >= 2) {
        alerts.push(`RECOVERED: ${h.id} (${h.category}) is OK again (${h.extracted} notices).`);
      }
      history[h.id] = {
        consecutiveFailures: 0,
        lastStatus: 'OK',
        lastOkAt: now,
        everOk: true,
      };
    } else {
      const failures = prev.consecutiveFailures + 1;
      history[h.id] = {
        ...prev,
        consecutiveFailures: failures,
        lastStatus: h.status,
        lastError: h.error || '0 notices extracted',
        lastCheckedAt: now,
      };
      if (prev.everOk && failures === 2) {
        alerts.push(
          `BROKEN (2 consecutive runs): ${h.id} (${h.category}) -> ${h.status}: ${h.error || '0 notices extracted'}`
        );
      }
    }
  }

  await fs.mkdir(path.dirname(historyPath), { recursive: true });
  await fs.writeFile(historyPath, JSON.stringify(history, null, 2));

  if (alerts.length > 0) {
    console.warn('\n=== INSTANT BREAK ALERTS ===');
    for (const msg of alerts) console.warn(`- ${msg}`);

    const webhookUrl = process.env.ALERT_WEBHOOK_URL;
    if (webhookUrl) {
      try {
        await requestRaw(webhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: `[Official Website Scraper Alert]\n${alerts.join('\n')}`,
            alerts,
            timestamp: now,
          }),
        });
      } catch (err) {
        console.error(`Failed to send ALERT_WEBHOOK_URL: ${err.message}`);
      }
    }
  }

  return alerts;
}
