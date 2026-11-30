// @ts-check
import { errorResponse, ok, withEdgeCache, cleanDisplayTitle, deriveSlugCandidates, findAnimeByCandidates } from './_lib.js';

/**
 * Verifies if a YouTube video is publicly embeddable via oEmbed (2s timeout)
 * @param {string|null} [youtubeId]
 * @returns {Promise<boolean>}
 */
export async function verifyOEmbed(youtubeId) {
  if (!youtubeId || typeof youtubeId !== 'string' || youtubeId.trim().length < 8) {
    return false;
  }
  try {
    const res = await fetch(`https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${encodeURIComponent(youtubeId.trim())}&format=json`, {
      signal: AbortSignal.timeout(2000),
    });
    return res.status === 200;
  } catch (_) {
    return false;
  }
}

/**
 * Resolves primary YouTube trailer ID from AniList GraphQL
 * @param {string} title
 * @param {number|null} [anilistId]
 * @returns {Promise<string|null>}
 */
async function fetchAniListTrailer(title, anilistId = null) {
  if (anilistId) {
    try {
      const res = await fetch('https://graphql.anilist.co', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'AniHubStream/1.0' },
        body: JSON.stringify({
          query: `query($id: Int) { Media(id: $id, type: ANIME) { id trailer { id site } } }`,
          variables: { id: Number(anilistId) },
        }),
        signal: AbortSignal.timeout(3000),
      });
      if (res.ok) {
        const json = await res.json();
        const tr = json?.data?.Media?.trailer;
        if (tr && tr.id && (!tr.site || tr.site.toLowerCase() === 'youtube')) {
          return tr.id.trim();
        }
      }
    } catch (_) {}
  }

  const cleanTitle = cleanDisplayTitle(title).replace(/[-_]+/g, ' ').trim();
  if (cleanTitle) {
    try {
      const res = await fetch('https://graphql.anilist.co', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'AniHubStream/1.0' },
        body: JSON.stringify({
          query: `query($search: String) { Media(search: $search, type: ANIME) { id trailer { id site } } }`,
          variables: { search: cleanTitle },
        }),
        signal: AbortSignal.timeout(3000),
      });
      if (res.ok) {
        const json = await res.json();
        const tr = json?.data?.Media?.trailer;
        if (tr && tr.id && (!tr.site || tr.site.toLowerCase() === 'youtube')) {
          return tr.id.trim();
        }
      }
    } catch (_) {}
  }

  return null;
}

/**
 * Resolves alternate YouTube trailer ID from Kitsu API
 * @param {string} title
 * @param {number|null} [kitsuId]
 * @returns {Promise<string|null>}
 */
async function fetchKitsuTrailer(title, kitsuId = null) {
  if (kitsuId) {
    try {
      const res = await fetch(`https://kitsu.io/api/edge/anime/${kitsuId}`, {
        headers: { 'Accept': 'application/vnd.api+json', 'User-Agent': 'AniHubStream/1.0' },
        signal: AbortSignal.timeout(3000),
      });
      if (res.ok) {
        const json = await res.json();
        const ytId = json?.data?.attributes?.youtubeVideoId;
        if (ytId && typeof ytId === 'string' && ytId.trim().length >= 8) {
          return ytId.trim();
        }
      }
    } catch (_) {}
  }

  const cleanTitle = cleanDisplayTitle(title).replace(/[-_]+/g, ' ').trim();
  if (cleanTitle) {
    try {
      const res = await fetch(`https://kitsu.io/api/edge/anime?filter[text]=${encodeURIComponent(cleanTitle)}&page[limit]=1`, {
        headers: { 'Accept': 'application/vnd.api+json', 'User-Agent': 'AniHubStream/1.0' },
        signal: AbortSignal.timeout(3000),
      });
      if (res.ok) {
        const json = await res.json();
        const ytId = json?.data?.[0]?.attributes?.youtubeVideoId;
        if (ytId && typeof ytId === 'string' && ytId.trim().length >= 8) {
          return ytId.trim();
        }
      }
    } catch (_) {}
  }

  return null;
}

export const onRequestGet = async ({ request, env, waitUntil }) => {
  return withEdgeCache(request, env, 604800, async () => {
    try {
      const url = new URL(request.url);
      const id = url.searchParams.get('id') || '';
      const rawTitle = url.searchParams.get('title') || '';

      let targetTitle = rawTitle;
      let anilistId = null;
      let kitsuId = null;

      if (id && env.ANIHUB) {
        const candidates = deriveSlugCandidates(id);
        const animeRow = await findAnimeByCandidates(env.ANIHUB, candidates);
        if (animeRow) {
          if (!targetTitle) targetTitle = animeRow.title;
          if (animeRow.source_ids) {
            try {
              const parsed = typeof animeRow.source_ids === 'string' ? JSON.parse(animeRow.source_ids) : animeRow.source_ids;
              if (parsed?.anilist) anilistId = Number(parsed.anilist);
              if (parsed?.kitsu) kitsuId = Number(parsed.kitsu);
            } catch (_) {}
          }
        }
      }

      if (!targetTitle && !id) {
        return ok({ ok: false, error: 'missing_id_or_title', youtubeId: null, alternateYoutubeId: null, watchUrl: null });
      }

      // Step 1: Collect candidates (AniList primary, Kitsu alternate in parallel)
      const [aniCandidate, kitsuCandidate] = await Promise.all([
        fetchAniListTrailer(targetTitle || id, anilistId),
        fetchKitsuTrailer(targetTitle || id, kitsuId),
      ]);

      const candidates = [];
      if (aniCandidate && typeof aniCandidate === 'string' && aniCandidate.length >= 8) {
        candidates.push(aniCandidate);
      }
      if (kitsuCandidate && typeof kitsuCandidate === 'string' && kitsuCandidate.length >= 8 && kitsuCandidate !== aniCandidate) {
        candidates.push(kitsuCandidate);
      }

      if (candidates.length === 0) {
        return ok({
          ok: false,
          id,
          title: targetTitle || id,
          youtubeId: null,
          alternateYoutubeId: null,
          watchUrl: null,
        });
      }

      // Step 2: oEmbed pre-flight verification (2s timeout, first 200 wins)
      let winningId = null;
      let alternateId = null;

      const c0Pass = await verifyOEmbed(candidates[0]);
      if (c0Pass) {
        winningId = candidates[0];
        if (candidates[1]) {
          const c1Pass = await verifyOEmbed(candidates[1]);
          if (c1Pass) {
            alternateId = candidates[1];
          }
        }
      } else if (candidates[1]) {
        const c1Pass = await verifyOEmbed(candidates[1]);
        if (c1Pass) {
          winningId = candidates[1];
        }
      }

      // Both fail -> youtubeId: null, watchUrl: https://www.youtube.com/watch?v={primary}
      if (!winningId) {
        return ok({
          ok: true,
          id,
          title: targetTitle || id,
          youtubeId: null,
          alternateYoutubeId: null,
          watchUrl: `https://www.youtube.com/watch?v=${candidates[0]}`,
        }, {
          cache: 'public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400',
        });
      }

      // First 200 wins -> drop embedUrl, provide watchUrl & alternateYoutubeId
      return ok({
        ok: true,
        id,
        title: targetTitle || id,
        youtubeId: winningId,
        alternateYoutubeId: alternateId || null,
        watchUrl: `https://www.youtube.com/watch?v=${winningId}`,
      }, {
        cache: 'public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400',
      });
    } catch (err) {
      return errorResponse(err);
    }
  }, { allowedParams: ['id', 'title'], waitUntil });
};
