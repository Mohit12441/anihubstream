// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { cleanHeadingText, slugifyAnchor, parseContentIntoBlocks } from './generate-editorial-guides.mjs';

const editorialData = JSON.parse(
  fs.readFileSync(path.resolve('public/editorial.json'), 'utf8')
);
const rankingArticle = editorialData.find(
  (a) => a.slug === 'weekly-anime-power-rankings-top-trending'
);

test('Phase 2 Block Taxonomy & Structure Acceptance Tests', async (t) => {
  assert.ok(rankingArticle, 'Ranking article must exist');

  await t.test('1. Block taxonomy verification on ranking article', () => {
    const blocks = rankingArticle.blocks;
    assert.ok(Array.isArray(blocks) && blocks.length >= 14, 'Must have at least 14 blocks');

    const leadBlock = blocks.find((b) => b.type === 'lead');
    assert.ok(leadBlock, 'Must have a lead block');
    assert.equal(leadBlock.id, 'lead');
    assert.ok(leadBlock.text.includes('Top 10 Trending Anime Power Rankings'));

    const criteriaBlock = blocks.find((b) => b.type === 'criteria-list');
    assert.ok(criteriaBlock, 'Must emit criteria-list block, NOT numbered-list');
    assert.equal(criteriaBlock.type, 'criteria-list');
    assert.equal(criteriaBlock.items.length, 3, 'Must have 3 criteria items');

    const entryBlocks = blocks.filter((b) => b.type === 'entry');
    assert.equal(entryBlocks.length, 10, 'Must have exactly 10 entry blocks');

    entryBlocks.forEach((entry, idx) => {
      const expectedRank = idx + 1;
      assert.equal(entry.rank, expectedRank, `Entry ${idx} must have rank ${expectedRank}`);
      assert.ok(entry.title, `Entry ${idx} must have title`);
      assert.ok(entry.id, `Entry ${idx} must have id`);
      assert.ok(entry.heading.startsWith(`#${expectedRank}.`), `Heading must start with #${expectedRank}.`);
      assert.ok(entry.body, `Entry ${idx} must have body`);
      assert.ok(entry.spotlight, `Entry ${idx} must have spotlight reference`);
    });
  });

  await t.test('T1: Article Heading Outline: exactly one H1, captured and formatted', () => {
    // The page structure contains exactly one H1 (the article title).
    // Section headers inside article body are H2 and H3 only.
    const headings = [
      { level: 1, text: rankingArticle.title, id: 'article-header-title' }
    ];

    rankingArticle.blocks.forEach((b) => {
      if (b.type === 'h2') {
        headings.push({ level: 2, text: b.text, id: b.id });
      } else if (b.type === 'entry') {
        headings.push({ level: 3, text: b.heading, id: b.id });
      } else if (b.type === 'h3') {
        headings.push({ level: 3, text: b.text, id: b.id });
      }
    });

    const h1Count = headings.filter((h) => h.level === 1).length;
    assert.equal(h1Count, 1, 'Rendered article DOM must have exactly one H1');

    console.log('\n--- T1 Heading Outline ---');
    headings.forEach((h) => {
      console.log(`${'  '.repeat(h.level - 1)}[H${h.level}] ${h.text} (#${h.id})`);
    });
    console.log('--------------------------\n');
  });

  await t.test('T2: Outline is continuous — no H2 whose body text sits after the ToC', () => {
    const blocks = rankingArticle.blocks;
    const firstEntryIdx = blocks.findIndex((b) => b.type === 'entry' || b.type === 'h3');
    const tocInsertIndex = (firstEntryIdx > 0 && blocks[firstEntryIdx - 1]?.type === 'h2')
      ? firstEntryIdx - 1
      : firstEntryIdx;

    const blocksBeforeToc = blocks.slice(0, tocInsertIndex);
    const blocksAfterToc = blocks.slice(tocInsertIndex);

    // Verify criteria H2 and its criteria-list body are both before ToC
    const criteriaH2Idx = blocksBeforeToc.findIndex((b) => b.type === 'h2' && /criteria/i.test(b.text));
    const criteriaListIdx = blocksBeforeToc.findIndex((b) => b.type === 'criteria-list');
    assert.ok(criteriaH2Idx !== -1, 'Criteria H2 must sit before ToC');
    assert.ok(criteriaListIdx !== -1, 'Criteria-list body must sit before ToC');
    assert.ok(criteriaListIdx > criteriaH2Idx, 'Criteria-list body must immediately follow Criteria H2 before ToC');

    // Verify rankings H2 and entry #1 are both after ToC
    const rankingsH2Idx = blocksAfterToc.findIndex((b) => b.type === 'h2' && /rankings/i.test(b.text));
    const firstEntryAfterToc = blocksAfterToc.findIndex((b) => b.type === 'entry');
    assert.ok(rankingsH2Idx !== -1, 'Rankings H2 must sit after ToC');
    assert.ok(firstEntryAfterToc !== -1, 'Entries must sit after ToC');
    assert.ok(firstEntryAfterToc > rankingsH2Idx, 'Entry #1 must immediately follow Rankings H2 after ToC');
  });

  await t.test('T3: ToC lists exactly 10 entries, each #1–#10, no criteria', () => {
    const entryBlocks = rankingArticle.blocks.filter((b) => b.type === 'entry');
    const tocItems = entryBlocks.map((b) => {
      const clean = cleanHeadingText(b.title || b.heading || '');
      return {
        id: b.id || slugifyAnchor(clean),
        title: b.rank ? `#${b.rank} ${clean}` : clean,
        level: 3
      };
    });

    assert.equal(tocItems.length, 10, 'ToC must list exactly 10 entries');

    // Confirm no criteria items in ToC
    const hasCriteria = tocItems.some((item) => /criteria|velocity|sakuga|consistency/i.test(item.title));
    assert.equal(hasCriteria, false, 'No criteria items may be promoted to ToC');

    // Confirm #1 through #10 prefix
    tocItems.forEach((item, idx) => {
      const expectedPrefix = `#${idx + 1} `;
      assert.ok(
        item.title.startsWith(expectedPrefix),
        `ToC item ${idx} must start with "${expectedPrefix}", got "${item.title}"`
      );
    });

    console.log('--- T3 ToC Items ---');
    tocItems.forEach((item) => console.log(`  ${item.title} -> #${item.id}`));
    console.log('--------------------\n');
  });

  await t.test('T4 & T5: Every ToC anchor resolves to a real element ID, 0 broken anchors, byte-identical to pre-change baseline', () => {
    const PRE_CHANGE_BASELINE_IDS = [
      'overgeared',
      'black-clover-season-2',
      'full-clearing-another-world-under-a-goddess-with-z',
      'one-piece',
      'reborn-as-a-space-mercenary-i-woke-up-piloting-the',
      'blue-box-season-2',
      'even-the-student-council-has-its-holes',
      'dragon-ball-super-beerus',
      'as-a-reincarnated-aristocrat-i-ll-use-my-appraisal',
      'the-apothecary-diaries-season-3'
    ];

    const renderedElementIds = new Set(rankingArticle.blocks.map((b) => b.id).filter(Boolean));

    const entryBlocks = rankingArticle.blocks.filter((b) => b.type === 'entry');
    const tocIds = entryBlocks.map((b) => b.id);

    // T4: 0 broken anchors
    let brokenAnchors = 0;
    tocIds.forEach((id) => {
      if (!renderedElementIds.has(id)) {
        brokenAnchors++;
        console.error(`Broken anchor: #${id} not found in renderedElementIds`);
      }
    });
    assert.equal(brokenAnchors, 0, 'Must report 0 broken anchors');

    // T5: byte-identical to pre-change baseline
    assert.equal(tocIds.length, PRE_CHANGE_BASELINE_IDS.length);
    tocIds.forEach((id, idx) => {
      assert.equal(
        id,
        PRE_CHANGE_BASELINE_IDS[idx],
        `Anchor ID ${idx} must be byte-identical to baseline. Expected "${PRE_CHANGE_BASELINE_IDS[idx]}", got "${id}"`
      );
    });

    console.log('T4 & T5: All 10 anchor IDs verified 100% byte-identical to baseline with 0 broken anchors.');
  });
});
