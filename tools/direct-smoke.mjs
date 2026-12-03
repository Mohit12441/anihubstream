#!/usr/bin/env node
import { aesEncrypt, aesDecrypt, hexToStr } from '../functions/api/_direct.js';

const args = process.argv.slice(2);
function getArg(name, fallback = '') {
  const idx = args.indexOf(`--${name}`);
  return idx !== -1 && args[idx + 1] ? args[idx + 1] : fallback;
}

const anime = getArg('anime', 'black-clover');
const ep = getArg('ep', '8');
const audio = getArg('audio', 'sub');
const base = getArg('base', process.env.DIRECT_BASE_URL || 'https://anihubstream.com').replace(/\/+$/, '');
const probe = args.includes('--probe');

async function runProbe() {
  const AA_API = 'https://api.allanime.day/api';
  const AA_REF = 'https://allanime.day/';
  console.log(`=== PROBE MODE (${anime} ep ${ep} ${audio}) ===`);

  try {
    const searchQ = `query ($search: SearchInput) { shows(search: $search) { edges { _id name englishName } } }`;
    const searchPayload = {
      query: searchQ,
      variables: { search: { allowAdult: false, allowUnknown: true, query: anime.replace(/-/g, ' ') } },
    };
    const aaReq = await aesEncrypt(JSON.stringify(searchPayload));
    const sRes = await fetch(`${AA_API}?aaReq=${encodeURIComponent(aaReq)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Referer: AA_REF, Origin: 'https://allanime.day' },
      body: JSON.stringify(searchPayload),
    });
    const sRaw = await sRes.text();
    console.log('[allanime search]', sRes.status, sRaw.slice(0, 500));

    let sParsed = null;
    try {
      const j = JSON.parse(sRaw);
      sParsed = typeof j?.data === 'string' ? JSON.parse(await aesDecrypt(j.data)) : j?.data;
    } catch {}
    const showId = sParsed?.shows?.edges?.[0]?._id;
    console.log('[allanime showId]', showId || 'NOT FOUND');

    if (showId) {
      const epQ = `query ($showId: String!, $translationType: VaildTranslationTypeEnumType!, $episodeString: String!) {
        episode(showId: $showId, translationType: $translationType, episodeString: $episodeString) { episodeString sourceUrls }
      }`;
      const epPayload = {
        query: epQ,
        variables: { showId, translationType: audio === 'dub' ? 'dub' : 'sub', episodeString: String(ep) },
      };
      const epReq = await aesEncrypt(JSON.stringify(epPayload));
      const eRes = await fetch(`${AA_API}?aaReq=${encodeURIComponent(epReq)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', Referer: AA_REF, Origin: 'https://allanime.day' },
        body: JSON.stringify(epPayload),
      });
      const eRaw = await eRes.text();
      console.log('[allanime episode]', eRes.status, eRaw.slice(0, 800));
      try {
        const j = JSON.parse(eRaw);
        const eParsed = typeof j?.data === 'string' ? JSON.parse(await aesDecrypt(j.data)) : j?.data;
        const luf = (eParsed?.episode?.sourceUrls || []).find((s) => s?.sourceName === 'Luf-mp4');
        if (luf?.sourceUrl) {
          const clockPath = hexToStr(luf.sourceUrl.replace(/^--/, '')).replace('/clock', '/clock.json');
          const clockUrl = clockPath.startsWith('http') ? clockPath : `https://allanime.day${clockPath}`;
          const cRes = await fetch(clockUrl, { headers: { Referer: AA_REF } });
          console.log('[allanime clock]', cRes.status, (await cRes.text()).slice(0, 800));
        }
      } catch (err) {
        console.log('[allanime clock err]', err?.message || err);
      }
    }
  } catch (err) {
    console.log('[allanime probe error]', err?.message || err);
  }

  const aniwatchBase = (process.env.ANIWATCH_API || '').replace(/\/+$/, '');
  if (aniwatchBase) {
    try {
      const aRes = await fetch(`${aniwatchBase}/api/v2/hianime/anime/${encodeURIComponent(anime)}`);
      console.log('[aniwatch anime]', aRes.status, (await aRes.text()).slice(0, 500));
    } catch (err) {
      console.log('[aniwatch probe error]', err?.message || err);
    }
  } else {
    console.log('[aniwatch] ANIWATCH_API not set');
  }

  console.log('[animepahe] not implemented (stub)');
  process.exit(1);
}

async function runSmoke() {
  const endpoint = `${base}/api/direct?anime_id=${encodeURIComponent(anime)}&ep=${encodeURIComponent(ep)}&audio=${encodeURIComponent(audio)}`;
  console.log('GET', endpoint);
  const res = await fetch(endpoint);
  const cc = res.headers.get('cache-control') || '';
  const bodyText = await res.text();
  if (!res.ok) {
    console.error(`FAIL: /api/direct returned HTTP ${res.status}: ${bodyText}`);
    process.exit(1);
  }
  const data = JSON.parse(bodyText);
  console.log('Response:', { ...data, cacheControl: cc });

  if (!cc.includes('no-store')) {
    console.error(`FAIL: expected cache-control: no-store, got "${cc}"`);
    process.exit(1);
  }
  if (!data?.url) {
    console.error('FAIL: missing url in /api/direct response');
    process.exit(1);
  }

  const mediaRes = await fetch(data.url, {
    headers: {
      ...(data.referer ? { Referer: data.referer } : {}),
      Range: 'bytes=0-4095',
    },
  });
  if (!mediaRes.ok && mediaRes.status !== 206) {
    console.error(`FAIL: media url returned HTTP ${mediaRes.status}`);
    process.exit(1);
  }
  const ct = (mediaRes.headers.get('content-type') || '').toLowerCase();
  const buf = new Uint8Array(await mediaRes.arrayBuffer());
  const head = new TextDecoder().decode(buf.slice(0, 64));

  const isM3u8 = head.trimStart().startsWith('#EXTM3U');
  const isMp4 = ct.startsWith('video/') && new TextDecoder().decode(buf.slice(0, 512)).includes('ftyp');
  if (!isM3u8 && !isMp4) {
    console.error(`FAIL: media is neither #EXTM3U nor video/mp4 with ftyp (ct=${ct})`);
    process.exit(1);
  }

  console.log(`PASS: provider=${data.provider} height=${data.height} status=${mediaRes.status} type=${isM3u8 ? 'HLS' : 'MP4'}`);
  process.exit(0);
}

if (probe) {
  runProbe();
} else {
  runSmoke();
}
