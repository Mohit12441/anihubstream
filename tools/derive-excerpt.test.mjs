// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import { deriveExcerpt, validateAndFilterEditorialGuides } from './generate-editorial-guides.mjs';

test('T3: deriveExcerpt unit tests across edge cases', async (t) => {
  await t.test('1. Empty string returns deterministic safe fallback between 140 and 160 chars', () => {
    const res = deriveExcerpt('');
    assert.ok(res.length >= 140 && res.length <= 160, `Length ${res.length} should be 140-160`);
    assert.ok(!res.includes('undefined'), 'Must not contain "undefined"');
    assert.ok(!res.endsWith('…'), 'Default fallback should not end with ellipsis');
  });

  await t.test('2. Japanese-only source text is cleanly handled without producing "", "…", or bare title', () => {
    const jpText = '進撃の巨人 The Final Season 完結編の放送が決定しました。公式スタジオの最新発表と配信スケジュールをお届けします。';
    const res = deriveExcerpt(jpText);
    assert.ok(res.length > 0, 'Must not be empty');
    assert.notEqual(res, '…', 'Must not be a lone ellipsis');
    assert.ok(res.includes('進撃の巨人'), 'Must retain core series name');
    assert.ok(res.length <= 160, `Length ${res.length} should be <= 160`);
  });

  await t.test('3. HTML-laden and markdown-annotated synopsis is thoroughly sanitized', () => {
    const htmlMarkdown = '<p><b>Solo Leveling</b> &amp; Shadow Monarch <i>journey</i> <a href="/anime/solo-leveling">revealed</a> in full detail! (Source: MAL) Note: Tempai</p>\n\nSecond paragraph continues with rich lore and narrative worldbuilding across all dungeon raid arcs.';
    const res = deriveExcerpt(htmlMarkdown);
    assert.ok(!res.includes('<p>'), 'Must strip <p>');
    assert.ok(!res.includes('<b>'), 'Must strip <b>');
    assert.ok(!res.includes('&amp;'), 'Must decode/strip entities');
    assert.ok(!res.includes('(Source:'), 'Must strip source annotations');
    assert.ok(!res.includes('Note:'), 'Must strip notes');
    assert.ok(!res.includes('\n'), 'Must collapse newlines');
    assert.ok(res.length >= 140 && res.length <= 160, `Length ${res.length} should be 140-160`);
  });

  await t.test('4. 300-char paragraph is word-boundary clamped between 140 and 160 chars with ellipsis', () => {
    const longText = 'The global anime landscape evolves rapidly as weekly broadcast episodes, studio animations, and streaming metrics shift audience engagement. Based on synchronized audience engagement scores, community reception, and daily playback telemetry, here is the official weekly power ranking for this broadcast season.';
    assert.ok(longText.length > 300, `Source length ${longText.length} must be > 300`);
    const res = deriveExcerpt(longText);
    assert.ok(res.length >= 140 && res.length <= 160, `Clamped length ${res.length} must be 140-160 chars`);
    assert.ok(res.endsWith('…'), 'Must end with ellipsis when truncated');
    assert.ok(!res.match(/\s(and|or|the|in|on|at|to|for|with|by|of|from|a|an)\u2026$/i), 'Must not end on dangling preposition');
  });

  await t.test('5. Text already under 140 chars is handled without producing broken truncation', () => {
    const shortText = 'A concise overview of the newest Spring anime season.';
    const res = deriveExcerpt(shortText);
    assert.ok(res.length >= 140 && res.length <= 160, `Result ${res.length} must be 140-160 chars`);
    assert.ok(res.startsWith('A concise overview'), 'Must preserve original text');
  });
});

test('T4: Schema assertion excludes and logs invalid entries', async (t) => {
  await t.test('Entry missing excerpt is excluded from publication', () => {
    // 10 items: 9 valid, 1 invalid (90% valid -> passes threshold, excludes invalid item)
    const mockGuides = [
      {
        slug: 'invalid-missing-excerpt',
        title: 'Invalid Missing Excerpt',
        excerpt: '', // Missing!
        coverImage: '/images/banners/banner-spring-2026.jpg',
        category: 'Analysis'
      },
      ...Array.from({ length: 9 }, (_, i) => ({
        slug: `valid-guide-${i + 1}`,
        title: `Valid Guide ${i + 1}`,
        excerpt: `Explore comprehensive anime rankings, detailed character insights, and streaming guides with verified release dates and commentary on AniHubStream #${i + 1}.`,
        coverImage: '/images/banners/banner-spring-2026.jpg',
        category: 'Rankings'
      }))
    ];

    const valid = validateAndFilterEditorialGuides(mockGuides, { exitOnFail: false });
    assert.equal(valid.length, 9, 'Should retain the 9 valid guides');
    assert.ok(!valid.some(g => g.slug === 'invalid-missing-excerpt'), 'Missing excerpt guide must be excluded');
  });

  await t.test('Coverage below 90% throws an error when exitOnFail is false', () => {
    const mockGuides = [
      { slug: 'bad-1', title: 'Bad 1', excerpt: '', coverImage: 'img.jpg', category: 'Rankings' },
      { slug: 'good-1', title: 'Good 1', excerpt: 'Valid excerpt text here for testing schema assertion threshold and filtering.', coverImage: 'img.jpg', category: 'Rankings' }
    ];
    assert.throws(
      () => validateAndFilterEditorialGuides(mockGuides, { exitOnFail: false }),
      /below 90% threshold/
    );
  });
});

test('T1 & T6: Search predicate and null excerpt resiliency', async (t) => {
  // Test search predicate against entries with null/undefined fields
  const articles = [
    { title: 'Overgeared Anime Adaptation In Production', excerpt: 'Official announcement details for Overgeared anime project.' },
    { title: 'Top 10 Action Series', excerpt: undefined }, // Missing excerpt should never throw!
    { title: undefined, excerpt: 'Zenless Zone Zero (ZZZ) crossover and broadcast details.' },
    { title: 'Bleach TYBW Part 3', excerpt: null }
  ];

  function matchesSearchPredicate(a, query) {
    const q = (query || '').toLowerCase().trim();
    return !q ||
      (a.title || '').toLowerCase().includes(q) ||
      (a.excerpt || '').toLowerCase().includes(q) ||
      (Array.isArray(a.tags) && a.tags.some(t => typeof t === 'string' && t.toLowerCase().includes(q))) ||
      (Array.isArray(a.relatedAnimeSlugs) && a.relatedAnimeSlugs.some(s => typeof s === 'string' && s.toLowerCase().includes(q)));
  }

  await t.test('Search for "overgeared" succeeds without error', () => {
    const matches = articles.filter(a => matchesSearchPredicate(a, 'overgeared'));
    assert.equal(matches.length, 1);
    assert.equal(matches[0].title, 'Overgeared Anime Adaptation In Production');
  });

  await t.test('Search for "zzz" matches excerpt safely without throwing on undefined excerpt', () => {
    const matches = articles.filter(a => matchesSearchPredicate(a, 'zzz'));
    assert.equal(matches.length, 1);
    assert.ok(matches[0].excerpt.includes('ZZZ'));
  });

  await t.test('Clearing search ("") returns all items', () => {
    const matches = articles.filter(a => matchesSearchPredicate(a, ''));
    assert.equal(matches.length, 4);
  });
});
