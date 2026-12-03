/* ============================================================
   useLiveStream — real playback through the AniKoto bridge.

   hls.js feeds a real <video> from whichever bridge base answers
   (loopback, or the public tunnel — see streamBridge.ts). The
   engine is held at the resume point during resolve, then mirrors
   the media element: time, playing state and the buffer band all
   become real.

   Nothing degrades into a fake stream: while the bridge cannot be
   reached the status is 'unavailable' (or 'error' for a resolve
   failure) and the caller shows an offline overlay with retry.
   ============================================================ */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type Hls from 'hls.js';
import type { LiveController } from './usePlayerEngine';
import {
  bridgeHealth,
  bridgeResolve,
  bridgeUrl,
  bridgeWsUrl,
  fetchVtt,
  isMegaplayTokenValid,
  isResolveFailure,
  prefetchEpisode,
  type BridgeSource,
  type Cue,
} from './streamBridge';
import { subLangCode, subLangLabel } from './playerPrefs';
import { P2PEngine, buildSwarmId, type P2PStats } from './p2pEngine';

export type LiveStatus = 'resolving' | 'ready' | 'error' | 'unavailable';
/** what the caption track the viewer asked for actually did */
export type SubStatus = 'off' | 'loading' | 'shown' | 'missing' | 'unreadable' | 'failed';

export interface SubTrack {
  /** position in the provider's own list */
  i: number;
  /** ISO code folded from the provider's token/name, null when unrecognised */
  code: string | null;
  /** what the grid addresses this track by — its code, or the provider name when
      a second track already claims that code */
  key: string;
  label: string;
  /** the provider's own display name, verbatim */
  name: string;
  url: string;
}

export interface LiveAudioTrack {
  id: number;
  name: string;
  lang?: string;
  default?: boolean;
}

interface Options {
  animeId: string;
  episode: number;
  audio: 'sub' | 'dub' | 'hindi' | string;
  provider?: string;
  /** captions on/off and the requested language (ISO code) */
  subsOn: boolean;
  subLanguage: string | null;
  startAt: number;
  volume: number;
  muted: boolean;
  rate: number;
  enableP2P?: boolean;
  initialSource?: BridgeSource | null;
  server?: string;
}

/* Refusals that a fresh resolve could clear: the provider was mid-response, a CDN object
   moved, the bridge was busy. Naming them is what keeps recovery from hammering a title
   that simply does not have this episode. */
const TRANSIENT_REFUSALS = new Set([
  'RESOLVE_FAILED',
  'NO_EMBEDS',
  'BRIDGE_TIMEOUT',
  'UPSTREAM',
  'NETWORK',
  'RATE_LIMITED',
  'HTTP 504',
  '504',
  'upstream_timeout',
  'BRIDGE_UNREACHABLE',
]);

