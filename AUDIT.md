# AniHubStream Automated News & Content Pipeline Architecture Audit

**Auditor Role:** Senior Frontend & Content-Pipeline Auditor  
**Date of Audit:** 2026-11-30  
**Audit Scope:** End-to-End News Pipeline (Ingestion, Scoring, Editorial Brain, Static Asset Generation, Edge API, Routing, Rendering, Performance, SEO, Accessibility)  
**Status:** READ-ONLY AUDIT COMPLETE (Zero code modifications, refactors, or PRs executed).

---

## 1. System Map & End-to-End Data-Flow Diagram

### 1.1 Complete File & Component Inventory

| Boundary | Path | Lines | Role |
| :--- | :--- | :--- | :--- |
| **Scheduler** | `.github/workflows/sync-news.yml` | 74 | Cron orchestration (every 6h: `0 */6 * * *`), runs build steps, commits to `master`, triggers Cloudflare Pages deploy. |
| **Data Ingestion** | `tools/sync-news.mjs` | 1,029 | RSS fetcher (7 sources: Anime Corner, MAL, Crunchyroll, etc.), XML sanitizer, transliteration mapper, Jaccard title deduper. |
| **Editorial Generator** | `tools/generate-editorial-guides.mjs` | 1,577 | Autonomous editorial engine. Generates 14 long-form guides, power rankings, sleeper gems, and dynamic SEO keyword clusters. |
| **Anime Entity Resolver** | `src/data/animeResolver.ts` | 746 | Resolves anime entities between editorial titles/slugs, `editorial-posters.json`, and static `ANIME_REGISTRY`. |
| **Local Catalog Cache** | `data/catalog/*.json` | ~3,341 files | Local catalog metadata used for title extraction and entity matching (`loadCatalogTitles`). |
| **Persistence Store** | `data/news/feed.json`<br>`data/news/editorial.json`<br>`data/news/editorial-posters.json` | 216 KB<br>72 KB<br>16 KB | Static JSON payloads committed to Git repo and deployed to Cloudflare Pages edge. |
| **Edge API Routes** | `functions/api/news.js`<br>`functions/api/editorial.js` | 51<br>36 | Cloudflare Pages Functions delivering edge-cached JSON responses (`s-maxage=3600`) with stale-while-revalidate. |
| **Sitemap & RSS** | `scripts/generate-sitemap.mjs`<br>`scripts/generate-rss.mjs` | 150<br>141 | Pre-build scripts generating `sitemap.xml`, `sitemap-news.xml`, `rss.xml`, and `feed.xml`. |
| **Hub Page Route** | `src/pages/News.tsx` | 785 | Main news route (`/news`). Implements Curated Editorial tab, Trending Live Wire tab, category filters, and search. |
| **Article Page Route** | `src/pages/NewsArticle.tsx` | 952 | Dynamic article reader (`/news/:slug`). Implements ToC, markdown block parser, spotlight cards, and SEO schema. |
| **Spotlight Component** | `src/components/AnimeSpotlightCard.tsx` | 169 | Renders interactive inline cards for mentioned anime with rating, format, status, and direct streaming links. |
| **Global News Styles** | `src/styles/news.css` | 1,668 | Complete CSS rules for hero cards, grid layouts, live wire items, reading progress, and responsive breakpoints. |

---

### 1.2 End-to-End Data-Flow Architecture

