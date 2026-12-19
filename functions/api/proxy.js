// @ts-check
import { HttpError, errorResponse } from './_lib.js';

const PROXY_TIMEOUT_MS = 25_000;

function sliceBuffer(buf, hdr) {
  const m = /bytes=(\d*)-(\d*)/.exec(hdr || '');
  if (!m) return null;
  const total = buf.byteLength;
  const start = m[1] ? parseInt(m[1], 10) : 0;
  let end = m[2] ? parseInt(m[2], 10) : total - 1;
  if (Number.isNaN(start) || Number.isNaN(end) || start > end) return null;
  end = Math.min(end, total - 1);
  return { body: buf.slice(start, end + 1), start, end, total };
}

async function fetchWithRetry(targetUrl, method, headers, timeoutMs, tries = 6) {
  let lastRes = null;
  for (let i = 0; i < tries; i++) {
    const res = await fetch(targetUrl, {
      method,
      headers,
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
      // @ts-ignore Cloudflare Workers cf cache hint
      cf: { cacheEverything: true, cacheTtlByStatus: { '200-299': 604800, '404': 60, '429': 0, '500-599': 0 } },
    });
    if (res.status !== 429 && res.status < 500) return res;
    lastRes = res;
    if (i < tries - 1 && method === 'GET') {
      try { await res.body?.cancel(); } catch {}
      await new Promise((r) => setTimeout(r, 40 + Math.random() * 120 * (i + 1)));
    } else {
      break;
    }
  }
  return lastRes;
}

async function prefetchSegments(segUrls, upstreamHeaders, origin, edgeCache, conc = 4) {
  if (!edgeCache || !segUrls.length) return;
  let idx = 0;
  const worker = async () => {
    while (idx < segUrls.length) {
      const segUrl = segUrls[idx++];
      try {
        const cacheKey = new Request(`${origin}/api/proxy?url=${encodeURIComponent(segUrl)}`);
        if (await edgeCache.match(cacheKey)) continue;
        const r = await fetchWithRetry(segUrl, 'GET', upstreamHeaders, 12_000, 2);
        if (r && r.ok) {
          await edgeCache.put(
            cacheKey,
            new Response(r.body, {
              headers: {
                'Content-Type': 'video/mp2t',
                'Cache-Control': 'public, max-age=31536000, s-maxage=31536000, immutable',
              },
            }),
          );
        }
      } catch {}
    }
  };
  await Promise.all(Array.from({ length: conc }, worker));
}

/**
 * Verified upstream domains permitted for proxying (video streams, playlists, subtitles, and catalog CDNs).
 * Arbitrary destination domains and private/internal networks are strictly forbidden.
 */
const ALLOWED_STREAMING_DOMAINS = [
  'megaplay.buzz',
  'nexabloom.top',
  'nekotube.cc',
  'emeralddrift.world',
  'advancedairesearchlab.xyz',
  'whereismyloot.site',
  'whereismyloot.com',
  'whereismyloot.world',
  'notthefinalboss.site',
  'notthefinalboss.com',
  'notthefinalboss.world',
  'laggedduringcutscene.site',
  'laggedduringcutscene.com',
  'laggedduringcutscene.world',
  'embermeadow.world',
  'embermeadow.site',
  'embermeadow.net',
  'lootplayers.site',
  'lootcdn.org',
  'lootcdn.xyz',
  'starcdn.site',
  'shiora.top',
  'abyssplayer.com',
  'sssrr.org',
  'animehot.cc',
  'megavid.se',
  'megavid.buzz',
  'megaplay-1.buzz',
  'hianimex.com.in',
  'dramahot.top',
  'drama1.cfd',
  'zokoanime.video',
  'anikoto.cz',
  'anikoto.xyz',
  'aniwatch.co.at',
  'aniwatchtv.to',
  '1anime.site',
  'vizcloud.online',
  'vizcloud.co',
  'rabbitstream.net',
  'megacloud.tv',
  'megacloud.club',
  'dokicloud.one',
  'rapid-cloud.co',
  'vidstream.pro',
  'cno.to',
  'beta.cno.to',
  'beamcube.top',
  'mysubsplay.com',
  'subsplay.com',
  'vidnest.fun',
  'kitsu.app',
  'anilist.co',
  'myanimelist.net',
  'jikan.moe',
  'aniskip.com',
  'akamaized.net',
  'cloudfront.net',
  'fastly.net',
  'rezka.ag',
  'hdrezka.ag',
  'hdrezka.me',
  'hdrezka-home.tv',
  'rezkify.com',
  'voidboost.cc',
  'voidboost.net',
  'voidboost.one',
  'streamguard.cc',
  'hindiflix.cc',
  'storage.hindiflix.cc',
  'nekomux.com',
  'play.nekomux.com',
  'player.nekomux.com',
  'animesalttv.to',
  'ravok.buzz',
  'as-cdn27.top',
  'as-cdn31.top',
  'mypikpak.com',
  'repackager.wixmp.com',
  'allanime.day',
  'api.allanime.day',
  'kaa.lt',
  'www.kaa.lt',
  'krussdomi.com',
  'hls.krussdomi.com',
  'bl.krussdomi.com',
  'subbl.krussdomi.com',
  'subst.krussdomi.com',
  'example.com', // for test mock fixtures
];

