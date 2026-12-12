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
const ANIPM_SESSION_CACHE = new Map();
const ANIPM_CACHE_TTL = 10 * 60 * 1000;
const ANIPM_SESSION_TTL = 25 * 60 * 1000;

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
        const vttUrl = `https://beta.cno.to/hls/${masterSlug}/${paddedEp}/${subDir}/sub.vtt`;
        subtitles.push({
          id: code,
          label: name || code.toUpperCase(),
          language: lang || code,
          url: `/api/test-proxy?u=${encodeURIComponent(vttUrl)}`,
          proxyUrl: `/api/test-proxy?u=${encodeURIComponent(vttUrl)}`,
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
    const vttUrl = `https://beta.cno.to/hls/${masterSlug}/${paddedEp}/sub-${code}/sub.vtt`;
    return {
      id: code,
      label: code.toUpperCase(),
      language: code,
      url: `/api/test-proxy?u=${encodeURIComponent(vttUrl)}`,
      proxyUrl: `/api/test-proxy?u=${encodeURIComponent(vttUrl)}`,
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

async function viaJina(url, format = 'text', jinaKey = '') {
  try {
    const headers = {
      'User-Agent': DESKTOP_UA,
      'X-Return-Format': format,
      'X-Timeout': '15',
    };
    if (jinaKey) headers['Authorization'] = `Bearer ${jinaKey}`;
    const r = await fetch(`https://r.jina.ai/${url}`, {
      headers,
      signal: AbortSignal.timeout(16_000),
    });
    const body = await r.text();
    if (!r.ok) return { ok: false, status: r.status, body: null };
    if (/Attention Required|Just a moment/i.test(body)) return { ok: false, status: 'cf', body: null };
    return { ok: true, status: 200, body };
  } catch (e) {
    return { ok: false, status: e?.name || 'err', body: null };
  }
}

async function fetchSettlarLadder(settlarApiUrl, jinaKey = '') {
  const attempts = [];
  if (jinaKey) {
    attempts.push({ name: 'jina-key', run: () => viaJina(settlarApiUrl, 'text', jinaKey) });
  }
  attempts.push(
    {
      name: 'codetabs',
      run: async () => {
        try {
          const r = await fetch(`https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(settlarApiUrl)}`, {
            headers: { 'User-Agent': DESKTOP_UA, Accept: 'application/json' },
            signal: AbortSignal.timeout(6000),
          });
          const body = await r.text();
          if (!r.ok) return { ok: false, status: r.status, body: null };
          if (/Attention Required|Just a moment/i.test(body)) return { ok: false, status: 'cf', body: null };
          return { ok: true, status: 200, body };
        } catch (e) {
          return { ok: false, status: e?.name || 'err', body: null };
        }
      },
    },
    {
      name: 'allorigins',
      run: async () => {
        try {
          const r = await fetch(`https://api.allorigins.win/raw?url=${encodeURIComponent(settlarApiUrl)}`, {
            headers: { 'User-Agent': DESKTOP_UA, Accept: 'application/json' },
            signal: AbortSignal.timeout(6000),
          });
          const body = await r.text();
          if (!r.ok) return { ok: false, status: r.status, body: null };
          if (/Attention Required|Just a moment/i.test(body)) return { ok: false, status: 'cf', body: null };
          return { ok: true, status: 200, body };
        } catch (e) {
          return { ok: false, status: e?.name || 'err', body: null };
        }
      },
    },
    { name: 'jina', run: () => viaJina(settlarApiUrl, 'text', '') },
  );

  const trace = [];
  for (const step of attempts) {
    const res = await step.run();
    if (res.ok && res.body) {
      try {
        const cleaned = res.body.replace(/^[\s\S]*?(\{[\s\S]*\})[\s\S]*$/, '$1');
        const parsed = JSON.parse(cleaned);
        if (parsed?.source) return { sessionData: parsed, trace: `${step.name}:200` };
        trace.push(`${step.name}:no-source`);
      } catch {
        trace.push(`${step.name}:bad-json`);
      }
    } else {
      trace.push(`${step.name}:${res.status}`);
    }
  }
  return { sessionData: null, trace: trace.join('/') };
}
async function resolveAniPmSettlarHls(targetAnilist, epNum, audio = 'sub', jinaKey = '') {
  const isDub = audio === 'dub';
  const lang = isDub ? 'dub' : 'sub';
  const cacheKey = `${targetAnilist}:${epNum}:${lang}`;
  const cached = ANIPM_SESSION_CACHE.get(cacheKey);
  if (cached && Date.now() - cached.at < ANIPM_SESSION_TTL) {
    return { result: cached.result, reason: null };
  }

  const edgeCacheReq = typeof caches !== 'undefined' && caches?.default
    ? new Request(`https://anihubstream.com/__anipm/${targetAnilist}/${epNum}/${lang}`)
    : null;
  if (edgeCacheReq) {
    try {
      const hit = await caches.default.match(edgeCacheReq);
      if (hit) {
        const data = await hit.json();
        if (data?.streamUrl) return { result: data, reason: null };
      }
    } catch {}
  }

  // Step 1: Fetch embed page for nonce (direct, fallback to Jina HTML if CF-blocked)
  const embedPage = `https://ani.pm/embed/ani/${targetAnilist}/${epNum}/${lang}?autonext=0&episodes=0`;
  let html = '';
  let embedStatus = 'init';
  try {
    const res = await fetch(embedPage, {
      headers: { 'User-Agent': DESKTOP_UA, Referer: 'https://ani.pm/' },
      signal: AbortSignal.timeout(4000),
    });
    embedStatus = String(res.status);
    if (res.ok) {
      const txt = await res.text();
      if (!/Attention Required|Just a moment/i.test(txt)) html = txt;
      else embedStatus = 'cf';
    }
  } catch (e) {
    embedStatus = e?.name || 'err';
  }
  if (!html) {
    const j = await viaJina(embedPage, 'html', jinaKey);
    if (j.ok && j.body) html = j.body;
    else return { result: null, reason: `anipm:embed-page:${embedStatus}/jina:${j.status}` };
  }

  let nonce = '';
  try {
    const cfgRaw = html.match(/<script[^>]*>(\{\s*"v":1[\s\S]*?)<\/script>/i)?.[1];
    if (cfgRaw) nonce = JSON.parse(cfgRaw)?.nonce || '';
  } catch {}
  if (!nonce) {
    nonce = html.match(/nonce["']?\s*[:=]\s*["']([^"']+)/)?.[1] || '';
  }
  if (!nonce) return { result: null, reason: 'anipm:nonce:missing' };

  // Step 2: Mint session token on ani.pm (direct, fallback to Jina text if CF-blocked)
  const qs = new URLSearchParams({
    n: nonce,
    id: String(targetAnilist),
    adult: '1',
    ep: String(epNum),
    lang,
    hardsub: '0',
  });
  const partnerUrl = `https://ani.pm/api/partner/v1/session?${qs}`;
  let sess = null;
  let partnerStatus = 'init';
  try {
    const sr = await fetch(partnerUrl, {
      headers: { 'User-Agent': DESKTOP_UA, Accept: 'application/json', Referer: embedPage },
      signal: AbortSignal.timeout(4000),
    });
    partnerStatus = String(sr.status);
    if (sr.ok) {
      const txt = await sr.text();
      if (!/Attention Required|Just a moment/i.test(txt)) sess = JSON.parse(txt);
      else partnerStatus = 'cf';
    }
  } catch (e) {
    partnerStatus = e?.name || 'err';
  }
  if (!sess?.token) {
    const j = await viaJina(partnerUrl, 'text', jinaKey);
    if (j.ok && j.body) {
      try {
        const cleaned = j.body.replace(/^[\s\S]*?(\{[\s\S]*\})[\s\S]*$/, '$1');
        sess = JSON.parse(cleaned);
      } catch {}
    }
    if (!sess?.token) return { result: null, reason: `anipm:partner-session:${partnerStatus}/jina:${j.status}` };
  }

  // Step 3: Mint Settlar HLS manifest (direct -> JINA_KEY -> codetabs -> allorigins -> keyless jina)
  const settlarApiUrl = `https://embed.settlar.io/api/embed/session?t=${encodeURIComponent(sess.token)}`;
  let sessionData = null;
  let settlarStatus = 'init';
  try {
    const direct = await fetch(settlarApiUrl, {
      headers: { 'User-Agent': DESKTOP_UA, Accept: 'application/json', Referer: 'https://embed.settlar.io/' },
      signal: AbortSignal.timeout(3000),
    });
    settlarStatus = String(direct.status);
    if (direct.ok) {
      const txt = await direct.text();
      if (!/Attention Required|Just a moment/i.test(txt)) sessionData = JSON.parse(txt);
      else settlarStatus = 'cf';
    }
  } catch (e) {
    settlarStatus = e?.name || 'err';
  }

  if (!sessionData?.source) {
    const ladder = await fetchSettlarLadder(settlarApiUrl, jinaKey);
    sessionData = ladder.sessionData;
    if (!sessionData?.source) {
      return { result: null, reason: `anipm:settlar-session:${settlarStatus}/${ladder.trace}` };
    }
  }

  const prox = (u) => `/api/test-proxy?u=${encodeURIComponent(u)}&ref=settlar`;
  const subtitles = (Array.isArray(sessionData.subtitles) ? sessionData.subtitles : [])
    .filter((s) => s?.url)
    .map((s, i) => ({
      id: `anipm-sub-${i}`,
      label: s.label || `AniPM ${i + 1}`,
      name: s.label || `AniPM ${i + 1}`,
      language: s.srclang || 'en',
      url: prox(s.url),
      proxyUrl: prox(s.url),
      default: Boolean(s.default),
    }));

  const result = {
    id: isDub ? 'anipm:beta-dub' : 'anipm:beta',
    provider: 'anipm',
    name: isDub ? 'AniPM · Beta (DUB)' : 'AniPM · Beta',
    status: 'ready',
    type: 'hls',
    streamUrl: prox(sessionData.source),
    masterUrl: sessionData.source,
    referer: 'https://embed.settlar.io/',
    referrerPolicy: 'origin',
    quality: '1080p',
    audio: lang,
    audioTracks: sessionData.audioLang
      ? [{ id: sessionData.audioLang, language: sessionData.audioLang, label: sessionData.audioLang === 'ja' ? 'Japanese (Original)' : 'English Dub', default: true }]
      : [],
    subtitles,
  };
  ANIPM_SESSION_CACHE.set(cacheKey, { result, at: Date.now() });
  if (edgeCacheReq) {
    try {
      await caches.default.put(edgeCacheReq, new Response(JSON.stringify(result), {
        headers: { 'content-type': 'application/json', 'cache-control': 'max-age=1500' },
      }));
    } catch {}
  }
  return { result, reason: null };
}

function buildAniPmEmbedFallback(targetAnilist, epNum, audio = 'sub', reason = null) {
  const isDub = audio === 'dub';
  const lang = isDub ? 'dub' : 'sub';
  return {
    id: isDub ? 'anipm:beta-dub' : 'anipm:beta',
    provider: 'anipm',
    name: isDub ? 'AniPM · Beta (DUB)' : 'AniPM · Beta',
    status: 'ready',
    type: 'embed',
    streamUrl: `https://ani.pm/embed/ani/${targetAnilist}/${epNum}/${lang}?autonext=0&episodes=0`,
    referer: 'https://ani.pm/',
    referrerPolicy: 'origin',
    quality: '1080p',
    audio: lang,
    audioTracks: [],
    subtitles: [],
    fallbackReason: reason,
  };
}

/**
 * Resolves AniPM Beta Master playlist dynamically for any anime.
 * 1. Resolves AniList ID from ID, trailing ID patterns, known slugs, or AniList GraphQL search.
 * 2. Probes AniPM Beta server metadata (cached 10 min).
 *    - When available:true and off!==true -> returns native HLS routed through /api/test-proxy.
 *    - Otherwise -> mints Settlar HLS via ani.pm + ladder (cached 25 min), falling back to ani.pm embed on miss.
 */
export async function resolveAniPmBetaDirect({ anilistId, ep = 1, audio = 'sub', title = '', slug = '', jinaKey = '' }) {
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

  // Query AniPM Beta API for canonical slug & availability (with 10-min memory cache)
  let betaMeta = null;
  let notFound = false;

  const cachedMeta = ANIPM_META_CACHE.get(targetAnilist);
  if (cachedMeta && Date.now() < cachedMeta.expires) {
    betaMeta = cachedMeta.data;
  }

  if (!betaMeta) {
    try {
      const metaRes = await fetch(`https://ani.pm/api/anime/beta-server/${targetAnilist}`, {
        headers: { 'User-Agent': DESKTOP_UA },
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

  if (notFound || !betaMeta || !betaMeta.available || betaMeta.off || (Array.isArray(betaMeta.episodes) && betaMeta.episodes.length > 0 && !betaMeta.episodes.includes(epNum))) {
    const { result: settlarRes, reason } = await resolveAniPmSettlarHls(targetAnilist, epNum, audio, jinaKey);
    if (settlarRes) return settlarRes;
    return buildAniPmEmbedFallback(targetAnilist, epNum, audio, reason || 'anipm:settlar:unknown');
  }

  const pathMatch = betaMeta.path ? betaMeta.path.replace(/^\/watch\//, '').replace(new RegExp(`-${targetAnilist}$`), '') : '';
  const canonicalSlug = pathMatch || KNOWN_SLUGS[targetAnilist] || 'anime';
  const masterSlug = `${targetAnilist}-${canonicalSlug}`;
  const originBase = (betaMeta.origin && /^https?:\/\//i.test(betaMeta.origin)) ? betaMeta.origin.replace(/\/+$/, '') : 'https://beta.cno.to';
  const masterUrl = `${originBase}/hls/${masterSlug}/${paddedEp}/master.m3u8`;

  const audioTracks = (betaMeta.audio || []).map((lang) => ({
    id: lang,
    label: lang.toUpperCase(),
    language: lang,
  }));
  const subtitles = (betaMeta.subs || []).map((sub) => {
    const code = String(sub).toLowerCase();
    const vttUrl = `${originBase}/hls/${masterSlug}/${paddedEp}/sub-${code}/sub.vtt`;
    return {
      id: code,
      label: code.toUpperCase(),
      language: code,
      url: `/api/test-proxy?u=${encodeURIComponent(vttUrl)}`,
      proxyUrl: `/api/test-proxy?u=${encodeURIComponent(vttUrl)}`,
    };
  });

  const isDub = audio === 'dub';
  return {
    id: isDub ? 'anipm:beta-dub' : 'anipm:beta',
    provider: 'anipm',
    name: isDub ? 'AniPM · Beta (DUB)' : 'AniPM · Beta',
    status: 'ready',
    type: 'hls',
    streamUrl: `/api/test-proxy?u=${encodeURIComponent(masterUrl)}`,
    masterUrl,
    referer: `${originBase}/`,
    referrerPolicy: 'no-referrer',
    quality: '1080p',
    audio: isDub ? 'dub' : 'sub',
    audioTracks,
    subtitles,
  };
}