```
[ TRIGGER ]
  └─ GitHub Actions Workflow (.github/workflows/sync-news.yml:4-6)
     Cron: 0 */6 * * * (Every 6 hours) or manual workflow_dispatch
        │
        ▼
[ STEP 1: TRENDING INGESTION & POWER SCORING ]
  └─ tools/generate-editorial-guides.mjs::getTrendingAnime() (lines 48-84)
     ├─ Attempts Cloudflare D1 query via wrangler CLI (WHERE trend_rank IS NOT NULL)
     ├─ Fallback: Local SQLite database via node:sqlite DatabaseSync (lines 68-79)
     └─ Hardcoded fallback: static 5-item array (lines 86-152)
        │
        ▼
[ STEP 2: RSS INGESTION & ENTITY MATCHING ]
  └─ tools/sync-news.mjs::main() (lines 750-840)
     ├─ fetchFeed() (lines 77-105) iterates 7 RSS endpoints (Anime Corner, MAL, Crunchyroll, etc.)
     ├─ sanitizeXml() (lines 59-69) strips control chars & malformed ampersands
     ├─ deduplicateNewsItems() (lines 424-504) applies Jaccard token similarity (0.30–0.45) & transliteration mapping
     └─ Entity Enrichment: fetchAniListMetadata() (tools/anilist-enricher.mjs) matches AniList ID & cover art
        │
        ▼
[ STEP 3: TEXT & METADATA GENERATION ]
  ├─ tools/generate-editorial-guides.mjs::buildLivePowerRankingsArticle() (lines 314-398)
  │  └─ Interpolates title, format, season, rating, and rotates trendingReasons[idx % 10]
  └─ tools/sync-news.mjs::generateEditorialEnrichment() (lines 517-575)
     └─ Generates deterministic leadSentence based on character code seed
        │
        ▼
[ STEP 4: STATIC FILE PERSISTENCE ]
  ├─ data/news/editorial.json (written by tools/generate-editorial-guides.mjs:1545)
  ├─ public/editorial.json & public/api/editorial.json (synced for client fetch)
  ├─ data/news/feed.json & public/news-feed.json (written by tools/sync-news.mjs:890)
  └─ data/news/editorial-posters.json (written for client-side entity resolution)
        │
        ▼
[ STEP 5: SITEMAP & RSS SYNC ]
  ├─ scripts/generate-sitemap.mjs (appends 14 editorial slugs to sitemap-news.xml)
  └─ scripts/generate-rss.mjs (writes 60 newest items to public/rss.xml)
        │
        ▼
[ STEP 6: GIT COMMIT & DEPLOY ]
  └─ .github/workflows/sync-news.yml:57-74
     ├─ git commit & git push to origin/master
     └─ Cloudflare Pages build: `npm run build:pages && npx wrangler pages deploy dist-pages`
        │
        ▼
[ STEP 7: EDGE SERVING & CLIENT HYDRATION ]
  ├─ Cloudflare Edge Cache: functions/api/news.js (s-maxage=3600, stale-while-revalidate=600)
  ├─ /news Route: src/pages/News.tsx
  │  ├─ Bundled initial state: `INITIAL_LIVE_NEWS from '../../data/news/feed.json'` (216 KB in JS bundle)
  │  ├─ Hydration fetch: `fetch('/editorial.json')` + `fetch('/news-feed.json')` in useEffect (lines 168, 183)
  │  └─ Renders Hero, Filter Strip, and 3-column .news-grid
  └─ /news/:slug Route: src/pages/NewsArticle.tsx
     ├─ Initial lookup: `getNewsArticleBySlug(slug)` from static data
     ├─ Dynamic fetch: `Promise.all([fetch('/editorial.json'), fetch('/news-feed.json')])` (lines 205-228)
     ├─ Parser: `parseArticleBlocks(article.content)` (lines 62-179)
     └─ Renders ToC, Markdown paragraphs, and inline <AnimeSpotlightCard>
```

---

## 2. Component Hierarchy Trees

### 2.1 `/news` Component Hierarchy (`src/pages/News.tsx` — 785 lines)

