// @ts-check
/**
 * tools/indexnow.mjs
 *
 * Automated IndexNow Dispatcher:
 * - Submits URLs to Microsoft Bing, Yandex, Seznam, and partner search engines for instant indexing.
 * - Zero external dependencies (uses native fetch).
 *
 * Usage:
 *   node tools/indexnow.mjs --urls=https://anihubstream.com/anime/attack-on-titan
 *   node tools/indexnow.mjs --sitemap (Fetches URLs from sitemap and pings IndexNow with priority rotation)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const INDEXNOW_KEY = '9f8b2c4e1a7d3f5b8a0c6e4d2f1a9b7c';
export const DEFAULT_HOST = 'anihubstream.com';
export const INDEXNOW_ENDPOINT = 'https://api.indexnow.org/indexnow';

/**
 * Submits a batch of URLs to the IndexNow API
 * @param {string[]} urlList
 * @param {object} [options]
 * @param {string} [options.host]
 * @param {string} [options.key]
 * @param {string} [options.keyLocation]
 * @param {number} [options.chunkSize]
 */
export async function submitUrlsToIndexNow(urlList, options = {}) {
  const host = options.host || DEFAULT_HOST;
  const key = options.key || INDEXNOW_KEY;
  const keyLocation = options.keyLocation || `https://${host}/${key}.txt`;
  const chunkSize = options.chunkSize || 250;

  if (!urlList || !urlList.length) {
    throw new Error('No URLs provided for IndexNow submission.');
  }

  // Deduplicate and cap to 10,000 URLs per IndexNow specification
  const uniqueUrls = Array.from(new Set(urlList)).slice(0, 10000);
  let totalSubmitted = 0;
  let lastStatus = 200;

  for (let i = 0; i < uniqueUrls.length; i += chunkSize) {
    const chunk = uniqueUrls.slice(i, i + chunkSize);
    const payload = {
      host,
      key,
      keyLocation,
      urlList: chunk,
    };

    const res = await fetch(INDEXNOW_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000),
    });

    const responseText = await res.text().catch(() => '');

    // IndexNow returns 200 OK or 202 Accepted on success
    if (res.status !== 200 && res.status !== 202) {
      throw new Error(`IndexNow API error HTTP ${res.status}: ${responseText || res.statusText}`);
    }

    totalSubmitted += chunk.length;
    lastStatus = res.status;
  }

  return {
    ok: true,
    status: lastStatus,
    count: totalSubmitted,
    message: lastStatus === 200 ? 'OK' : 'Accepted',
  };
}

/**
 * Extracts and prioritizes URLs for IndexNow submission from sitemap XML content
 * @param {string} xmlContent
 * @param {object} [options]
 * @param {number} [options.limit=100]
 * @param {number} [options.offsetSeed]
 * @returns {string[]}
 */
export function extractPriorityUrlsFromSitemap(xmlContent, options = {}) {
  const limit = options.limit || 500;
  const matches = [...xmlContent.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].trim());
  if (!matches.length) return [];

  const HUB_PAGES = new Set([
    'https://anihubstream.com/',
    'https://anihubstream.com/anime',
    'https://anihubstream.com/genres',
    'https://anihubstream.com/schedule',
    'https://anihubstream.com/news',
    'https://anihubstream.com/discover',
  ]);

  const hubUrls = [];
  const newsUrls = [];
  const animeUrls = [];
  const otherUrls = [];

  for (const url of matches) {
    if (HUB_PAGES.has(url) || url.replace(/\/$/, '') === 'https://anihubstream.com') {
      hubUrls.push(url);
    } else if (url.includes('/news/')) {
      newsUrls.push(url);
    } else if (url.includes('/anime/')) {
      animeUrls.push(url);
    } else {
      otherUrls.push(url);
    }
  }

  const result = [];
  // 1. Hub pages first
  for (const u of hubUrls) {
    if (!result.includes(u)) result.push(u);
  }

  // 2. High priority news articles (up to 30)
  for (const u of newsUrls.slice(0, 30)) {
    if (!result.includes(u)) result.push(u);
  }

  // 3. Rotating anime selection across the full catalog
  const remaining = Math.max(0, limit - result.length);
  if (remaining > 0 && animeUrls.length > 0) {
    const seed = options.offsetSeed !== undefined 
      ? options.offsetSeed 
      : Math.floor(Date.now() / (1000 * 60 * 60)); // Changes every hour
    const offset = (seed * remaining) % animeUrls.length;
    const sliceA = animeUrls.slice(offset, offset + remaining);
    const needed = remaining - sliceA.length;
    const sliceB = needed > 0 ? animeUrls.slice(0, needed) : [];
    for (const u of [...sliceA, ...sliceB]) {
      if (!result.includes(u)) result.push(u);
    }
  }

  // 4. Fill remaining with any other discovered URLs
  for (const u of otherUrls) {
    if (result.length >= limit) break;
    if (!result.includes(u)) result.push(u);
  }

  return result.slice(0, limit);
}

