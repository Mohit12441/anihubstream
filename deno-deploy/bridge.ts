// Permanent non-Cloudflare egress bridge for AniKoto / KAA / HDRezka CDN hosts.
// Deploy: dash.deno.com -> New Playground -> paste -> Save & Deploy -> Settings -> BRIDGE_TOKEN
// Required env: BRIDGE_TOKEN

const TOKEN = Deno.env.get("BRIDGE_TOKEN") ?? "";
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

const ALLOW = [
  "nekotube.cc",
  "krussdomi.com",
  "voidboost.one",
  "advancedairesearchlab.xyz",
  "nexabloom.top",
  "megaplay.buzz",
  "emeralddrift.world",
  "mysubsplay.com",
];

const REFERER_MAP: Record<string, { referer: string; origin: string }> = {
  anikoto: { referer: "https://megaplay.buzz/", origin: "https://megaplay.buzz" },
  kaa: { referer: "https://krussdomi.com/", origin: "https://krussdomi.com" },
  hdrezka: { referer: "https://hdrezka.ag/", origin: "https://hdrezka.ag" },
};

const allowed = (h: string) =>
  ALLOW.some((s) => h === s || h.endsWith("." + s)) || h.endsWith(".xyz");

const cors = (extra: Record<string, string> = {}) => ({
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "*",
  "access-control-allow-methods": "GET,HEAD,OPTIONS",
  "access-control-expose-headers": "*",
  ...extra,
});

const bad = (msg: string, code: number) =>
  new Response(msg, { status: code, headers: cors() });

function resolveRef(host: string, provParam: string) {
  if (provParam && REFERER_MAP[provParam]) return REFERER_MAP[provParam];
  if (host.includes("krussdomi.com") || host.endsWith(".xyz")) return REFERER_MAP.kaa;
  if (host.includes("voidboost") || host.includes("rezka")) return REFERER_MAP.hdrezka;
  return REFERER_MAP.anikoto;
}

function upstreamHeaders(req: Request, host: string, provParam: string) {
  const h = new Headers({
    "user-agent": UA,
    accept: "*/*",
    "accept-language": "en-US,en;q=0.9",
  });
  const ref = resolveRef(host, provParam);
  h.set("referer", ref.referer);
  h.set("origin", ref.origin);
  const range = req.headers.get("range");
  if (range) h.set("range", range);
  return h;
}

async function fetchUpstream(target: string, req: Request, provParam: string, attempts = 3) {
  const u = new URL(target);
  let last: Response | null = null;
  for (let i = 0; i < attempts; i++) {
    const res = await fetch(u.toString(), {
      headers: upstreamHeaders(req, u.hostname, provParam),
      redirect: "follow",
    });
    if (res.status !== 429 && res.status < 500) return res;
    last = res;
    try { await res.body?.cancel(); } catch { /* ignore */ }
    await new Promise((r) => setTimeout(r, 250 * 3 ** i));
  }
  return last!;
}

function rewrite(body: string, base: URL, self: string, extraQs: string) {
  const abs = (raw: string) => {
    try {
      return `${self}?url=${encodeURIComponent(new URL(raw, base).toString())}${extraQs}`;
    } catch {
      return raw;
    }
  };
  return body
    .split("\n")
    .map((line) => {
      const t = line.trim();
      if (!t) return line;
      if (t.startsWith("#")) {
        return t.replace(/URI="([^"]+)"/g, (_m, u) => `URI="${abs(u)}"`);
      }
      return abs(t);
    })
    .join("\n");
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors() });
  if (url.pathname === "/health") return new Response("ok", { headers: cors() });
  if (TOKEN && url.searchParams.get("token") !== TOKEN) return bad("unauthorized", 401);

  const raw = url.searchParams.get("url") ?? url.searchParams.get("u");
  if (!raw) return bad("missing url", 400);

  let target: URL;
  try { target = new URL(raw); } catch { return bad("bad url", 400); }
  if (!/^https?:$/.test(target.protocol)) return bad("bad scheme", 400);
  if (!allowed(target.hostname)) return bad(`host not allowed: ${target.hostname}`, 403);

  const provParam = (url.searchParams.get("p") ?? url.searchParams.get("provider") ?? "").toLowerCase();

  let upstream: Response;
  try {
    upstream = await fetchUpstream(target.toString(), req, provParam);
  } catch (e) {
    return bad(`upstream error: ${e}`, 502);
  }

  const ct = upstream.headers.get("content-type") ?? "";
  const isPlaylist = /mpegurl|m3u8/i.test(ct) || /\.m3u8$/i.test(target.pathname);

  const out = new Headers(cors());
  out.set("cache-control", isPlaylist ? "no-store" : "public, max-age=3600");

  if (isPlaylist) {
    const text = await upstream.text();
    const self = `${url.origin}${url.pathname}`;
    const tq = (TOKEN ? `&token=${encodeURIComponent(TOKEN)}` : "") + (provParam ? `&p=${encodeURIComponent(provParam)}` : "");
    out.set("content-type", "application/vnd.apple.mpegurl");
    return new Response(rewrite(text, new URL(upstream.url || target.toString()), self, tq), {
      status: upstream.status,
      headers: out,
    });
  }

  for (const k of ["content-type", "content-length", "content-range", "accept-ranges", "etag", "last-modified"]) {
    const v = upstream.headers.get(k);
    if (v) out.set(k, v);
  }
  return new Response(upstream.body, { status: upstream.status, headers: out });
});
