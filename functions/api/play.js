// @ts-check
import { HttpError, buildAudioTracks, cleanDisplayTitle, deriveSlugCandidates, errorResponse, findAnimeByCandidates, formatServerName, json, ok, withEdgeCache } from './_lib.js';
import { resolveMegaplayDirect, isMegaplayTokenValid } from './_megaplay.js';
import { resolveZokoEmbedEdge } from './hianime/_zoko.js';
import { resolveHiAnimeV2Direct } from './hianime/_hianime_v2.js';
import { resolveAniPmBetaDirect } from './_anipm.js';
import { resolveAniWatchDirect } from './_aniwatch.js';
import { resolveAnimeSaltDirect } from './_animesalt.js';
import { resolveKaaEpisode } from './_kaa.js';
import { resolvePikPakShare } from './_pikpak.js';
import { rezkaFetch, parseStreams, hdrezkaMeta, searchRezka } from '../_lib/hdrezka.js';

const BRIDGE_TIMEOUT_MS = 2_000;
const ANISKIP_TIMEOUT_MS = 500;
const ANISKIP_BASE = 'https://api.aniskip.com/v2';

// In-worker ephemeral memory cache for direct streams (avoids burning D1 monthly write quota)
const STREAM_MEM_CACHE = new Map();
const STREAM_MEM_MAX_SIZE = 1000;
const STREAM_MEM_TTL_MS = 20 * 60 * 1000;

function setStreamMemCache(key, value) {
  if (STREAM_MEM_CACHE.size >= STREAM_MEM_MAX_SIZE) {
    const oldestKey = STREAM_MEM_CACHE.keys().next().value;
    if (oldestKey) STREAM_MEM_CACHE.delete(oldestKey);
  }
  STREAM_MEM_CACHE.set(key, value);
}

function formatLanguageLabel(code) {
  if (!code) return 'English';
  const c = code.toLowerCase();
  if (c === 'ja' || c === 'jpn') return 'Japanese';
  if (c === 'en' || c === 'eng') return 'English';
  if (c === 'hi' || c === 'hin') return 'Hindi';
  if (c === 'es' || c === 'spa') return 'Spanish';
  if (c === 'fr' || c === 'fra') return 'French';
  if (c === 'de' || c === 'deu') return 'German';
  if (c === 'it' || c === 'ita') return 'Italian';
  if (c === 'pt' || c === 'por') return 'Portuguese';
  if (c === 'ru' || c === 'rus') return 'Russian';
  if (c === 'ar' || c === 'ara') return 'Arabic';
  return code.toUpperCase();
}

async function fetchAniSkip(db, malId, ep, duration) {
  if (!malId || malId <= 0) return null;
  try {
    let targetMalId = malId;
    let targetEp = ep;

    // Check relation rules in D1 cache first
    const ruleCacheKey = `aniskip:rules:${malId}`;
    let rules = null;
    if (db) {
      try {
        const cached = await db.prepare(
          'SELECT data FROM stream_cache WHERE key = ?1 AND expires_at > ?2'
        ).bind(ruleCacheKey, Date.now()).first();
        if (cached?.data) rules = JSON.parse(cached.data);
      } catch {}
    }

    if (!rules) {
      try {
        const ruleRes = await fetch(`${ANISKIP_BASE}/relation-rules/${encodeURIComponent(malId)}`, {
          headers: { accept: 'application/json' },
          signal: AbortSignal.timeout(800),
        });
        if (ruleRes.ok) {
          const ruleData = await ruleRes.json().catch(() => null);
          rules = (ruleData?.found && Array.isArray(ruleData.rules)) ? ruleData.rules : [];
        } else {
          rules = [];
        }
        if (db) {
          const ruleTtl = Date.now() + 30 * 24 * 3600 * 1000;
          try {
            db.prepare(
              'INSERT OR REPLACE INTO stream_cache (key, data, expires_at) VALUES (?1, ?2, ?3)'
            ).bind(ruleCacheKey, JSON.stringify(rules), ruleTtl).run?.()?.catch?.(() => {});
          } catch {}
        }
      } catch {
        // Continue with targetMalId
      }
    }

    if (Array.isArray(rules)) {
      for (const rule of rules) {
        const fromStart = Number(rule.from?.start ?? 1);
        const fromEnd = rule.from?.end !== undefined ? Number(rule.from.end) : Number.POSITIVE_INFINITY;
        if (ep >= fromStart && ep <= fromEnd) {
          const toMalId = Number(rule.to?.malId);
          const toStart = Number(rule.to?.start ?? 1);
          if (Number.isInteger(toMalId) && toMalId > 0) {
            targetMalId = toMalId;
            targetEp = toStart + (ep - fromStart);
            break;
          }
        }
      }
    }

    const queryUrl = new URL(`${ANISKIP_BASE}/skip-times/${encodeURIComponent(targetMalId)}/${encodeURIComponent(targetEp)}`);
    queryUrl.searchParams.append('types[]', 'op');
    queryUrl.searchParams.append('types[]', 'ed');
    queryUrl.searchParams.append('types[]', 'mixed-op');
    queryUrl.searchParams.append('types[]', 'mixed-ed');
    queryUrl.searchParams.append('types[]', 'recap');
    queryUrl.searchParams.set('episodeLength', String(duration > 0 ? duration : 0));

    const res = await fetch(queryUrl.toString(), {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(ANISKIP_TIMEOUT_MS),
    });

    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    if (!data?.found || !Array.isArray(data.results)) return null;

    let op = null;
    let ed = null;
    let recap = null;

    for (const r of data.results) {
      const type = r.skipType;
      const interval = r.interval;
      if (!interval || typeof interval.startTime !== 'number' || typeof interval.endTime !== 'number') continue;
      const formatted = {
        start: interval.startTime,
        end: interval.endTime,
        label: type === 'recap' ? 'Recap' : type.includes('op') ? 'Opening' : 'Ending',
      };
      if (type === 'op' || type === 'mixed-op') op ??= formatted;
      else if (type === 'ed' || type === 'mixed-ed') ed ??= formatted;
      else if (type === 'recap') recap ??= formatted;
    }

    return { op, ed, recap };
  } catch {
    return null;
  }
}

async function resolveSkipTimes(db, malId, ep, duration, rawEpisodeMarkers, animeId = '') {
  // 1. Check local D1 episode markers (0ms)
  if (rawEpisodeMarkers) {
    try {
      const markers = typeof rawEpisodeMarkers === 'string' ? JSON.parse(rawEpisodeMarkers) : rawEpisodeMarkers;
      if (Array.isArray(markers) && markers.length > 0) {
        let op = null;
        let ed = null;
        let recap = null;
        for (const m of markers) {
          const formatted = {
            start: m.start,
            end: m.end,
            label: m.label || (m.kind === 'outro' ? 'Ending' : m.kind === 'recap' ? 'Recap' : 'Opening'),
            source: 'aniskip',
            confidence: 1.0,
          };
          if (m.kind === 'intro') op ??= formatted;
          else if (m.kind === 'outro') ed ??= formatted;
          else if (m.kind === 'recap') recap ??= formatted;
        }
        if (op || ed || recap) {
          return { op, ed, recap };
        }
      }
    } catch {
      // parse failed, continue
    }
  }

  // 2. Check stream_cache in D1 (1ms)
  if (malId && malId > 0 && db) {
    const cacheKey = `aniskip:${malId}:${ep}`;
    try {
      const cached = await db.prepare(
        'SELECT data FROM stream_cache WHERE key = ?1 AND expires_at > ?2'
      ).bind(cacheKey, Date.now()).first();
      if (cached?.data) {
        const parsed = JSON.parse(cached.data);
        if (!parsed.empty) {
          return {
            op: parsed.op ? { ...parsed.op, source: 'aniskip', confidence: 1.0 } : null,
            ed: parsed.ed ? { ...parsed.ed, source: 'aniskip', confidence: 1.0 } : null,
            recap: parsed.recap ? { ...parsed.recap, source: 'aniskip', confidence: 1.0 } : null,
          };
        }
      }
    } catch {}

    // 3. Fallback to AniSkip API with short 1200ms timeout
    const skip = await fetchAniSkip(db, malId, ep, duration);
    if (skip && (skip.op || skip.ed || skip.recap)) {
      const expiresAt = Date.now() + 30 * 24 * 3600 * 1000;
      try {
        db.prepare(
          'INSERT OR REPLACE INTO stream_cache (key, data, expires_at) VALUES (?1, ?2, ?3)'
        ).bind(cacheKey, JSON.stringify(skip), expiresAt).run?.()?.catch?.(() => {});
      } catch {}
      return {
        op: skip.op ? { ...skip.op, source: 'aniskip', confidence: 1.0 } : null,
        ed: skip.ed ? { ...skip.ed, source: 'aniskip', confidence: 1.0 } : null,
        recap: skip.recap ? { ...skip.recap, source: 'aniskip', confidence: 1.0 } : null,
      };
    } else {
      const expiresAt = Date.now() + 7 * 24 * 3600 * 1000;
      try {
        db.prepare(
          'INSERT OR REPLACE INTO stream_cache (key, data, expires_at) VALUES (?1, ?2, ?3)'
        ).bind(cacheKey, JSON.stringify({ empty: true }), expiresAt).run?.()?.catch?.(() => {});
      } catch {}
    }
  }

  // 4. Sibling Episode Learned Template (Cour pattern heuristic)
  if (db && animeId && ep > 1) {
    try {
      const { results: siblings } = await db.prepare(
        `SELECT markers FROM episode WHERE anime_id = ?1 AND markers IS NOT NULL AND markers != '[]' LIMIT 4`
      ).bind(animeId).all().catch(() => ({ results: [] }));

      if (Array.isArray(siblings) && siblings.length > 0) {
        for (const sib of siblings) {
          try {
            const sibMarkers = typeof sib.markers === 'string' ? JSON.parse(sib.markers) : sib.markers;
            const sibIntro = sibMarkers?.find((m) => m.kind === 'intro');
            const sibOutro = sibMarkers?.find((m) => m.kind === 'outro');

            // Standard TV OP is between 75s and 105s in length
            if (sibIntro && (sibIntro.end - sibIntro.start) >= 75 && (sibIntro.end - sibIntro.start) <= 105) {
              const op = {
                start: sibIntro.start,
                end: sibIntro.end,
                label: 'Opening',
                source: 'learned_template',
                confidence: 0.85,
              };
              let ed = null;
              if (sibOutro && duration > 600) {
                ed = {
                  start: Math.min(sibOutro.start, duration - 100),
                  end: Math.min(sibOutro.end, duration - 10),
                  label: 'Ending',
                  source: 'learned_template',
                  confidence: 0.85,
                };
              }
              return { op, ed, recap: null };
            }
          } catch {}
        }
      }
    } catch {}
  }

  // 5. Structural TV Anime Estimator (Standard 90-second TV window)
  if (duration >= 1000 && duration <= 1800 && ep > 1) {
    return {
      op: {
        start: 90,
        end: 180,
        label: 'Opening',
        source: 'estimated',
        confidence: 0.65,
      },
      ed: {
        start: Math.max(duration - 120, 0),
        end: Math.max(duration - 30, 0),
        label: 'Ending',
        source: 'estimated',
        confidence: 0.65,
      },
      recap: null,
    };
  }

  return null;
}

const ANIME_META_CACHE = new Map();
const ANIME_META_CACHE_TTL = 60 * 60 * 1000; // 1 hour metadata cache in isolate memory

