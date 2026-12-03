export async function onRequestGet({ env }) {
  let d1Status = 'unbound';
  if (env?.ANIHUB) {
    try {
      await env.ANIHUB.prepare('SELECT 1 AS ok').first();
      d1Status = 'ok';
    } catch {
      d1Status = 'error';
    }
  }
  const kvStatus = env?.STREAM_KV ? 'configured' : 'unbound';
  const ok = d1Status !== 'error';

  return new Response(
    JSON.stringify({
      ok,
      status: ok ? 'healthy' : 'degraded',
      service: 'anihubstream-edge',
      timestamp: new Date().toISOString(),
      uptime: process.uptime ? process.uptime() : 0,
      edge: true,
      bindings: {
        d1: d1Status,
        kv: kvStatus,
      },
    }),
    {
      status: ok ? 200 : 503,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      },
    },
  );
}
