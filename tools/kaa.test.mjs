// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeKaaUrl,
  decodeHtmlEntities,
  parseAstroProps,
  scoreKaaMatch,
  resolveKaaEpisode,
} from '../functions/api/_kaa.js';
import { isHostAllowed } from '../functions/api/proxy.js';

test('normalizeKaaUrl fixes protocol-relative and triple-slash URLs', () => {
  assert.equal(
    normalizeKaaUrl('//bl.krussdomi.com/playlist/abc/master.m3u8'),
    'https://bl.krussdomi.com/playlist/abc/master.m3u8',
  );
  assert.equal(
    normalizeKaaUrl('https:///subbl.krussdomi.com/abc/en.srt'),
    'https://subbl.krussdomi.com/abc/en.srt',
  );
  assert.equal(
    normalizeKaaUrl('https:////bl.krussdomi.com/mpd/abc/master.mpd'),
    'https://bl.krussdomi.com/mpd/abc/master.mpd',
  );
  assert.equal(
    normalizeKaaUrl('/api/show/test'),
    'https://www.kaa.lt/api/show/test',
  );
});

test('parseAstroProps decodes HTML entities and unwraps Astro tuple encoding', () => {
  const propsObj = {
    manifest: [0, '//bl.krussdomi.com/playlist/xyz/master.m3u8'],
    subtitles: [
      1,
      [
        [
          0,
          {
            src: [0, 'https:///subbl.krussdomi.com/xyz/en.srt'],
            language: [0, 'en'],
            name: [0, 'English'],
          },
        ],
      ],
    ],
    thumbnails: [0, 'https:///subbl.krussdomi.com/xyz/preview.vtt'],
  };
  const encoded = JSON.stringify(propsObj)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;');
  const html = `<html><body><astro-island uid="1" props="${encoded}"></astro-island></body></html>`;

  const parsed = parseAstroProps(html);
  assert.ok(parsed);
  assert.equal(parsed.manifest, '//bl.krussdomi.com/playlist/xyz/master.m3u8');
  assert.equal(parsed.subtitles.length, 1);
  assert.equal(parsed.subtitles[0].src, 'https:///subbl.krussdomi.com/xyz/en.srt');
  assert.equal(parsed.thumbnails, 'https:///subbl.krussdomi.com/xyz/preview.vtt');
  assert.equal(decodeHtmlEntities('&quot;hi&amp;bye&quot;'), '"hi&bye"');
});

test('scoreKaaMatch prioritizes exact title + year + type and penalizes mismatches', () => {
  const exact = scoreKaaMatch(
    { title: 'Solo Leveling', title_en: 'Solo Leveling', year: 2024, type: 'tv' },
    { title: 'Solo Leveling', year: 2024, type: 'tv' },
  );
  const wrongTypeYear = scoreKaaMatch(
    { title: 'Solo Leveling', title_en: 'Solo Leveling: ReAwakening', year: 2024, type: 'movie' },
    { title: 'Solo Leveling', year: 2024, type: 'tv' },
  );
  const unrelated = scoreKaaMatch(
    { title: 'One Piece', year: 1999, type: 'tv' },
    { title: 'Solo Leveling', year: 2024, type: 'tv' },
  );

  assert.ok(exact >= 115, `expected exact >= 115, got ${exact}`);
  assert.ok(exact > wrongTypeYear, 'TV match should beat movie match');
  assert.ok(unrelated < 30, `expected unrelated < 30, got ${unrelated}`);
});

test('proxy isHostAllowed permits krussdomi & kaa domains and trusted referer assets', () => {
  assert.equal(isHostAllowed('hls.krussdomi.com', 'https://hls.krussdomi.com/manifest/1/master.m3u8'), true);
  assert.equal(isHostAllowed('subbl.krussdomi.com', 'https://subbl.krussdomi.com/1/en.srt'), true);
  assert.equal(isHostAllowed('www.kaa.lt', 'https://www.kaa.lt/api/anime'), true);
  assert.equal(
    isHostAllowed('edge-cdn-99.example-cdn.net', 'https://edge-cdn-99.example-cdn.net/hls/seg-1.ts', 'https://krussdomi.com/'),
    true,
  );
  assert.equal(
    isHostAllowed('bl1.advancedairesearchlab.xyz', 'https://bl1.advancedairesearchlab.xyz/67a55f5b/000.jpg', 'https://krussdomi.com/'),
    true,
  );
  assert.equal(isHostAllowed('127.0.0.1', 'http://127.0.0.1/secret'), false);
});