async function lookupAnimeMetadata(db, id, ep) {
  if (!db || !id) return { id, animeRow: null };
  const cacheKey = `${id}:${ep}`;
  const cached = ANIME_META_CACHE.get(cacheKey);
  if (cached && Date.now() < cached.expires) {
    return cached.data;
  }

  let resolvedId = id;
  try {
    const r = await db.prepare('SELECT to_id FROM anime_redirect WHERE from_id = ?1').bind(resolvedId).first();
    if (r?.to_id) {
      resolvedId = r.to_id;
    } else {
      const playCandidates = deriveSlugCandidates(resolvedId);
      const foundCard = await findAnimeByCandidates(db, playCandidates);
      if (foundCard?.id) {
        resolvedId = foundCard.id;
      } else {
        const p = await db.prepare(
          `SELECT id FROM anime WHERE json_extract(source_ids, '$.hianime') = ?1 OR json_extract(source_ids, '$.anikoto') = ?1 LIMIT 1`
        ).bind(resolvedId).first().catch(() => null);
        if (p?.id) resolvedId = p.id;
      }
    }
  } catch {
    // anime_redirect table may not exist yet or no redirect
  }

  let animeRow = null;
  try {
    animeRow = await db.prepare(
      `SELECT a.id, a.title, a.status, a.source_ids, a.skip_key_id, a.skip_key_space,
              e.runtime_seconds, e.markers,
              m.mal_id, m.kitsu_id, m.anilist_id,
              m.anikoto_slug, m.hianime_slug, m.aniwatch_slug
       FROM anime a
       LEFT JOIN episode e ON (e.anime_id = a.id AND e.n = ?2)
       LEFT JOIN anime_id_map m ON m.anime_id = a.id
       WHERE a.id = ?1`
    ).bind(resolvedId, ep).first();
  } catch {
    // If anime_id_map table does not exist in production D1 yet, query anime directly
    animeRow = await db.prepare(
      `SELECT a.id, a.title, a.status, a.source_ids, a.skip_key_id, a.skip_key_space,
              e.runtime_seconds, e.markers
       FROM anime a
       LEFT JOIN episode e ON (e.anime_id = a.id AND e.n = ?2)
       WHERE a.id = ?1`
    ).bind(resolvedId, ep).first().catch(() => null);
  }

  if (!animeRow && resolvedId) {
    try {
      const cleanPattern = `%${resolvedId.replace(/[-_]+/g, '%').slice(0, 30)}%`;
      animeRow = await db.prepare(`
        SELECT a.id, a.title, a.status, a.source_ids, a.skip_key_id, a.skip_key_space,
               e.runtime_seconds, e.markers,
               m.mal_id, m.kitsu_id, m.anilist_id,
               m.anikoto_slug, m.hianime_slug, m.aniwatch_slug
        FROM anime a
        LEFT JOIN episode e ON (e.anime_id = a.id AND e.n = ?2)
        LEFT JOIN anime_id_map m ON m.anime_id = a.id
        WHERE a.id LIKE ?1 OR LOWER(a.title) LIKE ?1
        LIMIT 1
      `).bind(cleanPattern, ep).first();
      if (animeRow) resolvedId = animeRow.id;
    } catch {}
  }

  const resData = { id: resolvedId, animeRow };
  if (ANIME_META_CACHE.size >= 1000) {
    const first = ANIME_META_CACHE.keys().next().value;
    if (first) ANIME_META_CACHE.delete(first);
  }
  ANIME_META_CACHE.set(cacheKey, { data: resData, expires: Date.now() + ANIME_META_CACHE_TTL });
  return resData;
}

function buildDefaultServers(resolveUrl, { resolvedAnilistId, animeRow, resolvedTitle, hasRezkaBridge = false }) {
  const jaAudio = [{ id: 'audio-0', language: 'ja', label: 'Japanese (Original)', default: true }];
  const enDub = [{ id: 'audio-1', language: 'en', label: 'English Dub', default: true }];

  const makeServer = ({ id, name, provider, streamUrl, type = 'hls', quality = '1080p', audio = 'sub', audioTracks = jaAudio, resolvedTitle: rt, status = 'ready', unavailableReason = null }) => ({
    id,
    name,
    provider,
    status,
    unavailableReason,
    streamUrl,
    type,
    quality,
    audio,
    audioTracks,
    subtitles: [],
    downloads: [],
    ...(rt ? { resolvedTitle: rt } : {}),
  });

  const anikotoSubs = ['HD-1', 'Vidstream-2', 'Vidstream-1', 'HD-2'].map((srv) =>
    makeServer({
      id: `anikoto:${srv}`,
      name: `AniKoto · ${srv}`,
      provider: 'anikoto',
      streamUrl: resolveUrl({ audio: 'sub', provider: 'anikoto', server: srv }),
    })
  );

  const anikotoDubs = ['HD-1', 'Vidstream-2', 'Vidstream-1', 'HD-2'].map((srv) =>
    makeServer({
      id: `anikoto:${srv}-dub`,
      name: `AniKoto · ${srv} (DUB)`,
      provider: 'anikoto',
      streamUrl: resolveUrl({ audio: 'dub', provider: 'anikoto', server: srv }),
      type: 'dub',
      audio: 'dub',
      audioTracks: enDub,
    })
  );

  const hianimeSubs = ['HD-3', 'HD-2'].map((srv) =>
    makeServer({
      id: `hianime:${srv}`,
      name: formatServerName('hianime', srv),
      provider: 'hianime',
      streamUrl: resolveUrl({ audio: 'sub', provider: 'hianime', server: srv }),
    })
  );

  const hianimeDubs = ['HD-3', 'HD-2'].map((srv) =>
    makeServer({
      id: `hianime:${srv}-dub`,
      name: formatServerName('hianime', `${srv} (DUB)`),
      provider: 'hianime',
      streamUrl: resolveUrl({ audio: 'dub', provider: 'hianime', server: srv }),
      type: 'hls',
      audio: 'dub',
      audioTracks: enDub,
    })
  );

  const aniwatchSubs = ['MGCLD', 'BYFMS', 'DGHG'].map((srv) =>
    makeServer({
      id: `aniwatch:${srv}`,
      name: formatServerName('aniwatch', srv),
      provider: 'aniwatch',
      streamUrl: resolveUrl({ audio: 'sub', provider: 'aniwatch', server: srv }),
      type: 'native-extract',
      hardcodedSubs: true,
    })
  );

  const aniwatchDubs = ['MGCLD', 'BYFMS', 'DGHG'].map((srv) =>
    makeServer({
      id: `aniwatch:${srv}-dub`,
      name: formatServerName('aniwatch', `${srv} (DUB)`),
      provider: 'aniwatch',
      streamUrl: resolveUrl({ audio: 'dub', provider: 'aniwatch', server: srv }),
      type: 'native-extract',
      audio: 'dub',
      audioTracks: enDub,
    })
  );

  const servers = [
    ...anikotoSubs,
    ...anikotoDubs,
    ...hianimeSubs,
    ...hianimeDubs,
    ...aniwatchSubs,
    ...aniwatchDubs,
  ];

  let anilistId = resolvedAnilistId || animeRow?.anilist_id;
  if (!anilistId && animeRow?.source_ids) {
    try {
      const s = JSON.parse(animeRow.source_ids);
      if (s.anilist) anilistId = Number(s.anilist);
    } catch {}
  }

  if (anilistId || resolvedTitle) {
    servers.push({
      id: 'anipm:beta',
      provider: 'anipm',
      name: 'AniPM · Beta',
      audio: 'sub',
      status: 'ready',
      unavailableReason: null,
      streamUrl: resolveUrl({ audio: 'sub', provider: 'anipm', server: 'beta' }),
      audioTracks: [],
      subtitles: [],
      quality: '1080p',
    });
    servers.push({
      id: 'anipm:beta-dub',
      provider: 'anipm',
      name: 'AniPM · Beta (DUB)',
      audio: 'dub',
      status: 'ready',
      unavailableReason: null,
      streamUrl: resolveUrl({ audio: 'dub', provider: 'anipm', server: 'beta' }),
      audioTracks: [],
      subtitles: [],
      quality: '1080p',
    });
  }

  servers.push(
    makeServer({
      id: 'hdrezka:1080p',
      name: 'HDRezka · Original (Japanese)',
      provider: 'hdrezka',
      streamUrl: resolveUrl({ audio: 'sub', provider: 'hdrezka', server: '1080p' }),
      type: 'mp4',
      quality: '1080p',
      audio: 'sub',
      status: hasRezkaBridge ? 'ready' : 'unavailable',
      unavailableReason: hasRezkaBridge ? null : 'Proxy Required',
      audioTracks: jaAudio,
    }),
    makeServer({
      id: 'hdrezka:studioband-dub',
      name: 'HDRezka · Studio Band (RU Dub)',
      provider: 'hdrezka',
      streamUrl: resolveUrl({ audio: 'dub', provider: 'hdrezka', server: 'studioband-dub' }),
      type: 'mp4',
      quality: '1080p',
      audio: 'dub',
      status: hasRezkaBridge ? 'ready' : 'unavailable',
      unavailableReason: hasRezkaBridge ? null : 'Proxy Required',
      audioTracks: [{ id: 'audio-ru', language: 'ru', label: 'Studio Band Dub', default: true }],
    }),
    makeServer({
      id: 'hdrezka:anilibria-dub',
      name: 'HDRezka · AniLibria (RU Dub)',
      provider: 'hdrezka',
      streamUrl: resolveUrl({ audio: 'dub', provider: 'hdrezka', server: 'anilibria-dub' }),
      type: 'mp4',
      quality: '1080p',
      audio: 'dub',
      status: hasRezkaBridge ? 'ready' : 'unavailable',
      unavailableReason: hasRezkaBridge ? null : 'Proxy Required',
      audioTracks: [{ id: 'audio-ru', language: 'ru', label: 'AniLibria Dub', default: true }],
    }),
    makeServer({
      id: 'hdrezka:tvshows-dub',
      name: 'HDRezka · TVShows (RU Dub)',
      provider: 'hdrezka',
      streamUrl: resolveUrl({ audio: 'dub', provider: 'hdrezka', server: 'tvshows-dub' }),
      type: 'mp4',
      quality: '1080p',
      audio: 'dub',
      status: hasRezkaBridge ? 'ready' : 'unavailable',
      unavailableReason: hasRezkaBridge ? null : 'Proxy Required',
      audioTracks: [{ id: 'audio-ru', language: 'ru', label: 'TVShows Dub', default: true }],
    }),
    makeServer({
      id: 'hdrezka:jam-dub',
      name: 'HDRezka · JAM (RU Dub)',
      provider: 'hdrezka',
      streamUrl: resolveUrl({ audio: 'dub', provider: 'hdrezka', server: 'jam-dub' }),
      type: 'mp4',
      quality: '1080p',
      audio: 'dub',
      status: hasRezkaBridge ? 'ready' : 'unavailable',
      unavailableReason: hasRezkaBridge ? null : 'Proxy Required',
      audioTracks: [{ id: 'audio-ru', language: 'ru', label: 'JAM Dub', default: true }],
    }),
    makeServer({
      id: 'hdrezka:dreamcast-dub',
      name: 'HDRezka · DreamCast (RU Dub)',
      provider: 'hdrezka',
      streamUrl: resolveUrl({ audio: 'dub', provider: 'hdrezka', server: 'dreamcast-dub' }),
      type: 'mp4',
      quality: '1080p',
      audio: 'dub',
      status: hasRezkaBridge ? 'ready' : 'unavailable',
      unavailableReason: hasRezkaBridge ? null : 'Proxy Required',
      audioTracks: [{ id: 'audio-ru', language: 'ru', label: 'DreamCast Dub', default: true }],
    }),
    makeServer({
      id: 'hdrezka:fanvoxua-ua-dub',
      name: 'HDRezka · FanVoxUA (UA Dub) 🇺🇦',
      provider: 'hdrezka',
      streamUrl: resolveUrl({ audio: 'dub', provider: 'hdrezka', server: 'fanvoxua-ua-dub' }),
      type: 'mp4',
      quality: '1080p',
      audio: 'dub',
      status: hasRezkaBridge ? 'ready' : 'unavailable',
      unavailableReason: hasRezkaBridge ? null : 'Proxy Required',
      audioTracks: [{ id: 'audio-uk', language: 'uk', label: 'FanVoxUA Dub 🇺🇦', default: true }],
    }),
    makeServer({
      id: 'hdrezka:lifecycle-ua-dub',
      name: 'HDRezka · Lifecycle (UA Dub) 🇺🇦',
      provider: 'hdrezka',
      streamUrl: resolveUrl({ audio: 'dub', provider: 'hdrezka', server: 'lifecycle-ua-dub' }),
      type: 'mp4',
      quality: '1080p',
      audio: 'dub',
      status: hasRezkaBridge ? 'ready' : 'unavailable',
      unavailableReason: hasRezkaBridge ? null : 'Proxy Required',
      audioTracks: [{ id: 'audio-uk', language: 'uk', label: 'Lifecycle Dub 🇺🇦', default: true }],
    }),
    makeServer({
      id: 'hdrezka:amanogawa-ua-dub',
      name: 'HDRezka · Amanogawa (UA Dub) 🇺🇦',
      provider: 'hdrezka',
      streamUrl: resolveUrl({ audio: 'dub', provider: 'hdrezka', server: 'amanogawa-ua-dub' }),
      type: 'mp4',
      quality: '1080p',
      audio: 'dub',
      status: hasRezkaBridge ? 'ready' : 'unavailable',
      unavailableReason: hasRezkaBridge ? null : 'Proxy Required',
      audioTracks: [{ id: 'audio-uk', language: 'uk', label: 'Amanogawa Dub 🇺🇦', default: true }],
    })
  );

  servers.push(
    makeServer({
      id: 'hindiflix:hindi-dub',
      name: 'HindiFlix · Hindi Dub (Direct MP4)',
      provider: 'hindiflix',
      streamUrl: resolveUrl({ audio: 'hindi', provider: 'hindiflix', server: 'hindi-dub' }),
      type: 'mp4',
      quality: '1080p',
      audio: 'hindi',
      status: 'ready',
      audioTracks: [{ id: 'audio-hi', language: 'hi', label: 'Hindi Dub', default: true }],
      subtitles: [],
    })
  );

  servers.push(
    makeServer({
      id: 'animesalt:nekomux',
      name: 'AnimeSalt · Multi-Audio (Hindi/Eng/Jap)',
      provider: 'animesalt',
      streamUrl: resolveUrl({ audio: 'dub', provider: 'animesalt', server: 'nekomux' }),
      type: 'hls',
      quality: '1080p',
      audio: 'dub',
      status: 'ready',
      audioTracks: [
        { id: 'animesalt-hi', language: 'hi', label: 'Hindi (Multi-Audio)', default: true },
        { id: 'animesalt-en', language: 'en', label: 'English Dub', default: false },
        { id: 'animesalt-ja', language: 'ja', label: 'Japanese', default: false },
      ],
      subtitles: [],
    })
  );

  servers.push(
    makeServer({
      id: 'kaa:vidstreaming',
      name: 'KAA · VidStreaming (4K/1080p)',
      provider: 'kaa',
      streamUrl: resolveUrl({ audio: 'sub', provider: 'kaa', server: 'vidstreaming' }),
      type: 'hls',
      quality: '1080p',
      audio: 'sub',
      status: 'unavailable',
      unavailableReason: 'KAA stream CDN rate-limits edge proxy.',
      audioTracks: [{ id: 'audio-ja', language: 'ja', label: 'Japanese (Original)', default: true }],
      subtitles: [],
    }),
    makeServer({
      id: 'kaa:catstream',
      name: 'KAA · CatStream (1080p)',
      provider: 'kaa',
      streamUrl: resolveUrl({ audio: 'sub', provider: 'kaa', server: 'catstream' }),
      type: 'hls',
      quality: '1080p',
      audio: 'sub',
      status: 'unavailable',
      unavailableReason: 'KAA stream CDN rate-limits edge proxy.',
      audioTracks: [{ id: 'audio-ja', language: 'ja', label: 'Japanese (Original)', default: true }],
      subtitles: [],
    }),
    makeServer({
      id: 'kaa:vidstreaming-dub',
      name: 'KAA · VidStreaming (DUB)',
      provider: 'kaa',
      streamUrl: resolveUrl({ audio: 'dub', provider: 'kaa', server: 'vidstreaming' }),
      type: 'hls',
      quality: '1080p',
      audio: 'dub',
      status: 'unavailable',
      unavailableReason: 'KAA stream CDN rate-limits edge proxy.',
      audioTracks: [{ id: 'audio-en', language: 'en', label: 'English Dub', default: true }],
      subtitles: [],
    })
  );

  servers.push(
    makeServer({
      id: 'torrent:P2P-1',
      name: 'P2P Swarm · WebTorrent',
      provider: 'torrent',
      streamUrl: resolveUrl({ audio: 'sub', provider: 'torrent', server: 'P2P-1' }),
      type: 'torrent',
    })
  );

  return servers;
}

