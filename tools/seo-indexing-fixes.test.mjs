import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { onRequest as middlewareOnRequest } from '../functions/_middleware.js';
import { onRequestGet as sitemapOnRequestGet } from '../functions/sitemap.xml.js';

const ROOT = process.cwd();

if (typeof globalThis.HTMLRewriter === 'undefined') {
  globalThis.HTMLRewriter = class MockHTMLRewriter {
    constructor() {
      this._handlers = [];
    }
    on(selector, handler) {
      this._handlers.push({ selector, handler });
      return this;
    }
    async transform(response) {
      let html = await response.text();
      for (const { selector, handler } of this._handlers) {
        if (!handler?.element) continue;
        const el = {
          setInnerContent(val) {
            if (selector === 'title') {
              html = html.replace(/<title>[\s\S]*?<\/title>/, `<title>${val}</title>`);
            } else if (selector === '#root') {
              html = html.replace(/<div id="root">[\s\S]*?<\/div>/, `<div id="root">${val}</div>`);
            }
          },
          setAttribute() {},
          append(val) {
            if (selector === 'head') {
              html = html.replace('</head>', `${val}</head>`);
            }
          },
        };
        handler.element(el);
      }
      return new Response(html, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    }
  };
}

function makeMockAssets(extraFiles = {}) {
  const editorial = fs.readFileSync(path.join(ROOT, 'public/editorial.json'), 'utf8');
  const newsFeed = fs.readFileSync(path.join(ROOT, 'public/news-feed.json'), 'utf8');
  const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

  const files = {
    '/editorial.json': editorial,
    '/news-feed.json': newsFeed,
    ...extraFiles,
  };

  return {
    async fetch(req) {
      const url = req instanceof URL ? req : new URL(typeof req === 'string' ? req : req.url);
      if (files[url.pathname]) {
        return new Response(files[url.pathname], {
          status: 200,
          headers: { 'content-type': 'application/json; charset=utf-8' },
        });
      }
      return new Response(indexHtml, {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    },
  };
}

function makeMockDb() {
  return {
    prepare(sql) {
      return {
        bind(...args) {
          this._args = args;
          return this;
        },
        async first() {
          if (sql.includes('FROM anime WHERE id =')) {
            return {
              id: 'aho-girl',
              title: 'AHO-GIRL',
              native: 'アホガール',
              year: 2017,
              kind: 'TV',
              rating: 6.4,
              episode_total: 12,
              synopsis: 'Yoshiko Hanabatake is an idiot beyond all belief.',
              key_art: 'https://example.com/aho.jpg',
              art: 'https://example.com/aho.jpg',
            };
          }
          if (sql.includes('FROM episode')) {
            return {
              title: "She's Here! Aho Girl!",
              synopsis: 'Episode 1 synopsis.',
              airdate: '2017-07-04',
              thumb: 'https://example.com/aho-ep1.jpg',
            };
          }
          return null;
        },
        async all() {
          if (sql.includes('FROM anime ORDER BY id ASC')) {
            return { results: [{ id: 'aho-girl', added_at: '2026-11-30', episode_total: 12 }] };
          }
          return { results: [] };
        },
      };
    },
  };
}

test('Watch route emits VideoObject JSON-LD for Google Video Indexing', async () => {
  const assets = makeMockAssets();
  const db = makeMockDb();
  const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

  const res = await middlewareOnRequest({
    request: new Request('https://anihubstream.com/watch/aho-girl/1'),
    env: { ASSETS: assets, ANIHUB: db },
    next: async () => new Response(indexHtml, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }),
  });

  assert.equal(res.status, 200);
  const html = await res.text();
  const match = html.match(/<script type="application\/ld\+json" id="page-schema">([\s\S]*?)<\/script>/);
  assert.ok(match, 'page-schema JSON-LD should be injected');

  const schema = JSON.parse(match[1]);
  const videoObj = schema['@graph'].find((n) => n['@type'] === 'VideoObject');
  assert.ok(videoObj, 'VideoObject must be present in @graph for /watch/*');
  assert.equal(videoObj.uploadDate, '2017-07-04T00:00:00+00:00');
  assert.equal(videoObj.embedUrl, 'https://anihubstream.com/embed/aho-girl/1');
  assert.equal(videoObj.contentUrl, 'https://anihubstream.com/watch/aho-girl/1');
  assert.ok(Array.isArray(videoObj.thumbnailUrl) && videoObj.thumbnailUrl.length > 0);
});

test('News route serves real article content, real dates, and returns 404 for unknown slugs', async () => {
  const assets = makeMockAssets();
  const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

  const okRes = await middlewareOnRequest({
    request: new Request('https://anihubstream.com/news/weekly-anime-power-rankings-top-trending'),
    env: { ASSETS: assets },
    next: async () => new Response(indexHtml, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }),
  });
  assert.equal(okRes.status, 200);
  const okHtml = await okRes.text();
  assert.ok(!okHtml.includes('2026-11-25T10:00:00+00:00'), 'must not hardcode 2026-11-25 datePublished');
  assert.ok(!okHtml.includes('Read full episode guides, seasonal release calendars, and character deep-dives'), 'must not serve 2-sentence boilerplate');
  assert.ok(okHtml.includes('<article>'), 'must render real <article> content');

  const notFoundRes = await middlewareOnRequest({
    request: new Request('https://anihubstream.com/news/non-existent-slug-9999'),
    env: { ASSETS: assets },
    next: async () => new Response(indexHtml, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }),
  });
  assert.equal(notFoundRes.status, 404, 'unknown /news/* slug must return 404 instead of Soft 404');
  const nfHtml = await notFoundRes.text();
  assert.ok(nfHtml.includes('noindex'), '404 page must include noindex');
});

test('sitemap.xml.js excludes dead spring-2026 slug and includes real editorial slugs', async () => {
  const res = await sitemapOnRequestGet({
    request: new Request('https://anihubstream.com/sitemap.xml'),
    env: { ANIHUB: makeMockDb() },
  });
  assert.equal(res.status, 200);
  const xml = await res.text();
  assert.ok(!xml.includes('spring-2026-anime-season-guide'), 'dead news slug must be removed');
  assert.ok(xml.includes('weekly-anime-power-rankings-top-trending'), 'real editorial slug must be present');
  assert.ok(xml.includes('https://anihubstream.com/anime/aho-girl'), 'anime URL must be present');
});

test('AnimeDetail and Watch preserve server-injected SEO tags while loading', () => {
  const animeDetailSrc = fs.readFileSync(path.join(ROOT, 'src/pages/AnimeDetail.tsx'), 'utf8');
  const watchSrc = fs.readFileSync(path.join(ROOT, 'src/pages/Watch.tsx'), 'utf8');
  assert.ok(!animeDetailSrc.includes("'Anime Details | AniHubStream'"), 'AnimeDetail must not overwrite title while loading');
  assert.ok(!watchSrc.includes("'Watch Anime Free | AniHubStream'"), 'Watch must not overwrite title while loading');
});
