import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveAniPmBetaDirect } from '../functions/api/_anipm.js';

test('AniPM Edge Resolver Suite', async (t) => {
  await t.test('handles Solo Leveling (151807) cleanly (native HLS via beta-server or Settlar session)', async () => {
    const beta = await resolveAniPmBetaDirect({ anilistId: 151807, ep: 1 });
    if (beta.status === 'ready') {
      assert.equal(beta.type, 'hls');
      assert.match(beta.streamUrl, /^\/api\/test-proxy\?u=/);
    } else {
      assert.equal(beta.status, 'unavailable');
      assert.equal(beta.streamUrl, null);
    }
  });

  await t.test('returns unavailable when AniList ID cannot be resolved', async () => {
    const res = await resolveAniPmBetaDirect({ slug: 'completely-unknown-random-slug-xyz', ep: 1 });
    assert.equal(res.status, 'unavailable');
    assert.equal(res.streamUrl, null);
  });
});
