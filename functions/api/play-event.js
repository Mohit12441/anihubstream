// @ts-check
/**
 * functions/api/play-event.js
 *
 * Anonymous, Zero-PII Playback Telemetry Ingestion Endpoint.
 * Ingests client play stream events ('start' and 'complete') for rolling 7-day velocity rankings.
 *
 * Requirements:
 * - Method: POST only (405 for other methods)
 * - Body: { slug, event, session } (max 1024 bytes)
 * - Event: 'start' | 'complete' (400 if invalid)
 * - Session: 16-character alphanumeric string (400 if invalid)
 * - Slug: validated against anime catalogue (400 if unknown)
 * - Deduplication: unique index on (slug, session, event), INSERT OR IGNORE
 * - Rate limiting: max 20 events per session per 60 seconds (reject 21st)
 * - Response: 204 No Content. Zero cookies, zero PII, zero IP tracking.
 */

// In-memory sliding window rate limiter per worker instance: session -> number[] (timestamps in ms)
const sessionRateMap = new Map();

/**
 * Validates and checks rate limit for a session (max 20 events per rolling 60s)
 * @param {string} session
 * @param {number} [nowMs=Date.now()]
 * @returns {boolean} true if allowed, false if limit exceeded
 */
export function checkSessionRateLimit(session, nowMs = Date.now()) {
  const windowMs = 60 * 1000;
  const maxEvents = 20;

  const timestamps = sessionRateMap.get(session) || [];
  const validTimestamps = timestamps.filter(ts => nowMs - ts < windowMs);

  if (validTimestamps.length >= maxEvents) {
    sessionRateMap.set(session, validTimestamps);
    return false;
  }

  validTimestamps.push(nowMs);
  sessionRateMap.set(session, validTimestamps);
  return true;
}

/**
 * Resets the in-memory rate limiter (used in testing)
 */
export function resetRateLimiter() {
  sessionRateMap.clear();
}

/**
 * Main Cloudflare Pages Function Handler
 */
export async function onRequestPost({ request, env }) {
  try {
    // 1. Content-Length check (reject oversized bodies > 1024 bytes)
    const contentLength = request.headers.get('content-length');
    if (contentLength && Number.parseInt(contentLength, 10) > 1024) {
      return new Response(JSON.stringify({ error: 'body_too_large', message: 'Payload exceeds 1KB ceiling' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    // 2. Parse JSON body
    let body;
    try {
      body = await request.json();
    } catch {
      return new Response(JSON.stringify({ error: 'invalid_json', message: 'Malformed JSON payload' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    if (!body || typeof body !== 'object') {
      return new Response(JSON.stringify({ error: 'invalid_body', message: 'Payload must be an object' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    const { slug, event, session } = body;

    // 3. Event validation ('start' | 'complete')
    if (event !== 'start' && event !== 'complete') {
      return new Response(JSON.stringify({ error: 'invalid_event', message: "Event must be 'start' or 'complete'" }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    // 4. Session validation (16-char random alphanumeric string)
    if (typeof session !== 'string' || !/^[A-Za-z0-9_-]{16}$/.test(session)) {
      return new Response(JSON.stringify({ error: 'invalid_session', message: 'Session ID must be a 16-character string' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    // 5. Slug validation format
    if (typeof slug !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 150) {
      return new Response(JSON.stringify({ error: 'invalid_slug_format', message: 'Invalid anime slug format' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    // 6. Rate Limit check (max 20 per session per 60s)
    if (!checkSessionRateLimit(session)) {
      return new Response(JSON.stringify({ error: 'rate_limited', message: 'Rate limit exceeded (max 20 events per 60s)' }), {
        status: 429,
        headers: { 'Content-Type': 'application/json', 'Retry-After': '60' }
      });
    }

    // 7. Validate slug against catalogue (cheap exists check in D1)
    if (env && env.ANIHUB && typeof env.ANIHUB.prepare === 'function') {
      const anime = await env.ANIHUB.prepare('SELECT id FROM anime WHERE id = ?1 LIMIT 1').bind(slug).first();
      if (!anime) {
        return new Response(JSON.stringify({ error: 'unknown_slug', message: `Anime slug '${slug}' not found in catalogue` }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' }
        });
      }

      // 8. Dedupe: unique index on (slug, session, event), INSERT OR IGNORE
      const nowSec = Math.floor(Date.now() / 1000);
      await env.ANIHUB.prepare(`
        INSERT OR IGNORE INTO play_events (slug, event, session, ts)
        VALUES (?1, ?2, ?3, ?4)
      `).bind(slug, event, session, nowSec).run();
    } else if (env && env.__testCatalog && !env.__testCatalog.has(slug)) {
      // In-memory test validation hook
      return new Response(JSON.stringify({ error: 'unknown_slug', message: `Anime slug '${slug}' not found in catalogue` }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    // 9. Return 204 No Content. Zero PII, zero cookies, zero IP tracking.
    return new Response(null, {
      status: 204,
      headers: {
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*'
      }
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: 'internal_error', message: err.message }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' }
    });
  }
}

/**
 * Handle non-POST requests with 405 Method Not Allowed
 */
export async function onRequest({ request, env }) {
  if (request.method === 'POST') {
    return onRequestPost({ request, env });
  }
  return new Response(JSON.stringify({ error: 'method_not_allowed', message: 'POST only' }), {
    status: 405,
    headers: {
      'Allow': 'POST',
      'Content-Type': 'application/json'
    }
  });
}
