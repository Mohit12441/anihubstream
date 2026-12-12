// @ts-check
import {
  checkAllowedClientOrigin,
  extractCodeAndOrigin,
  getCachedAwM3u8,
  jsonResponse,
  setCachedAwM3u8,
  verifyAndFetchPlayback,
} from './_shared.js';

export const onRequest = async (context) => {
  const { request, env } = context;
  if (!checkAllowedClientOrigin(request)) {
    return jsonResponse({ error: 'forbidden' }, 403);
  }

  let body = null;
  if (request.method === 'POST') {
    body = await request.json().catch(() => null);
  }

  const reqUrl = new URL(request.url);
  const { code, origin } = extractCodeAndOrigin(reqUrl, body);
  const powToken = String(body?.pow_token || reqUrl.searchParams.get('pow_token') || '').trim();
  const solution = body?.solution ?? reqUrl.searchParams.get('solution');

  if (!code) {
    return jsonResponse({ m3u8: null, error: 'missing-code' }, 400);
  }

  const cachedM3u8 = await getCachedAwM3u8(env, code);
  if (cachedM3u8) {
    return jsonResponse({ m3u8: cachedM3u8, cached: true });
  }

  if (!powToken || solution === undefined || solution === null || solution === '') {
    return jsonResponse({ m3u8: null, error: 'missing-solution' }, 400);
  }

  try {
    const res = await verifyAndFetchPlayback({ code, origin, powToken, solution });
    if (res.m3u8) {
      await setCachedAwM3u8(env, code, res.m3u8, res.expiresIn);
      return jsonResponse({ m3u8: res.m3u8 });
    }
    return jsonResponse({ m3u8: null, error: res.error || 'solve-failed' });
  } catch (err) {
    return jsonResponse({ m3u8: null, error: err?.message || 'solve-error' });
  }
};

export const onRequestGet = onRequest;
export const onRequestPost = onRequest;