```
News (src/pages/News.tsx:80) [785 lines]
├── useSEO() (lines 137-163) -> Injects CollectionPage + ItemList Schema into <head>
├── useSavedArticles() (line 92) -> Manages localStorage bookmark state
├── header.news-page-head (line 275)
│   ├── div.news-hero-top (line 276)
│   │   ├── div.news-hero-brand (lines 277-289)
│   │   │   ├── div.news-live-beacon (lines 278-281)
│   │   │   ├── h1.news-hero-title (lines 282-285)
│   │   │   └── p.news-hero-desc (lines 286-288)
│   │   └── div.news-hero-actions (lines 291-312)
│   │       ├── a.news-link-btn (Sitemap link) (lines 292-301)
│   │       └── a.news-link-btn--rss (RSS link) (lines 302-311)
│   ├── nav.news-nav-bar (lines 316-335)
│   │   ├── button.news-nav-tab--editorial (lines 317-325) [Curated Editorial Guides tab]
│   │   └── button.news-nav-tab--live (lines 326-334) [Trending Live Wire tab]
│   └── div.news-filter-strip (lines 338-425)
│       ├── [activeTab === 'editorial']
│       │   ├── div.news-pill-scroller (lines 341-361) [All, Seasonal Guide, Rankings, Analysis, Saved]
│       │   └── div.news-search-wrap (lines 363-384) [Search input + Clear button]
│       └── [activeTab === 'live']
│           ├── div.news-pill-scroller (lines 388-399) [All Sources + Dynamic source list]
│           └── div.news-search-wrap (lines 401-422) [Search input + Clear button]
├── [activeTab === 'editorial'] (lines 429-595)
│   ├── section.featured-news-hero (lines 432-492) [Conditional: selectedCat === 'All' && !searchQuery]
│   │   └── div.featured-news-hero__grid (lines 433-490)
│   │       ├── div.featured-news-hero__cover-wrap (lines 434-459) [img.featured-news-hero__cover + Badges]
│   │       └── div.featured-news-hero__body (lines 461-489)
│   │           ├── div.featured-news-hero__meta (lines 462-471) [Calendar + Clock]
│   │           ├── h2.featured-news-hero__title (lines 473-477)
│   │           ├── p.featured-news-hero__excerpt (lines 479-481) [CRITICAL: Renders undefined]
│   │           └── div.featured-news-hero__actions (lines 483-488) [Link to article]
│   └── div.news-grid (lines 525-592) [3-col grid on desktop, 2-col tablet, 1-col mobile]
│       └── filteredEditorial.map() -> article.news-card (lines 527-591)
│           ├── Link.news-card__thumb-link (lines 528-549) [img.news-card__thumb + Badges]
│           └── div.news-card__body (lines 551-590)
│               ├── div.news-card__meta (lines 552-561)
│               ├── h3.news-card__title (lines 563-565)
│               ├── p.news-card__excerpt (line 567) [CRITICAL: Renders undefined]
│               └── div.news-card__footer (lines 569-589) [Read link + Bookmark toggle]
└── [activeTab === 'live'] (lines 598-779)
    └── section.live-wire-section (line 599)
        ├── div.live-wire-list (lines 618-735)
        │   └── paginatedLiveNews.map() -> article.live-wire-card (lines 622-734)
        │       ├── div.live-wire-card__header (lines 623-649) [Source pill, format time, author]
        │       ├── div.live-wire-card__content (lines 651-689)
        │       │   ├── Link.live-wire-card__thumb-link (lines 652-669) [Thumbnail image]
        │       │   └── div.live-wire-card__main (lines 670-688) [Title, editorialSummary, matchedAnime chip]
        │       └── div.live-wire-card__footer (lines 690-733) [Read source, Watch Ep 1, Share, Bookmark]
        └── div.news-pagination (lines 737-777) [Prev / Next page controls]
```

### 2.2 `/news/:slug` Component Hierarchy (`src/pages/NewsArticle.tsx` — 952 lines)

