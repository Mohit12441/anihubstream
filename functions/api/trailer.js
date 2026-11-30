// @ts-check
import { errorResponse, ok, withEdgeCache, cleanDisplayTitle, deriveSlugCandidates, findAnimeByCandidates } from './_lib.js';

/**
 * Resolves official anime trailer from AniList GraphQL or Kitsu API
 * @param {string} title
 * @param {number|null} [anilistId]
 * @param {number|null} [kitsuId]
 * @returns {Promise<string|null>}
 */
async function fetchOfficialTrailerId(title, anilistId = null, kitsuId = null) {
  // 1. Try AniList by ID (fastest, most accurate)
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

  // 2. Try AniList by Clean Search Title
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

  // 3. Fallback: Try Kitsu API by kitsuId or title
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
        return ok({ ok: false, error: 'missing_id_or_title', youtubeId: null });
      }

      const youtubeId = await fetchOfficialTrailerId(targetTitle || id, anilistId, kitsuId);

      return ok({
        ok: true,
        id,
        title: targetTitle,
        youtubeId: youtubeId || null,
        embedUrl: youtubeId ? `https://www.youtube-nocookie.com/embed/${youtubeId}?autoplay=1&rel=0&modestbranding=1` : null,
      }, {
        cache: 'public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400',
      });
    } catch (err) {
      return errorResponse(err);
    }
  }, { allowedParams: ['id', 'title'], waitUntil });
};
