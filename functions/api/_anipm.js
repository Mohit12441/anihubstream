// functions/api/_anipm.js

const KNOWN_SLUGS = {
  195604: 'black-clover-season-2',
  151807: 'solo-leveling',
  16498: 'attack-on-titan',
  21: 'one-piece',
  1735: 'naruto-shippuuden',
  20: 'naruto',
  113415: 'jujutsu-kaisen',
  145064: 'jujutsu-kaisen-2nd-season',
  101922: 'demon-slayer-kimetsu-no-yaiba',
  154587: 'frieren-beyond-journeys-end',
  127230: 'chainsaw-man',
  153518: 'bleach-sennen-kessen-hen',
  166610: 'dandadan',
  153288: 'kaiju-no-8',
  137822: 'spy-x-family',
  140960: 'spy-x-family-season-2',
  11061: 'hunter-x-hunter-2011',
  160688: 'mashle-magic-and-muscles-the-divine-visionary-candidate-exam-arc',
  154116: 'boku-no-hero-academia-7th-season',
  163132: 'oshi-no-ko-2nd-season',
};

const ANIPM_ANILIST_MAP = new Map();
const ANIPM_META_CACHE = new Map();
const ANIPM_CACHE_TTL = 30 * 60 * 1000;

const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';

async function resolveTargetAnilistId({ anilistId, title = '', slug = '' }) {
  let targetAnilist = anilistId ? Number(anilistId) : 0;
  if (!targetAnilist && /^\d+$/.test(String(slug))) {
    targetAnilist = Number(slug);
  }
  if (!targetAnilist && /^\d+$/.test(String(title))) {
    targetAnilist = Number(title);
  }

  if (!targetAnilist && (title || slug)) {
    const cacheKey = (title || slug).toLowerCase().trim();
    if (ANIPM_ANILIST_MAP.has(cacheKey)) {
      targetAnilist = ANIPM_ANILIST_MAP.get(cacheKey);
    }
  }

  if (!targetAnilist && slug) {
    const endMatch = String(slug).match(/[-_](\d{4,7})$/);
    if (endMatch) targetAnilist = Number(endMatch[1]);
  }

  if (!targetAnilist) {
    for (const [id, s] of Object.entries(KNOWN_SLUGS)) {
      if (slug.includes(s) || (title && title.toLowerCase().includes(s.replace(/-/g, ' ')))) {
        targetAnilist = Number(id);
        break;
      }
    }
  }

  if (!targetAnilist && (title || slug)) {
    try {
      const cleanName = (title || slug)
        .replace(/^(?:anipm|anikoto|hianime|aniwatch):/i, '')
        .replace(/-(?:tv|ona|ova|movie|special)$/i, '')
        .replace(/[-_]+/g, ' ')
        .trim();
      if (cleanName) {
        const gqlRes = await fetch('https://graphql.anilist.co', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'User-Agent': 'AniHubStream/1.0' },
          body: JSON.stringify({
            query: 'query ($search: String) { Media(search: $search, type: ANIME) { id } }',
            variables: { search: cleanName },
          }),
          signal: AbortSignal.timeout(2000),
        });
        if (gqlRes.ok) {
          const gqlData = await gqlRes.json();
          if (gqlData?.data?.Media?.id) {
            targetAnilist = Number(gqlData.data.Media.id);
            ANIPM_ANILIST_MAP.set((title || slug).toLowerCase().trim(), targetAnilist);
          }
        }
      }
    } catch {}
  }

  return targetAnilist;
}

