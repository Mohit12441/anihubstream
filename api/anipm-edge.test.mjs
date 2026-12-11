import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveAniPmBetaDirect } from '../functions/api/_anipm.js';

test('AniPM Edge Resolver Suite', async (t) => {
  await t.test('handles Solo Leveling (151807) cleanly (native HLS when online, ani.pm embed when beta-server is off)', async () => {
    const beta = await resolveAniPmBetaDirect({ anilistId: 151807, ep: 2 });
    assert.equal(beta.status, 'ready');
    if (beta.type === 'hls') {
      assert.match(beta.masterUrl, /https:\/\/beta\.cno\.to\/hls\/151807-solo-leveling\/E0002\/master\.m3u8/);
    } else {
      assert.equal(beta.type, 'embed');
      assert.match(beta.streamUrl, /^https:\/\/ani\.pm\/embed\/ani\/151807\/2\/sub/);
    }
  });

  await t.test('returns unavailable when AniList ID cannot be resolved', async () => {
    const res = await resolveAniPmBetaDirect({ slug: 'completely-unknown-random-slug-xyz', ep: 1 });
    assert.equal(res.status, 'unavailable');
    assert.equal(res.streamUrl, null);
  });
});