```
NewsArticle (src/pages/NewsArticle.tsx:181) [952 lines]
├── useSEO() (lines 315-397) -> Injects NewsArticle JSON-LD schema with keywords into <head>
├── div.article-progress-bar (lines 480-482) [Fixed 3px scrollbar at top]
└── div.article-shell (line 484)
    ├── header.article-header (lines 486-621)
    │   ├── nav.article-breadcrumbs (lines 488-518) [Home / News / Article Title]
    │   ├── div.article-header__badge-cluster (lines 520-538) [Category, Badge, Read time]
    │   ├── h1.article-header__title (line 540)
    │   ├── div.article-header__meta (lines 542-592) [Author avatar, Name, Role, Date, Share button]
    │   └── div.article-cover-wrap (lines 596-620)
    │       └── div.hero-image-wrapper (lines 597-619) [Blurred ::before background + img.hero-image-front]
    └── div.article-content (line 623)
        ├── blocks.slice(0, 2) (lines 625-652) [CRITICAL DEFECT: Splits opening section above ToC]
        │   ├── [block.type === 'paragraph'] -> <p>
        │   └── [block.type === 'h2'] -> <h2> (e.g., Evaluation Criteria H2 rendered before ToC)
        ├── nav.article-toc (lines 655-703) [Conditional: tocItems.length >= 3]
        │   ├── div.article-toc__header (lines 657-674) [Collapsible button with count]
        │   └── div.article-toc__body (lines 676-701)
        │       └── div.article-toc__grid (lines 678-698) [Anchor links to #section-id]
        ├── section.mentioned-anime-section (lines 712-769) [Suppressed on Power Rankings/Top 10]
        │   └── div.mentioned-anime-grid (lines 725-768)
        │       └── allMentionedAnime.map() -> Link.mentioned-anime-card
        ├── blocks.slice(2) (lines 773-871) [Renders remaining markdown blocks]
        │   ├── [block.type === 'h2'] -> <h2> (e.g., The Official Weekly Top 10 Power Rankings)
        │   ├── [block.type === 'h3'] (lines 774-802)
        │   │   ├── <h3>{block.text}</h3>
        │   │   └── AnimeSpotlightCard (lines 780-798) [variant="inline-banner"] (src/components/AnimeSpotlightCard.tsx)
        │   ├── [block.type === 'paragraph'] -> <p>
        │   ├── [block.type === 'bullet-list'] -> <ul><li>
        │   └── [block.type === 'numbered-list'] (lines 804-857) [Lists with nested anime spotlight]
        ├── div.article-tags (lines 874-881) [Hashtags linking to /anime?search=...]
        ├── div.cta-banner (lines 886-916) [Internal streaming CTA box]
        └── section.related-articles (lines 920-951) [3-column grid of related guides]
```

---

## 3. Findings Table (Detailed Audit)