function buildMasterSlug(targetAnilist, slug = '', title = '') {
  let cleanSlug = KNOWN_SLUGS[targetAnilist] || '';
  if (!cleanSlug && slug) {
    cleanSlug = String(slug)
      .replace(/^(?:anipm|anikoto|hianime|aniwatch):/i, '')
      .replace(/-(?:tv|ona|ova|movie|special)$/i, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
  }
  if (!cleanSlug && title) {
    cleanSlug = String(title)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
  }
  return cleanSlug ? `${targetAnilist}-${cleanSlug}` : String(targetAnilist);
}

function parseMasterTracks(m3u8Text, masterSlug, paddedEp) {
  const audioTracks = [];
  const subtitles = [];
  for (const line of String(m3u8Text || '').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('#EXT-X-MEDIA:')) continue;
    const type = trimmed.match(/TYPE=([^,]+)/i)?.[1]?.toUpperCase();
    const name = trimmed.match(/NAME="([^"]+)"/i)?.[1] || '';
    const lang = (trimmed.match(/LANGUAGE="([^"]+)"/i)?.[1] || '').toLowerCase();
    const uri = trimmed.match(/URI="([^"]+)"/i)?.[1] || '';
    if (type === 'AUDIO') {
      const code = uri.match(/audio-([^/]+)/i)?.[1] || lang || 'und';
      audioTracks.push({
        id: code,
        label: name || code.toUpperCase(),
        language: lang || code,
      });
    } else if (type === 'SUBTITLES') {
      const subDir = uri.match(/(sub-[^/]+)/i)?.[1] || (lang ? `sub-${lang}` : '');
      const code = subDir.replace(/^sub-/, '') || lang || 'eng';
      if (subDir) {
        const vttUrl = `https://flashpod.top/hls/${masterSlug}/${paddedEp}/${subDir}/sub.vtt`;
        subtitles.push({
          id: code,
          label: name || code.toUpperCase(),
          language: lang || code,
          url: vttUrl,
          proxyUrl: vttUrl,
        });
      }
    }
  }
  return { audioTracks, subtitles };
}

async function probeBetaMasterDirect(targetAnilist, paddedEp, slug = '', title = '') {
  const masterSlug = buildMasterSlug(targetAnilist, slug, title);
  const masterUrl = `https://beta.cno.to/hls/${masterSlug}/${paddedEp}/master.m3u8`;
  let audioTracks = [];
  let subtitles = ['eng'].map((code) => {
    const vttUrl = `https://flashpod.top/hls/${masterSlug}/${paddedEp}/sub-${code}/sub.vtt`;
    return {
      id: code,
      label: code.toUpperCase(),
      language: code,
      url: vttUrl,
      proxyUrl: vttUrl,
    };
  });
  try {
    const res = await fetch(masterUrl, {
      headers: { 'User-Agent': DESKTOP_UA },
      signal: AbortSignal.timeout(2500),
    });
    if (res.status === 404) return null;
    if (res.ok) {
      const text = await res.text();
      if (text.includes('#EXTM3U')) {
        const parsed = parseMasterTracks(text, masterSlug, paddedEp);
        if (parsed.audioTracks.length) audioTracks = parsed.audioTracks;
        if (parsed.subtitles.length) subtitles = parsed.subtitles;
      }
    }
  } catch {}
  return {
    id: 'anipm:beta',
    provider: 'anipm',
    name: 'AniPM · Beta',
    status: 'ready',
    streamUrl: `/api/test-proxy?u=${encodeURIComponent(masterUrl)}`,
    masterUrl,
    referer: 'https://beta.cno.to/',
    referrerPolicy: 'no-referrer',
    quality: '1080p',
    audioTracks,
    subtitles,
  };
}

/**
 * Resolves AniPM Beta Master playlist dynamically for any anime.
 * 1. Resolves AniList ID from ID, trailing ID patterns, known slugs, or AniList GraphQL search.
 * 2. Fetches AniPM Beta server metadata (open, non-WAF endpoint) for the exact canonical slug,
 *    availability status, available episodes, and audio/subtitles tracks.
 * 3. Wraps the master.m3u8 URL in the Vercel-routed proxy.
 */
