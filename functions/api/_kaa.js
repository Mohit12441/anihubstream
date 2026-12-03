// @ts-check
/**
 * KickAssAnime (https://www.kaa.lt/) Edge Resolver
 *
 * Resolves anime shows, multi-page episode lists, language tracks (ja-JP / en-US),
 * and krussdomi.com HLS + subtitle streams from kaa.lt without any external bridge.
 */

const KAA_BASE = 'https://www.kaa.lt';
const KAA_REFERER = 'https://www.kaa.lt/';
const PLAYER_REFERER = 'https://krussdomi.com/';
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/**
 * Normalize malformed protocol-relative or triple-slash URLs returned by krussdomi.
 * e.g. "//bl.krussdomi.com/..." or "https:///subbl.krussdomi.com/..." -> "https://..."
 * @param {string} raw
 * @returns {string}
 */
export function normalizeKaaUrl(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^https?:\/\/\/+/i.test(trimmed)) {
    return trimmed.replace(/^https?:\/\/\/+/i, 'https://');
  }
  if (trimmed.startsWith('//')) {
    return `https:${trimmed}`;
  }
  if (trimmed.startsWith('/')) {
    return `${KAA_BASE}${trimmed}`;
  }
  return trimmed;
}

/**
 * Decode common HTML entities found inside Astro island props attributes.
 * @param {string} str
 * @returns {string}
 */
export function decodeHtmlEntities(str) {
  if (!str || typeof str !== 'string') return '';
  return str
    .replace(/&quot;/g, '"')
    .replace(/&#34;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&#38;/g, '&');
}

/**
 * Recursively unwrap Astro devalue prop tuples:
 *   [0, value] -> unwrap(value)
 *   [1, array] -> array.map(unwrap)
 * @param {unknown} node
 * @returns {any}
 */
export function unwrapAstroValue(node) {
  if (Array.isArray(node)) {
    if (node.length === 2 && (node[0] === 0 || node[0] === 1)) {
      if (node[0] === 1 && Array.isArray(node[1])) {
        return node[1].map(unwrapAstroValue);
      }
      return unwrapAstroValue(node[1]);
    }
    return node.map(unwrapAstroValue);
  }
  if (node && typeof node === 'object') {
    /** @type {Record<string, any>} */
    const out = {};
    for (const [k, v] of Object.entries(node)) {
      out[k] = unwrapAstroValue(v);
    }
    return out;
  }
  return node;
}

/**
 * Extract and unwrap `<astro-island ... props="...">` JSON from krussdomi player HTML.
 * @param {string} html
 * @returns {Record<string, any> | null}
 */
export function parseAstroProps(html) {
  if (!html || typeof html !== 'string') return null;
  const regex = /<astro-island\b[^>]*\bprops=(?:"([^"]+)"|'([^']+)')/gi;
  let match;
  /** @type {Record<string, any> | null} */
  let fallback = null;

  while ((match = regex.exec(html)) !== null) {
    const rawAttr = match[1] ?? match[2] ?? '';
    if (!rawAttr) continue;
    try {
      const decoded = decodeHtmlEntities(rawAttr);
      const parsed = JSON.parse(decoded);
      const unwrapped = unwrapAstroValue(parsed);
      if (unwrapped && typeof unwrapped === 'object') {
        if (
          unwrapped.manifest ||
          unwrapped.hls ||
          unwrapped.src ||
          Array.isArray(unwrapped.sources)
        ) {
          return unwrapped;
        }
        if (!fallback) fallback = unwrapped;
      }
    } catch {
      // Ignore non-JSON or malformed islands and inspect next
    }
  }
  return fallback;
}

/**
 * Normalize an anime title for fuzzy catalog matching.
 * @param {string} title
 * @returns {string}
 */