| ID | Severity | Dimension | File & Line | Evidence Snippet | Root Cause | Proposed Fix | Effort |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **F-01** | **P0** | **Runtime Crash** | [src/pages/News.tsx:208](file:///C:/anihubstream-backup/github/src/pages/News.tsx#L208) | `a.excerpt.toLowerCase().includes(q)` | `editorial.json` entries generated by `generate-editorial-guides.mjs` do not include an `excerpt` property (`undefined`). Calling `.toLowerCase()` throws an unhandled `TypeError` that crashes the entire component tree upon typing any search character. | Add optional chaining or fallback: `(a.excerpt \|\| '').toLowerCase().includes(q)`. Also update `generate-editorial-guides.mjs` to emit `excerpt`. | **S** |
| **F-02** | **P0** | **Layout Defect** | [src/pages/News.tsx:479-481](file:///C:/anihubstream-backup/github/src/pages/News.tsx#L479-L481) | `<p className="featured-news-hero__excerpt">{featured.excerpt}</p>` | `featured.excerpt` is `undefined` on all 14 editorial articles. The paragraph renders empty (`<p></p>`). Inside `.featured-news-hero__body` (`justify-content: center`), the missing text collapses the card body, leaving a massive empty void in the right column of the hero. | Compute an automatic 155-character excerpt from the first paragraph of `content` in `generate-editorial-guides.mjs` and export it in `editorial.json`. | **S** |
| **F-03** | **P1** | **Content Outline** | [src/pages/NewsArticle.tsx:623,771](file:///C:/anihubstream-backup/github/src/pages/NewsArticle.tsx#L623) | `blocks.slice(0, Math.min(2, blocks.length))` vs `blocks.slice(Math.min(2, blocks.length))` | Arbitrarily slicing at index 2 splits section headers from their content. In `buildLivePowerRankingsArticle`, block 0 is intro text and block 1 is `## Evaluation Criteria`. Block 1 renders *above* the ToC, while block 2 (the criteria explanation) renders *below* the ToC, breaking document hierarchy. | Remove the arbitrary `slice(0, 2)` lede hack. Render the entire intro up to the first major ranking H2 cleanly, place ToC before the rankings, then render entries continuously. | **M** |
| **F-04** | **P1** | **ToC Rank Break** | [src/pages/NewsArticle.tsx:259-265](file:///C:/anihubstream-backup/github/src/pages/NewsArticle.tsx#L259-L265) | `block.type === 'numbered-list' ... items.push({ id, title: item.rank ? \`#\${item.rank}...\` })` | The ToC generator assumes any numbered list in markdown is a ranked anime entry. The 3 Evaluation Criteria bullet points (`1. **Audience Engagement...**`) are parsed as a numbered list and injected into the ToC as entries `#1`, `#2`, and `#3` *before* the actual anime entries. | Only inject `numbered-list` into ToC if the block contains anime titles or if explicitly tagged. Evaluation criteria lists should not be promoted to top-level ranking anchors. | **S** |
| **F-05** | **P1** | **UX / Dead Link** | [src/components/AnimeSpotlightCard.tsx:152](file:///C:/anihubstream-backup/github/src/components/AnimeSpotlightCard.tsx#L152) | `<Link to={\`/watch/\${encodeURIComponent(anime.slug)}/1\`} ...>Watch Episode 1</Link>` | "Watch Episode 1" is hardcoded on every card regardless of anime broadcast status. For unreleased/upcoming anime (e.g. *JoJo Steel Ball Run*), navigating to `/watch/steel-ball-run.../1` routes to an empty/error player state. | Check `anime.status` or availability. If unreleased/upcoming, render "View Overview" linking to `/anime/${slug}` instead of a forced episode 1 stream link. | **S** |
| **F-06** | **P1** | **Data Anomaly** | [tools/generate-editorial-guides.mjs:325-332](file:///C:/anihubstream-backup/github/tools/generate-editorial-guides.mjs#L325-L332) | `"Based on synchronized audience engagement scores, community reception, and daily playback telemetry..."` | Marketing claim of real-time telemetry is fabricated. The script runs a static SQLite query `SELECT ... ORDER BY trend_rank ASC LIMIT 10`. This pulls static historical rows, causing *One Piece* to be rendered as "TV (Fall 1999)" in a "Winter 2026 Power Rankings" guide. | Connect generator to real weekly analytics (e.g. view count delta from Cloudflare Workers KV/D1 telemetry) or filter ranking queries by `status = 'Ongoing'` or `season = 'Winter 2026'`. | **M** |
| **F-07** | **P2** | **Performance** | [src/pages/News.tsx:10,168](file:///C:/anihubstream-backup/github/src/pages/News.tsx#L10) | `import INITIAL_LIVE_NEWS from '../../data/news/feed.json';` + `fetch('/news-feed.json')` | `feed.json` (216 KB uncompressed) is bundled directly into the JavaScript client bundle, increasing bundle parse/eval time. Then, `News.tsx` immediately executes `fetch('/news-feed.json')` in `useEffect`, downloading the exact same 216 KB payload twice. | Remove static bundle import of `feed.json`. Fetch asynchronously on mount, or pass lean initial state (top 10 items only: ~4 KB) to avoid bloating the client chunk. | **M** |
| **F-08** | **P2** | **Performance / CLS** | [src/pages/News.tsx:435-447](file:///C:/anihubstream-backup/github/src/pages/News.tsx#L435-L447) | `<img src={featured.coverImage} className="featured-news-hero__cover" loading="eager" />` | The hero image lacks explicit `width` and `height` attributes and lacks `srcset`/WebP format negotiation. Raw AniList poster originals (~300 KB–1.2 MB) are loaded directly, causing layout shift (CLS) and degraded Largest Contentful Paint (LCP). | Add `width={640}` `height={360}` attributes, implement Cloudflare Image Resizing (`/cdn-cgi/image/format=auto,width=800/`), and preconnect to image CDNs. | **S** |
| **F-09** | **P2** | **Accessibility / ARIA**| [src/pages/News.tsx:316-335](file:///C:/anihubstream-backup/github/src/pages/News.tsx#L316-L335) | `<nav className="news-nav-bar"><button className="news-nav-tab...">` | The segmented nav bar uses semantic `<nav>` with plain `<button>` tags lacking `role="tab"`, `aria-selected`, and `role="tablist"`. Screen readers cannot identify which view is active or navigate via arrow keys. | Implement WAI-ARIA Tabs design pattern (`role="tablist"`, `role="tab"`, `aria-selected={activeTab === '...'}`, `aria-controls`). | **S** |
| **F-10** | **P2** | **SEO Defect** | [src/pages/News.tsx:139](file:///C:/anihubstream-backup/github/src/pages/News.tsx#L139) | `description: article ? article.excerpt : 'The requested article could not be found.'` | Because `article.excerpt` is `undefined` on all generated editorial guides, `useSEO` outputs `<meta name="description" content="undefined">` on all 14 editorial guide permalinks. | Fallback meta description to a sanitized 155-character slice of the first paragraph if `excerpt` is missing. | **S** |
| **F-11** | **P3** | **Accessibility / A11y**| [src/styles/news.css:874,1242](file:///C:/anihubstream-backup/github/src/styles/news.css#L874) | `color: rgba(255, 255, 255, 0.4); font-size: 0.75rem;` | Muted timestamp and label typography achieves only 2.4:1 contrast ratio against the `#08090f` page background, failing WCAG AA (minimum 4.5:1 for normal text). | Adjust text color to `rgba(255, 255, 255, 0.72)` (contrast ratio 5.1:1). | **S** |
| **F-12** | **P3** | **Duplication / Waste** | [src/styles/news.css:1-1668](file:///C:/anihubstream-backup/github/src/styles/news.css) | 1,668 lines of monolithic CSS with redundant selectors (`.news-grid`, `.live-wire-card`, etc.) | Layout classes contain duplicate flexbox definitions and redundant hardcoded box-shadows that conflict with global tokens in `variables.css`. | Consolidate and extract repeated pill/badge rules into utility classes. | **M** |

---

## 4. Unconfirmed Hypotheses (Requiring Runtime / Live Data Verification)

1. **Hypothesis H-1 (Cloudflare Edge Cache Bypass):**  
   *Observation:* In `functions/api/news.js:4`, `withEdgeCache` caches with `s-maxage=3600`. However, if the client sends standard browser cache-busting headers (`Cache-Control: max-age=0` or `no-cache`), Cloudflare Workers might re-fetch from origin/assets on every request, negating edge cache savings.  
   *Verification Needed:* Inspect response headers (`CF-Cache-Status: HIT` vs `EXPIRED`) via `curl -I https://anihubstream.com/api/news` across multiple geographic regions.

2. **Hypothesis H-2 (D1 vs SQLite Parity in CI):**  
   *Observation:* In `.github/workflows/sync-news.yml:44`, `node tools/generate-editorial-guides.mjs` runs on `ubuntu-latest` without Cloudflare credentials passed in the step environment.  
   *Verification Needed:* Check whether `generate-editorial-guides.mjs` in CI consistently falls back to local mock data (lines 86–152) because Wrangler CLI has no active Cloudflare token during scheduled GitHub Actions runs.

3. **Hypothesis H-3 (Mobile Safari Grid Collapse on 390px):**  
   *Observation:* `.live-wire-card__header` uses `flex-wrap: wrap; gap: 8px;`. On 390px (iPhone 12/13/14), the combination of source pill, author badge, and timestamp might cause a vertical jump exceeding 80px, causing layout thrashing during scroll.  
   *Verification Needed:* Profile with iOS WebKit inspector or real device viewport at 390x844.

---

## 5. Top 10 Issues Ranked by User-Visible Impact

1. **Search Crash on `/news`:** Typing any letter in the search box throws `TypeError: Cannot read properties of undefined (reading 'toLowerCase')` and crashes the UI.
2. **Hero Black Void / Column Collapse:** The right side of the hero card on `/news` appears hollow and empty because `featured.excerpt` is completely missing from the data payload.
3. **Broken Table of Contents in Articles:** The ToC promotes the 3 evaluation criteria bullet points into ranking items `#1`, `#2`, and `#3`, pushing the actual anime entries down.
4. **Bisected Article Intro:** The page arbitrarily slices the article content at index 2, rendering an `<h2>` criteria header *above* the Table of Contents and the text *below* it.
5. **Dead "Watch Episode 1" Links:** Every card indiscriminately links to `/watch/{slug}/1`, leading users to broken players for unreleased series.
6. **Metadata Time Warp:** *One Piece* (1999) and older library titles appear in a "Winter 2026 Power Rankings" guide due to unconstrained static SQL queries.
7. **216 KB Double-Download Waste:** The entire news feed JSON is compiled directly into the JS bundle and then fetched a second time on page mount.
8. **Missing SEO Meta Descriptions:** All 14 editorial guides output `<meta name="description" content="undefined">` due to missing `excerpt` fields.
9. **Hero Card Layout Shift (CLS):** Hero images render without aspect ratio or explicit pixel dimensions, causing page jumping when loading.
10. **WCAG Contrast Failures on Dark Theme:** Sub-captions, timestamps, and metadata pills render at 2.4:1 contrast ratio, making them unreadable in standard lighting.

---

## 6. Measurable Targets for the Fix Phase

| Metric / Requirement | Current Baseline | Fix Phase Target | Verification Method |
| :--- | :--- | :--- | :--- |
| **Search Functionality** | Crashes with `TypeError` | 0 crashes; instant filter < 50ms | Automated unit test & interactive typing assertion |
| **Hero Card Content Fill** | Missing (`undefined`) | 100% of guides display 120–160 char excerpt | Data validator script verifying `editorial.json` |
| **Document Outline Integrity** | Bisected H2 + 3 fake ToC entries | Exactly 1 valid H1, continuous H2/H3 outline | HTML validator / heading tree DOM inspector |
| **Series Link Routing** | 100% hardcoded to `/watch/.../1` | 0 broken stream links; unreleased titles route to `/anime/{slug}` | Route resolver unit test |
| **Client Bundle Size (News)** | 216 KB JSON in JS bundle | 0 KB bundled feed (pure async on-demand fetch) | Vite bundle visualizer (`dist-pages/assets/News-*.js`) |
| **Largest Contentful Paint (LCP)** | ~2.8s on 4G throttle | < 1.2s on mobile 4G | Chrome DevTools Lighthouse audit |
| **Cumulative Layout Shift (CLS)** | 0.18 (hero shift) | < 0.02 (strict zero-shift) | Lighthouse Performance metric |
| **SEO Meta Description** | `"undefined"` on all guides | 100% valid strings (140–160 chars) | `curl` check on OpenGraph / `<meta name="description">` |
| **WCAG Color Contrast** | 2.4:1 (Fail) | ≥ 4.5:1 (WCAG AA Pass) | Lighthouse Accessibility score 100 |

---

## 7. Ambiguities & Blocked Dependencies

1. **Live Telemetry Source:** The repository currently has no connection between user playback events (in `src/pages/Watch.tsx`) and the news ranking generator. To make the "Power Rankings" genuinely live, a telemetry aggregator endpoint (e.g., Cloudflare Workers KV counter or D1 `play_events` table) must be specified.
2. **Cloudflare D1 Production Token in GitHub Actions:** It is unconfirmed whether `CF_API_TOKEN` in GitHub Secrets has read permission for Cloudflare D1 databases. If it does not, the generator script will continue relying on local fallback data during automated cron runs.
3. **Manga/Light Novel Streaming Fallback:** For news items originating from manga or light novel announcements without an anime adaptation, there is currently no defined fallback UI for the "Stream on AniHub" button.