function buildProviderRegistryBuckets(serversList) {
  const buckets = {};
  if (!Array.isArray(serversList)) return buckets;
  for (const s of serversList) {
    if (!s || !s.id) continue;
    const providerKey = (s.provider || (s.id.includes(':') ? s.id.split(':')[0] : 'anikoto')).toLowerCase();
    const normalizedKey = providerKey.includes('torrent') || providerKey.includes('p2p') ? 'p2p' : providerKey;
    if (!buckets[normalizedKey]) {
      const displayName =
        normalizedKey === 'anikoto' ? 'AniKoto' :
        normalizedKey === 'hianime' ? 'HiAnime' :
        normalizedKey === 'aniwatch' ? 'AniWatch' :
        normalizedKey === 'anipm' ? 'AniPM' :
        normalizedKey === 'hdrezka' ? 'HDRezka' :
        normalizedKey === 'p2p' ? 'P2P Swarm' :
        normalizedKey.toUpperCase();
      buckets[normalizedKey] = {
        id: normalizedKey,
        name: displayName,
        status: 'ready',
        servers: { sub: [], dub: [] },
      };
    }
    const isDub = s.audio === 'dub' || (s.type && s.type.toLowerCase() === 'dub') || s.id.includes('-dub');
    if (isDub) {
      if (!buckets[normalizedKey].servers.dub.some((x) => x.id === s.id)) {
        buckets[normalizedKey].servers.dub.push(s);
      }
    } else {
      if (!buckets[normalizedKey].servers.sub.some((x) => x.id === s.id)) {
        buckets[normalizedKey].servers.sub.push(s);
      }
    }
  }
  return buckets;
}

/**
 * Universal Layer 1 Play Endpoint:
 * Resolves unified player payload containing multi-server candidate list,
 * direct streams, external subtitles, audio tracks, downloads, and AniSkip intervals.
 *
 * GET /api/play?id=<animeId>&ep=<ep>&audio=<sub|dub|hindi>&provider=<name>&server=<name>
 */