test('resolveKaaEpisode handles multi-page episodes, skips BirdStream DASH, and normalizes subtitles', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];

  globalThis.fetch = async (url, opts) => {
    const u = String(url);
    calls.push({ u, method: opts?.method || 'GET', referer: opts?.headers?.Referer || '' });

    if (u.includes('/api/fsearch')) {
      return new Response(
        JSON.stringify({
          result: [{ slug: 'black-clover-b7da', title: 'Black Clover', title_en: 'Black Clover', year: 2017, type: 'tv' }],
        }),
        { status: 200 },
      );
    }
    if (u.endsWith('/language')) {
      return new Response(JSON.stringify({ result: ['ja-JP', 'en-US'] }), { status: 200 });
    }
    if (u.includes('/episodes?ep=120&lang=ja-JP')) {
      return new Response(
        JSON.stringify({
          current_page: 2,
          pages: [
            { number: 1, from: '01', to: '98', eps: [1, 2] },
            { number: 2, from: '99', to: '170', eps: [99, 120, 170] },
          ],
          result: [{ slug: 'ep120slug', episode_number: 120, episode_string: '120', title: 'Dawn' }],
        }),
        { status: 200 },
      );
    }
    if (u.includes('/episode/ep-120-ep120slug')) {
      return new Response(
        JSON.stringify({
          servers: [
            { name: 'BirdStream', shortName: 'BDS', src: 'https://krussdomi.com/player?id=1&type=dash' },
            { name: 'CatStream', shortName: 'Cat', src: 'https://krussdomi.com/cat-player/player?id=2' },
          ],
        }),
        { status: 200 },
      );
    }
    if (u.includes('krussdomi.com/cat-player/player?id=2')) {
      const props = JSON.stringify({
        manifest: [0, '//bl.krussdomi.com/playlist/2/master.m3u8'],
        subtitles: [1, [[0, { src: [0, 'https:///subbl.krussdomi.com/2/en.srt'], language: [0, 'en'], name: [0, 'English'] }]]],
        thumbnails: [0, 'https:///subbl.krussdomi.com/2/preview.vtt'],
      }).replace(/"/g, '&quot;');
      return new Response(`<astro-island props="${props}"></astro-island>`, { status: 200 });
    }
    return new Response('Not found', { status: 404 });
  };

  try {
    const res = await resolveKaaEpisode({
      title: 'Black Clover',
      year: 2017,
      type: 'tv',
      ep: 120,
      audio: 'sub',
    });

    assert.ok(res);
    assert.equal(res.resolvedSlug, 'black-clover-b7da');
    assert.equal(res.serverName, 'CatStream');
    assert.equal(res.streamUrl, 'https://bl.krussdomi.com/playlist/2/master.m3u8');
    assert.equal(res.referer, 'https://krussdomi.com/');
    assert.equal(res.subtitles.length, 1);
    assert.equal(res.subtitles[0].url, 'https://subbl.krussdomi.com/2/en.srt');
    assert.equal(res.thumbnails, 'https://subbl.krussdomi.com/2/preview.vtt');
    assert.ok(!calls.some((c) => c.u.includes('type=dash')), 'BirdStream DASH should be skipped');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('resolveKaaEpisode returns null when dub is requested but en-US is unavailable', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('/language')) {
      return new Response(JSON.stringify({ result: ['ja-JP'] }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };

  try {
    const res = await resolveKaaEpisode({ slug: 'sub-only-show', ep: 1, audio: 'dub' });
    assert.equal(res, null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