export function normalizeKaaTitle(title) {
  if (!title || typeof title !== 'string') return '';
  return title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Score a KAA show candidate against our catalog metadata.
 * @param {Record<string, any>} candidate
 * @param {{ title?: string, nativeTitle?: string, year?: number|string|null, type?: string|null }} query
 * @returns {number}
 */
export function scoreKaaMatch(candidate, { title, nativeTitle, year, type } = {}) {
  if (!candidate) return 0;
  const qNorm = normalizeKaaTitle(title || '');
  const nNorm = normalizeKaaTitle(nativeTitle || '');
  if (!qNorm && !nNorm) return 0;

  const candTitles = [candidate.title, candidate.title_en, candidate.title_original]
    .map(normalizeKaaTitle)
    .filter(Boolean);

  let bestTextScore = 0;
  for (const target of [qNorm, nNorm].filter(Boolean)) {
    const targetTokens = new Set(target.split(' ').filter(Boolean));
    for (const ct of candTitles) {
      if (ct === target) {
        bestTextScore = Math.max(bestTextScore, 100);
        continue;
      }
      if (ct.includes(target) || target.includes(ct)) {
        const ratio = Math.min(ct.length, target.length) / Math.max(ct.length, target.length);
        bestTextScore = Math.max(bestTextScore, Math.round(55 + ratio * 35));
        continue;
      }
      const candTokens = new Set(ct.split(' ').filter(Boolean));
      let intersection = 0;
      for (const tok of targetTokens) {
        if (candTokens.has(tok)) intersection += 1;
      }
      const union = new Set([...targetTokens, ...candTokens]).size || 1;
      const jaccard = intersection / union;
      bestTextScore = Math.max(bestTextScore, Math.round(jaccard * 80));
    }
  }

  let score = bestTextScore;

  // Year bonus / penalty
  const qYear = year ? Number(year) : 0;
  const cYear = candidate.year ? Number(candidate.year) : 0;
  if (qYear > 1950 && cYear > 1950) {
    const diff = Math.abs(qYear - cYear);
    if (diff === 0) score += 15;
    else if (diff === 1) score += 5;
    else if (diff >= 2) score -= 15;
  }

  // Type bonus / penalty
  const qType = (type || '').toLowerCase().trim();
  const cType = (candidate.type || '').toLowerCase().trim();
  if (qType && cType) {
    if (qType === cType) {
      score += 10;
    } else if ((qType === 'movie' && cType === 'tv') || (qType === 'tv' && cType === 'movie')) {
      score -= 15;
    }
  }

  return score;
}

/**
 * Fetch JSON from kaa.lt with standard headers.
 * @param {string} path
 * @param {{ method?: string, body?: string, signal?: AbortSignal }} [opts]
 */
async function fetchKaaJson(path, opts = {}) {
  const url = path.startsWith('http') ? path : `${KAA_BASE}${path}`;
  const res = await fetch(url, {
    method: opts.method || 'GET',
    headers: {
      'User-Agent': USER_AGENT,
      Referer: KAA_REFERER,
      Origin: KAA_BASE,
      Accept: 'application/json',
      ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: opts.body,
    signal: opts.signal,
  });
  if (!res.ok) return null;
  return res.json();
}

/**
 * Search KAA catalog via POST /api/fsearch and pick best matching show.
 * @param {{ title?: string, nativeTitle?: string, year?: number|string|null, type?: string|null, signal?: AbortSignal }} params
 */
export async function searchKaaShow({ title, nativeTitle, year, type, signal } = {}) {
  const queries = [];
  if (title) queries.push(title.trim());
  const stripped = (title || '')
    .replace(/\b(?:season\s*\d+|part\s*\d+|\d+(?:st|nd|rd|th)\s+season)\b/gi, '')
    .replace(/[:\-–]+$/g, '')
    .trim();
  if (stripped && stripped !== title?.trim()) queries.push(stripped);
  if (nativeTitle && nativeTitle !== title) queries.push(nativeTitle.trim());

  let best = null;
  let bestScore = 0;

  for (const q of queries) {
    if (!q) continue;
    const data = await fetchKaaJson('/api/fsearch', {
      method: 'POST',
      body: JSON.stringify({ query: q }),
      signal,
    }).catch(() => null);
    const list = Array.isArray(data?.result) ? data.result : [];
    for (const item of list) {
      const score = scoreKaaMatch(item, { title, nativeTitle, year, type });
      if (score > bestScore) {
        bestScore = score;
        best = item;
      }
    }
    if (bestScore >= 95) break;
  }

  if (!best || bestScore < 60) return null;
  return {
    slug: best.slug,
    title: best.title,
    title_en: best.title_en,
    year: best.year,
    type: best.type,
    locales: Array.isArray(best.locales) ? best.locales : [],
    score: bestScore,
  };
}

/**
 * Find the target episode object on KAA, handling multi-page episode pagination.
 * @param {string} slug
 * @param {number|string} ep
 * @param {string} lang
 * @param {AbortSignal} [signal]
 */
export async function findKaaEpisode(slug, ep, lang = 'ja-JP', signal) {
  const epNum = Number(ep);
  const epStr = String(ep);

  const matchEp = (list) =>
    (list || []).find(
      (item) =>
        Number(item.episode_number) === epNum ||
        String(item.episode_string || '') === epStr,
    ) || null;

  const page1 = await fetchKaaJson(
    `/api/show/${encodeURIComponent(slug)}/episodes?ep=${encodeURIComponent(epStr)}&lang=${encodeURIComponent(lang)}`,
    { signal },
  ).catch(() => null);

  if (!page1) return null;
  const direct = matchEp(page1.result);
  if (direct) return direct;

  const pages = Array.isArray(page1.pages) ? page1.pages : [];
  if (pages.length <= 1) return null;

  const targetPage = pages.find((p) => {
    if (Array.isArray(p.eps) && p.eps.some((n) => Number(n) === epNum)) return true;
    const from = Number(p.from);
    const to = Number(p.to);
    return !Number.isNaN(from) && !Number.isNaN(to) && epNum >= from && epNum <= to;
  });

  if (!targetPage || targetPage.number === page1.current_page) return null;

  const fallbackEp = targetPage.from ?? targetPage.eps?.[0] ?? targetPage.number;
  const pageN = await fetchKaaJson(
    `/api/show/${encodeURIComponent(slug)}/episodes?ep=${encodeURIComponent(String(fallbackEp))}&lang=${encodeURIComponent(lang)}`,
    { signal },
  ).catch(() => null);

  return pageN ? matchEp(pageN.result) : null;
}

/**
 * Resolve a KickAssAnime episode stream + subtitles + thumbnails.
 * @param {{
 *   slug?: string|null,
 *   title?: string,
 *   nativeTitle?: string,
 *   year?: number|string|null,
 *   type?: string|null,
 *   ep?: number|string,
 *   audio?: 'sub'|'dub'|string,
 *   server?: string,
 *   signal?: AbortSignal,
 * }} params
 */
export async function resolveKaaEpisode({
  slug = null,
  title = '',
  nativeTitle = '',
  year = null,
  type = null,
  ep = 1,
  audio = 'sub',
  server = '',
  signal,
} = {}) {
  let resolvedSlug = slug ? String(slug).trim() : '';
  if (!resolvedSlug) {
    const matched = await searchKaaShow({ title, nativeTitle, year, type, signal });
    if (!matched?.slug) return null;
    resolvedSlug = matched.slug;
  }

  // 1. Determine available languages for this show
  const langRes = await fetchKaaJson(
    `/api/show/${encodeURIComponent(resolvedSlug)}/language`,
    { signal },
  ).catch(() => null);
  const locales = Array.isArray(langRes?.result) ? langRes.result : ['ja-JP'];

  const wantDub = String(audio).toLowerCase() === 'dub';
  let targetLang = '';
  if (wantDub) {
    targetLang = locales.find((l) => /^en/i.test(l)) || '';
    if (!targetLang) return null;
  } else {
    targetLang =
      locales.find((l) => /^ja/i.test(l)) ||
      locales.find((l) => !/^en/i.test(l)) ||
      locales[0] ||
      'ja-JP';
  }

  // 2. Locate episode slug across paginated episode list
  const epObj = await findKaaEpisode(resolvedSlug, ep, targetLang, signal);
  if (!epObj?.slug) return null;

  const epSegment = `ep-${epObj.episode_string || ep}-${epObj.slug}`;
  const epData = await fetchKaaJson(
    `/api/show/${encodeURIComponent(resolvedSlug)}/episode/${encodeURIComponent(epSegment)}`,
    { signal },
  ).catch(() => null);

  const rawServers = Array.isArray(epData?.servers) ? epData.servers : [];
  // Filter out DASH (.mpd) servers like BirdStream
  const hlsServers = rawServers.filter((s) => {
    const src = String(s?.src || '');
    const name = String(s?.name || '').toLowerCase();
    const shortName = String(s?.shortName || '').toLowerCase();
    if (!src) return false;
    if (src.includes('type=dash') || name.includes('birdstream') || shortName === 'bds') {
      return false;
    }
    return true;
  });

  if (hlsServers.length === 0) return null;

  // Order servers by user hint or default preference (VidStreaming first, then CatStream)
  const hint = String(server || '').toLowerCase();
  const orderedServers = [...hlsServers].sort((a, b) => {
    const an = `${a.name} ${a.shortName}`.toLowerCase();
    const bn = `${b.name} ${b.shortName}`.toLowerCase();
    if (hint && hint !== 'auto') {
      const aMatch = an.includes(hint) ? 1 : 0;
      const bMatch = bn.includes(hint) ? 1 : 0;
      if (aMatch !== bMatch) return bMatch - aMatch;
    }
    const rank = (n) => (n.includes('vidstreaming') ? 2 : n.includes('catstream') ? 1 : 0);
    return rank(bn) - rank(an);
  });

  for (const srv of orderedServers) {
    try {
      const embedUrl = normalizeKaaUrl(srv.src);
      const htmlRes = await fetch(embedUrl, {
        headers: {
          'User-Agent': USER_AGENT,
          Referer: KAA_REFERER,
        },
        signal,
      });
      if (!htmlRes.ok) continue;
      const html = await htmlRes.text();
      const props = parseAstroProps(html);
      if (!props) continue;

      const rawStream =
        props.manifest ||
        props.hls ||
        props.src ||
        (Array.isArray(props.sources) && props.sources[0]?.src) ||
        '';
      const streamUrl = normalizeKaaUrl(rawStream);
      if (!streamUrl) continue;

      const rawSubs = Array.isArray(props.subtitles) ? props.subtitles : [];
      const subtitles = rawSubs
        .map((sub, idx) => {
          const subUrl = normalizeKaaUrl(sub?.src || sub?.url || '');
          if (!subUrl) return null;
          const langCode = String(sub?.language || sub?.lang || 'en').trim();
          const label = String(sub?.name || sub?.label || langCode || `Track ${idx + 1}`).trim();
          return {
            url: subUrl,
            lang: langCode,
            label,
            default: /^en/i.test(langCode) || /english/i.test(label),
          };
        })
        .filter(Boolean);

      const thumbnails = normalizeKaaUrl(props.thumbnails || props.preview || '');

      return {
        streamUrl,
        referer: PLAYER_REFERER,
        subtitles,
        thumbnails: thumbnails || null,
        quality: '1080p',
        serverName: srv.name || 'VidStreaming',
        shortName: srv.shortName || 'VDS',
        resolvedSlug,
        lang: targetLang,
        audio: wantDub ? 'dub' : 'sub',
        servers: hlsServers.map((s) => ({
          name: s.name,
          shortName: s.shortName,
        })),
      };
    } catch {
      // Try next HLS server
    }
  }

  return null;
}
