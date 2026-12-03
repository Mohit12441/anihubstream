// @ts-check
import { md5Hex } from './_pikpak.js';
import { deriveSlugCandidates, findAnimeByCandidates, resolveMalId } from './_lib.js';
import { resolveMegaplayDirect } from './_megaplay.js';

const AA_KEY = 'Xot36ihtOcbBVy4c';
const AA_API = 'https://api.allanime.day/api';
const AA_REF = 'https://allanime.day/';
const AA_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126 Safari/537.36';
const HEVC_CODEC_RE = /hvc1|hev1|hvc|dvhe|dvh1/i;
const HEVC_URL_RE = /hevc|x265|h265/i;
const TIMEOUT_MS = 8_000;

const enc = new TextEncoder();
const SALTED = enc.encode('Salted__');

const md5Bytes = (u8) => {
  let bin = '';
  for (let i = 0; i < u8.length; i++) bin += String.fromCharCode(u8[i]);
  return Uint8Array.from(md5Hex(bin).match(/../g).map((h) => parseInt(h, 16)));
};

export function evpBytesToKey(pass, salt, keyLen = 16, ivLen = 16) {
  const p = enc.encode(pass);
  let prev = new Uint8Array(0);
  let d = new Uint8Array(0);
  while (d.length < keyLen + ivLen) {
    const buf = new Uint8Array(prev.length + p.length + salt.length);
    buf.set(prev);
    buf.set(p, prev.length);
    buf.set(salt, prev.length + p.length);
    prev = md5Bytes(buf);
    const next = new Uint8Array(d.length + prev.length);
    next.set(d);
    next.set(prev, d.length);
    d = next;
  }
  return { key: d.slice(0, keyLen), iv: d.slice(keyLen, keyLen + ivLen) };
}

export async function aaEncrypt(plaintext, fixedSalt = null) {
  const salt = fixedSalt || crypto.getRandomValues(new Uint8Array(8));
  const { key, iv } = evpBytesToKey(AA_KEY, salt);
  const k = await crypto.subtle.importKey('raw', key, 'AES-CBC', false, ['encrypt']);
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-CBC', iv }, k, enc.encode(plaintext)),
  );
  const out = new Uint8Array(16 + ct.length);
  out.set(SALTED);
  out.set(salt, 8);
  out.set(ct, 16);
  let bin = '';
  for (let i = 0; i < out.length; i++) bin += String.fromCharCode(out[i]);
  return btoa(bin);
}

export async function aaDecrypt(b64) {
  const raw = Uint8Array.from(atob(b64.trim()), (c) => c.charCodeAt(0));
  if (String.fromCharCode(...raw.slice(0, 8)) !== 'Salted__') {
    throw new Error('allanime: missing Salted__ header');
  }
  const { key, iv } = evpBytesToKey(AA_KEY, raw.slice(8, 16));
  const k = await crypto.subtle.importKey('raw', key, 'AES-CBC', false, ['decrypt']);
  const pt = await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, k, raw.slice(16));
  return new TextDecoder().decode(pt);
}

export function hexToStr(h) {
  const pairs = String(h || '').match(/.{2}/g);
  if (!pairs) return '';
  return pairs.map((b) => String.fromCharCode(parseInt(b, 16))).join('');
}

function containsAscii(bytes, needle) {
  const n = enc.encode(needle);
  outer: for (let i = 0; i <= bytes.length - n.length; i++) {
    for (let j = 0; j < n.length; j++) {
      if (bytes[i + j] !== n[j]) continue outer;
    }
    return true;
  }
  return false;
}

/**
 * Validates an HLS playlist or direct MP4 URL, rejecting HEVC and pinning the chosen rendition.
 * @param {string} url
 * @param {string | null} referer
 * @param {typeof fetch} [fetcher]
 */
