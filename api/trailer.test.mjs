import { test } from 'node:test';
import assert from 'node:assert/strict';
import { onRequestGet, verifyOEmbed } from '../functions/api/trailer.js';

test('API: /api/trailer requires id or title', async () => {
  const req = new Request('https://anihubstream.com/api/trailer');
  const res = await onRequestGet({ request: req, env: {}, waitUntil: () => {} });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, false);
  assert.equal(data.youtubeId, null);
  assert.equal(data.watchUrl, null);
});

test('API: /api/trailer resolves official trailer and drops embedUrl', async () => {
  const req = new Request('https://anihubstream.com/api/trailer?title=Solo+Leveling');
  const res = await onRequestGet({ request: req, env: {}, waitUntil: () => {} });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.ok(data.youtubeId, 'Must resolve a YouTube trailer ID');
  assert.equal(typeof data.youtubeId, 'string');
  assert.equal(data.embedUrl, undefined, 'embedUrl must be dropped per Step 1 spec');
  assert.ok(data.watchUrl.startsWith('https://www.youtube.com/watch?v='));
});

test('API: oEmbed pre-flight returns true for live video and false for unplayable', async () => {
  const isEmbeddable = await verifyOEmbed('HkIKAnwLZCw');
  assert.equal(isEmbeddable, true);

  const isDead = await verifyOEmbed('XXXXXXXXXXX');
  assert.equal(isDead, false);
});