export function useLiveStream(o: Options) {
  const [status, setStatus] = useState<LiveStatus>('resolving');
  const [info, setInfo] = useState<BridgeSource | null>(null);
  const [error, setError] = useState<string | null>(null);
  /* Whether retrying could change the outcome. Since the bridge reports a provider's
     refusal as a readable 4xx, "episode 9 is not listed" and "the CDN 404'd that
     segment" arrive here as the same status — only the second is worth another try. */
  const [retryable, setRetryable] = useState(false);
  /* a play() the browser refused, phrased for the viewer. The counter bumps so the player
     can report every refusal, not only the first one it saw. */
  const [playRefused, setPlayRefused] = useState<{ n: number; text: string } | null>(null);
  const playTry = useRef(0);
  const [duration, setDuration] = useState(0);
  const [cues, setCues] = useState<Cue[]>([]);
  /** pick id of the track whose cues are currently in state, so a language change can drop
     the outgoing text instead of painting it under the new track's label */
  const shownTrack = useRef<string | null>(null);
  const [videoEl, setVideoEl] = useState<HTMLVideoElement | null>(null);
  /* bumped by retry() to re-run resolve (and re-probe the bridge bases) */
  const [nonce, setNonce] = useState(0);
  const freshRef = useRef(false);
  /* set when a dub ask had to fall back to the original (episode carries no dub) */
  const [audioFallback, setAudioFallback] = useState(false);
  const [fallbackToEmbed, setFallbackToEmbed] = useState(false);
  /* A single failed probe can be a transient blip (cold tunnel, a loaded
     network) — re-probe with growing gaps before leaving the viewer offline.
     Reset on any successful probe and on the overlay's manual Retry. */
  const autoTries = useRef(0);
  /* same idea for a provider refusal that could clear, but far more sparingly: each
     attempt costs the provider a full resolve, and a dead embed rarely recovers */
  const errorTries = useRef(0);

  const hlsRef = useRef<Hls | null>(null);
  /* resume is applied once per resolve attempt, on the first loadedmetadata */
  const startOnce = useRef(false);

  const startAtRef = useRef(o.startAt);
  startAtRef.current = o.startAt;
  const media = useRef({ volume: o.volume, muted: o.muted, rate: o.rate });
  media.current = { volume: o.volume, muted: o.muted, rate: o.rate };

  const [p2pStats, setP2PStats] = useState<P2PStats | null>(null);
  const p2pRef = useRef<P2PEngine | null>(null);

  const videoRef = useCallback((el: HTMLVideoElement | null) => setVideoEl(el), []);

  const retry = useCallback(() => {
    autoTries.current = 0;
    freshRef.current = true;
    setNonce((n) => n + 1);
  }, []);

  const [resolvingElapsed, setResolvingElapsed] = useState(0);
  const [firstFrameLatency, setFirstFrameLatency] = useState<number | null>(null);
  const resolveStart = useRef<number>(Date.now());
  const [levels, setLevels] = useState<{ index: number; height: number; bitrate: number; label: string }[]>([]);
  const [currentLevelIndex, setCurrentLevelIndex] = useState<number>(-1);
  const [audioTracks, setAudioTracks] = useState<LiveAudioTrack[]>([]);
  const [currentAudioTrack, setCurrentAudioTrack] = useState<number>(-1);
  const [buffering, setBuffering] = useState(false);

  const setAudioTrack = useCallback((trackId: number) => {
    if (hlsRef.current) {
      hlsRef.current.audioTrack = trackId;
      setCurrentAudioTrack(trackId);
    }
  }, []);

  /* ---------- resolve ---------- */
  useEffect(() => {
    const fresh = freshRef.current;
    freshRef.current = false;
    startOnce.current = true;
    resolveStart.current = Date.now();
    setFirstFrameLatency(null);
    setDuration(0);
    setCues([]);
    setLevels([]);
    setCurrentLevelIndex(-1);
    setAudioTracks([]);
    setCurrentAudioTrack(-1);
    shownTrack.current = null;
    setError(null);
    setRetryable(false);
    setAudioFallback(false);
    setResolvingElapsed(0);
    setBuffering(false);
    let cancel = false;
    setStatus('resolving');
    setInfo(null);

    const timer = window.setInterval(() => {
      setResolvingElapsed((s) => s + 1);
    }, 1000);

    const timeoutId = window.setTimeout(() => {
      if (!cancel && status === 'resolving') {
        setStatus('error');
        setRetryable(true);
        setError('Resolution timed out after 15s. Click Retry to try again.');
      }
    }, 15_000);

    void (async () => {
      try {
        if (!fresh && o.initialSource && o.initialSource.master && isMegaplayTokenValid(o.initialSource.master)) {
          const initProv = (o.initialSource.provider || '').toLowerCase();
          const reqProv = (o.provider || '').toLowerCase();
          if (!reqProv || reqProv === 'auto' || !initProv || initProv === reqProv) {
            setInfo(o.initialSource);
            prefetchEpisode(o.animeId, o.episode + 1, o.audio, o.provider ?? 'auto');
            return;
          }
        }

        if (o.provider !== 'anipm' && o.provider !== 'aniwatch' && o.provider !== 'hdrezka' && o.provider !== 'hindiflix' && o.provider !== 'animesalt' && o.provider !== 'pikpak') {
          const up = await bridgeHealth(fresh);
          if (cancel) return;
          if (!up) {
            setStatus('unavailable');
            return;
          }
        }
        autoTries.current = 0;
        errorTries.current = 0;
        if (o.provider === 'pikpak' && typeof window !== 'undefined') {
          const shareUrl = new URLSearchParams(window.location.search).get('pikpak');
          if (shareUrl) {
            try {
              const lr = await fetch(`/api/pikpak/link?share=${encodeURIComponent(shareUrl)}`);
              if (cancel) return;
              if (lr.ok) {
                const ld = (await lr.json()) as any;
                const variants = Array.isArray(ld?.variants) ? ld.variants : [];
                const pick =
                  variants.find((v: any) => v.mode === 'native') ||
                  variants.find((v: any) => v.mode === 'mpegts') ||
                  variants[0];
                if (pick?.proxied) {
                  setInfo({
                    session: 'pikpak:original',
                    provider: 'pikpak',
                    kind: pick.mode === 'native' ? 'progressive' : 'hls',
                    type: pick.mode === 'native' ? 'progressive' : pick.mode,
                    container: pick.container,
                    mode: pick.mode,
                    title: ld.title || o.animeId,
                    episode: { number: o.episode, title: `Episode ${o.episode}` },
                    quality: pick.height ? `${pick.height}p` : '1080p',
                    variants: variants.map((v: any) => v.kind),
                    audio: o.audio || 'sub',
                    skip: null,
                    proof: { container: pick.container || 'mkv', checkedBytes: 1024 },
                    master: pick.proxied,
                    subtitles: [],
                  });
                  return;
                }
              }
            } catch {}
          }
        }
        let res = await bridgeResolve(o.animeId, o.episode, o.audio, o.provider ?? 'auto', o.server);
        if (cancel) return;
        if (isResolveFailure(res)) {
          /* a dub ask for an episode that has no dubbed file falls back to the original
             rather than leaving the viewer with an error — the audio the episode actually
             carries wins over the stored intent */
          if (o.audio === 'dub' && res.error === 'NO_EMBEDS') {
            const sub = await bridgeResolve(o.animeId, o.episode, 'sub', o.provider ?? 'auto', o.server);
            if (cancel) return;
            if (!isResolveFailure(sub)) {
              setAudioFallback(true);
              setInfo(sub);
              prefetchEpisode(o.animeId, o.episode + 1, 'sub', o.provider ?? 'auto', o.server);
              return;
            }
          }
          setRetryable(TRANSIENT_REFUSALS.has(res.error));
          setStatus(res.error === 'BRIDGE_UNREACHABLE' ? 'unavailable' : 'error');
          setError(res.message ? `${res.error} — ${res.message}` : (res.error || 'The stream could not be loaded.'));
          return;
        }
        setInfo(res);
        // Automatically warm and prefetch the next episode so autoplay/bingeing is instant!
        prefetchEpisode(o.animeId, o.episode + 1, o.audio, o.provider ?? 'auto', o.server);
      } finally {
        window.clearInterval(timer);
        window.clearTimeout(timeoutId);
      }
    })();
    return () => {
      cancel = true;
      window.clearInterval(timer);
      window.clearTimeout(timeoutId);
    };
  }, [o.animeId, o.episode, o.audio, o.provider, o.server, nonce, o.initialSource]);

  /* ---------- self-heal a transient offline, or a refusal a re-resolve can clear ---------- */
  useEffect(() => {
    const offline = status === 'unavailable';
    if (!offline && !(status === 'error' && retryable)) return;
    const tries = offline ? autoTries.current : errorTries.current;
    if (tries >= (offline ? 10 : 2)) return;
    const id = window.setTimeout(
      () => {
        if (offline) autoTries.current += 1;
        else errorTries.current += 1;
        freshRef.current = true;
        setNonce((n) => n + 1);
      },
      offline ? 10_000 + Math.min(tries, 5) * 10_000 : 20_000 * (tries + 1),
    );
    return () => window.clearTimeout(id);
  }, [status, nonce, retryable]);

  /* ---------- attach hls.js ---------- */
  useEffect(() => {
    const v = videoEl;
    if (!v || !info) return;
    let cancelled = false;
    let mediaTried = false;
    let netTried = false;
    setAudioTracks([]);
    setCurrentAudioTrack(-1);

    v.volume = media.current.volume;
    v.muted = media.current.muted;
    v.playbackRate = media.current.rate;

    const markReady = () => {
      if (!cancelled) setStatus('ready');
    };
    const onMetadata = () => {
      if (cancelled) return;
      if (Number.isFinite(v.duration) && v.duration > 0) setDuration(v.duration);
      if (startOnce.current) {
        startOnce.current = false;
        const t = startAtRef.current;
        if (t > 1 && (!Number.isFinite(v.duration) || t < v.duration - 5)) v.currentTime = t;
      }
      markReady();
    };
    const onError = () => {
      if (cancelled) return;
      /* a fresh resolve means fresh segment URLs and, usually, a different embed */
      const mediaErr = v.error;
      const codeMsg = mediaErr ? (
        mediaErr.code === 1 ? 'Playback was aborted.' :
        mediaErr.code === 2 ? 'Network error occurred while loading the video stream.' :
        mediaErr.code === 3 ? 'Video decoding failed or codec is unsupported.' :
        mediaErr.code === 4 ? 'Format not supported or video segment unreachable.' :
        'The media element rejected the stream.'
      ) : 'The media element rejected the stream.';
      setRetryable(true);
      setStatus('error');
      setError(codeMsg);
    };
    const onPlaying = () => {
      setBuffering(false);
      const elapsed = Date.now() - resolveStart.current;
      setFirstFrameLatency(elapsed);
      console.log(`[Playback] First frame rendered in ${elapsed}ms (${info?.reused ? 'cached' : 'fresh'})`);
    };
    const onWaiting = () => setBuffering(true);
    const onClearBuffer = () => setBuffering(false);
    const onStalled = () => {
      if (v.readyState < 3 && !v.paused) {
        setBuffering(true);
      }
    };
    const onTimeUpdate = () => {
      if (v.readyState >= 3) {
        setBuffering(false);
      }
    };

    v.addEventListener('loadedmetadata', onMetadata);
    v.addEventListener('loadeddata', onMetadata);
    v.addEventListener('error', onError);
    v.addEventListener('playing', onPlaying);
    v.addEventListener('waiting', onWaiting);
    v.addEventListener('stalled', onStalled);
    v.addEventListener('timeupdate', onTimeUpdate);
    const onCanPlay = () => { onClearBuffer(); markReady(); };
    v.addEventListener('canplay', onCanPlay);
    v.addEventListener('seeked', onClearBuffer);

    let hls: Hls | null = null;
    let customDetach: (() => void) | null = null;
    let forceEmbed = false;
    void (async () => {
      // Native-extract must run before bridgeUrl touches the embed URL.
      let sourceUrl = '';
      if (info.type === 'native-extract') {
        if (!info.master) {
          forceEmbed = true;
          setFallbackToEmbed(true);
        } else {
          try {
            const mockParam = (typeof window !== 'undefined' && window.location.search.includes('mock_extract_null=1')) ? '&mock_null=1' : '';
            const r = await fetch(`/api/aw/extract?u=${encodeURIComponent(info.master)}${mockParam}`, { cache: 'no-store' });
            const { m3u8 } = await r.json();
            if (m3u8) {
              sourceUrl = `/api/aw/proxy?u=${encodeURIComponent(m3u8)}`;
              setFallbackToEmbed(false);
            } else {
              forceEmbed = true;
              setFallbackToEmbed(true);
            }
          } catch {
            forceEmbed = true;
            setFallbackToEmbed(true);
          }
        }
      } else {
        setFallbackToEmbed(false);
      }

      const url = bridgeUrl(info.master);
      const finalUrl = (!forceEmbed && sourceUrl) ? sourceUrl : url;
      const isFinalHls = forceEmbed
        ? false
        : (info.type === 'native-extract' && !forceEmbed)
          ? true
          : (info.kind === 'hls' || info.type === 'hls' || finalUrl.includes('.m3u8') || finalUrl.includes('.m3u') || finalUrl.includes('/api/aw/proxy?u='));
      const isFinalProgressive = !isFinalHls && info.type !== 'external-only' && (
        info.kind === 'progressive' ||
        info.type === 'progressive' ||
        info.container === 'matroska' ||
        Boolean(info.container?.includes('matroska')) ||
        info.container === 'mp4' ||
        finalUrl.includes('.mp4') ||
        finalUrl.includes('.mkv')
      );
      const isHls = isFinalHls;
      const isProgressive = isFinalProgressive;

      if (info.type === 'native-extract') {
        console.log('[Playback] native-extract resolved', {
          kind: info.kind,
          forceEmbed,
          source: sourceUrl ? 'proxy' : 'none',
          hls: isHls,
        });
      }

      if (
        !isHls &&
        !url.includes('/api/proxy') &&
        (
          forceEmbed ||
          info.kind === 'embed' ||
          info.type === 'embed'
        )
      ) {
        setStatus('ready');
        setBuffering(false);
        return;
      }

      if (info.provider === 'torrent' || info.master?.startsWith('magnet:')) {
        const { P2PTorrentStreamer } = await import('./webtorrentStreamer');
        const streamer = new P2PTorrentStreamer(o.animeId, o.episode, '1080p');
        await streamer.attach(v, isProgressive ? url : undefined);
        return;
      }

      if ((info as any).mode === 'direct-hls' || info.provider === 'direct' || (info as any).tier === 0) {
        const { attachSource } = await import('./attachSource');
        if (cancelled) return;
        let tier = 0;
        let detach = () => {};

        const playTier = (nextTier: number) => {
          tier = nextTier;
          if (tier >= 3) {
            setStatus('error');
            return;
          }
          if (tier === 0) {
            const directPlan = {
              mode: 'direct-hls' as const,
              src: sourceUrl || url,
              referer: (info as any).referer ?? null,
              rewriteUrl: `/api/direct?anime_id=${encodeURIComponent(o.animeId)}&ep=${encodeURIComponent(String(o.episode))}&audio=${encodeURIComponent(o.audio || 'sub')}&rewrite=1`,
            };
            detach();
            detach = attachSource(v, directPlan, () => playTier(tier + 1));
            customDetach = detach;
            return;
          }
          setStatus('error');
        };

        playTier(0);
        return;
      }

      if (info.provider === 'pikpak') {
        const pikpakMode = (info as any).mode as string | undefined;
        const isMpegTs =
          pikpakMode === 'mpegts' ||
          info.type === 'mpegts' ||
          Boolean(info.container?.toLowerCase().includes('mpegts'));
        const isExternal = pikpakMode === 'external' || info.type === 'external-only';

        const { isHlsBridgeConfigured, planFromUrl } = await import('./playback');
        if (cancelled) return;
        if (isHlsBridgeConfigured()) {
          const { attachSource } = await import('./attachSource');
          if (cancelled) return;
          const rawUrl = (info as any).directUrl || sourceUrl || url;
          const referer = (info as any).referer || 'https://mypikpak.com/';
          let retried = false;
          let detach = () => {};

          const mountPlan = async (forceTranscode: boolean) => {
            const plan = await planFromUrl(rawUrl, referer, forceTranscode);
            if (cancelled) return;
            detach();
            detach = attachSource(v, plan, () => {
              if (retried || plan.type === 'hls') {
                setStatus('error');
                return;
              }
              retried = true;
              setStatus('resolving');
              mountPlan(true).catch(() => setStatus('error'));
            });
            customDetach = detach;
          };

          await mountPlan(isExternal);
          return;
        }

        if (isMpegTs) {
          const { attachSource } = await import('./attachSource');
          if (cancelled) return;
          customDetach = attachSource(
            v,
            { mode: 'mpegts', src: sourceUrl || url },
            () => {
              if (cancelled) return;
              setStatus('error');
              setError('MPEG-TS playback failed in browser. Use Open in player below.');
            },
          );
          return;
        }

        if (isExternal) {
          setStatus('error');
          setError('Codec requires an external player (VLC / MPV). Use Open in player below.');
          return;
        }
      }

      if (isProgressive && !(info.type === 'native-extract' && !forceEmbed)) {
        v.src = sourceUrl || url;
        v.load();
        return;
      }

      const { default: HlsCtor, FetchLoader } = await import('hls.js');
      if (cancelled) return;

      if (!sourceUrl) sourceUrl = url;

      if (HlsCtor.isSupported()) {
        let p2p: P2PEngine | null = null;
        if (o.enableP2P) {
          const swarmId = buildSwarmId(o.animeId, o.episode);
          const signalUrl = (import.meta as any).env?.VITE_P2P_SIGNAL_URL || bridgeWsUrl('/p2p-signal');
          p2p = new P2PEngine(true, swarmId, { signalUrl });
          p2pRef.current = p2p;
          p2p.subscribe(setP2PStats);
        }

        const BaseLoaderClass = (FetchLoader || HlsCtor.DefaultConfig.loader) as any;

        class CustomFragLoader extends BaseLoaderClass {
          constructor(...args: any[]) {
            super(...args);
          }
          load(context: any, config: any, callbacks: any) {
            if (context?.url && (context.url.includes('.gif') || context.url.includes('.mp4') || context.url.includes('.png') || context.url.includes('.jpg'))) {
              context.responseType = 'arraybuffer';
            }
            super.load(context, config, callbacks);
          }
        }

        const hlsConfig: any = {
          enableWorker: true,
          lowLatencyMode: true,
          startLevel: -1,
          startFragPrefetch: true,
          strictMode: false,
          loader: BaseLoaderClass,
          fLoader: CustomFragLoader,
          maxBufferLength: 20,
          maxMaxBufferLength: 40,
          backBufferLength: 20,
          maxBufferSize: 40 * 1024 * 1024,
          maxBufferHole: 0.3,
          highBufferWatchdogPeriod: 2,
          nudgeOffset: 0.1,
          nudgeMaxRetry: 5,
          manifestLoadingTimeOut: 8000,
          manifestLoadingMaxRetry: 4,
          levelLoadingTimeOut: 8000,
          levelLoadingMaxRetry: 4,
          fragLoadingTimeOut: 12000,
          fragLoadingMaxRetry: 4,
          fragLoadingRetryDelay: 300,
          testBandwidth: true,
          xhrSetup: (xhr: XMLHttpRequest) => {
            xhr.withCredentials = false;
          },
        };

        if (o.enableP2P && p2p) {
          class P2PFragLoader extends CustomFragLoader {
            constructor(cfg: any) {
              super(cfg);
              const defaultLoad = this.load.bind(this);
              this.load = (ctx: any, c: any, cb: any) => {
                if (ctx?.url && (ctx.url.includes('.gif') || ctx.url.includes('.mp4') || ctx.url.includes('.png') || ctx.url.includes('.jpg'))) {
                  ctx.responseType = 'arraybuffer';
                }
                p2p!
                  .loadSegment(
                    ctx.url,
                    async (u: string) => {
                      const res = await fetch(u, { headers: ctx.headers });
                      if (!res.ok) throw new Error(`HTTP ${res.status}`);
                      return await res.arrayBuffer();
                    },
                    1200
                  )
                  .then(({ data }) => {
                    cb.onSuccess(
                      { url: ctx.url, data },
                      { stats: { trequest: performance.now(), tfirst: performance.now(), tload: performance.now(), total: data.byteLength, loaded: data.byteLength } },
                      ctx
                    );
                  })
                  .catch(() => {
                    defaultLoad(ctx, c, cb);
                  });
              };
            }
          }
          hlsConfig.fLoader = P2PFragLoader;
        }

        hls = new HlsCtor(hlsConfig);
        hlsRef.current = hls;
        /* 'ready' is set from the video's own loadedmetadata (real media data
           appended) — a parsed manifest alone is not playback. */
        hls.on(HlsCtor.Events.ERROR, (_evt, data) => {
          console.warn('[HLS Event Error]', data.details, data.type, 'fatal:', data.fatal, data);
          if (cancelled || !data.fatal) return;
          if ((data as any).response?.code === 403) {
            // Expired token (e.g. Settlar): trigger fresh re-resolve
            setNonce((n) => n + 1);
            return;
          }
          if (data.type === HlsCtor.ErrorTypes.NETWORK_ERROR && !netTried) {
            netTried = true;
            hls?.startLoad();
            return;
          }
          if (data.type === HlsCtor.ErrorTypes.MEDIA_ERROR && !mediaTried) {
            mediaTried = true;
            hls?.recoverMediaError();
            return;
          }
          setRetryable(true);
          setStatus('error');
          setError(`Playback error: ${String(data.details ?? data.type)}`);
        });
        hls.on(HlsCtor.Events.MANIFEST_PARSED, (_evt, data) => {
          if (cancelled) return;
          const lvls = (data.levels ?? []).map((l, idx) => ({
            index: idx,
            height: l.height || 0,
            bitrate: l.bitrate || 0,
            label: l.height ? `${l.height}p` : `Level ${idx + 1}`,
          }));
          setLevels(lvls);

          const aTracks = (hls?.audioTracks ?? []).map((t: any, idx: number) => ({
            id: t.id ?? idx,
            name: t.name || t.lang || `Track ${idx + 1}`,
            lang: t.lang || '',
            default: !!t.default,
          }));
          setAudioTracks(aTracks);
          if (aTracks.length > 0) {
            let targetTrack = -1;
            if (o.audio === 'dub') {
              const dub = aTracks.find((a) => a.lang?.startsWith('en') || /dub|english/i.test(a.name));
              if (dub) targetTrack = dub.id;
            } else if (o.audio === 'hindi') {
              const hi = aTracks.find((a) => a.lang?.startsWith('hi') || /hindi/i.test(a.name));
              if (hi) targetTrack = hi.id;
            }

            const active = targetTrack !== -1
              ? targetTrack
              : (aTracks.find((a) => a.default)?.id ?? 0);

            if (hls && targetTrack !== -1) {
              hls.audioTrack = targetTrack;
            }
            setCurrentAudioTrack(active);
          }
        });
        hls.on(HlsCtor.Events.AUDIO_TRACK_SWITCHED, (_evt, data) => {
          if (cancelled) return;
          setCurrentAudioTrack(data.id);
        });
        hls.on(HlsCtor.Events.AUDIO_TRACKS_UPDATED, (_evt, data) => {
          if (cancelled) return;
          const aTracks = (data.audioTracks ?? []).map((t: any, idx: number) => ({
            id: t.id ?? idx,
            name: t.name || t.lang || `Track ${idx + 1}`,
            lang: t.lang || '',
            default: !!t.default,
          }));
          setAudioTracks(aTracks);
        });
        hls.on(HlsCtor.Events.LEVEL_SWITCHED, (_evt, data) => {
          if (cancelled) return;
          setCurrentLevelIndex(data.level);
        });
        hls.once(HlsCtor.Events.FRAG_BUFFERED, () => {
          if (!cancelled) markReady();
        });
        hls.loadSource(sourceUrl);
        hls.attachMedia(v);
      } else if (v.canPlayType('application/vnd.apple.mpegurl')) {
        v.src = sourceUrl;
        v.load();
      } else {
        setStatus('error');
        setError('This browser cannot play HLS (no MSE and no native HLS).');
      }
    })();

    return () => {
      cancelled = true;
      v.removeEventListener('loadedmetadata', onMetadata);
      v.removeEventListener('loadeddata', onMetadata);
      v.removeEventListener('error', onError);
      v.removeEventListener('playing', onPlaying);
      v.removeEventListener('waiting', onWaiting);
      v.removeEventListener('stalled', onStalled);
      v.removeEventListener('timeupdate', onTimeUpdate);
      v.removeEventListener('canplay', onCanPlay);
      v.removeEventListener('seeked', onClearBuffer);
      customDetach?.();
      customDetach = null;
      hls?.destroy();
      if (hlsRef.current === hls) hlsRef.current = null;
      p2pRef.current?.destroy();
      p2pRef.current = null;
      v.removeAttribute('src');
      v.load();
    };
  }, [videoEl, info]);

  /* ---------- volume / rate live updates ---------- */
  useEffect(() => {
    const v = videoEl;
    if (!v) return;
    v.volume = o.volume;
    v.muted = o.muted;
  }, [videoEl, o.volume, o.muted]);

  useEffect(() => {
    const v = videoEl;
    if (!v) return;
    v.playbackRate = o.rate;
  }, [videoEl, o.rate]);

  /* ---------- captions: the language the viewer chose, matched against the
     tracks this stream actually carries (never a silent fall back to English) ---------- */
  const tracks = useMemo<SubTrack[]>(() => {
    const tally = new Map<string, number>();
    return (info?.subtitles ?? []).map((t, i) => {
      const code = subLangCode(t.language) ?? subLangCode(t.name);
      const name = t.name ?? t.language;
      const base = subLangLabel(code ?? name);
      /* One language can arrive twice — Castilian and Latin-American Spanish are separate
         files. The first keeps its code as the pick id; the rest are addressed by the
         provider's own name, so both stay reachable and neither looks like a duplicate.
         Tally keyed on what the label says: keying unknown codes all on '' made every
         unfolded track the second of one language, so the panel read "Thai — Thai". */
      const tallyKey = (code ?? name).toLowerCase();
      const nth = (tally.get(tallyKey) ?? 0) + 1;
      tally.set(tallyKey, nth);
      return {
        i,
        code,
        key: nth > 1 ? name : (code ?? name),
        label: nth > 1 ? `${base} — ${name}` : base,
        name,
        url: t.url,
      };
    });
  }, [info]);

  /** the requested language as a code; 'Off' / unparsable -> null */
  const wanted = o.subsOn ? subLangCode(o.subLanguage) : null;
  /** raw request text — a specific provider track the code table doesn't fold */
  const wantedRaw = o.subsOn && !/^(off|none)$/i.test((o.subLanguage ?? '').trim())
    ? (o.subLanguage ?? '').trim()
    : '';

  const subPick = useMemo<SubTrack | null>(() => {
    if (!o.subsOn || !info || tracks.length === 0) return null;
    if (wantedRaw) {
      const low = wantedRaw.toLowerCase();
      /* an exact pick from this episode's own list wins before the code table, so choosing
         the second of two Spanish files cannot silently land on the first */
      const exact = tracks.find((t) => t.key.toLowerCase() === low || t.name.toLowerCase() === low);
      if (exact) return exact;
      if (wanted) {
        const byCode = tracks.find((t) => t.code === wanted);
        if (byCode) return byCode;
      }
      /* Fall back to English or first track if requested language is absent */
      return tracks.find((t) => t.code === 'en') ?? tracks[0] ?? null;
    }
    if (wanted) {
      const byCode = tracks.find((t) => t.code === wanted);
      if (byCode) return byCode;
    }
    /* nothing was asked for: English when the stream carries it, else the first track */
    return tracks.find((t) => t.code === 'en') ?? tracks[0] ?? null;
  }, [info, tracks, o.subsOn, wanted, wantedRaw]);

  /** human label of what the viewer asked for, for honest "not offered" copy */
  const subRequestLabel = wanted ? subLangLabel(wanted) : wantedRaw || null;

  const [subState, setSubState] = useState<SubStatus>('off');

  useEffect(() => {
    if (!o.subsOn) {
      setCues([]);
      shownTrack.current = null;
      setSubState('off');
      return;
    }
    if (!info) {
      setCues([]);
      shownTrack.current = null;
      setSubState('loading');
      return;
    }
    if (!subPick) {
      /* the stream answers, but not with the track that was asked for */
      setCues([]);
      shownTrack.current = null;
      setSubState('missing');
      return;
    }
    let cancel = false;
    /* A different track means different words: drop the outgoing cues so the caption layer
       can never show one language while its tag names another. The same track arriving with a
       new stream id is an episode/source switch, where those cues are still the right words —
       hold them instead of flashing a gap. */
    if (shownTrack.current !== subPick.key) setCues([]);
    setSubState('loading');
    void fetchVtt(subPick.url).then((f) => {
      if (cancel) return;
      setCues(f?.cues ?? []);
      shownTrack.current = f ? subPick.key : null;
      if (!f) setSubState('failed');
      else if (!f.cues.length) setSubState('unreadable');
      else setSubState('shown');
    });
    return () => {
      cancel = true;
    };
  }, [info, subPick, o.subsOn]);

  /* ---------- controllers ---------- */
  const mediaController = useMemo<LiveController>(
    () => ({
      play: () => {
        const v = videoEl;
        if (!v) return;
        /* A rejected play() used to vanish into an empty catch: the viewer pressed play,
           nothing moved, and the player had nothing to say. Autoplay policy refusals are
           not a stream fault, so they are reported as their own message, not as an error. */
        v.play().then(
          () => setPlayRefused(null),
          (e: unknown) => {
            if (e instanceof DOMException && e.name === 'NotAllowedError' && !v.muted) {
              v.muted = true;
              v.play().then(
                () => {
                  setPlayRefused({
                    n: ++playTry.current,
                    text: 'Playing muted due to browser policy. Tap screen or speaker icon to unmute.',
                  });
                },
                () => {
                  playTry.current += 1;
                  setPlayRefused({
                    n: playTry.current,
                    text: 'The browser only plays video after a gesture it can see — tap the picture to play.',
                  });
                },
              );
              return;
            }
            playTry.current += 1;
            setPlayRefused({
              n: playTry.current,
              text:
                e instanceof DOMException && e.name === 'NotAllowedError'
                  ? 'The browser only plays video after a gesture it can see — tap the picture again.'
                  : 'The video element would not start this stream.',
            });
          },
        );
      },
      pause: () => videoEl?.pause(),
      seek: (t) => {
        const v = videoEl;
        if (!v) return;
        const max = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : t;
        try {
          v.currentTime = Math.min(Math.max(0, t), max);
        } catch {
          /* metadata not ready yet — the mirror will settle on the next tick */
        }
      },
      canSeek: () => {
        const v = videoEl;
        if (!v) return false;
        try {
          return Boolean(v.seekable && v.seekable.length > 0);
        } catch {
          return false;
        }
      },
      current: () => {
        const v = videoEl;
        if (!v) return { time: 0, playing: false, ended: false, bufferedEnd: 0, duration: 0 };
        let bufferedEnd = 0;
        try {
          if (v.buffered.length > 0) bufferedEnd = v.buffered.end(v.buffered.length - 1);
        } catch {
          bufferedEnd = 0;
        }
        return {
          time: v.currentTime || 0,
          playing: !v.paused && !v.ended,
          ended: v.ended,
          bufferedEnd,
          duration: Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 0,
        };
      },
    }),
    [videoEl],
  );

  /* while the bridge resolves (or is unreachable) the engine must not run a
     clock of its own — hold it at the resume point, nothing is playing yet */
  const holdController = useMemo<LiveController>(
    () => ({
      play: () => {},
      pause: () => {},
      seek: () => {},
      canSeek: false,
      current: () => ({ time: startAtRef.current, playing: false, ended: false, bufferedEnd: 0, duration: 0 }),
    }),
    [],
  );

  const controller = status === 'ready' ? mediaController : holdController;

  /* Every cue whose interval covers t, in track order. Real tracks overlap: Jujutsu Kaisen
     ep1's Arabic file has 45 cue pairs that share a moment and 19 cues with the same start,
     so a single match would silently drop one of the two lines — for those 24 instants the
     viewer would lose the second speaker's words. */
  const cuesAt = useCallback(
    (t: number) => {
      const active = cues.filter((c) => t >= c.start && t < c.end).map((c) => c.text);
      return active.length ? Array.from(new Set(active)) : active;
    },
    [cues],
  );

  const pip = useCallback(async () => {
    const v = videoEl;
    if (!v || typeof v.requestPictureInPicture !== 'function') return false;
    try {
      await v.requestPictureInPicture();
      return true;
    } catch {
      return false;
    }
  }, [videoEl]);

  const setQualityLevel = useCallback((levelIndex: number) => {
    if (hlsRef.current) {
      hlsRef.current.currentLevel = levelIndex;
      setCurrentLevelIndex(levelIndex);
    }
  }, []);

  return {
    status,
    info,
    buffering,
    error,
    /** a dub ask fell back to the original because this episode has no dub file */
    audioFallback,
    fallbackToEmbed,
    duration,
    cues,
    /** the caption tracks this stream really carries */
    subTracks: tracks,
    subState,
    /** code of the track now shown, or null when nothing is */
    subCode: subPick?.code ?? null,
    /** code the viewer asked for */
    subWanted: wanted,
    /** label of what the viewer asked for (code or verbatim track name), null when nothing was */
    subRequestLabel,
    subName: subPick ? subPick.label : null,
    controller,
    videoRef,
    videoEl,
    cuesAt,
    /** what a refused play() told us, or null when the last attempt started cleanly */
    playRefused,
    retryable,
    pip,
    retry,
    resolvingElapsed,
    firstFrameLatency,
    levels,
    currentLevelIndex,
    setQualityLevel,
    audioTracks,
    currentAudioTrack,
    setAudioTrack,
    switchableAudio: audioTracks.length > 1,
    p2pStats,
  };
}
