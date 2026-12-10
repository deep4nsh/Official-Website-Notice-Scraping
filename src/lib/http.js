import https from 'node:https';
import http from 'node:http';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const DEFAULT_TIMEOUT_MS = 15000;

const legacyHttpsAgent = new https.Agent({
  rejectUnauthorized: false,
  ciphers: 'DEFAULT@SECLEVEL=0',
  secureOptions: crypto.constants.SSL_OP_LEGACY_SERVER_CONNECT,
});

const DEFAULT_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.8,*/*;q=0.7',
  'Accept-Language': 'en-US,en;q=0.9',
};

/**
 * Resilient HTTP/HTTPS request with redirect support and legacy .gov.in TLS tolerance.
 */
export function requestRaw(targetUrl, options = {}, redirectsLeft = 5) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(targetUrl);
    } catch (err) {
      return reject(err);
    }

    const lib = parsed.protocol === 'https:' ? https : http;
    const method = options.method || 'GET';
    const headers = { ...DEFAULT_HEADERS, ...(options.headers || {}) };
    if (options.body && !headers['Content-Length']) {
      headers['Content-Length'] = Buffer.byteLength(options.body);
    }

    const req = lib.request(
      parsed,
      {
        method,
        timeout: options.timeoutMs || DEFAULT_TIMEOUT_MS,
        agent: parsed.protocol === 'https:' ? legacyHttpsAgent : undefined,
        headers,
      },
      (res) => {
        const status = res.statusCode || 0;
        const location = res.headers.location;
        if ([301, 302, 303, 307, 308].includes(status) && location && redirectsLeft > 0) {
          res.resume();
          const nextUrl = new URL(location, parsed).toString();
          const shouldSwitchToGet = [301, 302, 303].includes(status) && method !== 'GET' && method !== 'HEAD';
          const nextOptions = shouldSwitchToGet
            ? { ...options, method: 'GET', body: undefined }
            : options;
          return requestRaw(nextUrl, nextOptions, redirectsLeft - 1).then(resolve, reject);
        }

        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status,
            headers: res.headers,
            finalUrl: parsed.toString(),
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error(`Request timeout after ${options.timeoutMs || DEFAULT_TIMEOUT_MS}ms`));
    });
    req.on('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

async function fetchWithCurl(url, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const maxTimeSec = Math.max(5, Math.ceil(timeoutMs / 1000));
  const { stdout } = await execFileAsync(
    'curl',
    [
      '-skL',
      '--max-time',
      String(maxTimeSec),
      '-A',
      DEFAULT_HEADERS['User-Agent'],
      '-w',
      '\n__CURL_EFFECTIVE_URL__:%{url_effective}',
      url,
    ],
    { maxBuffer: 8 * 1024 * 1024 }
  );
  const marker = '\n__CURL_EFFECTIVE_URL__:';
  const idx = stdout.lastIndexOf(marker);
  const body = idx >= 0 ? stdout.slice(0, idx) : stdout;
  const finalUrl = idx >= 0 ? stdout.slice(idx + marker.length).trim() : url;
  if (!body || body.length < 50) {
    throw new Error(`Empty curl response for ${url}`);
  }
  return { status: 200, headers: {}, finalUrl, body };
}

export async function fetchText(url, options = {}) {
  try {
    const res = await requestRaw(url, options);
    if (res.status >= 200 && res.status < 400) {
      return res;
    }
    if (res.status === 403 && !options.method) {
      return await fetchWithCurl(url, options.timeoutMs);
    }
    throw new Error(`HTTP ${res.status} for ${url}`);
  } catch (err) {
    const msg = String(err.code || err.message || '');
    if (!options.method && /EPROTO|ECONNRESET|ERR_SSL|TLS/i.test(msg)) {
      return await fetchWithCurl(url, options.timeoutMs);
    }
    throw err;
  }
}

export async function fetchJson(url, options = {}) {
  const res = await fetchText(url, {
    ...options,
    headers: { Accept: 'application/json, text/plain, */*', ...(options.headers || {}) },
  });
  return { ...res, data: JSON.parse(res.body) };
}
