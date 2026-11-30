import { test } from 'node:test';
import assert from 'node:assert/strict';
import { onRequestGet } from '../functions/api/trailer.js';

test('API: /api/trailer requires id or title', async () => {
  const req = new Request('https://anihubstream.com/api/trailer');
  const res = await onRequestGet({ request: req, env: {}, waitUntil: () => {} });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, false);
  assert.equal(data.youtubeId, null);
});

test('API: /api/trailer resolves official trailer for anime', async () => {
  const req = new Request('https://anihubstream.com/api/trailer?title=Solo+Leveling');
  const res = await onRequestGet({ request: req, env: {}, waitUntil: () => {} });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.ok(data.youtubeId, 'Must resolve a YouTube trailer ID');
  assert.equal(typeof data.youtubeId, 'string');
  assert.ok(data.embedUrl.includes(data.youtubeId));
});