export async function resolveAniPmBetaDirect({ anilistId, ep = 1, title = '', slug = '' }) {
  const targetAnilist = await resolveTargetAnilistId({ anilistId, title, slug });

  // If we still cannot resolve an AniList ID, do NOT default to Black Clover!
  if (!targetAnilist) {
    return {
      id: 'anipm:beta',
      provider: 'anipm',
      name: 'AniPM · Beta',
      status: 'unavailable',
      unavailableReason: 'Could not resolve AniList ID for AniPM Beta stream.',
      streamUrl: null,
      audioTracks: [],
      subtitles: [],
    };
  }

  const epNum = Number.parseInt(String(ep || 1).replace(/\D+/g, ''), 10) || 1;
  const paddedEp = 'E' + String(epNum).padStart(4, '0');

  // Query AniPM Beta API for canonical slug & availability (with memory cache)
  let betaMeta = null;
  let notFound = false;

  const cachedMeta = ANIPM_META_CACHE.get(targetAnilist);
  if (cachedMeta && Date.now() < cachedMeta.expires) {
    betaMeta = cachedMeta.data;
  }

  if (!betaMeta) {
    try {
      const metaRes = await fetch(`https://ani.pm/api/anime/beta-server/${targetAnilist}`, {
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
        signal: AbortSignal.timeout(2500),
      });
      if (metaRes.status === 404) {
        notFound = true;
      } else if (metaRes.ok) {
        betaMeta = await metaRes.json();
        if (betaMeta) {
          ANIPM_META_CACHE.set(targetAnilist, {
            data: betaMeta,
            expires: Date.now() + ANIPM_CACHE_TTL,
          });
        }
      }
    } catch {}
  }

  if (notFound || (betaMeta && !betaMeta.available)) {
    return {
      id: 'anipm:beta',
      provider: 'anipm',
      name: 'AniPM · Beta',
      status: 'unavailable',
      unavailableReason: betaMeta?.off
        ? 'AniPM Beta server is temporarily offline.'
        : 'This anime is not hosted on AniPM Beta server.',
      streamUrl: null,
      audioTracks: [],
      subtitles: [],
    };
  }

  if (betaMeta) {

    if (Array.isArray(betaMeta.episodes) && betaMeta.episodes.length > 0 && !betaMeta.episodes.includes(epNum)) {
      return {
        id: 'anipm:beta',
        provider: 'anipm',
        name: 'AniPM · Beta',
        status: 'unavailable',
        unavailableReason: `Episode ${epNum} is not available on AniPM Beta server.`,
        streamUrl: null,
        audioTracks: [],
        subtitles: [],
      };
    }

    const pathMatch = betaMeta.path ? betaMeta.path.replace(/^\/watch\//, '').replace(new RegExp(`-${targetAnilist}$`), '') : '';
    const canonicalSlug = pathMatch || KNOWN_SLUGS[targetAnilist] || 'anime';
    const masterSlug = `${targetAnilist}-${canonicalSlug}`;
    const masterUrl = `https://beta.cno.to/hls/${masterSlug}/${paddedEp}/master.m3u8`;

    const audioTracks = (betaMeta.audio || []).map((lang) => ({
      id: lang,
      label: lang.toUpperCase(),
      language: lang,
    }));
    const subtitles = (betaMeta.subs || []).map((sub) => {
      const code = String(sub).toLowerCase();
      const vttUrl = `https://flashpod.top/hls/${masterSlug}/${paddedEp}/sub-${code}/sub.vtt`;
      return {
        id: code,
        label: code.toUpperCase(),
        language: code,
        url: vttUrl,
        proxyUrl: vttUrl,
      };
    });

    return {
      id: 'anipm:beta',
      provider: 'anipm',
      name: 'AniPM · Beta',
      status: 'ready',
      streamUrl: `/api/test-proxy?u=${encodeURIComponent(masterUrl)}`,
      masterUrl,
      referer: 'https://beta.cno.to/',
      referrerPolicy: 'no-referrer',
      quality: '1080p',
      audioTracks,
      subtitles,
    };
  }

  // Deterministic fallback if AniPM API timed out
  let cleanSlug = KNOWN_SLUGS[targetAnilist] || '';
  if (!cleanSlug && slug) {
    cleanSlug = String(slug)
      .replace(/^(?:anipm|anikoto|hianime|aniwatch):/i, '')
      .replace(/-(?:tv|ona|ova|movie|special)$/i, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
  }
  if (!cleanSlug && title) {
    cleanSlug = String(title)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
  }

  const masterSlug = cleanSlug ? `${targetAnilist}-${cleanSlug}` : String(targetAnilist);
  const masterUrl = `https://beta.cno.to/hls/${masterSlug}/${paddedEp}/master.m3u8`;

  const fallbackSubs = ['eng'].map((code) => {
    const vttUrl = `https://flashpod.top/hls/${masterSlug}/${paddedEp}/sub-${code}/sub.vtt`;
    return {
      id: code,
      label: code.toUpperCase(),
      language: code,
      url: vttUrl,
      proxyUrl: vttUrl,
    };
  });

  return {
    id: 'anipm:beta',
    provider: 'anipm',
    name: 'AniPM · Beta',
    status: 'ready',
    streamUrl: `/api/test-proxy?u=${encodeURIComponent(masterUrl)}`,
    masterUrl,
    referer: 'https://beta.cno.to/',
    referrerPolicy: 'no-referrer',
    quality: '1080p',
    audioTracks: [],
    subtitles: fallbackSubs,
  };
}

function buildAniPmEmbedUrl(baseUrl, anilistId, epNum, channel, startSec = 0) {
  const u = baseUrl
    ? new URL(baseUrl)
    : new URL(`https://anipm.pk/embed/ani/${anilistId}/${epNum}/${channel}?autonext=0&episodes=0`);
  if (baseUrl) {
    // Rewrite only the episode & audio segments of /embed/ani/<id>/<ep>/<sub|dub>
    const parts = u.pathname.split('/').filter(Boolean);
    if (parts[0] === 'embed' && parts[1] === 'ani' && parts.length >= 4) {
      parts[3] = String(epNum);
      parts[4] = channel;
      u.pathname = '/' + parts.join('/');
    }
  }
  if (startSec > 0) {
    u.searchParams.set('start', String(Math.floor(startSec)));
  }
  return u.toString();
}

/**
 * Resolves AniPM embed fallback (ani.pm/embed/ani/<id>/<ep>/<sub|dub>) with dub->sub probe fallback.
 */
export async function resolveAniPmEmbedFallback({
  anilistId,
  ep = 1,
  audio = 'sub',
  startSec = 0,
  title = '',
  slug = '',
  baseUrl = '',
}) {
  const targetAnilist = await resolveTargetAnilistId({ anilistId, title, slug });
  if (!targetAnilist && !baseUrl) {
    return {
      status: 'unavailable',
      unavailableReason: 'Could not resolve AniList ID for AniPM embed.',
    };
  }

  const epNum = Number.parseInt(String(ep || 1).replace(/\D+/g, ''), 10) || 1;
  const wantDub = String(audio).toLowerCase() === 'dub';
  const candidates = wantDub ? ['dub', 'sub'] : ['sub'];

  for (const channel of candidates) {
    const embedUrl = buildAniPmEmbedUrl(baseUrl, targetAnilist, epNum, channel, startSec);
    try {
      const probe = await fetch(embedUrl, {
        headers: {
          'User-Agent': DESKTOP_UA,
          'Referer': 'https://anihubstream.com/',
        },
        signal: AbortSignal.timeout(2500),
      });
      if (probe.ok || (channel === 'sub' && probe.status !== 404)) {
        return {
          status: 'ready',
          kind: 'embed',
          label: 'Anime Player',
          channel,
          url: embedUrl,
          seekParam: 'start',
          native: false,
        };
      }
    } catch {
      if (channel === 'sub') {
        return {
          status: 'ready',
          kind: 'embed',
          label: 'Anime Player',
          channel: 'sub',
          url: embedUrl,
          seekParam: 'start',
          native: false,
        };
      }
    }
  }

  return {
    status: 'unavailable',
    unavailableReason: 'AniPM embed probe failed for this episode.',
  };
}
