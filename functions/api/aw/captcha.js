// @ts-check
import {
  AW_UA,
  checkAllowedClientOrigin,
  extractCodeAndOrigin,
  fetchWithRetry,
  getCachedAwM3u8,
  jsonResponse,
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
  if (reqUrl.searchParams.get('mock_null') === '1') {
    return jsonResponse({ m3u8: null });
  }

  const { code, origin } = extractCodeAndOrigin(reqUrl, body);
  if (!code) {
    return jsonResponse({ m3u8: null, error: 'missing-code' }, 400);
  }

  const cachedM3u8 = await getCachedAwM3u8(env, code);
  if (cachedM3u8) {
    return jsonResponse({ m3u8: cachedM3u8, cached: true, code, origin });
  }

  try {
    const captchaRes = await fetchWithRetry(`${origin}/api/videos/${encodeURIComponent(code)}/embed/captcha`, {
      method: 'POST',
      headers: {
        'User-Agent': AW_UA,
        Origin: origin,
        Referer: `${origin}/`,
        Accept: '*/*',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
    });
    if (!captchaRes.ok) {
      return jsonResponse({ m3u8: null, error: `captcha:${captchaRes.status}` }, 502);
    }

    const captchaJson = await captchaRes.json().catch(() => null);
    const payload = (captchaJson && (captchaJson.data || captchaJson)) || {};
    const powNonce = payload.pow_nonce ?? payload.powNonce ?? payload.nonce ?? payload.challenge ?? '';
    const powDifficulty = Number(payload.pow_difficulty ?? payload.difficulty ?? 0);
    const powToken = payload.pow_token ?? payload.powToken ?? payload.token ?? payload.captchaToken ?? payload.captcha_token ?? '';
    const expiresIn = Number(payload.expires_in ?? 1800);
    const algorithm = payload.algorithm || 'gr-leading-zero-bits';

    if (!powNonce || !powToken) {
      return jsonResponse({ m3u8: null, error: 'invalid-captcha-payload' }, 502);
    }

    return jsonResponse({
      pow_nonce: String(powNonce),
      pow_difficulty: powDifficulty,
      pow_token: String(powToken),
      expires_in: expiresIn,
      algorithm,
      code,
      origin,
    });
  } catch (err) {
    return jsonResponse({ m3u8: null, error: err?.message || 'captcha-error' }, 502);
  }
};

export const onRequestGet = onRequest;
export const onRequestPost = onRequest;