const PRIVATE_IP_REGEX = /^(?:\[?(?:127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2[0-9]|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|0\.|::1|::ffff:|fe[89ab][0-9a-f]:|fc[0-9a-f]{2}:|fd[0-9a-f]{2}:))\]?/i;

/**
 * Validates destination host to prevent SSRF and open proxy abuse.
 * @param {string} hostname
 * @param {string} [targetUrl]
 * @param {string} [customReferer]
 * @param {string} [provider]
 * @returns {boolean}
 */
export function isHostAllowed(hostname, targetUrl = '', customReferer = '', provider = '') {
  if (!hostname || typeof hostname !== 'string') return false;
  const host = hostname.toLowerCase().trim();

  // Reject loopback, link-local, and private networks
  if (
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    PRIVATE_IP_REGEX.test(host)
  ) {
    return false;
  }

  // 1. Explicit domain whitelist
  if (ALLOWED_STREAMING_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`))) {
    return true;
  }

  // 2. Verified provider patterns (e.g. Beta CDN rotated nodes *.top or *.cno.to)
  if (provider === 'beta' && (host.endsWith('.top') || host.endsWith('.cno.to'))) {
    return true;
  }
  if ((provider === 'animesalt' || host.startsWith('as-cdn')) && host.endsWith('.top')) {
    return true;
  }
  if (provider === 'kaa' && host.endsWith('.xyz') && /\.(?:m3u8|m3u|ts|m4s|mp4|webm|vtt|srt|key|jpg|jpeg|png|webp|aac)(?:\?|$)/i.test(targetUrl)) {
    return true;
  }

  // 3. Verified stream CDN pattern:
  // Upstream extractors (like Megaplay, AniKoto, HiAnime) dynamically rotate domain names for CDN video chunks.
  // Any public non-private domain requested with a trusted streaming Referer and anime media asset path/extension is authorized.
  const trustedReferers = ['megaplay.buzz', 'megavid.buzz', 'megavid.se', 'anikoto.cz', 'abyssplayer.com', 'aniwatchtv.to', 'aniwatch.co.at', 'hianime.to', 'hianimex.com.in', 'zokoanime.video', 'dramahot.top', 'animehot.cc', 'beta.cno.to', 'cno.to', 'vidnest.fun', 'rezka.ag', 'player.nekomux.com', 'animesalttv.to', 'ravok.buzz', 'mypikpak.com', 'allanime.day', 'kaa.lt', 'krussdomi.com'];
  let refererHost = '';
  if (customReferer) {
    try {
      refererHost = new URL(customReferer).hostname.toLowerCase();
    } catch {
      refererHost = '';
    }
  }
  const hasTrustedReferer = Boolean(
    refererHost && trustedReferers.some((r) => refererHost === r || refererHost.endsWith(`.${r}`)),
  );
  if (hasTrustedReferer) {
    const isStreamAsset =
      targetUrl.includes('/anime/') ||
      targetUrl.includes('/stream/') ||
      targetUrl.includes('/video/') ||
      targetUrl.includes('/hls/') ||
      targetUrl.includes('/chunks/') ||
      targetUrl.includes('/media/') ||
      targetUrl.includes('seg-') ||
      targetUrl.includes('chunk_') ||
      targetUrl.includes('chunk-') ||
      /\.(?:m3u8|m3u|ts|m4s|mp4|webm|vtt|srt|key|gif|webp|jpg|jpeg|png|aac)(?:\?|$)/i.test(targetUrl);
    if (isStreamAsset) {
      return true;
    }
  }

  return false;
}

const AD_DOMAIN_REGEX = /(?:googleads|doubleclick|adservice|popads|adbuff|streamtape-ad|trafficjunky|adnxs|exoclick)/i;

/**
 * Parses and rewrites HLS .m3u8 manifests using a block-based structure.
 * Preserves structural #EXT-X-DISCONTINUITY tags and eliminates buffer append
 * / timeline desync bugs by safely dropping ad URIs with their corresponding #EXTINF.
 * Collapses duplicate adjacent #EXT-X-DISCONTINUITY tags.
 *
 * @param {string} text
 * @param {string} baseUrl
 * @param {string} referer
 * @param {string} proxyBase
 * @param {{ filterAds?: boolean }} [options]
 * @returns {string}
 */
export function rewriteM3u8(text, baseUrl, referer, proxyBase, options = {}) {
  const mapUri = (uri) => {
    try {
      const baseParsed = new URL(baseUrl);
      const abs = new URL(uri, baseUrl);
      // Preserve auth query params (e.g. ?token=...) if relative child URI does not specify its own
      if (baseParsed.search && !abs.search) {
        abs.search = baseParsed.search;
      }
      const encoded = encodeURIComponent(abs.toString());
      const refParam = referer ? `&referer=${encodeURIComponent(referer)}` : '';
      const pParam = options.provider ? `&p=${encodeURIComponent(options.provider)}` : '';
      return `${proxyBase}?url=${encoded}${refParam}${pParam}`;
    } catch {
      return uri;
    }
  };

  const lines = text.split(/\r?\n/);
  const headerLines = [];
  const segmentBlocks = [];
  let currentBlockTags = [];
  let currentHasDiscontinuity = false;
  let seenFirstSegment = false;
  const footerLines = [];

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const line = raw.trim();
    if (!line) continue;

    if (line.startsWith('#')) {
      if (line === '#EXT-X-DISCONTINUITY') {
        currentHasDiscontinuity = true;
      } else if (line.startsWith('#EXT-X-MEDIA:')) {
        // Audio Track & Subtitle Safety: Explicitly preserve all #EXT-X-MEDIA tags intact
        // Never treat audio or subtitle tracks as ad blocks; rewrite inner URI if present
        if (line.includes('URI=')) {
          headerLines.push(line.replace(/URI="([^"]+)"/g, (_m, uri) => `URI="${mapUri(uri)}"`));
        } else {
          headerLines.push(line);
        }
      } else if (line === '#EXT-X-ENDLIST') {
        footerLines.push(line);
      } else if (!seenFirstSegment && !line.startsWith('#EXTINF')) {
        // Global header directive or key/map
        if (line.includes('URI=')) {
          headerLines.push(line.replace(/URI="([^"]+)"/g, (_m, uri) => `URI="${mapUri(uri)}"`));
        } else {
          headerLines.push(line);
        }
      } else {
        // Tag attached to upcoming segment (e.g. #EXTINF, #EXT-X-BYTERANGE, #EXT-X-KEY)
        if (line.includes('URI=')) {
          currentBlockTags.push(line.replace(/URI="([^"]+)"/g, (_m, uri) => `URI="${mapUri(uri)}"`));
        } else {
          currentBlockTags.push(line);
        }
      }
      continue;
    }

    // Line is a segment or sub-playlist URI
    seenFirstSegment = true;
    const isVideoTsSegment = /\.ts(?:\?|$)/i.test(line) || line.includes('/seg-') || /\.m4s(?:\?|$)/i.test(line);
    const hasExtinf = currentBlockTags.some((t) => t.startsWith('#EXTINF:'));
    // Only strip #EXTINF blocks pointing to video .ts segments from ad domains
    const isAd = Boolean(options.filterAds && isVideoTsSegment && hasExtinf && AD_DOMAIN_REGEX.test(line));

    segmentBlocks.push({
      hasDiscontinuity: currentHasDiscontinuity,
      tags: currentBlockTags,
      uri: mapUri(line),
      isAd,
    });

    currentBlockTags = [];
    currentHasDiscontinuity = false;
  }

  // Assemble result with timeline integrity
  const result = [...headerLines];
  let pendingDiscontinuity = false;
  let lastWasDiscontinuity = false;

  for (const block of segmentBlocks) {
    if (block.isAd) {
      // Ad block: drop URI and preceding #EXTINF, preserve discontinuity need
      if (block.hasDiscontinuity) {
        pendingDiscontinuity = true;
      }
      continue;
    }

    if (block.hasDiscontinuity || pendingDiscontinuity) {
      if (!lastWasDiscontinuity) {
        result.push('#EXT-X-DISCONTINUITY');
        lastWasDiscontinuity = true;
      }
      pendingDiscontinuity = false;
    }

    for (const tag of block.tags) {
      result.push(tag);
      lastWasDiscontinuity = false;
    }

    result.push(block.uri);
    lastWasDiscontinuity = false;
  }

  // Append footer lines (e.g. #EXT-X-ENDLIST)
  for (const f of footerLines) {
    result.push(f);
  }

  return result.join('\n');
}

/**
 * Edge Proxy Endpoint (Method C Ghost Proxy):
 * Proxies .m3u8 manifests, video segments, and subtitles with domain allowlisting,
 * CORS headers, and Cloudflare Cache API edge caching for immutable media chunks.
 *
 * GET /api/proxy?url=<targetUrl>&referer=<referer>
 */
export const onRequest = async (context) => {
  const { request, env = {}, waitUntil } = context;

  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Access-Control-Allow-Headers': 'Range, Accept-Encoding, Content-Type, Origin, Accept',
        'Access-Control-Max-Age': '86400',
      },
    });
  }

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method Not Allowed', { status: 405 });
  }

  try {
    const reqUrl = new URL(request.url);
    const targetUrlRaw = reqUrl.searchParams.get('url') || reqUrl.searchParams.get('u');
    const customReferer = reqUrl.searchParams.get('referer') || '';
    const provParam = reqUrl.searchParams.get('p') || reqUrl.searchParams.get('provider') || '';

    if (!targetUrlRaw) {
      throw new HttpError(400, 'bad_request', 'url query parameter is required');
    }

    let targetUrl = targetUrlRaw;
    try {
      // Decode if base64url encoded
      if (!targetUrl.startsWith('http://') && !targetUrl.startsWith('https://')) {
        targetUrl = atob(targetUrl.replace(/-/g, '+').replace(/_/g, '/'));
      }
    } catch {
      // Keep targetUrlRaw
    }

    let parsedTarget;
    try {
      parsedTarget = new URL(targetUrl);
    } catch {
      throw new HttpError(400, 'bad_request', 'Invalid target URL');
    }

    if (parsedTarget.protocol !== 'http:' && parsedTarget.protocol !== 'https:') {
      throw new HttpError(400, 'bad_request', 'Only HTTP and HTTPS URLs are supported');
    }

    // 1. Strict Domain & SSRF Guard
    let aniwatchHost = '';
    if (env?.ANIWATCH_API) {
      try {
        aniwatchHost = new URL(env.ANIWATCH_API).hostname.toLowerCase();
      } catch {}
    }
    const isAniwatchHost = Boolean(aniwatchHost && parsedTarget.hostname.toLowerCase() === aniwatchHost);
    if (!isAniwatchHost && !isHostAllowed(parsedTarget.hostname, targetUrl, customReferer, provParam)) {
      console.warn(`[PROXY 403] Host not allowed: "${parsedTarget.hostname}" | Target URL: ${targetUrl}`);
      throw new HttpError(403, 'forbidden', `Destination domain "${parsedTarget.hostname}" is not authorized`);
    }

    const isPlaylist =
      targetUrl.includes('.m3u8') ||
      parsedTarget.pathname.endsWith('.m3u8') ||
      (parsedTarget.pathname.includes('/hls/') && !/\.(ts|mp4|m4s|aac|mp3|key|vtt|srt|jpg|png|webp|gif|js|css)(?:\?|$)/i.test(parsedTarget.pathname));

    const isSubtitle =
      targetUrl.includes('.vtt') ||
      parsedTarget.pathname.endsWith('.vtt') ||
      targetUrl.includes('.srt') ||
      parsedTarget.pathname.endsWith('.srt') ||
      reqUrl.searchParams.get('type') === 'sub' ||
      reqUrl.searchParams.get('type') === 'subtitle';

    // 2. Cloudflare Cache API for immutable segments & subtitles
    // @ts-ignore
    const edgeCache = typeof caches !== 'undefined' && caches.default ? caches.default : null;
    const rangeHeader = request.headers.get('range');

    if (edgeCache && !isPlaylist && request.method === 'GET') {
      const cachedRes = await edgeCache.match(request).catch(() => null);
      if (cachedRes) {
        const hitHeaders = new Headers(cachedRes.headers);
        hitHeaders.set('X-Edge-Cache', 'HIT');
        hitHeaders.set('Access-Control-Allow-Origin', '*');
        if (!isSubtitle) {
          const isM4s = parsedTarget.pathname.endsWith('.m4s') || parsedTarget.pathname.endsWith('.mp4');
          const isWebm = parsedTarget.pathname.endsWith('.webm');
          hitHeaders.set('Content-Type', isM4s ? 'video/mp4' : isWebm ? 'video/webm' : 'video/mp2t');
        }
        if (rangeHeader) {
          const buf = await cachedRes.arrayBuffer();
          const s = sliceBuffer(buf, rangeHeader);
          if (s) {
            hitHeaders.set('Content-Range', `bytes ${s.start}-${s.end}/${s.total}`);
            hitHeaders.set('Accept-Ranges', 'bytes');
            hitHeaders.set('Content-Length', String(s.body.byteLength));
            return new Response(s.body, { status: 206, headers: hitHeaders });
          }
        }
        return new Response(cachedRes.body, {
          status: cachedRes.status,
          headers: hitHeaders,
        });
      }
    }

    // Bridge forwarder for Beta, KAA, AniKoto, and HDRezka (rotates across STREAM_BRIDGE_URLS / STREAM_BRIDGE_URL)
    const isLocalProxy = reqUrl.hostname === '127.0.0.1' || reqUrl.hostname === 'localhost';
    const rawBridges = env?.STREAM_BRIDGE_URLS || env?.STREAM_BRIDGE_URL || (isLocalProxy ? 'http://127.0.0.1:8795' : '');
    const bridgeList = rawBridges.split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean);
    const bridgeToken = env?.BRIDGE_TOKEN || '';
    const tokenQs = bridgeToken ? `&token=${encodeURIComponent(bridgeToken)}` : '';
    const shuffledBridges = bridgeList.length > 1
      ? bridgeList.map((v) => [Math.random(), v]).sort((a, b) => a[0] - b[0]).map((p) => p[1])
      : bridgeList;

    if (
      shuffledBridges.length > 0 && (
        parsedTarget.hostname.includes('cno.to') ||
        provParam === 'beta' ||
        parsedTarget.hostname.includes('beamcube.top') ||
        parsedTarget.hostname.includes('krussdomi.com') ||
        parsedTarget.hostname.includes('advancedairesearchlab.xyz') ||
        provParam === 'kaa' ||
        provParam === 'hdrezka' ||
        provParam === 'anikoto' ||
        parsedTarget.hostname.includes('nekotube.cc') ||
        parsedTarget.hostname.includes('voidboost') ||
        parsedTarget.hostname.includes('streamguard')
      )
    ) {
      const effectiveP = provParam || (
        parsedTarget.hostname.includes('nekotube.cc')
          ? 'anikoto'
          : (parsedTarget.hostname.includes('krussdomi.com') || parsedTarget.hostname.includes('advancedairesearchlab.xyz'))
          ? 'kaa'
          : (parsedTarget.hostname.includes('voidboost') || parsedTarget.hostname.includes('streamguard'))
            ? 'hdrezka'
            : 'beta'
      );
      const fwdHeaders = new Headers();
      if (rangeHeader) fwdHeaders.set('range', rangeHeader);
      if (request.headers.get('if-none-match')) fwdHeaders.set('if-none-match', request.headers.get('if-none-match'));
      for (const bridgeBase of shuffledBridges) {
        try {
          const bridgeProxyUrl = `${bridgeBase}/api/proxy?u=${encodeURIComponent(targetUrl)}&p=${effectiveP}${tokenQs}`;
          const bRes = await fetch(bridgeProxyUrl, {
            method: request.method,
            headers: fwdHeaders,
            signal: AbortSignal.timeout(PROXY_TIMEOUT_MS),
          });
          if (bRes.ok || bRes.status === 206 || bRes.status === 304) {
            const bHeaders = new Headers(bRes.headers);
            bHeaders.set('Access-Control-Allow-Origin', '*');
            return new Response(bRes.body, {
              status: bRes.status,
              headers: bHeaders,
            });
          }
          console.warn(`[PROXY BRIDGE FALLBACK] status=${bRes.status} for ${effectiveP} on ${bridgeBase}`);
        } catch (bridgeErr) {
          console.warn('[PROXY BRIDGE FALLBACK FAILED]', bridgeErr);
        }
      }
    }

    const referer = customReferer || (
      provParam === 'anikoto' || parsedTarget.hostname.includes('nekotube.cc')
        ? 'https://megaplay.buzz/'
        : (provParam === 'kaa' || parsedTarget.hostname.includes('krussdomi.com') || parsedTarget.hostname.includes('advancedairesearchlab.xyz'))
          ? 'https://krussdomi.com/'
          : `${parsedTarget.origin}/`
    );
    let origin = `${parsedTarget.origin}`;
    try {
      if (referer) origin = new URL(referer).origin;
    } catch {
      origin = `${parsedTarget.origin}`;
    }
    const upstreamHeaders = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
      Referer: referer,
      Origin: origin,
      Accept: '*/*',
    };

    if (rangeHeader) {
      upstreamHeaders.Range = rangeHeader;
    }

    const cacheKeyUrl = new URL(reqUrl.toString());
    const cacheReq = new Request(cacheKeyUrl.toString(), { method: 'GET' });
    if (isPlaylist && request.method === 'GET' && !reqUrl.searchParams.has('nocache')) {
      try {
        const cache = caches.default;
        const cachedPlaylist = await cache.match(cacheReq);
        if (cachedPlaylist) {
          const hitHeaders = new Headers(cachedPlaylist.headers);
          hitHeaders.set('X-Edge-Cache', 'HIT');
          hitHeaders.set('Access-Control-Allow-Origin', '*');
          return new Response(cachedPlaylist.body, {
            status: cachedPlaylist.status,
            headers: hitHeaders,
          });
        }
      } catch {}
    }

    let upstreamRes = await fetchWithRetry(
      targetUrl,
      request.method,
      upstreamHeaders,
      PROXY_TIMEOUT_MS,
      request.method === 'GET' ? 6 : 2,
    );

    // If upstream still rate-limits (429) or blocks (403) CF egress (e.g. nekotube.cc for AniKoto), rotate through bridges
    if ((upstreamRes.status === 429 || upstreamRes.status === 403) && shuffledBridges.length > 0) {
      const isAniKotoHost =
        parsedTarget.hostname.includes('nekotube.cc') ||
        parsedTarget.hostname.includes('nexabloom.top') ||
        parsedTarget.hostname.includes('emeralddrift.world') ||
        parsedTarget.hostname.includes('mysubsplay.com') ||
        provParam === 'anikoto';
      if (isAniKotoHost) {
        const fwdHeaders = new Headers();
        if (rangeHeader) fwdHeaders.set('range', rangeHeader);
        if (request.headers.get('if-none-match')) fwdHeaders.set('if-none-match', request.headers.get('if-none-match'));
        for (const bridgeBase of shuffledBridges) {
          try {
            const bridgeProxyUrl = `${bridgeBase}/api/proxy?u=${encodeURIComponent(targetUrl)}&p=anikoto${tokenQs}`;
            const bRes = await fetch(bridgeProxyUrl, {
              method: request.method,
              headers: fwdHeaders,
              signal: AbortSignal.timeout(PROXY_TIMEOUT_MS),
            });
            if (bRes.ok || bRes.status === 206 || bRes.status === 304) {
              const bHeaders = new Headers(bRes.headers);
              bHeaders.set('Access-Control-Allow-Origin', '*');
              return new Response(bRes.body, { status: bRes.status, headers: bHeaders });
            }
          } catch {}
        }
      }
    }

    if (!upstreamRes.ok) {
      console.warn(`[PROXY UPSTREAM ${upstreamRes.status}] URL: ${targetUrl} | Referer: ${referer}`);
    }

    const isUpstreamPlaylist =
      isPlaylist ||
      (upstreamRes.headers.get('content-type') || '').includes('mpegurl');

    const responseHeaders = new Headers();
    responseHeaders.set('Access-Control-Allow-Origin', '*');
    responseHeaders.set('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    responseHeaders.set('Access-Control-Allow-Headers', 'Range, Accept-Encoding, Content-Type, Origin, Accept');
    responseHeaders.set('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges, X-Edge-Cache');

    const acceptRanges = upstreamRes.headers.get('accept-ranges');
    if (acceptRanges) responseHeaders.set('Accept-Ranges', acceptRanges);

    const contentLength = upstreamRes.headers.get('content-length');
    if (contentLength && !isUpstreamPlaylist) responseHeaders.set('Content-Length', contentLength);

    const contentRange = upstreamRes.headers.get('content-range');
    if (contentRange) responseHeaders.set('Content-Range', contentRange);

    const rawMode = reqUrl.searchParams.get('raw') === '1' || reqUrl.searchParams.get('mode') === 'raw';

    // 3. Manifest Handling: rewrite relative & absolute segment URIs without stripping ad cues (or raw pass-through)
    if (isUpstreamPlaylist) {
      if (!upstreamRes.ok) {
        responseHeaders.set('Content-Type', upstreamRes.headers.get('content-type') || 'text/plain; charset=utf-8');
        responseHeaders.set('Cache-Control', 'no-store');
        return new Response(request.method === 'HEAD' ? null : await upstreamRes.text(), {
          status: upstreamRes.status,
          headers: responseHeaders,
        });
      }

      responseHeaders.set('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
      responseHeaders.set('Cache-Control', 'public, max-age=180, s-maxage=600, stale-while-revalidate=60');

      if (request.method === 'HEAD') {
        return new Response(null, { status: upstreamRes.status, headers: responseHeaders });
      }

      if (rawMode) {
        return new Response(upstreamRes.body, {
          status: upstreamRes.status,
          headers: responseHeaders,
        });
      }

      const text = await upstreamRes.text();
      if (!text.trimStart().startsWith('#EXTM3U')) {
        responseHeaders.set('Content-Type', upstreamRes.headers.get('content-type') || 'application/octet-stream');
        return new Response(text, { status: upstreamRes.status, headers: responseHeaders });
      }
      const proxyBase = `${reqUrl.origin}/api/proxy`;
      const filterAds = reqUrl.searchParams.get('filterAds') === '1';
      const provider = provParam || (targetUrl.includes('cno.to') ? 'beta' : '');
      const rewritten = rewriteM3u8(text, targetUrl, referer, proxyBase, { filterAds, provider });

      const playlistRes = new Response(rewritten, {
        status: upstreamRes.status,
        headers: responseHeaders,
      });

      if (request.method === 'GET' && waitUntil) {
        try {
          waitUntil(caches.default.put(cacheReq, playlistRes.clone()));
          const segLines = text
            .split('\n')
            .map((l) => l.trim())
            .filter((l) => l && !l.startsWith('#') && !/\.m3u8(\?|$)/i.test(l))
            .slice(0, 24)
            .map((l) => {
              try { return new URL(l, targetUrl).href; } catch { return ''; }
            })
            .filter(Boolean);
          if (segLines.length > 0 && edgeCache) {
            waitUntil(prefetchSegments(segLines, upstreamHeaders, reqUrl.origin, edgeCache));
          }
        } catch {}
      }

      return playlistRes;
    }

    // 4. Subtitle Handling
    if (isSubtitle) {
      let subText = await upstreamRes.text();
      if (!subText.trim().startsWith('WEBVTT')) {
        subText = 'WEBVTT\n\n' + subText.replace(/(\d+:\d+:\d+),(\d+)/g, '$1.$2');
      }
      responseHeaders.set('Content-Type', 'text/vtt; charset=utf-8');
      responseHeaders.set('Cache-Control', 'public, max-age=86400, s-maxage=86400');
      responseHeaders.set('X-Edge-Cache', 'MISS');

      return new Response(subText, {
        status: upstreamRes.status,
        headers: responseHeaders,
      });
    }

    // 5. Video Segments / Progressive Media: immutable edge caching
    const upstreamCt = (upstreamRes.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    let contentType = 'video/mp2t';
    if (parsedTarget.pathname.endsWith('.m4s') || parsedTarget.pathname.endsWith('.mp4')) {
      contentType = 'video/mp4';
    } else if (parsedTarget.pathname.endsWith('.webm')) {
      contentType = 'video/webm';
    } else if (parsedTarget.pathname.endsWith('.mkv')) {
      contentType = 'video/x-matroska';
    } else if (
      (provParam === 'pikpak' || parsedTarget.hostname.includes('mypikpak.com')) &&
      upstreamCt.startsWith('video/')
    ) {
      contentType = upstreamCt;
    } else if (
      (provParam === 'pikpak' || parsedTarget.hostname.includes('mypikpak.com')) &&
      targetUrl.includes('category=original')
    ) {
      contentType = 'video/x-matroska';
    } else {
      // Megaplay and various providers disguise MPEG-TS segments as .jpg, .html, .js, .css, .txt
      // Deliver valid MPEG-TS MIME type to prevent browser CORB blocking and Hls.js fragLoadError
      contentType = 'video/mp2t';
    }
    responseHeaders.set('Content-Type', contentType);
    if (upstreamRes.status >= 400) {
      responseHeaders.set('Cache-Control', 'no-store');
      responseHeaders.set('X-Edge-Cache', 'BYPASS');
      return new Response(null, { status: upstreamRes.status, headers: responseHeaders });
    }
    responseHeaders.set('Cache-Control', 'public, max-age=31536000, s-maxage=31536000, immutable');
    responseHeaders.set('X-Edge-Cache', rangeHeader ? 'BYPASS' : 'MISS');

    const finalResponse = new Response(upstreamRes.body, {
      status: upstreamRes.status,
      headers: responseHeaders,
    });

    // Store in Cloudflare Edge Cache ONLY if 200 OK and not a range request
    // Range requests (206) throw TypeError on caches.default.put() and must be bypassed
    if (edgeCache && upstreamRes.status === 200 && request.method === 'GET' && !rangeHeader) {
      const cacheClone = finalResponse.clone();
      const wait = typeof waitUntil === 'function' ? waitUntil : (context?.waitUntil?.bind(context));
      if (wait) {
        wait(edgeCache.put(request, cacheClone).catch(() => {}));
      }
    }

    return finalResponse;
  } catch (err) {
    return errorResponse(err);
  }
};
