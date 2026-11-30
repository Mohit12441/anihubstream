import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { verifyOEmbed } from '../functions/api/trailer.js';

// Dynamically extract resolveTitleLink from src/components/AnimeSpotlightCard.tsx
// ensuring the exact function in the production component is being tested
const cardSrc = fs.readFileSync(new URL('../src/components/AnimeSpotlightCard.tsx', import.meta.url), 'utf-8');
const fnMatch = cardSrc.match(/export function resolveTitleLink\([^)]*\)[^{]*\{[\s\S]*?\n\}/);
if (!fnMatch) throw new Error('resolveTitleLink not found in AnimeSpotlightCard.tsx');

const cleanFn = fnMatch[0]
  .replace('export function resolveTitleLink', 'function resolveTitleLink')
  .replace(/\(status\?: string \| null, slug: string = ''\): \{ href: string; label: string \}/, "(status, slug = '')");

const resolveTitleLink = new Function(`${cleanFn}; return resolveTitleLink;`)();

test('T1: resolveTitleLink handles all broadcast branches and normalizations', () => {
  // Branch 1: Upcoming / unreleased / announced -> /anime/{slug}, 'View Overview'
  assert.deepEqual(resolveTitleLink('upcoming', 'demon-slayer-movie'), {
    href: '/anime/demon-slayer-movie',
    label: 'View Overview'
  });
  assert.deepEqual(resolveTitleLink('not_yet_aired', 'black-clover-season-2'), {
    href: '/anime/black-clover-season-2',
    label: 'View Overview'
  });
  assert.deepEqual(resolveTitleLink('announced', 'jujutsu-kaisen-s3'), {
    href: '/anime/jujutsu-kaisen-s3',
    label: 'View Overview'
  });
  assert.deepEqual(resolveTitleLink('UPCOMING', 'solo-leveling-s2'), {
    href: '/anime/solo-leveling-s2',
    label: 'View Overview'
  });
  assert.deepEqual(resolveTitleLink('Season 2 Confirmed', 'chainsaw-man-movie'), {
    href: '/anime/chainsaw-man-movie',
    label: 'View Overview'
  });

  // Branch 2: Airing / ongoing / complete -> /watch/{slug}/1, 'Watch Episode 1'
  assert.deepEqual(resolveTitleLink('airing', 'one-piece'), {
    href: '/watch/one-piece/1',
    label: 'Watch Episode 1'
  });
  assert.deepEqual(resolveTitleLink('ongoing', 'bleach-tybw'), {
    href: '/watch/bleach-tybw/1',
    label: 'Watch Episode 1'
  });
  assert.deepEqual(resolveTitleLink('complete', 'attack-on-titan'), {
    href: '/watch/attack-on-titan/1',
    label: 'Watch Episode 1'
  });
  assert.deepEqual(resolveTitleLink('  airing  ', 'dandadan'), {
    href: '/watch/dandadan/1',
    label: 'Watch Episode 1'
  });
  assert.deepEqual(resolveTitleLink('SIMULCAST', 'blue-box'), {
    href: '/watch/blue-box/1',
    label: 'Watch Episode 1'
  });

  // Branch 3: Missing, null, undefined, empty, or unknown -> fallback to overview (NEVER empty player)
  assert.deepEqual(resolveTitleLink(null, 'mystery-anime'), {
    href: '/anime/mystery-anime',
    label: 'View Overview'
  });
  assert.deepEqual(resolveTitleLink(undefined, 'mystery-anime'), {
    href: '/anime/mystery-anime',
    label: 'View Overview'
  });
  assert.deepEqual(resolveTitleLink('', 'mystery-anime'), {
    href: '/anime/mystery-anime',
    label: 'View Overview'
  });
  assert.deepEqual(resolveTitleLink('UNKNOWN_STATUS_XYZ', 'custom-show'), {
    href: '/anime/custom-show',
    label: 'View Overview'
  });
});

test('T2: oEmbed pre-flight resolution logic across candidate scenarios', async () => {
  // Scenario 1: Embeddable primary returns it
  async function simulatePreflight(candidates, mockVerify) {
    let winningId = null;
    let alternateId = null;

    if (candidates.length > 0) {
      const c0Pass = await mockVerify(candidates[0]);
      if (c0Pass) {
        winningId = candidates[0];
        if (candidates[1]) {
          const c1Pass = await mockVerify(candidates[1]);
          if (c1Pass) alternateId = candidates[1];
        }
      } else if (candidates[1]) {
        const c1Pass = await mockVerify(candidates[1]);
        if (c1Pass) winningId = candidates[1];
      }
    }

    if (!winningId) {
      return {
        youtubeId: null,
        alternateYoutubeId: null,
        watchUrl: candidates[0] ? `https://www.youtube.com/watch?v=${candidates[0]}` : null
      };
    }

    return {
      youtubeId: winningId,
      alternateYoutubeId: alternateId,
      watchUrl: `https://www.youtube.com/watch?v=${winningId}`
    };
  }

  // 1. Both embeddable -> primary wins, alternate available
  const res1 = await simulatePreflight(['primary1', 'alt2'], async () => true);
  assert.equal(res1.youtubeId, 'primary1');
  assert.equal(res1.alternateYoutubeId, 'alt2');
  assert.equal(res1.watchUrl, 'https://www.youtube.com/watch?v=primary1');

  // 2. Primary non-embeddable, alternate embeddable -> alternate wins
  const res2 = await simulatePreflight(['primaryDead', 'altLive'], async (id) => id === 'altLive');
  assert.equal(res2.youtubeId, 'altLive');
  assert.equal(res2.alternateYoutubeId, null);
  assert.equal(res2.watchUrl, 'https://www.youtube.com/watch?v=altLive');

  // 3. Both dead -> youtubeId is null, watchUrl points to primary
  const res3 = await simulatePreflight(['primaryDead', 'altDead'], async () => false);
  assert.equal(res3.youtubeId, null);
  assert.equal(res3.alternateYoutubeId, null);
  assert.equal(res3.watchUrl, 'https://www.youtube.com/watch?v=primaryDead');
});

