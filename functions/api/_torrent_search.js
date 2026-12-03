// @ts-check

const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const SEARCH_TIMEOUT_MS = 6000;

export const PUBLIC_TRACKERS = [
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.stealth.si:80/announce',
  'wss://tracker.openwebtorrent.com',
  'https://tracker.tamersunion.org:443/announce',
];

function decodeXml(str) {
  return String(str || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

function readTag(block, tag) {
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = block.match(new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)</${escaped}>`, 'i'));
  return m ? decodeXml(m[1]) : '';
}

function buildMagnet(infoHash, title) {
  if (!infoHash) return '';
  const tr = PUBLIC_TRACKERS.map((u) => `&tr=${encodeURIComponent(u)}`).join('');
  return `magnet:?xt=urn:btih:${infoHash.toLowerCase()}&dn=${encodeURIComponent(title || infoHash)}${tr}`;
}

/**
 * Extracts release group, episode number, resolution, and HEVC flag from a torrent title.
 * @param {string} title
 */
export function extractEpisodeMetadata(title) {
  const raw = String(title || '');
  const groupMatch = raw.match(/^\s*\[([^\]]+)\]/);
  const group = groupMatch ? groupMatch[1].trim() : '';

  const qMatch = raw.match(/\b(2160p|4k|1080p|720p|480p)\b/i);
  const quality = qMatch ? qMatch[1].toLowerCase() : '';

  const isHevc = /\b(?:hevc|x265|h\.?265|10bit)\b/i.test(raw);

  // Match common anime episode patterns: "S02E12", " - 08 ", "[08]", "EP08", "第08话"
  let episode = null;
  const epPatterns = [
    /\bS\d{1,2}E(\d{1,4})\b/i,
    /\s-\s(\d{1,4})(?:v\d+)?(?:\s|\[|\(|$)/,
    /\bEP?\s*(\d{1,4})\b/i,
    /第\s*(\d{1,4})\s*[话話集]/,
    /\[(\d{1,4})(?:v\d+)?\]/,
  ];
  for (const re of epPatterns) {
    const m = raw.match(re);
    if (m) {
      const n = parseInt(m[1], 10);
      if (Number.isFinite(n) && n > 0 && n < 2000) {
        episode = n;
        break;
      }
    }
  }

  return { group, episode, quality, isHevc };
}

/**
 * Parses Nyaa.si RSS XML into normalized release objects.
 * @param {string} xml
 */
export function parseNyaaRss(xml) {
  if (!xml || typeof xml !== 'string') return [];
  const items = [];
  const itemMatches = xml.match(/<item\b[\s\S]*?<\/item>/gi) || [];

  for (const block of itemMatches) {
    const title = readTag(block, 'title');
    const torrentUrl = readTag(block, 'link');
    const pageUrl = readTag(block, 'guid');
    const pubDate = readTag(block, 'pubDate');
    const infoHash = readTag(block, 'nyaa:infoHash').toLowerCase();
    const seeders = parseInt(readTag(block, 'nyaa:seeders') || '0', 10) || 0;
    const leechers = parseInt(readTag(block, 'nyaa:leechers') || '0', 10) || 0;
    const size = readTag(block, 'nyaa:size');

    if (!title || !infoHash) continue;
    const meta = extractEpisodeMetadata(title);
    items.push({
      source: 'nyaa',
      title,
      pageUrl,
      torrentUrl,
      infoHash,
      magnet: buildMagnet(infoHash, title),
      seeders,
      leechers,
      size,
      pubDate,
      ...meta,
    });
  }
  return items;
}

/**
 * Parses Mikanani.me RSS XML into normalized release objects.
 * @param {string} xml
 */
export function parseMikanRss(xml) {
  if (!xml || typeof xml !== 'string') return [];
  const items = [];
  const itemMatches = xml.match(/<item\b[\s\S]*?<\/item>/gi) || [];

  for (const block of itemMatches) {
    const title = readTag(block, 'title');
    const pageUrl = readTag(block, 'link');
    const pubDate = readTag(block, 'pubDate');
    const encMatch = block.match(/<enclosure\b[^>]*url="([^"]+)"/i);
    const torrentUrl = encMatch ? decodeXml(encMatch[1]) : '';
    const lenMatch = block.match(/<enclosure\b[^>]*length="(\d+)"/i);
    const bytes = lenMatch ? Number(lenMatch[1]) : Number(readTag(block, 'contentLength') || 0);

    const hashMatch = (torrentUrl || pageUrl).match(/([a-f0-9]{40})/i);
    const infoHash = hashMatch ? hashMatch[1].toLowerCase() : '';
    if (!title || !infoHash) continue;

    const meta = extractEpisodeMetadata(title);
    const size = bytes > 0 ? `${(bytes / (1024 * 1024)).toFixed(1)} MiB` : '';
    items.push({
      source: 'mikan',
      title,
      pageUrl,
      torrentUrl,
      infoHash,
      magnet: buildMagnet(infoHash, title),
      seeders: 0,
      leechers: 0,
      size,
      pubDate,
      ...meta,
    });
  }
  return items;
}

const ENGLISH_SUB_GROUPS = /\b(?:subsplease|erai-raws|toonshub|ember|asw|judas|varyg|dkb|akihitosubs|subs)\b|\[(?:eng|en|multi[- ]?sub)\]/i;

/**
 * Picks the best matching video file index from a multi-file (batch) torrent.
 * @param {Array<{ i?: number, name: string, size?: number }>} files
 * @param {number | null | undefined} ep
 */
export function matchEpisodeFileIndex(files, ep) {
  if (!Array.isArray(files) || files.length === 0) return 0;
  const target = Number(ep);
  if (Number.isFinite(target) && target > 0) {
    const matched = files.find((f) => extractEpisodeMetadata(f?.name || '').episode === target);
    if (matched) return matched.i ?? 0;
  }
  return files[0].i ?? 0;
}

/**
 * Filters and ranks torrent releases for a target episode.
 * @param {ReturnType<typeof parseNyaaRss>} items
 * @param {{ episode?: number | null, preferH264?: boolean, preferredQuality?: string, preferEnglishSub?: boolean }} [options]
 */
export function rankReleasesForEpisode(items, options = {}) {
  const targetEp = options.episode ?? null;
  const preferH264 = options.preferH264 !== false;
  const preferEnglishSub = options.preferEnglishSub !== false;
  const preferredQuality = (options.preferredQuality || '1080p').toLowerCase();

  const filtered = targetEp
    ? items.filter((item) => item.episode === targetEp)
    : items.slice();

  return filtered.sort((a, b) => {
    let scoreA = 0;
    let scoreB = 0;
    if (preferH264) {
      if (!a.isHevc) scoreA += 1000;
      if (!b.isHevc) scoreB += 1000;
    }
    if (preferEnglishSub) {
      if (ENGLISH_SUB_GROUPS.test(a.title || '')) scoreA += 600;
      if (ENGLISH_SUB_GROUPS.test(b.title || '')) scoreB += 600;
    }
    if (a.quality === preferredQuality) scoreA += 300;
    else if (a.quality === '720p') scoreA += 150;
    if (b.quality === preferredQuality) scoreB += 300;
    else if (b.quality === '720p') scoreB += 150;
    scoreA += Math.min(a.seeders || 0, 500);
    scoreB += Math.min(b.seeders || 0, 500);
    return scoreB - scoreA;
  });
}

/**
 * Fetches and parses Nyaa.si RSS search results.
 * @param {string} query
 * @param {{ signal?: AbortSignal }} [options]
 */
export async function searchNyaa(query, options = {}) {
  if (!query) return [];
  const url = `https://nyaa.si/?page=rss&c=1_2&f=0&q=${encodeURIComponent(query)}`;
  const res = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/rss+xml, application/xml, text/xml' },
    signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(SEARCH_TIMEOUT_MS)]) : AbortSignal.timeout(SEARCH_TIMEOUT_MS),
  });
  if (!res.ok) return [];
  return parseNyaaRss(await res.text());
}

