// @ts-check
import { HttpError, errorResponse, ok, withEdgeCache } from './_lib.js';
import { searchEpisodeTorrents } from './_torrent_search.js';

export const onRequestGet = async ({ request, env }) => {
  return withEdgeCache(
    request,
    env,
    900,
    async () => {
      try {
        const url = new URL(request.url);
        const title = (url.searchParams.get('title') || url.searchParams.get('q') || '').trim();
        const nativeTitle = (url.searchParams.get('nativeTitle') || url.searchParams.get('native') || '').trim();
        const mikanId = (url.searchParams.get('mikanId') || '').trim();
        const epRaw = url.searchParams.get('ep') || url.searchParams.get('episode') || '';
        const ep = epRaw ? parseInt(epRaw, 10) : null;
        const preferH264 = url.searchParams.get('h264') !== '0';

        if (!title && !nativeTitle && !mikanId) {
          throw new HttpError(400, 'bad_request', 'Missing title, nativeTitle, or mikanId query parameter');
        }

        const releases = await searchEpisodeTorrents({
          title,
          nativeTitle,
          mikanId,
          episode: Number.isFinite(ep) && ep > 0 ? ep : null,
          preferH264,
        });

        return ok(
          {
            query: title || nativeTitle || mikanId,
            episode: Number.isFinite(ep) && ep > 0 ? ep : null,
            count: releases.length,
            releases: releases.slice(0, 25),
          },
          { cache: 'public, max-age=300, s-maxage=900' },
        );
      } catch (err) {
        return errorResponse(err);
      }
    },
    {
      allowedParams: ['title', 'q', 'nativeTitle', 'native', 'mikanId', 'ep', 'episode', 'h264'],
    },
  );
};
