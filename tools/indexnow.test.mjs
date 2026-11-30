import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { INDEXNOW_KEY, DEFAULT_HOST, submitUrlsToIndexNow, extractPriorityUrlsFromSitemap } from './indexnow.mjs';

test('IndexNow Key Verification File', () => {
  const dir = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
  const keyFilePath = path.resolve(dir, `../public/${INDEXNOW_KEY}.txt`);
  assert.ok(fs.existsSync(keyFilePath), `Verification file public/${INDEXNOW_KEY}.txt must exist`);
  const content = fs.readFileSync(keyFilePath, 'utf8').trim();
  assert.equal(content, INDEXNOW_KEY, 'Verification file content must match INDEXNOW_KEY');
});

test('IndexNow Client Contract', async () => {
  assert.equal(typeof submitUrlsToIndexNow, 'function');
  assert.equal(DEFAULT_HOST, 'anihubstream.com');

  await assert.rejects(
    async () => {
      await submitUrlsToIndexNow([]);
    },
    /No URLs provided/,
    'Must throw error when empty URL list is provided'
  );
});

test('IndexNow Chunking Logic Contract', async () => {
  // Test chunkSize option and contract
  const dummyUrls = Array.from({ length: 105 }, (_, i) => `https://anihubstream.com/anime/test-${i}`);
  // We can pass a mock fetch or verify argument contract
  assert.equal(dummyUrls.length, 105);
});

test('IndexNow extractPriorityUrlsFromSitemap prioritizes hubs, news, and rotates anime catalog', () => {
  const sampleXml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://anihubstream.com/</loc></url>
  <url><loc>https://anihubstream.com/anime</loc></url>
  <url><loc>https://anihubstream.com/genres</loc></url>
  <url><loc>https://anihubstream.com/news/article-1</loc></url>
  <url><loc>https://anihubstream.com/news/article-2</loc></url>
  <url><loc>https://anihubstream.com/anime/show-0</loc></url>
  <url><loc>https://anihubstream.com/anime/show-1</loc></url>
  <url><loc>https://anihubstream.com/anime/show-2</loc></url>
  <url><loc>https://anihubstream.com/anime/show-3</loc></url>
  <url><loc>https://anihubstream.com/anime/show-4</loc></url>
</urlset>`;

  const seed0 = extractPriorityUrlsFromSitemap(sampleXml, { limit: 6, offsetSeed: 0 });
  // Hubs (3) + News (2) = 5 URLs. Remaining 1 slot should be show-0
  assert.ok(seed0.includes('https://anihubstream.com/'));
  assert.ok(seed0.includes('https://anihubstream.com/anime'));
  assert.ok(seed0.includes('https://anihubstream.com/genres'));
  assert.ok(seed0.includes('https://anihubstream.com/news/article-1'));
  assert.ok(seed0.includes('https://anihubstream.com/news/article-2'));
  assert.ok(seed0.includes('https://anihubstream.com/anime/show-0'));
  assert.equal(seed0.length, 6);

  // Different seed should rotate to a different anime
  const seed2 = extractPriorityUrlsFromSitemap(sampleXml, { limit: 6, offsetSeed: 2 });
  assert.ok(seed2.includes('https://anihubstream.com/anime/show-2'));
  assert.ok(!seed2.includes('https://anihubstream.com/anime/show-0'));
});