export async function validateMedia(url, referer = null, fetcher = fetch) {
  const headers = {
    ...(referer ? { Referer: referer } : {}),
    Range: 'bytes=0-262143',
  };

  const res = await fetcher(url, {
    headers,
    redirect: 'follow',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`media fetch HTTP ${res.status}`);
  }

  const finalUrl = res.url || url;
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  const isPlaylistHint = /\.m3u8?(?:\?|$)/i.test(finalUrl) || ct.includes('mpegurl');

  const buf = new Uint8Array(await res.arrayBuffer());
  const headText = new TextDecoder().decode(buf.slice(0, 16)).trimStart();
  const isM3u8 = isPlaylistHint || headText.startsWith('#EXTM3U');

  if (isM3u8) {
    const text = new TextDecoder().decode(buf);
    if (!text.includes('#EXTM3U')) {
      throw new Error('playlist missing #EXTM3U');
    }
    const lines = text.split(/\r?\n/);
    const variants = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line.startsWith('#EXT-X-STREAM-INF:')) continue;
      const codecsMatch = line.match(/CODECS="([^"]+)"/i);
      const codecs = codecsMatch ? codecsMatch[1] : '';
      const resMatch = line.match(/RESOLUTION=\d+x(\d+)/i);
      const height = resMatch ? parseInt(resMatch[1], 10) : 0;

      let uri = '';
      for (let j = i + 1; j < lines.length; j++) {
        const nextLine = lines[j].trim();
        if (!nextLine || nextLine.startsWith('#')) continue;
        uri = nextLine;
        i = j;
        break;
      }
      if (!uri) continue;
      if (HEVC_CODEC_RE.test(codecs)) continue;

      variants.push({
        url: new URL(uri, finalUrl).toString(),
        height,
      });
    }

    if (text.includes('#EXT-X-STREAM-INF:')) {
      if (variants.length === 0) {
        throw new Error('all HLS variants rejected (HEVC/unsupported codec)');
      }
      const under1080 = variants.filter((v) => v.height <= 1080).sort((a, b) => b.height - a.height);
      const chosen = under1080[0] || variants.slice().sort((a, b) => a.height - b.height)[0];
      return { url: chosen.url, height: chosen.height || 1080 };
    }

    if (HEVC_CODEC_RE.test(text)) {
      throw new Error('media playlist contains HEVC codec marker');
    }
    return { url: finalUrl, height: 1080 };
  }

  // Direct media validation
  if (!ct.startsWith('video/')) {
    throw new Error(`unexpected direct media content-type: ${ct || 'none'}`);
  }
  if (HEVC_URL_RE.test(finalUrl)) {
    throw new Error('direct media URL indicates HEVC');
  }
  const slice = buf.slice(0, 262_144);
  if (!containsAscii(slice, 'ftyp')) {
    throw new Error('direct media missing MP4 ftyp box');
  }
  if (containsAscii(slice, 'hev1') || containsAscii(slice, 'hvc1')) {
    throw new Error('direct media contains HEVC codec box (hev1/hvc1)');
  }
  return { url: finalUrl, height: 1080 };
}

