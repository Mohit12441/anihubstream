import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { onRequestGet as healthGet } from '../functions/api/health.js';
import { applySecurityHeaders } from '../functions/_middleware.js';

test('health.js reports D1 and KV binding status cleanly', async () => {
  const res = await healthGet({
    request: new Request('https://anihubstream.com/api/health'),
    env: {
      ANIHUB: {
        prepare: () => ({
          first: async () => ({ ok: 1 }),
        }),
      },
      STREAM_KV: {},
    },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.bindings?.d1, 'ok');
  assert.equal(body.bindings?.kv, 'configured');
});

test('applySecurityHeaders sets nosniff, referrer-policy, and frame guard', () => {
  const headers = new Headers();
  applySecurityHeaders(headers, '/watch/test/1');
  assert.equal(headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(headers.get('Referrer-Policy'), 'strict-origin-when-cross-origin');
  assert.equal(headers.get('X-Frame-Options'), 'SAMEORIGIN');

  const embedHeaders = new Headers();
  applySecurityHeaders(embedHeaders, '/embed/test/1');
  assert.equal(embedHeaders.get('X-Frame-Options'), null);
});

test('News.tsx safely guards optional excerpt before calling toLowerCase', () => {
  const src = fs.readFileSync(path.resolve('src/pages/News.tsx'), 'utf8');
  assert.equal(src.includes('a.excerpt.toLowerCase()'), false);
});