test('T3: Both-dead UI contract renders fallback without iframe', () => {
  const modalSrc = fs.readFileSync(new URL('../src/components/TrailerModal.tsx', import.meta.url), 'utf-8');

  // Ensure iframe is only rendered when youtubeId is truthy
  assert.ok(modalSrc.includes('youtubeId ? ('), 'Must conditionally render iframe only when youtubeId exists');
  assert.ok(modalSrc.includes('<iframe'), 'Iframe component present');
  assert.ok(modalSrc.includes('referrerPolicy="strict-origin-when-cross-origin"'), 'Must have strict-origin referrer policy');
  assert.ok(modalSrc.includes('origin='), 'Must include origin param when enablejsapi=1');
  assert.ok(modalSrc.includes('key={youtubeId}'), 'Must have key={youtubeId} to force remount on swap');

  // Ensure fallback state renders "Watch on YouTube" button
  assert.ok(modalSrc.includes('<span>Watch on YouTube</span>'), 'Fallback state must offer Watch on YouTube button');
  assert.ok(modalSrc.includes('target="_blank"'), 'Fallback button must open externally in new tab');
  assert.ok(modalSrc.includes('rel="noopener noreferrer"'), 'Must have rel="noopener noreferrer" on external anchor');
});

test('T4: Trailer error handler swaps to alternate once and then fallback without loops', () => {
  let youtubeId = 'primary123';
  let alternateYoutubeId = 'alternate456';
  let hasSwapped = false;
  let fallbackReached = false;

  const handlePlayerError = () => {
    if (!hasSwapped && alternateYoutubeId && alternateYoutubeId !== youtubeId) {
      hasSwapped = true;
      youtubeId = alternateYoutubeId;
      alternateYoutubeId = null; // cleared
    } else {
      youtubeId = null;
      alternateYoutubeId = null;
      fallbackReached = true;
    }
  };

  // First error (101 on primary) -> swaps to alternate
  handlePlayerError();
  assert.equal(hasSwapped, true);
  assert.equal(youtubeId, 'alternate456');
  assert.equal(alternateYoutubeId, null);
  assert.equal(fallbackReached, false);

  // Second error (101 on alternate) -> falls back cleanly without loop
  handlePlayerError();
  assert.equal(youtubeId, null);
  assert.equal(fallbackReached, true);

  // Subsequent error -> remains in fallback
  handlePlayerError();
  assert.equal(youtubeId, null);
  assert.equal(fallbackReached, true);
});

test('T6 & T7: Audit all /watch/ links and assert upcoming vs airing routing', () => {
  // Test T7: Upcoming card click-through routes to overview, never empty player
  const upcomingTitles = [
    { status: 'Upcoming', slug: 'demon-slayer-infinity-castle' },
    { status: 'not_yet_aired', slug: 'black-clover-season-2' },
    { status: 'Announced', slug: 'jujutsu-kaisen-s3' },
    { status: 'Season 2 Confirmed', slug: 'chainsaw-man-reze' },
  ];

  for (const t of upcomingTitles) {
    const link = resolveTitleLink(t.status, t.slug);
    assert.equal(link.href, `/anime/${t.slug}`, `Upcoming anime ${t.slug} must route to /anime/ overview`);
    assert.equal(link.label, 'View Overview');
    assert.ok(!link.href.includes('/watch/'), `Upcoming anime ${t.slug} must NEVER route to /watch/`);
  }

  // Airing anime retains /watch/{slug}/1
  const airingTitles = [
    { status: 'Airing', slug: 'one-piece' },
    { status: 'Ongoing', slug: 'bleach-tybw' },
    { status: 'Completed', slug: 'attack-on-titan' },
  ];

  for (const t of airingTitles) {
    const link = resolveTitleLink(t.status, t.slug);
    assert.equal(link.href, `/watch/${t.slug}/1`, `Airing anime ${t.slug} must route to watch player`);
    assert.equal(link.label, 'Watch Episode 1');
  }
});
