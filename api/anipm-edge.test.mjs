import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveAniPmBetaDirect } from '../functions/api/_anipm.js';

test('AniPM Edge Resolver Suite', async (t) => {
  await t.test('handles Solo Leveling (151807) cleanly (native HLS or ani.pm embed fallback)', async () => {
    const beta = await resolveAniPmBetaDirect({ anilistId: 151807, ep: 1 });
    assert.equal(beta.status, 'ready');
    if (beta.type === 'hls') {
      assert.match(beta.streamUrl, /^\/api\/test-proxy\?u=/);
    } else {
      assert.equal(beta.type, 'embed');
      assert.match(beta.streamUrl, /^https:\/\/ani\.pm\/embed\/ani\/151807\/1\/sub/);
    }
  });

  await t.test('returns unavailable when AniList ID cannot be resolved', async () => {
    const res = await resolveAniPmBetaDirect({ slug: 'completely-unknown-random-slug-xyz', ep: 1 });
    assert.equal(res.status, 'unavailable');
    assert.equal(res.streamUrl, null);
  });
});