async function main() {
  const args = process.argv.slice(2);
  const isSitemap = args.includes('--sitemap');
  const urlArg = args.find((a) => a.startsWith('--urls='));
  const limitArg = args.find((a) => a.startsWith('--limit='));
  const limit = limitArg ? parseInt(limitArg.split('=')[1], 10) : 100;

  console.log('🚀 IndexNow Autonomous Dispatcher');
  console.log(`Host: ${DEFAULT_HOST}`);
  console.log(`Key:  ${INDEXNOW_KEY}\n`);

  let targetUrls = [];

  if (urlArg) {
    targetUrls = urlArg.split('=')[1].split(',').map((u) => u.trim()).filter(Boolean);
  } else if (isSitemap) {
    console.log('📥 Fetching live sitemap from https://anihubstream.com/sitemap.xml...');
    let xml = '';
    try {
      const res = await fetch('https://anihubstream.com/sitemap.xml', { signal: AbortSignal.timeout(10000) });
      if (res.ok) {
        xml = await res.text();
      }
    } catch (err) {
      console.warn(`[IndexNow] Live sitemap fetch notice: ${err.message}. Falling back to local public/sitemap.xml`);
    }

    if (!xml) {
      const localSitemapPath = path.resolve(__dirname, '../public/sitemap.xml');
      if (fs.existsSync(localSitemapPath)) {
        xml = fs.readFileSync(localSitemapPath, 'utf8');
      } else {
        throw new Error('Sitemap could not be retrieved from remote or local public/sitemap.xml');
      }
    }

    // Check if sitemap-news.xml is also available to merge
    const localNewsPath = path.resolve(__dirname, '../public/sitemap-news.xml');
    if (fs.existsSync(localNewsPath)) {
      try {
        const newsXml = fs.readFileSync(localNewsPath, 'utf8');
        xml += '\n' + newsXml;
      } catch {}
    }

    targetUrls = extractPriorityUrlsFromSitemap(xml, { limit });
    console.log(`Discovered & prioritized ${targetUrls.length} URLs for IndexNow dispatch.`);
  } else {
    // Default check: Submit primary hub pages
    targetUrls = [
      'https://anihubstream.com/',
      'https://anihubstream.com/anime',
      'https://anihubstream.com/genres',
      'https://anihubstream.com/schedule',
      'https://anihubstream.com/discover',
      'https://anihubstream.com/news',
      'https://anihubstream.com/anime/attack-on-titan',
      'https://anihubstream.com/watch/attack-on-titan/1',
      'https://anihubstream.com/anime/one-piece',
      'https://anihubstream.com/watch/one-piece/1',
      'https://anihubstream.com/anime/demon-slayer',
      'https://anihubstream.com/watch/demon-slayer/1',
    ];
  }

  console.log(`📡 Pinging IndexNow with ${targetUrls.length} priority URLs...`);
  const result = await submitUrlsToIndexNow(targetUrls);
  console.log(`✅ Success! Search engines notified (${result.count} URLs submitted with HTTP ${result.status} ${result.message}).`);
}

if (process.argv[1] && process.argv[1].endsWith('indexnow.mjs')) {
  main().catch((err) => {
    console.error('❌ Error executing IndexNow dispatch:', err.message);
    process.exit(1);
  });
}