export const onRequestGet = async ({ request, env, waitUntil }) => {
  return withEdgeCache(
    request,
    env,
    300,
    async () => {
      try {
        const url = new URL(request.url);
    let id = url.searchParams.get('id') || url.searchParams.get('animeId') || '';
    const titleParam = url.searchParams.get('title') || '';
    const malIdParam = url.searchParams.get('malId') || '';
    const ep = Math.max(1, Number.parseInt(url.searchParams.get('ep') ?? '1', 10) || 1);
    let season = Math.max(1, Number.parseInt(url.searchParams.get('season') ?? '1', 10) || 1);
    if (!url.searchParams.has('season')) {
      const sMatch = (id || titleParam || '').match(/(?:season|part|s)[-_ ]*(\d+)/i);
      if (sMatch) season = Math.max(1, Number.parseInt(sMatch[1], 10) || 1);
    }
    const audio = url.searchParams.get('audio') === 'hindi' ? 'hindi' : url.searchParams.get('audio') === 'dub' ? 'dub' : 'sub';
    const rawProvider = url.searchParams.get('provider') || '';
    let serverParam = url.searchParams.get('server') || '';
    if (serverParam.toLowerCase() === 'mega') serverParam = 'MegaPlay';

    const anilistParam = url.searchParams.get('anilist') || '';
    const anilistIdFromParam = /^\d+$/.test(anilistParam) ? Number.parseInt(anilistParam, 10) : 0;
    let resolvedTitle = titleParam;
    let resolvedMalId = malIdParam ? Number.parseInt(malIdParam, 10) : 0;
    let resolvedAnilistId = anilistIdFromParam || (/^\d+$/.test(id) ? Number.parseInt(id, 10) : 0);
    let durationSeconds = 1440;
    let rawEpisodeMarkers = null;
    let animeRow = null;

    // Look up anime metadata and ID mappings in D1
    if (env.ANIHUB && id) {
      const meta = await lookupAnimeMetadata(env.ANIHUB, id, ep);
      id = meta.id;
      animeRow = meta.animeRow;
      if (animeRow) {
        if (!resolvedTitle) resolvedTitle = animeRow.title;
        if (animeRow.runtime_seconds) durationSeconds = animeRow.runtime_seconds;
        if (animeRow.markers) rawEpisodeMarkers = animeRow.markers;

        if (animeRow.status === 'Upcoming' || animeRow.status === 'NOT_YET_RELEASED') {
          return ok({
            title: resolvedTitle,
            episode: ep,
            status: 'unreleased',
            error: 'This anime has not yet been released.',
            servers: [],
            subtitles: [],
            audioTracks: buildAudioTracks(audio),
            aniskip: null,
            downloads: [],
          });
        }

        if (!resolvedMalId) {
          if (animeRow.mal_id) {
            resolvedMalId = animeRow.mal_id;
          } else if (animeRow.skip_key_space === 'mal' && animeRow.skip_key_id) {
            resolvedMalId = animeRow.skip_key_id;
          }
        }
        if (animeRow.anilist_id) {
          resolvedAnilistId = animeRow.anilist_id;
        }
        if (animeRow.source_ids) {
          try {
            const s = JSON.parse(animeRow.source_ids);
            if (!resolvedMalId && s.mal) resolvedMalId = Number(s.mal);
            if (!resolvedAnilistId && s.anilist) resolvedAnilistId = Number(s.anilist);
          } catch {
            // ignore
          }
        }
      }
    }

    let pmRows = [];
    let providerHealth = {
      anikoto: { status: 'healthy', latencyMs: 85 },
      hianime: { status: 'healthy', latencyMs: 140 },
      aniwatch: { status: 'healthy', latencyMs: 210 },
      anipm: { status: 'healthy', latencyMs: 70 },
      torrent: { status: 'healthy', latencyMs: 45, peers: 12 },
    };

    if (env.ANIHUB) {
      if (id) {
        try {
          const pmRes = await env.ANIHUB.prepare(
            'SELECT provider_id, provider_slug FROM anime_provider_mapping WHERE anime_id = ?1'
          ).bind(id).all();
          pmRows = pmRes?.results || [];
        } catch {}
      }

      try {
        const healthRow = await env.ANIHUB.prepare(
          "SELECT value FROM sync_meta WHERE key = 'stream_health'"
        ).first();
        if (healthRow?.value) {
          const parsedHealth = JSON.parse(healthRow.value);
          if (parsedHealth?.providerStats) {
            providerHealth = { ...providerHealth, ...parsedHealth.providerStats };
          }
        }
      } catch {}
    }

    if (env?.STREAM_KV) {
      try {
        const cdProvs = ['anikoto', 'hianime', 'aniwatch', 'anipm', 'hdrezka', 'animesalt', 'kaa'];
        const cdVals = await Promise.all(
          cdProvs.map((p) => env.STREAM_KV.get(`cooldown:${p}`, 'json').catch(() => null)),
        );
        cdProvs.forEach((p, i) => {
          if (cdVals[i]?.failures >= 3) {
            providerHealth[p] = { ...(providerHealth[p] || {}), status: 'degraded' };
          }
        });
      } catch {}
    }

    const hasRezkaBridge = Boolean(env?.STREAM_BRIDGE_URL);

    const availableSlugs = {
      anikoto: animeRow?.anikoto_slug || pmRows.find((p) => p.provider_id === 'anikoto')?.provider_slug || (id || null),
      hianime: animeRow?.hianime_slug || pmRows.find((p) => p.provider_id === 'hianime')?.provider_slug || (resolvedMalId > 0 ? String(resolvedMalId) : (id || null)),
      aniwatch: animeRow?.aniwatch_slug || pmRows.find((p) => p.provider_id === 'aniwatch')?.provider_slug || (resolvedMalId > 0 ? String(resolvedMalId) : null),
      anipm: resolvedAnilistId ? String(resolvedAnilistId) : (animeRow?.anilist_id ? String(animeRow.anilist_id) : null),
      hdrezka: pmRows.find((p) => p.provider_id === 'hdrezka')?.provider_slug || (hasRezkaBridge ? (id || 'available') : null),
      kaa: pmRows.find((p) => p.provider_id === 'kaa')?.provider_slug || null,
    };

    const rawRequested = (url.searchParams.get('provider') || '').toLowerCase().trim();
    let requested = rawRequested;

    const getAvailableProvidersList = () => [
      { id: 'anikoto', name: 'AniKoto', available: Boolean(availableSlugs.anikoto), ...(providerHealth.anikoto || {}) },
      { id: 'hianime', name: 'HiAnime', available: Boolean(availableSlugs.hianime), ...(providerHealth.hianime || {}) },
      { id: 'aniwatch', name: 'AniWatch', available: Boolean(availableSlugs.aniwatch), ...(providerHealth.aniwatch || {}) },
      { id: 'anipm', name: 'AniPM', available: Boolean(availableSlugs.anipm), ...(providerHealth.anipm || { status: 'healthy', latencyMs: 70 }) },
      { id: 'hdrezka', name: 'HDRezka', available: hasRezkaBridge, unavailableReason: hasRezkaBridge ? null : 'Proxy Required', ...(providerHealth.hdrezka || { status: hasRezkaBridge ? 'healthy' : 'offline', latencyMs: 85 }) },
      { id: 'hindiflix', name: 'HindiFlix', available: true, unavailableReason: null, status: 'healthy', latencyMs: 65, hasDub: true },
      { id: 'animesalt', name: 'AnimeSalt', available: true, unavailableReason: null, status: 'healthy', latencyMs: 55, hasDub: true },
      { id: 'kaa', name: 'KAA', available: true, unavailableReason: null, status: 'healthy', latencyMs: 60, hasDub: true, ...(providerHealth.kaa || {}) },
      { id: 'torrent', name: 'P2P Swarm', available: true, ...(providerHealth.torrent || {}) },
    ];

    const isFromSchedule = url.searchParams.get('from') === 'schedule' || url.searchParams.get('source') === 'schedule';

    // Primary Provider Selection: AniKoto is always the primary server when an anime is opened, EXCEPT when navigating from schedule
    if (!requested || requested === 'auto') {
      if (isFromSchedule) {
        const provCandidate = ['anikoto', 'hianime', 'aniwatch', 'anipm', 'hdrezka'].find((p) => availableSlugs[p]);
        requested = provCandidate || 'anikoto';
      } else {
        requested = 'anikoto';
      }
    }

    if (!resolvedTitle && id) {
      resolvedTitle = id
        .replace(/^(?:hianime|anikoto|aniwatch|watchanimeworld|animewave|animekai|anipm|anidisk|animeflv|hdrezka|jkanime|animedubhindi|desidubanime|torrent):/i, '')
        .replace(/-[a-z0-9]{5,8}$/i, '')
        .replace(/[-_:]+/g, ' ')
        .trim()
        .replace(/\b\w/g, (c) => c.toUpperCase());
    }

    if (resolvedTitle) {
      resolvedTitle = cleanDisplayTitle(resolvedTitle);
    }

    if (!resolvedTitle) {
      throw new HttpError(400, 'bad_request', 'Could not determine anime title from id or title query parameter');
    }


    const resolveUrl = (extra) => {
      const p = new URLSearchParams({ anime_id: id, ep: String(ep), ...extra });
      if (season && season > 1 && !p.has('season')) p.set('season', String(season));
      return `/api/play/resolve?${p}`;
    };

    const defaultServers = buildDefaultServers(resolveUrl, { resolvedAnilistId, animeRow, resolvedTitle, hasRezkaBridge });

    // FAST ROUTE FOR PIKPAK: Anonymous share resolver -> proxied byte-range progressive stream
    let pikpakInput = (url.searchParams.get('pikpak') || url.searchParams.get('share') || '').trim();
    if (!pikpakInput && requested === 'pikpak' && env.STREAM_KV && id) {
      try {
        pikpakInput = (await env.STREAM_KV.get(`pikpak:ep:${id}:${ep}`, 'text')) || '';
      } catch {}
    }
    if (requested === 'pikpak' && pikpakInput) {
      const pkCacheKey = `pikpak:share:${pikpakInput}`;
      let pkRes = null;
      if (env.STREAM_KV) {
        try {
          pkRes = await env.STREAM_KV.get(pkCacheKey, 'json');
        } catch {}
      }
      if (!pkRes) {
        pkRes = await resolvePikPakShare(pikpakInput).catch(() => null);
        if (pkRes && env.STREAM_KV) {
          env.STREAM_KV.put(pkCacheKey, JSON.stringify(pkRes), { expirationTtl: 12 * 3600 }).catch(() => {});
        }
      }
      if (pkRes?.primary?.url) {
        const primary = pkRes.primary;
        const proxiedUrl = `${url.origin}/api/proxy?url=${encodeURIComponent(primary.url)}&referer=${encodeURIComponent(pkRes.referer)}&p=pikpak`;
        const aniskipData = await resolveSkipTimes(env.ANIHUB, resolvedMalId, ep, durationSeconds || primary.duration, rawEpisodeMarkers, id).catch(() => null);
        const primaryServer = {
          id: 'pikpak:original',
          name: `PikPak · ${primary.mediaName}${primary.height ? ` (${primary.height}p)` : ''}`,
          provider: 'pikpak',
          status: 'ready',
          streamUrl: proxiedUrl,
          directUrl: primary.url,
          referer: pkRes.referer,
          type: primary.browserPlayable ? 'progressive' : 'external-only',
          quality: primary.height ? `${primary.height}p` : '1080p',
          audio,
          browserPlayable: primary.browserPlayable,
          videoCodec: primary.videoCodec,
          audioCodec: primary.audioCodec,
          container: primary.container,
          variants: pkRes.variants,
        };
        return ok({
          anime: { id, title: resolvedTitle, malId: resolvedMalId || null, anilistId: resolvedAnilistId || null },
          episode: ep,
          audio,
          provider: 'pikpak',
          currentServer: primaryServer,
          servers: [primaryServer, ...defaultServers],
          availableProviders: getAvailableProvidersList(),
          skipTimes: aniskipData,
        }, { cache: 'public, max-age=180, s-maxage=300' });
      }
    }

    // FAST ROUTE FOR ANIPM: Never call stream bridge, resolve directly in Edge Worker!
    if (requested === 'anipm' || serverParam?.toLowerCase() === 'beta' || serverParam?.toLowerCase() === 'beta-dub') {
      const targetAnilist = resolvedAnilistId || animeRow?.anilist_id || (Number(id) ? Number(id) : 0);
      const isDub = audio === 'dub' || serverParam?.toLowerCase().includes('dub');
      const serverId = isDub ? 'anipm:beta-dub' : 'anipm:beta';
      const serverName = isDub ? 'AniPM · Beta (DUB)' : 'AniPM · Beta';
      const [betaRes, aniskipData] = await Promise.all([
        resolveAniPmBetaDirect({
          anilistId: targetAnilist,
          ep,
          audio: isDub ? 'dub' : 'sub',
          title: resolvedTitle || animeRow?.title,
          slug: animeRow?.slug || animeRow?.id || id,
          jinaKey: env?.JINA_KEY || '',
        }),
        resolveSkipTimes(env.ANIHUB, resolvedMalId, ep, durationSeconds, rawEpisodeMarkers, id).catch(() => null),
      ]);
      const betaSrc = betaRes?.streamUrl || betaRes?.url || betaRes?.embedUrl;
      if (betaRes?.status === 'ready' && betaSrc) {
        const primaryServer = {
          id: serverId,
          name: serverName,
          provider: 'anipm',
          status: 'ready',
          streamUrl: betaSrc,
          referrerPolicy: betaRes.referrerPolicy || 'origin',
          type: betaRes.type || 'hls',
          quality: '1080p',
          audio: isDub ? 'dub' : 'sub',
          audioTracks: betaRes.audioTracks || [],
          subtitles: betaRes.subtitles || [],
          fallbackReason: betaRes.fallbackReason || null,
        };
        const allServers = [primaryServer, ...defaultServers.filter((s) => s.id !== serverId)];
        return ok({
          server: primaryServer,
          servers: allServers,
          providers: buildProviderRegistryBuckets(allServers),
          allServers,
          availableProviders: getAvailableProvidersList(),
          subtitles: betaRes.subtitles || [],
          audioTracks: betaRes.audioTracks || [],
          audio: isDub ? 'dub' : 'sub',
          skip: aniskipData,
          thumbnails: null,
        }, { cache: 'no-store, no-cache, must-revalidate' });
      }

        const unavailableServer = {
          id: serverId,
          name: serverName,
          provider: 'anipm',
          status: 'unavailable',
          unavailableReason: betaRes?.unavailableReason || 'Could not resolve AniPM Beta stream for this episode.',
          streamUrl: null,
          referrerPolicy: 'no-referrer',
          type: 'hls',
          quality: '1080p',
          audio: isDub ? 'dub' : 'sub',
          audioTracks: [],
          subtitles: [],
        };
        const allServers = [unavailableServer, ...defaultServers.filter((s) => s.id !== serverId)];
        return ok({
          server: unavailableServer,
          servers: allServers,
          providers: buildProviderRegistryBuckets(allServers),
          allServers,
          scopedProvider: 'anipm',
          scopedProviderUnavailable: true,
          availableProviders: getAvailableProvidersList(),
          subtitles: [],
          audioTracks: [],
          audio: isDub ? 'dub' : 'sub',
          skip: aniskipData,
          thumbnails: null,
        });
    }

    // FAST ROUTE FOR ANIWATCH: Strict isolation — never call stream bridge or fallback to AniKoto/Megaplay!
    if (requested === 'aniwatch' || /^(mgcld|byfms|dghg)/i.test(serverParam)) {
      const isDub = audio === 'dub' || serverParam?.toLowerCase().includes('dub');
      const cleanServerId = (serverParam || 'MGCLD').replace(/-dub$/i, '').replace(/\[.*?\]/g, '').trim().toUpperCase();
      const serverId = `aniwatch:${cleanServerId}${isDub ? '-dub' : ''}`;
      const serverName = formatServerName('aniwatch', `${cleanServerId}${isDub ? ' (DUB)' : ''}`);

      const [aniwatchRes, aniskipData] = await Promise.all([
        resolveAniWatchDirect({
          slug: availableSlugs.aniwatch || animeRow?.aniwatch_slug || id,
          title: resolvedTitle || animeRow?.title,
          ep,
          audio,
          server: cleanServerId,
        }),
        resolveSkipTimes(env.ANIHUB, resolvedMalId, ep, durationSeconds, rawEpisodeMarkers, id).catch(() => null),
      ]);

      if (aniwatchRes?.streamUrl) {
        const nativeExtract = /^(MGCLD|BYFMS|DGHG)$/i.test(cleanServerId) && (() => {
          try {
            return /(^|\.)mfw09\.org$/.test(new URL(aniwatchRes.streamUrl).hostname);
          } catch {
            return false;
          }
        })();

        const primaryServer = {
          id: serverId,
          name: serverName,
          provider: 'aniwatch',
          status: 'ready',
          streamUrl: aniwatchRes.streamUrl,
          referrerPolicy: 'no-referrer',
          type: nativeExtract ? 'native-extract' : 'embed',
          kind: nativeExtract ? 'hls' : 'embed',
          quality: '1080p',
          audio: isDub ? 'dub' : 'sub',
          hardcodedSubs: true,
          audioTracks: isDub ? buildAudioTracks('dub') : [{ id: 'ja', language: 'ja', label: 'Japanese (Original)', default: true }],
          subtitles: [],
          downloads: [],
        };

        const allServers = [primaryServer, ...defaultServers.filter((s) => s.id !== serverId)];
        return ok({
          title: resolvedTitle,
          episode: ep,
          malId: resolvedMalId || null,
          scopedProvider: 'aniwatch',
          scopedProviderUnavailable: false,
          server: primaryServer,
          servers: allServers,
          providers: buildProviderRegistryBuckets(allServers),
          allServers,
          availableProviders: getAvailableProvidersList(),
          subtitles: [],
          audioTracks: primaryServer.audioTracks,
          audio: isDub ? 'dub' : 'sub',
          skip: aniskipData,
          thumbnails: null,
        }, {
          cache: 'public, max-age=300, s-maxage=600',
        });
      }

      const unavailableServer = {
        id: serverId,
        name: serverName,
        provider: 'aniwatch',
        status: 'unavailable',
        unavailableReason: 'Could not resolve AniWatch stream for this episode.',
        streamUrl: null,
        referrerPolicy: 'no-referrer',
        type: 'embed',
        quality: '1080p',
        audio: isDub ? 'dub' : 'sub',
        audioTracks: [],
        subtitles: [],
      };
      const allServers = [unavailableServer, ...defaultServers.filter((s) => s.id !== serverId)];
      return ok({
        server: unavailableServer,
        servers: allServers,
        providers: buildProviderRegistryBuckets(allServers),
        allServers,
        scopedProvider: 'aniwatch',
        scopedProviderUnavailable: true,
        availableProviders: getAvailableProvidersList(),
        subtitles: [],
        audioTracks: [],
        audio: isDub ? 'dub' : 'sub',
        skip: aniskipData,
        thumbnails: null,
      }, {
        cache: 'no-store, no-cache, must-revalidate',
      });
    }

    // FAST ROUTE FOR ANIMESALT: Native HLS extraction with ad-free proxying
    if (requested === 'animesalt') {
      const isDub = audio === 'dub' || serverParam?.toLowerCase().includes('dub') || true;
      const serverId = 'animesalt:nekomux';
      const serverName = 'AnimeSalt · Multi-Audio (Hindi/Eng/Jap)';

      const [animesaltRes, aniskipData] = await Promise.all([
        resolveAnimeSaltDirect({
          title: resolvedTitle || animeRow?.title,
          ep,
          season,
          audio,
          signal: request.signal,
        }),
        resolveSkipTimes(env.ANIHUB, resolvedMalId, ep, durationSeconds, rawEpisodeMarkers, id).catch(() => null),
      ]);

      if (animesaltRes?.streamUrl) {
        const proxyBase = `${url.origin}/api/proxy`;
        const finalStreamUrl = `${proxyBase}?url=${encodeURIComponent(animesaltRes.streamUrl)}&referer=${encodeURIComponent(animesaltRes.referer)}&p=animesalt`;
        const formattedSubtitles = (animesaltRes.subtitles || []).map((s) => ({
          ...s,
          url: s.url.startsWith('http') ? s.url : `${url.origin}${s.url}`,
        }));

        const primaryServer = {
          id: serverId,
          name: serverName,
          provider: 'animesalt',
          status: 'ready',
          streamUrl: finalStreamUrl,
          type: 'hls',
          quality: animesaltRes.quality || '480p',
          audio: audio === 'sub' ? 'sub' : 'dub',
          audioTracks: animesaltRes.audioTracks || [],
          subtitles: formattedSubtitles,
          downloads: animesaltRes.downloads || [],
        };

        const allServers = [primaryServer, ...defaultServers.filter((s) => s.id !== serverId)];
        return ok({
          title: resolvedTitle,
          episode: ep,
          malId: resolvedMalId || null,
          scopedProvider: 'animesalt',
          scopedProviderUnavailable: false,
          server: primaryServer,
          servers: allServers,
          providers: buildProviderRegistryBuckets(allServers),
          allServers,
          availableProviders: getAvailableProvidersList(),
          subtitles: [],
          audioTracks: primaryServer.audioTracks,
          audio: 'dub',
          skip: aniskipData,
          thumbnails: null,
        }, {
          cache: 'public, max-age=300, s-maxage=600',
        });
      }

      const unavailableServer = {
        id: serverId,
        name: serverName,
        provider: 'animesalt',
        status: 'unavailable',
        unavailableReason: 'Episode not found on AnimeSalt',
        streamUrl: '',
        type: 'hls',
        quality: '1080p',
        audio: 'dub',
        audioTracks: [],
        subtitles: [],
        downloads: [],
      };
      const allServers = [unavailableServer, ...defaultServers.filter((s) => s.id !== serverId)];
      return ok({
        title: resolvedTitle,
        episode: ep,
        malId: resolvedMalId || null,
        server: unavailableServer,
        servers: allServers,
        providers: buildProviderRegistryBuckets(allServers),
        allServers,
        scopedProvider: 'animesalt',
        scopedProviderUnavailable: true,
        availableProviders: getAvailableProvidersList(),
        subtitles: [],
        audioTracks: [],
        audio: 'dub',
        skip: aniskipData,
        thumbnails: null,
      }, {
        cache: 'no-store, no-cache, must-revalidate',
      });
    }

    // FAST ROUTE FOR KICKASSANIME (KAA): Native HLS + multi-language subtitles via krussdomi
    if (requested === 'kaa') {
      const isDub = audio === 'dub' || serverParam?.toLowerCase().includes('dub');
      const serverHint = (serverParam || '').toLowerCase().includes('catstream') ? 'catstream' : 'vidstreaming';
      const serverId = isDub ? `kaa:${serverHint}-dub` : `kaa:${serverHint}`;

      const [kaaRes, aniskipData] = await Promise.all([
        resolveKaaEpisode({
          slug: availableSlugs.kaa || null,
          title: resolvedTitle || animeRow?.title || '',
          nativeTitle: animeRow?.native || animeRow?.native_title || animeRow?.title_english || '',
          year: animeRow?.year || animeRow?.season_year || null,
          type: animeRow?.kind || animeRow?.format || animeRow?.type || null,
          ep,
          audio: isDub ? 'dub' : 'sub',
          server: serverHint,
          signal: request.signal,
        }),
        resolveSkipTimes(env.ANIHUB, resolvedMalId, ep, durationSeconds, rawEpisodeMarkers, id).catch(() => null),
      ]);

      if (kaaRes?.streamUrl) {
        if (!availableSlugs.kaa && kaaRes.resolvedSlug && animeRow?.id && env.ANIHUB) {
          env.ANIHUB.prepare(
            "INSERT OR IGNORE INTO anime_provider_mapping (anime_id, provider_id, provider_slug, confidence, updated_at) VALUES (?1, 'kaa', ?2, 0.9, unixepoch())",
          )
            .bind(animeRow.id, kaaRes.resolvedSlug)
            .run()
            .catch(() => {});
        }

        const proxyBase = `${url.origin}/api/proxy`;
        const finalStreamUrl = `${proxyBase}?url=${encodeURIComponent(kaaRes.streamUrl)}&referer=${encodeURIComponent(kaaRes.referer)}&p=kaa`;
        const formattedSubtitles = (kaaRes.subtitles || []).map((s) => ({
          url: `${proxyBase}?url=${encodeURIComponent(s.url)}&referer=${encodeURIComponent(kaaRes.referer)}&type=sub&p=kaa`,
          lang: s.lang || 'en',
          label: s.label || 'English',
          default: Boolean(s.default),
        }));
        const proxiedThumbs = kaaRes.thumbnails
          ? `${proxyBase}?url=${encodeURIComponent(kaaRes.thumbnails)}&referer=${encodeURIComponent(kaaRes.referer)}&type=vtt&p=kaa`
          : null;

        const actualServerId = isDub
          ? `kaa:${(kaaRes.serverName || 'vidstreaming').toLowerCase()}-dub`
          : `kaa:${(kaaRes.serverName || 'vidstreaming').toLowerCase()}`;
        const serverName = `KAA · ${kaaRes.serverName || 'VidStreaming'}${isDub ? ' (DUB)' : ''}`;
        const primaryServer = {
          id: actualServerId,
          name: serverName,
          provider: 'kaa',
          status: 'ready',
          streamUrl: finalStreamUrl,
          type: 'hls',
          quality: kaaRes.quality || '1080p',
          audio: isDub ? 'dub' : 'sub',
          audioTracks: isDub
            ? [{ id: 'audio-en', language: 'en', label: 'English Dub', default: true }]
            : [{ id: 'audio-ja', language: 'ja', label: 'Japanese (Original)', default: true }],
          subtitles: formattedSubtitles,
        };

        const allServers = [primaryServer, ...defaultServers.filter((s) => s.id !== actualServerId)];
        return ok({
          title: resolvedTitle,
          episode: ep,
          malId: resolvedMalId || null,
          scopedProvider: 'kaa',
          scopedProviderUnavailable: false,
          server: primaryServer,
          servers: allServers,
          providers: buildProviderRegistryBuckets(allServers),
          allServers,
          availableProviders: getAvailableProvidersList(),
          subtitles: formattedSubtitles,
          audioTracks: primaryServer.audioTracks,
          audio: primaryServer.audio,
          skip: aniskipData,
          thumbnails: proxiedThumbs,
        }, {
          cache: 'public, max-age=300, s-maxage=600',
        });
      }

      const unavailableServer = {
        id: serverId,
        name: `KAA · ${serverHint === 'catstream' ? 'CatStream' : 'VidStreaming'}${isDub ? ' (DUB)' : ''}`,
        provider: 'kaa',
        status: 'unavailable',
        unavailableReason: isDub ? 'English Dub not available on KAA for this episode' : 'Episode not found on KAA',
        streamUrl: '',
        type: 'hls',
        quality: '1080p',
        audio: isDub ? 'dub' : 'sub',
        audioTracks: [],
        subtitles: [],
      };
      const allServers = [unavailableServer, ...defaultServers.filter((s) => s.id !== serverId)];
      return ok({
        title: resolvedTitle,
        episode: ep,
        malId: resolvedMalId || null,
        server: unavailableServer,
        servers: allServers,
        providers: buildProviderRegistryBuckets(allServers),
        allServers,
        scopedProvider: 'kaa',
        scopedProviderUnavailable: true,
        availableProviders: getAvailableProvidersList(),
        subtitles: [],
        audioTracks: [],
        audio: unavailableServer.audio,
        skip: aniskipData,
        thumbnails: null,
      }, {
        cache: 'no-store, no-cache, must-revalidate',
      });
    }

    // Determine Stream Bridge base (fallback to local bridge on 8795)
    const bridgeBase = env.STREAM_BRIDGE_URL || 'http://127.0.0.1:8795';

    const canUseEdgeDirect =
      requested === 'anikoto' ||
      requested === 'hianime' ||
      serverParam.toLowerCase().includes('mega') ||
      serverParam.toLowerCase().includes('hd') ||
      serverParam.toLowerCase().includes('vidstream');

    // Parallel fetch: AniSkip timestamps (D1 markers/cache/API), Direct Edge Resolution, Opposite-Audio Probe, and Bridge Stream Resolution
    const [aniskipData, directRes, bridgeRes, audioAvailability] = await Promise.all([
      resolveSkipTimes(env.ANIHUB, resolvedMalId, ep, durationSeconds, rawEpisodeMarkers, id),
      (async () => {
        if (!canUseEdgeDirect) return null;
        if (!resolvedMalId && requested !== 'hianime') return null;
        const cacheKey = `stream:${requested || 'auto'}:${resolvedMalId || id}:${ep}:${audio}:${serverParam || 'HD-1'}`;
        const memCached = STREAM_MEM_CACHE.get(cacheKey);
        if (memCached && memCached.expiresAt > Date.now()) {
          if (memCached.data?.streamUrl && isMegaplayTokenValid(memCached.data.streamUrl)) {
            return memCached.data;
          }
        }
        if (env.ANIHUB) {
          try {
            const cached = await env.ANIHUB.prepare(
              'SELECT data FROM stream_cache WHERE key = ?1 AND expires_at > ?2'
            ).bind(cacheKey, Date.now()).first();
            if (cached?.data) {
              const parsed = JSON.parse(cached.data);
              if (parsed?.streamUrl && !parsed.streamUrl.includes('playmogo.com') && isMegaplayTokenValid(parsed.streamUrl)) {
                setStreamMemCache(cacheKey, { data: parsed, expiresAt: Date.now() + STREAM_MEM_TTL_MS });
                return parsed;
              }
            }
          } catch {}
        }
        try {
          let direct = null;
          if (requested === 'anipm' || serverParam?.toLowerCase() === 'beta') {
            const targetAnilist = resolvedAnilistId || animeRow?.anilist_id || (Number(id) ? Number(id) : 0);
            const betaRes = await resolveAniPmBetaDirect({
              anilistId: targetAnilist,
              ep,
              audio: audio === 'dub' ? 'dub' : 'sub',
              title: resolvedTitle || animeRow?.title,
              slug: animeRow?.slug || animeRow?.id || id,
              jinaKey: env?.JINA_KEY || '',
            });
            if (betaRes?.streamUrl) {
              direct = betaRes;
            }
          }
          if (!direct && requested === 'hianime') {
            const requestedHiServer = (serverParam || 'HD-3').replace(/-dub$/i, '').replace(/\[.*?\]/g, '').trim().toUpperCase();
            if (requestedHiServer === 'HD-3' && resolvedMalId > 0) {
              const zokoDirectUrl = `https://zokoanime.video/stream/mal/${resolvedMalId}/${ep}/${audio}`;
              const zokoRes = await resolveZokoEmbedEdge(zokoDirectUrl, { signal: AbortSignal.timeout(3500) }).catch(() => null);
              if (zokoRes?.masterUrl) {
                direct = {
                  streamUrl: zokoRes.masterUrl,
                  referer: 'https://zokoanime.video/',
                  quality: zokoRes.defaultQuality || '1080p',
                  subtitles: zokoRes.subtitles || [],
                  provider: 'hianime',
                  skip: zokoRes.skip,
                };
              }
            }
            if (!direct) {
              const v2Res = await resolveHiAnimeV2Direct({
                slug: availableSlugs.hianime || animeRow?.slug || id,
                animeId: resolvedMalId || '',
                ep,
                audio,
                server: requestedHiServer,
              });
              if (v2Res?.streamUrl) {
                direct = {
                  streamUrl: v2Res.streamUrl,
                  referer: v2Res.referer,
                  quality: v2Res.quality || '1080p',
                  subtitles: v2Res.subtitles || [],
                  provider: 'hianime',
                  skip: v2Res.skip,
                };
              }
            }
            if (!direct && resolvedMalId > 0) {
              const zokoDirectUrl = `https://zokoanime.video/stream/mal/${resolvedMalId}/${ep}/${audio}`;
              const zokoRes = await resolveZokoEmbedEdge(zokoDirectUrl, { signal: AbortSignal.timeout(3500) }).catch(() => null);
              if (zokoRes?.masterUrl) {
                direct = {
                  streamUrl: zokoRes.masterUrl,
                  referer: 'https://zokoanime.video/',
                  quality: zokoRes.defaultQuality || '1080p',
                  subtitles: zokoRes.subtitles || [],
                  provider: 'hianime',
                  skip: zokoRes.skip,
                };
              }
            }
          }
          if (!direct && requested === 'aniwatch') {
            direct = await resolveAniWatchDirect({
              slug: availableSlugs.aniwatch || animeRow?.aniwatch_slug || id,
              title: resolvedTitle || animeRow?.title,
              ep,
              audio,
              server: serverParam || 'MGCLD',
            });
          }
          if (!direct && requested !== 'hdrezka' && requested !== 'hianime' && requested !== 'aniwatch' && requested !== 'anipm') {
            direct = await resolveMegaplayDirect({ malId: resolvedMalId, ep, audio, server: serverParam, provider: requested });
          }
          // Multi-provider direct fallback if primary provider has not uploaded the episode yet
          if (!direct && availableSlugs.hianime && requested !== 'hianime' && requested !== 'aniwatch' && requested !== 'anipm') {
            try {
              const zokoDirectUrl = `https://zokoanime.video/stream/mal/${resolvedMalId}/${ep}/${audio}`;
              const zokoRes = await resolveZokoEmbedEdge(zokoDirectUrl, { signal: AbortSignal.timeout(3500) });
              if (zokoRes?.masterUrl) {
                direct = {
                  streamUrl: zokoRes.masterUrl,
                  referer: 'https://zokoanime.video/',
                  quality: zokoRes.defaultQuality || '1080p',
                  subtitles: zokoRes.subtitles || [],
                  provider: 'hianime',
                  skip: zokoRes.skip,
                };
              }
            } catch {}
          }
          if (!direct && resolvedAnilistId && requested !== 'anipm' && requested !== 'aniwatch') {
            try {
              const betaRes = await resolveAniPmBetaDirect({
                anilistId: resolvedAnilistId,
                ep,
                audio: audio === 'dub' ? 'dub' : 'sub',
                title: resolvedTitle || animeRow?.title,
                slug: animeRow?.slug || animeRow?.id || id,
                jinaKey: env?.JINA_KEY || '',
              });
              if (betaRes?.type === 'hls' && betaRes?.streamUrl) direct = betaRes;
            } catch {}
          }
          if (!direct && (requested === 'hdrezka' || availableSlugs.hdrezka)) {
            try {
              let rezkaId = availableSlugs.hdrezka;
              if (!rezkaId && env.ANIHUB) {
                try {
                  const row = await env.ANIHUB.prepare(
                    "SELECT provider_slug FROM anime_provider_mapping WHERE anime_id = ?1 AND provider_id = 'hdrezka' LIMIT 1"
                  ).bind(id).first();
                  if (row?.provider_slug) rezkaId = row.provider_slug;
                } catch {}
              }
              if (!rezkaId) {
                rezkaId = await searchRezka(env, resolvedTitle || id);
                if (rezkaId && env.ANIHUB) {
                  try {
                    await env.ANIHUB.prepare(
                      "INSERT OR IGNORE INTO anime_provider_mapping (anime_id, provider_id, provider_slug) VALUES (?1, 'hdrezka', ?2)"
                    ).bind(id, rezkaId).run();
                  } catch {}
                }
              }
              if (rezkaId) {
                // KV-first read of pre-cached metadata ahead of live fetch
                const kvMeta = await hdrezkaMeta(env, rezkaId, season, ep);
                let rawPayload = null;
                let subtitleRaw = null;
                let resolvedTranslator = null;
                if (kvMeta?.ok && kvMeta.payload) {
                  rawPayload = kvMeta.payload;
                } else {
                  const srvLower = String(serverParam || '').toLowerCase();
                  let targetTr = null;
                  if (srvLower.includes('fanvox') || srvLower.includes('444')) targetTr = '444';
                  else if (srvLower.includes('lifecycle') || srvLower.includes('487')) targetTr = '487';
                  else if (srvLower.includes('amanogawa') || srvLower.includes('518')) targetTr = '518';
                  else if (srvLower.includes('jam') || srvLower.includes('115')) targetTr = '115';
                  else if (srvLower.includes('dreamcast') || srvLower.includes('477')) targetTr = '477';
                  else if (srvLower.includes('anilibria') || srvLower.includes('19')) targetTr = '19';
                  else if (srvLower.includes('tvshows') || srvLower.includes('565')) targetTr = '565';
                  else if (srvLower.includes('studioband') || srvLower.includes('105')) targetTr = '105';
                  else if (srvLower.includes('original') || srvLower.includes('238') || srvLower.includes('1080p')) targetTr = '238';

                  const isUaRequested = targetTr === '444' || targetTr === '487' || targetTr === '518' || srvLower.includes('-ua-') || srvLower.includes('ukr');
                  const sCandidates = season > 1 ? [String(season), '1'] : ['1', '2'];
                  const trCandidates = targetTr
                    ? [targetTr]
                    : (isUaRequested
                        ? ['444', '487', '518']
                        : ((audio === 'sub' || audio === 'ja') ? ['238', '105', '19'] : ['105', '19', '565', '115', '477', '444', '238']));
                  for (const sNum of sCandidates) {
                    for (const tr of trCandidates) {
                      const { res } = await rezkaFetch(env, '/ajax/get_cdn_series/', {
                        method: 'POST',
                        headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-requested-with': 'XMLHttpRequest' },
                        body: new URLSearchParams({
                          id: String(rezkaId),
                          translator_id: tr,
                          season: sNum,
                          episode: String(ep || 1),
                          action: 'get_stream',
                        }).toString(),
                      });
                      if (res && res.ok) {
                        const data = await res.json().catch(() => null);
                        if (data?.success && data?.url) {
                          rawPayload = data.url;
                          subtitleRaw = data.subtitle;
                          resolvedTranslator = tr;
                          break;
                        }
                      }
                    }
                    if (rawPayload) break;
                  }
                }

                if (rawPayload) {
                  const streams = parseStreams(rawPayload);
                  const validStreams = streams.filter((s) => !s.quality.toLowerCase().includes('ultra'));
                  const pool = validStreams.length > 0 ? validStreams : streams;
                  const chosen = pool.find((s) => s.quality.includes('1080')) || pool.find((s) => s.quality.includes('720')) || pool[0];
                  if (chosen?.url) {
                    const rezkaSubs = [];
                    if (typeof subtitleRaw === 'string' && subtitleRaw.includes('http')) {
                      const subRegex = /\[([^\]]+)\](https?:\/\/[^\s,]+)/g;
                      let sm;
                      while ((sm = subRegex.exec(subtitleRaw)) !== null) {
                        rezkaSubs.push({
                          id: `rezka-sub-${rezkaSubs.length}`,
                          language: sm[1].toLowerCase().includes('рус') ? 'ru' : 'en',
                          label: sm[1],
                          name: sm[1],
                          url: sm[2],
                          default: rezkaSubs.length === 0,
                        });
                      }
                    }

                    const isUaAudio = resolvedTranslator === '444' || resolvedTranslator === '487' || resolvedTranslator === '518';
                    const isJaAudio = resolvedTranslator === '238' || (audio === 'sub' && !resolvedTranslator);
                    direct = {
                      streamUrl: chosen.url,
                      quality: chosen.quality,
                      type: 'mp4',
                      provider: 'hdrezka',
                      referrerPolicy: 'no-referrer',
                      audio: isJaAudio ? 'sub' : (isUaAudio ? 'dub' : 'russian'),
                      audioTracks: isJaAudio
                        ? [{ id: 'audio-ja', language: 'ja', label: 'Japanese (Original)', default: true }]
                        : (isUaAudio
                            ? [{ id: 'audio-uk', language: 'uk', label: 'Ukrainian Dub 🇺🇦', default: true }]
                            : [{ id: 'audio-ru', language: 'ru', label: 'Russian Dub', default: true }]),
                      subtitles: rezkaSubs,
                      direct: pool,
                    };
                  }
                }
              }
            } catch {}
          }
          if (direct?.streamUrl) {
            // shortcut: in-memory cache only; avoids exhausting Cloudflare D1 monthly write quota on ephemeral 20-min tokens
            setStreamMemCache(cacheKey, { data: direct, expiresAt: Date.now() + STREAM_MEM_TTL_MS });
          }
          return direct;
        } catch {
          return null;
        }
      })(),
      (async () => {
        if (!bridgeBase || requested === 'anipm' || requested === 'aniwatch') return null;
        if (requested === 'hdrezka' && !hasRezkaBridge) return null;
        try {
          const resolveBridgeUrl = new URL(`${bridgeBase}/resolve`);
          resolveBridgeUrl.searchParams.set('title', resolvedTitle);
          resolveBridgeUrl.searchParams.set('ep', String(ep));
          resolveBridgeUrl.searchParams.set('audio', audio);
          if (requested) resolveBridgeUrl.searchParams.set('provider', requested);
          if (serverParam) resolveBridgeUrl.searchParams.set('server', serverParam);
          if (resolvedMalId) resolveBridgeUrl.searchParams.set('mal', String(resolvedMalId));
          if (resolvedAnilistId || animeRow?.anilist_id) resolveBridgeUrl.searchParams.set('anilist', String(resolvedAnilistId || animeRow.anilist_id));
          const provSlug = (requested && availableSlugs[requested]) || (requested === 'hdrezka' ? null : (availableSlugs.anikoto || availableSlugs.hianime || availableSlugs.aniwatch || null));
          if (provSlug) resolveBridgeUrl.searchParams.set('slug', provSlug);

          const bridgeTimeout = requested === 'hdrezka' ? 12_000 : (requested && requested !== 'auto' ? 5_000 : BRIDGE_TIMEOUT_MS);
          const res = await fetch(resolveBridgeUrl.toString(), {
            headers: { accept: 'application/json' },
            signal: AbortSignal.timeout(bridgeTimeout),
          });
          if (res.ok) return await res.json().catch(() => null);
        } catch {}
        return null;
      })(),
      (async () => {
        if (!resolvedMalId) return null;
        const oppAudio = audio === 'dub' ? 'sub' : 'dub';
        const [megaOpp, zokoOpp] = await Promise.all([
          resolveMegaplayDirect({ malId: resolvedMalId, ep, audio: oppAudio, server: 'HD-1', provider: 'anikoto' }).catch(() => null),
          resolveZokoEmbedEdge(`https://zokoanime.video/stream/mal/${resolvedMalId}/${ep}/${oppAudio}`, { signal: AbortSignal.timeout(2500) }).catch(() => null),
        ]);
        return {
          oppAudio,
          anikotoOpp: Boolean(megaOpp?.streamUrl),
          hianimeOpp: Boolean(zokoOpp?.masterUrl),
          hasOpp: Boolean(megaOpp?.streamUrl || zokoOpp?.masterUrl),
        };
      })(),
    ]);

    if (bridgeRes?.slug && bridgeRes?.provider && id && env.ANIHUB) {
      env.ANIHUB.prepare(
        `INSERT INTO anime_provider_mapping (anime_id, provider_id, provider_slug)
         VALUES (?1, ?2, ?3)
         ON CONFLICT(anime_id, provider_id) DO UPDATE SET provider_slug = excluded.provider_slug, updated_at = datetime('now')`
      ).bind(id, bridgeRes.provider, bridgeRes.slug).run?.()?.catch?.(() => {});
    }


    // If stream bridge is cold or external to Cloudflare edge, check if Direct Edge Extractor resolved
    if (!bridgeRes || (!bridgeRes.master && !bridgeRes.streamUrl)) {
      if (directRes?.streamUrl) {
        const proxyBase = `${url.origin}/api/proxy`;
        const isEmbedDirect = directRes.type === 'embed' || directRes.kind === 'embed';
        const isDirectNoReferrer = directRes.referrerPolicy === 'no-referrer' || directRes.provider === 'anipm';
        const activeReferer = directRes.referer || (directRes.provider === 'anipm' ? 'https://beta.cno.to/' : (directRes.provider === 'aniwatch' ? 'https://aniwatch.one/' : 'https://megaplay.buzz/'));
        const finalStreamUrl = isEmbedDirect ? directRes.streamUrl : (isDirectNoReferrer ? directRes.streamUrl : `${proxyBase}?url=${encodeURIComponent(directRes.streamUrl)}&referer=${encodeURIComponent(activeReferer)}`);

        const subtitles = (directRes.subtitles || []).map((sub) => ({
          ...sub,
          label: sub.label || sub.name || 'English',
          name: sub.name || sub.label || 'English',
          url: sub.url ? (isDirectNoReferrer ? sub.url : `${proxyBase}?url=${encodeURIComponent(sub.url)}&referer=${encodeURIComponent(activeReferer)}`) : '',
        }));

        const effectiveProvider = directRes.provider || (requested && requested !== 'auto' ? requested : 'anikoto');
        const defaultForProv = (effectiveProvider === 'hianime') ? 'HD-3' : (effectiveProvider === 'aniwatch' ? 'MGCLD' : 'HD-1');
        const rawServer = (effectiveProvider === 'anikoto' && (!serverParam || serverParam.toLowerCase() === 'beta'))
          ? 'HD-1'
          : ((effectiveProvider === 'aniwatch' && (!serverParam || serverParam.toUpperCase() === 'HD-1')) ? 'MGCLD' : (serverParam || defaultForProv));
        const isDub = audio === 'dub' || rawServer.toLowerCase().includes('-dub');
        const cleanServerId = rawServer.replace(/-dub$/i, '').replace(/\[.*?\]/g, '').trim();
        const nativeExtract = /^(MGCLD|BYFMS|DGHG)$/i.test(cleanServerId) && (() => {
          try {
            return /(^|\.)mfw09\.org$/.test(new URL(directRes.streamUrl).hostname);
          } catch {
            return false;
          }
        })();
        const primaryServer = {
          id: `${effectiveProvider}:${cleanServerId}${isDub ? '-dub' : ''}`,
          name: formatServerName(effectiveProvider, `${cleanServerId}${isDub ? ' (DUB)' : ''}`),
          provider: effectiveProvider,
          status: 'ready',
          streamUrl: finalStreamUrl,
          referrerPolicy: directRes.referrerPolicy,
          betaUrlCandidates: directRes.betaUrlCandidates,
          type: nativeExtract ? 'native-extract' : (isEmbedDirect ? 'embed' : (isDub ? 'dub' : 'hls')),
          kind: nativeExtract ? 'hls' : undefined,
          quality: directRes.quality || '1080p',
          audio: isDub ? 'dub' : 'sub',
          hardcodedSubs: Boolean(directRes.hardcodedSubs),
          audioTracks: (Array.isArray(directRes?.audioTracks) && directRes.audioTracks.length > 0)
            ? directRes.audioTracks
            : (Array.isArray(directRes?.audio) && directRes.audio.length > 0)
              ? directRes.audio
              : (effectiveProvider === 'anipm' ? [] : buildAudioTracks(audio)),
          subtitles,
          thumbnails: directRes.thumbnails?.url ? { url: `${proxyBase}?url=${encodeURIComponent(directRes.thumbnails.url)}&referer=${encodeURIComponent(activeReferer)}` } : null,
          downloads: [],
        };

        const markAudioAvailability = (list) => {
          const dubProbed = audio === 'sub' ? audioAvailability : null;
          const anikotoHasDub = audio === 'dub'
            ? Boolean(directRes && directRes.provider === 'anikoto')
            : (dubProbed ? dubProbed.anikotoOpp : true);
          const hianimeHasDub = audio === 'dub'
            ? Boolean(directRes && directRes.provider === 'hianime')
            : (dubProbed ? dubProbed.hianimeOpp : true);
          const anyEnglishDub = audio === 'dub'
            ? Boolean(directRes)
            : (dubProbed ? dubProbed.hasOpp : true);
          const subProbed = audio === 'dub' ? audioAvailability : null;
          const anikotoHasSub = audio === 'sub'
            ? Boolean(directRes && directRes.provider === 'anikoto')
            : (subProbed ? subProbed.anikotoOpp : true);
          const hianimeHasSub = audio === 'sub'
            ? Boolean(directRes && directRes.provider === 'hianime')
            : (subProbed ? subProbed.hianimeOpp : true);

          return list.map((s) => {
            if (s.id === primaryServer.id) return s;
            const p = (s.provider || '').toLowerCase();
            const isSrvDub = s.audio === 'dub' || s.id.includes('-dub');
            if (isSrvDub) {
              if (p === 'anikoto' && !anikotoHasDub) {
                return { ...s, status: 'unavailable', unavailableReason: 'Dub not available on AniKoto' };
              }
              if (p === 'hianime' && !hianimeHasDub) {
                return { ...s, status: 'unavailable', unavailableReason: 'Dub not available on HiAnime' };
              }
              if ((p === 'aniwatch' || p === 'anipm') && !anyEnglishDub && directRes?.provider !== p) {
                return { ...s, status: 'unavailable', unavailableReason: 'Dub not available for this episode' };
              }
            } else if (s.audio === 'sub') {
              if (p === 'anikoto' && !anikotoHasSub) {
                return { ...s, status: 'unavailable', unavailableReason: 'Sub not available on AniKoto' };
              }
              if (p === 'hianime' && !hianimeHasSub) {
                return { ...s, status: 'unavailable', unavailableReason: 'Sub not available on HiAnime' };
              }
            }
            return s;
          });
        };

        const serverList = markAudioAvailability([
          primaryServer,
          ...defaultServers
            .filter((s) => s.id !== primaryServer.id)
            .map((s) => (s.subtitles?.length ? s : (subtitles.length ? { ...s, subtitles } : s))),
        ]);

        return ok({
          title: resolvedTitle,
          episode: ep,
          malId: resolvedMalId || null,
          scopedProvider: requested,
          scopedProviderUnavailable: (rawRequested && rawRequested !== 'auto') ? (directRes.provider !== requested) : false,
          servers: serverList,
          providers: buildProviderRegistryBuckets(serverList),
          aniskip: aniskipData || null,
          providerHealth,
          availableProviders: getAvailableProvidersList(),
        }, {
          cache: 'public, max-age=300, s-maxage=600',
        });
      }

      const isScopedUnavailable = requested === 'hdrezka'
        ? (!hasRezkaBridge && !directRes && (!bridgeRes || (!bridgeRes.master && !bridgeRes.streamUrl) || bridgeRes.provider !== 'hdrezka'))
        : (requested !== 'torrent' && !availableSlugs[requested]);
      let serversToReturn = defaultServers;
      if (isFromSchedule) {
        serversToReturn = [...defaultServers].sort((a, b) => {
          const aAvail = availableSlugs[a.provider] ? 1 : 0;
          const bAvail = availableSlugs[b.provider] ? 1 : 0;
          return bAvail - aAvail;
        });
      } else if (requested && requested !== 'auto') {
        const matching = defaultServers.filter((s) => s.provider === requested);
        const others = defaultServers.filter((s) => s.provider !== requested);
        serversToReturn = matching.length ? [...matching, ...others] : defaultServers;
      }

      return ok({
        title: resolvedTitle,
        episode: ep,
        malId: resolvedMalId || null,
        scopedProvider: requested,
        scopedProviderUnavailable: Boolean(isScopedUnavailable),
        servers: serversToReturn,
        aniskip: aniskipData || null,
        providerHealth,
        availableProviders: getAvailableProvidersList(),
      }, {
        cache: 'no-store, no-cache, must-revalidate',
      });
    }

    const meta = bridgeRes;
    const session = meta.session || '';
    const defaultForProv = requested === 'hdrezka' ? '1080p' : (requested === 'hianime' ? 'HD-3' : 'HD-1');
    const cleanPrimaryServer = String(serverParam || defaultForProv).replace(/^.*?\s*·\s*/, '').replace(/\[.*?\]/g, '').replace(/^ultra$/i, '1080p').trim();
    let prov = meta.provider || (requested !== 'auto' ? requested : 'anikoto');
    if (meta.provider === 'hdrezka' || requested === 'hdrezka') {
      prov = meta.provider || 'hdrezka';
    } else if (requested && requested !== 'auto') {
      prov = requested;
    } else if (cleanPrimaryServer.includes('Vidstream') || meta.provider === 'anikoto') {
      prov = 'anikoto';
    }
    const proxyBase = `${url.origin}/api/proxy`;
    const masterPath = meta.master || meta.streamUrl || '';
    const isDirectVoidboost = prov === 'hdrezka' || masterPath.includes('voidboost');
    const activeReferer = isDirectVoidboost
      ? ''
      : (meta.referer || (prov === 'hianime' ? (masterPath.includes('zoko') ? 'https://zokoanime.video/' : 'https://megaplay.buzz/') : (prov === 'aniwatch' ? 'https://aniwatch.one/' : (prov === 'anikoto' ? 'https://megaplay.buzz/' : ''))));
    let streamUrl;
    if (isDirectVoidboost && masterPath.startsWith('http')) {
      streamUrl = masterPath;
    } else if (masterPath.includes('/api/proxy')) {
      streamUrl = masterPath.startsWith('http') ? masterPath : `${url.origin}${masterPath}`;
    } else if (masterPath.startsWith('http')) {
      streamUrl = activeReferer
        ? `${proxyBase}?url=${encodeURIComponent(masterPath)}&referer=${encodeURIComponent(activeReferer)}`
        : `${proxyBase}?url=${encodeURIComponent(masterPath)}`;
    } else {
      streamUrl = `${bridgeBase}${masterPath}`;
    }

    // Subtitles format
    const subtitles = (meta.subtitles || []).map((sub, idx) => {
      let subUrl = sub.url || sub.proxyUrl || sub.uri || '';
      if (subUrl.includes('/api/proxy') || subUrl.startsWith('/api/')) {
        subUrl = subUrl.startsWith('http') ? subUrl : `${url.origin}${subUrl}`;
      } else if (subUrl.startsWith('http')) {
        subUrl = activeReferer
          ? `${proxyBase}?url=${encodeURIComponent(subUrl)}&referer=${encodeURIComponent(activeReferer)}`
          : `${proxyBase}?url=${encodeURIComponent(subUrl)}`;
      } else if (subUrl && !subUrl.startsWith('http')) {
        subUrl = `${bridgeBase}${subUrl}`;
      }
      return {
        id: sub.id ? String(sub.id) : `sub-${idx}`,
        language: sub.language || sub.lang || 'en',
        label: sub.label || sub.name || formatLanguageLabel(sub.language || sub.lang),
        name: sub.name || sub.label || formatLanguageLabel(sub.language || sub.lang),
        url: subUrl,
        default: sub.default !== undefined ? Boolean(sub.default) : idx === 0,
      };
    });

    // Downloads format
    const downloads = (meta.downloads || []).map((dl) => ({
      name: dl.name || dl.quality || 'Download',
      quality: dl.quality || '1080p',
      url: dl.url?.startsWith('http') ? dl.url : `${bridgeBase}${dl.url}`,
    }));

    // Construct primary server entry
    const resolvedAudio = typeof meta.audio === 'string' ? meta.audio : audio;
    const srvParamLower = String(cleanPrimaryServer || '').toLowerCase();
    const isRezkaDub = prov === 'hdrezka' && (audio === 'dub' || srvParamLower.includes('dub') || resolvedAudio === 'russian' || resolvedAudio === 'ukrainian' || srvParamLower.includes('ua'));
    let rezkaSuffix = 'studioband-dub';
    let rezkaStudioName = 'Studio Band (RU Dub)';
    if (srvParamLower.includes('fanvox') || srvParamLower.includes('444')) {
      rezkaSuffix = 'fanvoxua-ua-dub';
      rezkaStudioName = 'FanVoxUA (UA Dub) 🇺🇦';
    } else if (srvParamLower.includes('lifecycle') || srvParamLower.includes('487')) {
      rezkaSuffix = 'lifecycle-ua-dub';
      rezkaStudioName = 'Lifecycle (UA Dub) 🇺🇦';
    } else if (srvParamLower.includes('amanogawa') || srvParamLower.includes('518')) {
      rezkaSuffix = 'amanogawa-ua-dub';
      rezkaStudioName = 'Amanogawa (UA Dub) 🇺🇦';
    } else if (srvParamLower.includes('jam') || srvParamLower.includes('115')) {
      rezkaSuffix = 'jam-dub';
      rezkaStudioName = 'JAM (RU Dub)';
    } else if (srvParamLower.includes('dreamcast') || srvParamLower.includes('477')) {
      rezkaSuffix = 'dreamcast-dub';
      rezkaStudioName = 'DreamCast (RU Dub)';
    } else if (srvParamLower.includes('anilibria') || meta.audioTracks?.[0]?.label?.includes('AniLibria')) {
      rezkaSuffix = 'anilibria-dub';
      rezkaStudioName = 'AniLibria (RU Dub)';
    } else if (srvParamLower.includes('tvshows') || meta.audioTracks?.[0]?.label?.includes('TVShows')) {
      rezkaSuffix = 'tvshows-dub';
      rezkaStudioName = 'TVShows (RU Dub)';
    } else if (!isRezkaDub) {
      rezkaSuffix = '1080p';
      rezkaStudioName = 'Original (Japanese)';
    }

    const isDub = audio === 'dub' || resolvedAudio === 'dub' || cleanPrimaryServer.toLowerCase().includes('-dub');
    const cleanServerId = cleanPrimaryServer.replace(/-dub$/i, '').trim();
    const activeServerId = prov === 'hdrezka'
      ? `hdrezka:${rezkaSuffix}`
      : `${prov}:${cleanServerId}${isDub ? '-dub' : ''}`;
    let primaryServerName = formatServerName(prov, `${cleanServerId}${isDub ? ' (DUB)' : ''}`);
    if (audio === 'dub' && resolvedAudio === 'sub') {
      primaryServerName += ' (Sub Only)';
    }

    const activeAudio = (Array.isArray(meta.audioTracks) && meta.audioTracks.length > 0)
      ? meta.audioTracks
      : (Array.isArray(meta.audio) && meta.audio.length > 0)
        ? meta.audio
        : null;

    const primaryAudioTracks = activeAudio
      ? activeAudio.map((t, i) => ({
          id: t.id !== undefined ? String(t.id) : (t.language || t.lang || `audio-${i}`),
          language: t.language || t.lang || 'ja',
          label: t.label || t.name || t.language || 'Audio',
          default: t.default !== undefined ? Boolean(t.default) : i === 0,
        }))
      : buildAudioTracks(resolvedAudio);

    const primaryServer = {
      id: activeServerId,
      name: prov === 'hdrezka' ? `HDRezka · ${rezkaStudioName}` : primaryServerName,
      provider: prov,
      status: 'ready',
      streamUrl,
      referrerPolicy: isDirectVoidboost ? 'no-referrer' : undefined,
      type: meta.type || (meta.kind === 'progressive' || isDirectVoidboost ? 'mp4' : 'hls'),
      quality: meta.quality || '1080p',
      audio: prov === 'hdrezka' ? (isRezkaDub ? 'dub' : 'sub') : (isDub ? 'dub' : 'sub'),
      audioTracks: prov === 'hdrezka'
        ? (rezkaSuffix.includes('ua')
          ? [{ id: 'audio-uk', language: 'uk', label: rezkaStudioName, default: true }]
          : (isRezkaDub
            ? [{ id: 'audio-ru', language: 'ru', label: rezkaStudioName, default: true }]
            : [{ id: 'audio-ja', language: 'ja', label: 'Japanese (Original)', default: true }]))
        : primaryAudioTracks,
      subtitles,
      thumbnails: meta.thumbnails?.url
        ? { url: `${url.origin}/api/proxy?url=${encodeURIComponent(meta.thumbnails.url)}` }
        : null,
      downloads,
      intro: meta.skip?.intro ? { start: meta.skip.intro[0], end: meta.skip.intro[1] } : undefined,
      outro: meta.skip?.outro ? { start: meta.skip.outro[0], end: meta.skip.outro[1] } : undefined,
    };

    const servers = [primaryServer];

    // If HDRezka supplied direct quality variants, expose them as selectable sub-servers
    if (prov === 'hdrezka' && Array.isArray(meta.direct)) {
      for (const d of meta.direct) {
        const rawQ = String(d.quality || '');
        if (rawQ.toLowerCase().includes('ultra')) continue; // Skip 1-minute premium promo teaser
        const qLabel = rawQ.endsWith('p') ? rawQ : `${rawQ}p`;
        const sId = `hdrezka:${qLabel.toLowerCase()}`;
        if (sId !== activeServerId && !servers.some((existing) => existing.id === sId) && d.url) {
          servers.push({
            id: sId,
            name: `HDRezka · ${qLabel} (RU Dub)`,
            provider: 'hdrezka',
            status: 'ready',
            streamUrl: d.url,
            referrerPolicy: 'no-referrer',
            type: 'mp4',
            quality: qLabel,
            audio: 'russian',
            audioTracks: [{ id: 'audio-ru', language: 'ru', label: 'Russian Dub', default: true }],
            subtitles,
            downloads: [],
          });
        }
      }
    }

    // If bridge supplied other server choices, add them as alternatives
    if (Array.isArray(meta.servers)) {
      for (const s of meta.servers) {
        const rawServerId = s.id || s.name;
        const cleanServerId = String(rawServerId).replace(/^.*?\s*·\s*/, '').trim();
        const sId = `${prov}:${cleanServerId}`;
        if (sId !== activeServerId && !servers.some((existing) => existing.id === sId)) {
          const activeSecondaryAudio = (Array.isArray(s.audioTracks) && s.audioTracks.length > 0)
            ? s.audioTracks
            : (Array.isArray(s.audio) && s.audio.length > 0)
              ? s.audio
              : null;

          const sAudioTracks = activeSecondaryAudio
            ? activeSecondaryAudio.map((t, i) => ({
                id: t.id !== undefined ? String(t.id) : (t.language || t.lang || `audio-${i}`),
                language: t.language || t.lang || 'ja',
                label: t.label || t.name || t.language || 'Audio',
                default: t.default !== undefined ? Boolean(t.default) : i === 0,
              }))
            : buildAudioTracks(audio);

          servers.push({
            id: sId,
            name: formatServerName(prov, cleanServerId),
            provider: prov,
            status: 'ready',
            streamUrl: resolveUrl({ audio, provider: prov, server: cleanServerId }),
            type: s.type || 'hls',
            quality: '1080p',
            audio,
            audioTracks: sAudioTracks,
            subtitles,
            downloads: [],
          });
        }
      }
    }

    // Only add default fallback servers if no primary server was resolved
    if (servers.length === 0) {
      for (const def of defaultServers) {
        if (def.provider === requested && !servers.some((s) => s.id === def.id)) {
          servers.push(def);
        }
      }
    }

    // Merge AniSkip: Prefer AniSkip v2 / learned template, fallback to provider-reported skip times (from AniKoto/HiAnime)
    let finalOp = aniskipData?.op || null;
    let finalEd = aniskipData?.ed || null;
    let finalRecap = aniskipData?.recap || null;

    if ((!finalOp || (finalOp.confidence && finalOp.confidence < 0.8)) && meta.skip?.intro) {
      const s = meta.skip.intro;
      const start = Array.isArray(s) ? s[0] : s.start;
      const end = Array.isArray(s) ? s[1] : s.end;
      if (start !== undefined && end !== undefined && (start > 0 || end > 0)) {
        finalOp = { start, end, label: 'Opening', source: 'provider', confidence: 0.9 };
      }
    }
    if ((!finalEd || (finalEd.confidence && finalEd.confidence < 0.8)) && meta.skip?.outro) {
      const s = meta.skip.outro;
      const start = Array.isArray(s) ? s[0] : s.start;
      const end = Array.isArray(s) ? s[1] : s.end;
      if (start !== undefined && end !== undefined && (start > 0 || end > 0)) {
        finalEd = { start, end, label: 'Ending', source: 'provider', confidence: 0.9 };
      }
    }

    const allServers = [
      ...servers,
      ...defaultServers.filter((def) => !servers.some((s) => s.id === def.id)),
    ];
    const isScopedUnavailable = Boolean(
      requested && requested !== 'auto' && (
        requested === 'hdrezka'
          ? (!hasRezkaBridge && !directRes && (!bridgeRes || (!bridgeRes.master && !bridgeRes.streamUrl) || bridgeRes.provider !== 'hdrezka'))
          : (requested !== 'torrent' && !availableSlugs[requested])
      )
    );

    return ok({
      title: resolvedTitle,
      episode: ep,
      malId: resolvedMalId || null,
      scopedProvider: requested,
      scopedProviderUnavailable: isScopedUnavailable,
      servers: allServers,
      providers: buildProviderRegistryBuckets(allServers),
      aniskip: {
        op: finalOp,
        ed: finalEd,
        recap: finalRecap,
      },
      providerHealth,
      availableProviders: getAvailableProvidersList(),
    }, {
      cache: isScopedUnavailable ? 'no-store, no-cache, must-revalidate' : 'public, max-age=300, s-maxage=600',
    });
  } catch (err) {
        return errorResponse(err);
      }
    },
    { allowedParams: ['id', 'animeId', 'title', 'malId', 'ep', 'audio', 'provider', 'server', 'anilist', 'v'], waitUntil },
  );
};