async function allanimeGraphql(query, variables) {
  const payload = { query, variables };
  const aaReq = await aaEncrypt(JSON.stringify(payload));
  const res = await fetch(`${AA_API}?aaReq=${encodeURIComponent(aaReq)}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      Referer: AA_REF,
      Origin: 'https://allanime.day',
      'User-Agent': AA_UA,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`allanime HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
  const parsed = JSON.parse(text);
  if (Array.isArray(parsed?.errors) && parsed.errors.length > 0) {
    throw new Error(`allanime gql: ${parsed.errors[0]?.message || 'error'}`);
  }
  if (typeof parsed?.data === 'string') {
    return JSON.parse(await aaDecrypt(parsed.data));
  }
  return parsed?.data || parsed;
}

async function adapterAllAnime({ slug, ep, audio }) {
  const qTitle = slug.replace(/-/g, ' ');
  const searchQuery = `query ($search: SearchInput) { shows(search: $search) { edges { _id name englishName } } }`;
  const searchData = await allanimeGraphql(searchQuery, {
    search: { allowAdult: false, allowUnknown: true, query: qTitle },
  });
  const edges = searchData?.shows?.edges || [];
  const exact = edges.find(
    (e) =>
      String(e?.englishName || '').toLowerCase() === qTitle.toLowerCase() ||
      String(e?.name || '').toLowerCase() === qTitle.toLowerCase(),
  );
  const showId = (exact || edges[0])?._id;
  if (!showId) {
    throw new Error(`allanime: no show found for "${slug}"`);
  }

  const epQuery = `query ($showId: String!, $translationType: VaildTranslationTypeEnumType!, $episodeString: String!) {
    episode(showId: $showId, translationType: $translationType, episodeString: $episodeString) { episodeString sourceUrls }
  }`;
  const epData = await allanimeGraphql(epQuery, {
    showId,
    translationType: audio === 'dub' ? 'dub' : 'sub',
    episodeString: String(ep),
  });
  const sourceUrls = epData?.episode?.sourceUrls || [];
  const luf = sourceUrls.find((s) => s?.sourceName === 'Luf-mp4' && typeof s.sourceUrl === 'string');
  if (!luf) {
    throw new Error('allanime: Luf-mp4 sourceUrl not found');
  }

  const decodedPath = hexToStr(luf.sourceUrl.replace(/^--/, '')).replace('/clock', '/clock.json');
  const clockUrl = decodedPath.startsWith('http') ? decodedPath : `https://allanime.day${decodedPath}`;
  const clockRes = await fetch(clockUrl, {
    headers: { Referer: AA_REF, 'User-Agent': AA_UA },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!clockRes.ok) {
    throw new Error(`allanime clock HTTP ${clockRes.status}`);
  }

  let body = await clockRes.text();
  let clockBody = null;
  try {
    const j = JSON.parse(body);
    if (typeof j === 'string') {
      clockBody = JSON.parse(await aaDecrypt(j));
    } else if (typeof j?.data === 'string') {
      clockBody = JSON.parse(await aaDecrypt(j.data));
    } else {
      clockBody = j;
    }
  } catch {
    clockBody = JSON.parse(await aaDecrypt(body));
  }

  const links = (clockBody?.links || [])
    .filter((l) => l?.mp4 === true && l?.src)
    .sort((a, b) => (parseInt(String(b.resolutionStr || '0'), 10) || 0) - (parseInt(String(a.resolutionStr || '0'), 10) || 0));

  const best = links[0];
  if (!best?.src) {
    throw new Error('allanime: no mp4 link in clock response');
  }

  const finalUrl = best.src.startsWith('/') ? `https://repackager.wixmp.com${best.src}` : best.src;
  return { url: finalUrl, referer: AA_REF };
}

async function adapterAnikoto({ slug, ep, audio, env }) {
  let malId = /^\d+$/.test(String(slug)) ? Number(slug) : 0;
  if (!malId && env?.ANIHUB) {
    try {
      const row = await findAnimeByCandidates(env.ANIHUB, deriveSlugCandidates(slug));
      if (row) {
        malId = row.mal_id || resolveMalId(row.source_ids, row.skip_key_id, row.skip_key_space) || 0;
      }
    } catch {}
  }
  if (!malId) {
    try {
      const jRes = await fetch(
        `https://api.jikan.moe/v4/anime?q=${encodeURIComponent(String(slug).replace(/-/g, ' '))}&limit=1`,
        { signal: AbortSignal.timeout(4_000) },
      );
      if (jRes.ok) {
        const jData = await jRes.json();
        malId = Number(jData?.data?.[0]?.mal_id || 0);
      }
    } catch {}
  }
  if (!malId) {
    throw new Error(`anikoto: could not resolve mal_id for "${slug}"`);
  }
  const res = await resolveMegaplayDirect({ malId, ep, audio, server: 'HD-1', provider: 'anikoto' });
  if (!res?.streamUrl) {
    throw new Error('anikoto: no hls');
  }
  return { url: res.streamUrl, referer: 'https://megaplay.buzz/' };
}

async function adapterAniwatch({ slug, ep, audio, env }) {
  const base = (env?.ANIWATCH_API || '').replace(/\/+$/, '');
  if (!base) {
    throw new Error('aniwatch: ANIWATCH_API not configured');
  }

  const epRes = await fetch(`${base}/api/v2/hianime/anime/${encodeURIComponent(slug)}`, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!epRes.ok) throw new Error(`aniwatch anime HTTP ${epRes.status}`);
  const epJson = await epRes.json();
  const epObj = (epJson?.data?.anime?.episodes || []).find((e) => Number(e.number) === Number(ep));
  if (!epObj?.episodeId) throw new Error(`aniwatch: episode ${ep} not found`);

  const srcRes = await fetch(
    `${base}/api/v2/hianime/episode/sources?animeEpisodeId=${encodeURIComponent(epObj.episodeId)}&server=hd-1&category=${encodeURIComponent(audio)}`,
    { signal: AbortSignal.timeout(TIMEOUT_MS) },
  );
  if (!srcRes.ok) throw new Error(`aniwatch sources HTTP ${srcRes.status}`);
  const srcJson = await srcRes.json();
  const hlsSrc = (srcJson?.data?.sources || []).find((s) => s?.type === 'hls' && s?.url);
  if (!hlsSrc) throw new Error('aniwatch: no hls source returned');

  return { url: hlsSrc.url, referer: base };
}

async function adapterAnimepahe() {
  // TODO: three-hop flow:
  // 1. Search animepahe API (?m=search&q=...) to resolve anime session ID
  // 2. Fetch episode release links (?m=release&id=...) to get kwik embed URLs
  // 3. Extract packed eval(function(p,a,c,k,e,d)...) blob from kwik page to get direct mp4/m3u8
  throw new Error('animepahe: not implemented');
}

// GATED: needs cookie jar (AllAnime episode GraphQL returns NEED_CAPTCHA without session cookie)
const ADAPTERS = [
  { name: 'allanime', fn: async () => { throw new Error('GATED: needs cookie jar'); } },
  { name: 'anikoto', fn: adapterAnikoto },
  { name: 'aniwatch', fn: adapterAniwatch },
  { name: 'animepahe', fn: adapterAnimepahe },
];

/**
 * Resolves a direct browser-playable H.264 stream across Tier 0 adapters.
 * @param {{ slug: string, ep: number | string, audio?: string, env?: any }} params
 */
export async function resolveDirect({ slug, ep, audio = 'sub', env = {} }) {
  const errors = [];
  for (const adapter of ADAPTERS) {
    try {
      const candidate = await adapter.fn({ slug, ep, audio, env });
      const validated = await validateMedia(candidate.url, candidate.referer ?? null);
      return {
        ...validated,
        referer: candidate.referer ?? null,
        provider: adapter.name,
      };
    } catch (err) {
      errors.push(`${adapter.name}: ${err?.message || String(err)}`);
    }
  }
  throw new Error(errors.join(' | '));
}
