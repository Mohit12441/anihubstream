import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveAniPmBetaDirect, resolveAniPmEmbedFallback } from '../functions/api/_anipm.js';

test('AniPM Edge Resolver Suite', async (t) => {
  await t.test('resolves Solo Leveling (151807) via Beta or Embed fallback cleanly', async () => {
    const beta = await resolveAniPmBetaDirect({ anilistId: 151807, ep: 2 });
    if (beta.status === 'ready') {
      assert.match(beta.masterUrl, /https:\/\/beta\.cno\.to\/hls\/151807-solo-leveling\/E0002\/master\.m3u8/);
    } else {
      assert.equal(beta.status, 'unavailable');
      const embed = await resolveAniPmEmbedFallback({ anilistId: 151807, ep: 2, audio: 'sub' });
      assert.equal(embed.status, 'ready');
      assert.equal(embed.kind, 'embed');
      assert.match(embed.url, /^https:\/\/anipm\.pk\/embed\/ani\/151807\/2\/sub/);
    }
  });

  await t.test('resolves Jujutsu Kaisen embed fallback by slug cleanly', async () => {
    const embed = await resolveAniPmEmbedFallback({ slug: 'jujutsu-kaisen', ep: 1, audio: 'sub' });
    assert.equal(embed.status, 'ready');
    assert.equal(embed.kind, 'embed');
    assert.match(embed.url, /^https:\/\/anipm\.pk\/embed\/ani\/113415\/1\/sub/);
  });

  await t.test('returns unavailable when AniList ID cannot be resolved', async () => {
    const res = await resolveAniPmBetaDirect({ slug: 'completely-unknown-random-slug-xyz', ep: 1 });
    assert.equal(res.status, 'unavailable');
    assert.equal(res.streamUrl, null);
  });
});
