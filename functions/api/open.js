export async function onRequestGet({ request }) {
  const u = new URL(request.url);
  const target = u.searchParams.get('u');
  const name = (u.searchParams.get('name') || 'stream').replace(/[^\w.-]/g, '');
  if (!target) return new Response('u required', { status: 400 });

  if (u.searchParams.get('scheme') === 'vlc') {
    return new Response(null, {
      status: 302,
      headers: { Location: `vlc://${target}`, 'cache-control': 'no-store' },
    });
  }
  return new Response(`#EXTM3U\n${target}\n`, {
    headers: {
      'content-type': 'audio/x-mpegurl',
      'content-disposition': `attachment; filename="${name}.m3u"`,
      'cache-control': 'no-store',
    },
  });
}