/**
 * Fetches and parses Mikanani.me RSS search results.
 * @param {string} query
 * @param {{ signal?: AbortSignal }} [options]
 */
export async function searchMikan(query, options = {}) {
  if (!query) return [];
  const url = `https://mikanani.me/RSS/Search?searchstr=${encodeURIComponent(query)}`;
  const res = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/rss+xml, application/xml, text/xml' },
    signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(SEARCH_TIMEOUT_MS)]) : AbortSignal.timeout(SEARCH_TIMEOUT_MS),
  });
  if (!res.ok) return [];
  return parseMikanRss(await res.text());
}

/**
 * Fetches and parses Mikanani.me RSS feed for a specific Bangumi ID.
 * @param {string | number} bangumiId
 * @param {{ signal?: AbortSignal }} [options]
 */
export async function searchMikanBangumi(bangumiId, options = {}) {
  const id = String(bangumiId || '').trim();
  if (!id) return [];
  const url = `https://mikanani.me/RSS/Bangumi?bangumiId=${encodeURIComponent(id)}`;
  const res = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/rss+xml, application/xml, text/xml' },
    signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(SEARCH_TIMEOUT_MS)]) : AbortSignal.timeout(SEARCH_TIMEOUT_MS),
  });
  if (!res.ok) return [];
  return parseMikanRss(await res.text());
}

/**
 * Queries Nyaa and Mikan in parallel and ranks releases for the requested episode.
 * @param {{ title: string, nativeTitle?: string, mikanId?: string | number, episode?: number | null, preferH264?: boolean, signal?: AbortSignal }} params
 */
export async function searchEpisodeTorrents({
  title,
  nativeTitle = '',
  mikanId = '',
  episode = null,
  preferH264 = true,
  signal,
}) {
  const cleanTitle = String(title || '').trim();
  const cleanNative = String(nativeTitle || '').trim();
  if (!cleanTitle && !cleanNative && !mikanId) return [];
  const query = episode ? `${cleanTitle} ${String(episode).padStart(2, '0')}` : cleanTitle;

  const tasks = [
    cleanTitle ? searchNyaa(query, { signal }).catch(() => []) : Promise.resolve([]),
    cleanTitle ? searchMikan(cleanTitle, { signal }).catch(() => []) : Promise.resolve([]),
    cleanNative && cleanNative !== cleanTitle
      ? searchMikan(cleanNative, { signal }).catch(() => [])
      : Promise.resolve([]),
    mikanId ? searchMikanBangumi(mikanId, { signal }).catch(() => []) : Promise.resolve([]),
  ];

  const results = await Promise.all(tasks);
  const seen = new Set();
  const merged = [];
  for (const list of results) {
    for (const item of list) {
      if (seen.has(item.infoHash)) continue;
      seen.add(item.infoHash);
      merged.push(item);
    }
  }

  const ranked = rankReleasesForEpisode(merged, { episode, preferH264 });
  return ranked.length > 0 ? ranked : rankReleasesForEpisode(merged, { episode: null, preferH264 });
}
