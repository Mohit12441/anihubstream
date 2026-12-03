import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, Play, RefreshCw, Server, SkipForward, WifiOff, X } from 'lucide-react';
import type { Anime, Episode, Marker } from '../../data/model';
import { toSeconds } from '../../data/model';
import { fetchSkipTimes } from '../../lib/aniskip';
import {
  providerFromId,
} from '../../data/servers';
import { useToast } from '../../lib/Toast';
import { usePrefersReducedMotion } from '../../lib/motion';
import { usePlayerEngine, type PlayerEngine } from '../../lib/usePlayerEngine';
import { useLiveStream, type LiveAudioTrack } from '../../lib/useLiveStream';
import { actionFor, isEditable, type ShortcutAction } from '../../lib/shortcuts';
import type { AudioId, PlayerPrefs, SubtitleSettings } from '../../lib/playerPrefs';
import { stamp } from '../../lib/time';
import { Art } from '../Art';
import { PlayerControls } from './PlayerControls';
import { PlayerSettings, type SettingsTab } from './PlayerSettings';
import { PlayerTimeline } from './PlayerTimeline';
import { NextEpisodeOverlay } from './NextEpisodeOverlay';
import { WatchPartyPanel } from './WatchPartyPanel';
import { WatchPartyClient, calculateDrift, shouldSync, getStoredUsername, type PartyPlaybackState } from '../../lib/watchParty';
import { captionAnchor, captionStyle } from './captionStyle';
import { AmbilightGlow } from './AmbilightGlow';
import type { PlayServer, AudioTrack } from './PlayerInput';
import { cleanServerName } from './ServerPopover';
import { bridgeUrl, type BridgeSource } from '../../lib/streamBridge';

function toLiveAudioTrack(t: AudioTrack, idx: number): LiveAudioTrack {
  const num = typeof t.id === 'number' ? t.id : Number.parseInt(String(t.id), 10);
  return {
    id: Number.isFinite(num) ? num : idx,
    name: t.label || t.language || `Track ${idx + 1}`,
    lang: t.language || '',
    default: Boolean(t.default),
  };
}

const COUNTDOWN = 8;

type Menu = { kind: 'none' } | { kind: 'settings'; tab: SettingsTab } | { kind: 'server' };

interface Props {
  anime: Anime;
  animeId: string;
  episode: Episode;
  next: Episode | null;
  hasPrev: boolean;
  hasNext: boolean;
  onPrev: () => void;
  onNext: () => void;
  theatre: boolean;
  onTheatre: (v: boolean) => void;
  prefs: PlayerPrefs;
  patch: (p: Partial<PlayerPrefs>) => void;
  patchSubs: (p: Partial<SubtitleSettings>) => void;
  restoreSubs: () => void;
  restoreAppearance: () => void;
  resumeAt: number;
  onProgress: (t: number) => void;
  onStreamResolved?: (resolved: boolean) => void;
  onStreamInfo?: (info: import('../../lib/streamBridge').BridgeSource | null) => void;
  serverId?: string;
  onServerChange?: (serverId: string) => void;
  servers?: PlayServer[];
  onSelectServer?: (server: PlayServer) => void;
  initialServer?: PlayServer | null;
  initialPartyRoom?: string | null;
  onStreamError?: (reason: string) => void;
  canPlaySub?: boolean;
  canPlayDub?: boolean;
  onSwitchAudioMode?: (audio: 'sub' | 'dub') => void;
}

/** The prefixed members Safari exposes are not in the DOM typings. */
const webkitDoc = () =>
  document as Document & {
    webkitFullscreenElement?: Element | null;
    webkitExitFullscreen?: (() => Promise<void>) | undefined;
  };

export function AdvancedPlayer(props: Props) {
  const { anime, animeId, episode, next, hasPrev, hasNext, onPrev, onNext, theatre, onTheatre, prefs, patch, onStreamResolved, onStreamInfo, initialServer } = props;
  const { notify } = useToast();
  const reduced = usePrefersReducedMotion();

  const activeServer = props.servers?.find((s) => s.id === (props.serverId || initialServer?.id)) || initialServer || null;

  const rootRef = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<Menu>({ kind: 'none' });
  const [chrome, setChrome] = useState(true);
  const [scrubbing, setScrubbing] = useState(false);
  const [full, setFull] = useState(false);
  const [fx, setFx] = useState<{ dir: 'fwd' | 'back'; id: number } | null>(null);
  const [hud, setHud] = useState<{ text: string; id: number } | null>(null);
  const [countdown, setCountdown] = useState(COUNTDOWN);
  const [dismissed, setDismissed] = useState(false);
  const [showEmbedEscape, setShowEmbedEscape] = useState(false);
  const [seekRipple, setSeekRipple] = useState<{ dir: 'back' | 'fwd'; key: number } | null>(null);

  const open = menu.kind !== 'none';

  /* ---------- resume ---------- */
  const resumeRef = useRef(props.resumeAt);
  resumeRef.current = props.resumeAt;
  const episodeTag = `${anime.id}:${episode.n}`;

  /* switching audio re-resolves the stream; seek the new one to the current
     playhead instead of the saved position, but never across an episode change */
  const switchSeekRef = useRef<number | null>(null);
  const switchSeekFor = useRef<string | null>(null);

  /* ---------- live bridge ---------- */
  const startAtForLive =
    switchSeekRef.current !== null && switchSeekFor.current === episodeTag
      ? switchSeekRef.current
      : resumeRef.current;

  const [selectedServerId, setSelectedServerId] = useState<string>(props.serverId || 'anikoto:HD-1');

  useEffect(() => {
    if (props.serverId && props.serverId !== selectedServerId) {
      setSelectedServerId(props.serverId);
    }
  }, [props.serverId, selectedServerId]);

  const provider = providerFromId(selectedServerId);
  const serverName = selectedServerId.includes(':')
    ? selectedServerId.split(':')[1].replace(/-dub$/i, '').replace(/-sub$/i, '')
    : selectedServerId;

  const initialSource = useMemo<BridgeSource | null>(() => {
    if (!initialServer?.streamUrl || initialServer.streamUrl.includes('/api/play/resolve')) return null;
    const initProv = (initialServer.provider || (initialServer.id.includes(':') ? initialServer.id.split(':')[0] : '')).toLowerCase();
    const curProv = (provider || '').toLowerCase();
    const sameServerId = initialServer.id.toLowerCase() === selectedServerId.toLowerCase();
    if (!sameServerId && initProv && curProv && initProv !== curProv && curProv !== 'auto') {
      return null;
    }
    return {
      session: initialServer.id,
      provider: initialServer.provider,
      kind: initialServer.type === 'mp4' || initialServer.type === 'progressive' ? 'progressive' : (initialServer.type === 'embed' ? 'embed' : 'hls'),
      type: initialServer.type || 'hls',
      container: initialServer.container,
      directUrl: initialServer.directUrl,
      referer: initialServer.referer,
      mode: initialServer.mode,
      tier: initialServer.tier,
      title: anime.title,
      episode: { number: episode.n, title: `Episode ${episode.n}` },
      quality: initialServer.quality || '1080p',
      variants: [initialServer.quality || '1080p'],
      audio: initialServer.audio || prefs.audio,
      skip: (initialServer.intro || initialServer.outro) ? {
        intro: initialServer.intro ? [initialServer.intro.start, initialServer.intro.end] : undefined,
        outro: initialServer.outro ? [initialServer.outro.start, initialServer.outro.end] : undefined,
      } : null,
      proof: { container: initialServer.type === 'embed' ? 'embed' : 'hls', checkedBytes: 1024 },
      master: initialServer.streamUrl,
      subtitles: (initialServer.subtitles || []).map((sub: any) => ({
        language: sub.language || sub.lang || 'en',
        name: sub.label || sub.name || 'English',
        url: sub.url || sub.proxyUrl || sub.uri || '',
      })),
      thumbnails: initialServer.thumbnails?.url ? { url: initialServer.thumbnails.url } : null,
      audioTracks: (initialServer.audioTracks || []).map(toLiveAudioTrack),
      downloads: initialServer.downloads || [],
    };
  }, [initialServer, anime.title, episode.n, prefs.audio]);
  const live = useLiveStream({
    animeId,
    episode: episode.n,
    audio: prefs.audio,
    provider,
    server: serverName,
    subsOn: prefs.subtitles.enabled,
    subLanguage: prefs.subtitles.language,
    startAt: startAtForLive,
    volume: prefs.volume,
    muted: prefs.muted,
    rate: prefs.speed,
    enableP2P: prefs.enableP2P,
    initialSource,
  });
  const liveReady = live.status === 'ready';
  /* iOS Safari offers no picture-in-picture to a webpage's video element and some browsers
     switch it off entirely; a control that can only ever fail should not be drawn. live.pip()
     still reports the truth when the request itself is refused. */
  const pipSupported = document.pictureInPictureEnabled !== false;

  /* Media duration from live stream, falling back to episode catalog runtime while loading */
  const fallbackDuration = episode.runtime ? toSeconds(episode.runtime) : 0;
  const timelineDuration = liveReady && live.duration > 0 ? live.duration : fallbackDuration;

  useEffect(() => {
    onStreamResolved?.(liveReady);
    onStreamInfo?.(live.info);
  }, [liveReady, live.info, onStreamResolved, onStreamInfo]);

  /* Auto-failover refs & error listener */
  const lastFailoverKeyRef = useRef<string>('');
  const onStreamErrorRef = useRef(props.onStreamError);
  onStreamErrorRef.current = props.onStreamError;

  useEffect(() => {
    if (!onStreamErrorRef.current) return;
    if (live.status !== 'error' && live.status !== 'unavailable') return;
    const key = `${animeId}:${episode.n}:${selectedServerId}`;
    if (lastFailoverKeyRef.current === key) return;
    lastFailoverKeyRef.current = key;
    onStreamErrorRef.current(live.error || 'Stream unavailable on this server.');
  }, [live.status, live.error, animeId, episode.n, selectedServerId]);

  /* Dynamically query AniSkip v2 timestamps for the anime MAL ID and episode */
  const [aniSkipMarkers, setAniSkipMarkers] = useState<Marker[]>([]);
  useEffect(() => {
    let active = true;
    if (!anime.malId || anime.malId <= 0) {
      setAniSkipMarkers([]);
      return;
    }
    const epLength = toSeconds(episode.runtime) || (timelineDuration > 0 ? timelineDuration : 1420);
    fetchSkipTimes(anime.malId, episode.n, epLength)
      .then((m) => {
        if (active) setAniSkipMarkers(m);
      })
      .catch(() => {
        if (active) setAniSkipMarkers([]);
      });
    return () => {
      active = false;
    };
  }, [anime.malId, episode.n, episode.runtime]);

  /* the provider's skip windows (via the bridge) take over once the stream is
     ready; the catalogue's synced AniSkip windows stand in until then */
  const liveMarkers = useMemo<Marker[]>(() => {
    const s = live.info?.skip;
    if (!s) return [];
    const out: Marker[] = [];
    if (s.intro) out.push({ kind: 'intro', label: 'Opening', start: s.intro[0], end: s.intro[1] });
    if (s.outro) out.push({ kind: 'outro', label: 'Ending', start: s.outro[0], end: s.outro[1] });
    return out;
  }, [live.info]);

  const markers = useMemo<Marker[]>(() => {
    const secondary = liveReady && liveMarkers.length ? liveMarkers : episode.markers;
    if (!aniSkipMarkers.length) return secondary;
    // AniSkip community markers take priority for intro, outro, and recap
    const merged: Marker[] = [...aniSkipMarkers];
    const hasIntro = merged.some((m) => m.kind === 'intro');
    const hasOutro = merged.some((m) => m.kind === 'outro');
    for (const m of secondary) {
      if (m.kind === 'intro' && !hasIntro) merged.push(m);
      else if (m.kind === 'outro' && !hasOutro) merged.push(m);
      else if (m.kind !== 'intro' && m.kind !== 'outro' && !merged.some((c) => c.kind === m.kind)) {
        merged.push(m);
      }
    }
    return merged;
  }, [aniSkipMarkers, liveReady, liveMarkers, episode.markers]);

  const engine = usePlayerEngine({
    duration: timelineDuration,
    markers,
    rate: prefs.speed,
    startAt: resumeRef.current,
    autoSkipIntro: prefs.autoSkipIntro,
    autoSkipOutro: prefs.autoSkipOutro,
    live: live.controller,
    onEnded: () => setDismissed(false),
    onAutoSkip: (kind) =>
      notify(kind === 'intro' ? 'Skipped the opening window for this episode (AniSkip).' : 'Skipped the ending window for this episode (AniSkip).'),
  });

  /* the live playhead, readable from event handlers that fire between renders */
  const engineRef = useRef<PlayerEngine>(engine);
  engineRef.current = engine;

  useEffect(() => {
    if (!onStreamErrorRef.current) return;
    const isInitialStall = live.status === 'resolving' || (liveReady && live.buffering && engine.time < 0.5);
    const isMidPlaybackStall = liveReady && live.buffering && engine.playing && engine.time >= 0.5;
    if (!isInitialStall && !isMidPlaybackStall) return;
    const key = `${animeId}:${episode.n}:${selectedServerId}:${isMidPlaybackStall ? 'mid' : 'init'}`;
    const timeoutMs = isMidPlaybackStall ? 12_000 : 10_000;
    const reason = isMidPlaybackStall
      ? 'Mid-playback stream stalled while buffering.'
      : 'Stream timed out while loading.';
    const timer = window.setTimeout(() => {
      if (lastFailoverKeyRef.current === key) return;
      lastFailoverKeyRef.current = key;
      onStreamErrorRef.current?.(reason);
    }, timeoutMs);
    return () => window.clearTimeout(timer);
  }, [live.status, liveReady, live.buffering, engine.playing, engine.time, animeId, episode.n, selectedServerId]);

  /* ---------- watch party ---------- */
  const [partyClient, setPartyClient] = useState<WatchPartyClient | null>(null);
  const [partyOpen, setPartyOpen] = useState(false);
  const [partyDrift, setPartyDrift] = useState(0);
  const isApplyingRemoteSyncRef = useRef(false);

  const handleInitParty = useCallback((code: string, isHost: boolean) => {
    if (partyClient) {
      partyClient.destroy();
    }
    const username = getStoredUsername();
    const client = new WatchPartyClient(code, anime.id, episode.n, username, isHost);
    setPartyClient(client);
    setPartyOpen(true);
    notify(`Connected to Watch Party: ${client.roomId}`);
  }, [partyClient, anime.id, episode.n, notify]);

  const handleLeaveParty = useCallback(() => {
    if (partyClient) {
      partyClient.destroy();
      setPartyClient(null);
      setPartyOpen(false);
      notify('Left Watch Party');
    }
  }, [partyClient, notify]);

  useEffect(() => {
    if (props.initialPartyRoom && !partyClient) {
      handleInitParty(props.initialPartyRoom, false);
    }
  }, [props.initialPartyRoom, partyClient, handleInitParty]);

  useEffect(() => {
    return () => {
      partyClient?.destroy();
    };
  }, [partyClient]);

  // Sync playback from remote party messages (Play, Pause, Seek, Drift)
  useEffect(() => {
    if (!partyClient) return;

    const unsub = partyClient.subscribe((event) => {
      if (event.type === 'state') {
        const remoteState: PartyPlaybackState = event.payload;
        if (!remoteState || remoteState.senderId === partyClient.user.id) return;

        isApplyingRemoteSyncRef.current = true;
        partyClient.setApplyingRemoteState(true);

        const action = remoteState.action;
        const actor = remoteState.senderName || 'Peer';

        if (action === 'pause' || (!remoteState.playing && engineRef.current.playing)) {
          // Explicit pause command: halt playback immediately and sync playhead
          if (typeof remoteState.time === 'number') {
            engineRef.current.seek(remoteState.time);
          }
          engineRef.current.pause();
          notify(`${actor} paused the video`);
        } else if (action === 'play' || (remoteState.playing && !engineRef.current.playing)) {
          // Explicit resume command: calculate elapsed time and resume playback
          const elapsed = Math.max(0, (Date.now() - remoteState.timestamp) / 1000) * (remoteState.rate || 1);
          const targetTime = remoteState.time + elapsed;
          engineRef.current.seek(targetTime);
          engineRef.current.play();
          notify(`${actor} resumed playback`);
        } else if (action === 'seek') {
          // Explicit timeline jump: jump to targeted time position immediately
          engineRef.current.seek(remoteState.time);
          if (remoteState.playing && !engineRef.current.playing) {
            engineRef.current.play();
          } else if (!remoteState.playing && engineRef.current.playing) {
            engineRef.current.pause();
          }
          notify(`${actor} jumped to ${stamp(remoteState.time)}`);
        } else {
          // Background heartbeat drift check
          const drift = calculateDrift(engineRef.current.time, remoteState);
          setPartyDrift(drift);
          if (shouldSync(drift)) {
            const targetTime = remoteState.playing
              ? remoteState.time + Math.max(0, (Date.now() - remoteState.timestamp) / 1000) * (remoteState.rate || 1)
              : remoteState.time;
            engineRef.current.seek(targetTime);
            if (remoteState.playing && !engineRef.current.playing) {
              engineRef.current.play();
            } else if (!remoteState.playing && engineRef.current.playing) {
              engineRef.current.pause();
            }
          }
        }

        setTimeout(() => {
          isApplyingRemoteSyncRef.current = false;
          partyClient.setApplyingRemoteState(false);
        }, 400);
      }
    });

    return () => {
      unsub();
    };
  }, [partyClient, notify]);

  // Periodic heartbeat broadcast for host
  useEffect(() => {
    if (!partyClient || !partyClient.isHost) return;
    const interval = setInterval(() => {
      partyClient.broadcastPlayback(engineRef.current.playing, engineRef.current.time, 'heartbeat', prefs.speed);
    }, 4000);
    return () => clearInterval(interval);
  }, [partyClient, prefs.speed]);

  // Periodic drift computation
  useEffect(() => {
    if (!partyClient || partyClient.isHost) return;
    const interval = setInterval(() => {
      const drift = calculateDrift(engineRef.current.time, partyClient.room.playbackState);
      setPartyDrift(drift);
    }, 1000);
    return () => clearInterval(interval);
  }, [partyClient]);

  const handlePartyTogglePlay = useCallback(() => {
    if (isApplyingRemoteSyncRef.current) return;
    if (engine.playing) {
      engine.pause();
      if (partyClient) {
        partyClient.broadcastPlayback(false, engineRef.current.time, 'pause', prefs.speed);
      }
    } else {
      engine.play();
      if (partyClient) {
        partyClient.broadcastPlayback(true, engineRef.current.time, 'play', prefs.speed);
      }
    }
  }, [engine, partyClient, prefs.speed]);

  const handlePartySeek = useCallback((t: number) => {
    if (isApplyingRemoteSyncRef.current) return;
    engine.seek(t);
    if (partyClient) {
      partyClient.broadcastPlayback(engineRef.current.playing, t, 'seek', prefs.speed);
    }
  }, [engine, partyClient, prefs.speed]);

  /* ---------- audio: switch without server hopping ---------- */
  const setAudio = useCallback(
    (next: AudioId) => {
      const at = engineRef.current.time;
      switchSeekRef.current = at > 1 ? at : null;
      switchSeekFor.current = episodeTag;
      if (props.onSwitchAudioMode && (next === 'sub' || next === 'dub')) {
        props.onSwitchAudioMode(next);
      } else {
        patch({ audio: next });
      }
      const label =
        next === 'dub'
          ? 'dubbed English'
          : next === 'hindi'
            ? 'Hindi multi-audio'
            : 'original Japanese';
      notify(`Switching to ${label} audio…`);
    },
    [patch, episodeTag, notify, props.onSwitchAudioMode],
  );

  const fallbackAnnounced = useRef<string | null>(null);
  useEffect(() => {
    if (!liveReady) return;
    const key = `${episodeTag}:${live.audioFallback}`;
    if (fallbackAnnounced.current === key) return;
    fallbackAnnounced.current = key;
    if (live.audioFallback)
      notify('This episode has no dubbed audio — playing the original Japanese instead.');
  }, [liveReady, live.audioFallback, episodeTag, notify]);

  /* ---------- persist position ---------- */
  const saveRef = useRef({ time: engine.time, fn: props.onProgress, on: prefs.rememberPosition, dur: timelineDuration });
  saveRef.current = { time: engine.time, fn: props.onProgress, on: prefs.rememberPosition, dur: timelineDuration };

  const bucket = Math.floor(engine.time / 5);
  useEffect(() => {
    const id = window.setTimeout(() => {
      if (saveRef.current.on) saveRef.current.fn(saveRef.current.time);
    }, 400);
    return () => window.clearTimeout(id);
  }, [bucket]);

  useEffect(() => {
    if (!engine.playing && saveRef.current.on) saveRef.current.fn(engine.time);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine.playing]);

  useEffect(() => {
    // capture this episode's recorder in the closure: on unmount/episode change the
    // render-time ref already points at the *next* episode, which would misfile the time.
    const rec = props.onProgress;
    const on = prefs.rememberPosition;
    return () => {
      if (on && saveRef.current.time > 1) rec(saveRef.current.time);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [episodeTag]);

  /* ---------- caption clearance ---------- */
  const barRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = barRef.current;
    const stage = stageRef.current;
    const root = rootRef.current;
    if (!el || !stage || !root || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      root.style.setProperty('--pl-bar', `${Math.round(el.getBoundingClientRect().height)}px`);
      /* The frame's own height as well: on a phone the stage is ~200px and a long cue at
         the viewer's size covers the picture it is describing, so CSS shrinks the text
         against this instead of against the viewport. */
      root.style.setProperty('--pl-stage-h', `${Math.round(stage.getBoundingClientRect().height)}px`);
    });
    ro.observe(el);
    ro.observe(stage);
    return () => ro.disconnect();
  }, []);

  /* ---------- chrome auto-hide ---------- */
  const wake = useCallback(() => setChrome(true), []);

  useEffect(() => {
    if (!engine.playing || scrubbing || open || engine.ended) return;
    if (!chrome) return;
    const id = window.setTimeout(() => setChrome(false), 2800);
    return () => window.clearTimeout(id);
  }, [engine.playing, engine.ended, chrome, scrubbing, open]);

  useEffect(() => {
    if (engine.playing) return;
    setChrome(true);
  }, [engine.playing]);

  /* ---------- fullscreen ---------- */
  useEffect(() => {
    const onFs = () => setFull(Boolean(document.fullscreenElement ?? webkitDoc().webkitFullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    /* Safari on macOS still uses the prefixed event name */
    document.addEventListener('webkitfullscreenchange', onFs);
    return () => {
      document.removeEventListener('fullscreenchange', onFs);
      document.removeEventListener('webkitfullscreenchange', onFs);
    };
  }, []);

  /* The prefixed path is for Safari on macOS. iPhones get no element fullscreen at all —
     only the video's own native player, which would drop this player's caption layer, the
     server chips and the skip buttons, so it is deliberately not offered: the button says
     plainly that this browser context cannot do it. */
  const toggleFull = useCallback(() => {
    const doc = webkitDoc();
    const el = rootRef.current as (HTMLElement & { webkitRequestFullscreen?: () => void }) | null;
    if (document.fullscreenElement ?? doc.webkitFullscreenElement) {
      const out = document.exitFullscreen?.() ?? doc.webkitExitFullscreen?.();
      if (!out) {
        notify('Fullscreen could not be closed in this context.');
        return;
      }
      void Promise.resolve(out).catch(() => notify('Fullscreen could not be closed in this context.'));
      return;
    }
    if (el?.requestFullscreen) {
      void el.requestFullscreen().catch(() => notify('Fullscreen was blocked by the browser.'));
      return;
    }
    if (el?.webkitRequestFullscreen) {
      /* the prefixed call returns nothing: the change listener above is what decides
         whether the player actually went fullscreen, so no claim is made here */
      el.webkitRequestFullscreen();
      return;
    }
    notify('Fullscreen is not available in this browser context.');
  }, [notify]);

  /* ---------- feedback fx ---------- */
  useEffect(() => {
    if (!fx && !hud) return;
    const id = window.setTimeout(() => {
      setFx(null);
      setHud(null);
    }, reduced ? 320 : 760);
    return () => window.clearTimeout(id);
  }, [fx, hud, reduced]);

  const jump = useCallback(
    (delta: number) => {
      engine.seekBy(delta);
      setFx({ dir: delta >= 0 ? 'fwd' : 'back', id: Date.now() });
      wake();
    },
    [engine, wake],
  );

  const handlePartyJump = useCallback((delta: number) => {
    jump(delta);
    if (partyClient && !isApplyingRemoteSyncRef.current) {
      partyClient.broadcastPlayback(engineRef.current.playing, engineRef.current.time + delta, 'seek', prefs.speed);
    }
  }, [jump, partyClient, prefs.speed]);

  const volume = useCallback(
    (v: number) => {
      const nv = Math.min(1, Math.max(0, Math.round(v * 100) / 100));
      patch({ volume: nv, muted: nv === 0 });
      setHud({ text: `${Math.round(nv * 100)}%`, id: Date.now() });
      wake();
    },
    [patch, wake],
  );

  const toggleCaptions = useCallback(() => {
    if (initialServer?.hardcodedSubs) {
      notify('This server has subtitles inbuilt directly in the video.');
      return;
    }
    if (!live.subTracks || live.subTracks.length === 0) {
      notify('No subtitles available for this stream.');
      return;
    }
    props.patchSubs({ enabled: !prefs.subtitles.enabled });
    notify(
      prefs.subtitles.enabled
        ? 'Captions hidden.'
        : live.subName
          ? `Captions shown — provider track: ${live.subName}.`
          : 'Captions on — this stream carries no caption track, so nothing is shown.',
    );
    wake();
  }, [initialServer?.hardcodedSubs, live.subTracks, prefs.subtitles.enabled, wake, live.subName, props, notify]);

  /* ---------- tell the viewer what the caption track actually did ---------- */
  const subNoticeRef = useRef<string | null>(null);
  useEffect(() => {
    if (!liveReady || !prefs.subtitles.enabled) return;
    const key = `${live.subState}:${live.subRequestLabel}:${live.subTracks.length}`;
    if (subNoticeRef.current === key) return;
    subNoticeRef.current = key;
    const offered = live.subTracks.map((t) => t.label).join(', ');
    if (live.subState === 'missing') {
      notify(
        live.subRequestLabel && offered
          ? `No ${live.subRequestLabel} captions on this source — it offers: ${offered}.`
          : 'This source carries no caption track at all. Nothing is shown in its place.',
      );
    } else if (live.subState === 'unreadable') {
      notify(`The ${live.subName} caption file arrived but holds no readable cues.`);
    } else if (live.subState === 'failed') {
      notify('Unable to load subtitles. Please try another track.');
    }
  }, [liveReady, live.subState, live.subRequestLabel, live.subName, live.subTracks, prefs.subtitles.enabled, notify]);

  /* ---------- tell the viewer when the browser refuses a play() ---------- */
  const playNoticeRef = useRef(0);
  useEffect(() => {
    const r = live.playRefused;
    if (!r || playNoticeRef.current === r.n) return;
    playNoticeRef.current = r.n;
    notify(r.text);
  }, [live.playRefused, notify]);

  /* ---------- auto-next countdown (fli.cx / Netflix style) ---------- */
  const outro = episode?.markers?.find((m) => m.kind === 'outro');
  const isNearEnd = Boolean(
    (outro && engine.time >= outro.start && outro.start > 60) ||
    (engine.duration > 120 && engine.time / engine.duration >= 0.94)
  );
  const autoNextOpen = (engine.ended || (hasNext && isNearEnd)) && !dismissed;
  const countdownRef = useRef(countdown);
  useEffect(() => {
    countdownRef.current = countdown;
  }, [countdown]);

  useEffect(() => {
    countdownRef.current = COUNTDOWN;
    setCountdown(COUNTDOWN);
    setDismissed(false);
    engine.reset(resumeRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [episodeTag]);

  useEffect(() => {
    if (!autoNextOpen || !prefs.autoNext || !hasNext) return;
    // the tick that reaches zero clears its own interval, so a advance can only fire once
    const id = window.setInterval(() => {
      const next = Math.max(0, countdownRef.current - 1);
      countdownRef.current = next;
      setCountdown(next);
      if (next === 0) {
        window.clearInterval(id);
        onNext();
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [autoNextOpen, prefs.autoNext, hasNext, onNext]);

  /* ---------- keyboard ---------- */
  const run = useRef<(a: ShortcutAction) => void>(() => {});
  run.current = (a: ShortcutAction) => {
    switch (a) {
      case 'toggle':
        handlePartyTogglePlay();
        break;
      case 'back5':
        handlePartyJump(-5);
        break;
      case 'fwd5':
        handlePartyJump(5);
        break;
      case 'back10':
        handlePartyJump(-10);
        break;
      case 'fwd10':
        handlePartyJump(10);
        break;
      case 'volUp':
        volume(prefs.muted ? 0.5 : prefs.volume + 0.1);
        break;
      case 'volDown':
        volume(prefs.volume - 0.1);
        break;
      case 'mute': {
        const nextMuted = !prefs.muted;
        patch({ muted: nextMuted });
        setHud({ text: nextMuted ? 'Muted' : 'Unmuted', id: Date.now() });
        break;
      }
      case 'fullscreen':
        toggleFull();
        break;
      case 'theatre':
        onTheatre(!theatre);
        break;
      case 'captions':
        toggleCaptions();
        break;
      case 'settings':
        setMenu((m) => (m.kind === 'settings' ? { kind: 'none' } : { kind: 'settings', tab: 'root' }));
        break;
      case 'shortcuts':
        setMenu((m) => (m.kind === 'settings' && m.tab === 'shortcuts' ? { kind: 'none' } : { kind: 'settings', tab: 'shortcuts' }));
        break;
      case 'next':
        if (hasNext) onNext();
        else notify('This is the last episode this site has listed for the title.');
        break;
      case 'prev':
        if (hasPrev) onPrev();
        else notify('Episode 1 is the first episode loaded for this title.');
        break;
      case 'escape':
        if (menu.kind !== 'none') setMenu({ kind: 'none' });
        else if (document.fullscreenElement) void document.exitFullscreen();
        else if (theatre) onTheatre(false);
        else if (autoNextOpen) setDismissed(true);
        break;
    }
    wake();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as Element | null;
      // Escape closes an open menu from anywhere inside it, even when focus is on a field
      if (e.key === 'Escape' && el?.closest?.('.pop')) {
        e.preventDefault();
        run.current('escape');
        return;
      }
      if (isEditable(el)) return;
      if (el?.closest?.('[role="slider"]')) return;
      const a = actionFor(e);
      if (!a) return;
      if ((a === 'toggle' || a === 'escape') && el?.closest?.('button, a') && e.key !== 'Escape') return;
      e.preventDefault();
      run.current(a);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  /* ---------- click-away for menus ---------- */
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const el = e.target as Element | null;
      if (!el?.closest) return;
      if (el.closest('.pop') || el.closest('.player button[aria-expanded], .player .pl__lab[aria-expanded]')) return;
      setMenu({ kind: 'none' });
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open]);

  /* External timestamp seek handler (e.g. from comment timestamp clicks) */
  useEffect(() => {
    const handleSeek = (e: Event) => {
      const custom = e as CustomEvent<{ seconds?: number }>;
      if (custom.detail && typeof custom.detail.seconds === 'number' && Number.isFinite(custom.detail.seconds)) {
        engineRef.current.seek(custom.detail.seconds);
        rootRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    };
    window.addEventListener('anihub:seek', handleSeek);
    return () => {
      window.removeEventListener('anihub:seek', handleSeek);
    };
  }, []);

  /* ---------- tap / double-tap on the stage ---------- */
  const tap = useRef<{ t: number; x: number; timer: number; visible: boolean }>({ t: 0, x: 0, timer: 0, visible: true });
  useEffect(() => () => window.clearTimeout(tap.current.timer), []);

  const onStageUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = e.target as Element | null;
    if (el?.closest?.('button, input, [role="slider"], .pop, .nx')) return;
    const now = performance.now();
    const prev = tap.current;
    const isDouble = now - prev.t < 340 && Math.abs(e.clientX - prev.x) < 70;
    window.clearTimeout(prev.timer);
    if (isDouble) {
      tap.current = { t: 0, x: 0, timer: 0, visible: prev.visible };
      const r = e.currentTarget.getBoundingClientRect();
      const dir = (e.clientX - r.left < r.width / 2) ? 'back' : 'fwd';
      handlePartyJump(dir === 'back' ? -10 : 10);
      setSeekRipple({ dir, key: Date.now() });
      window.setTimeout(() => setSeekRipple(null), 650);
      return;
    }
    // decide from the state *before* pointerdown revealed the chrome, otherwise a tap
    // meant to show the controls would hide them again 340ms later
    const wasVisible = prev.visible;
    tap.current = {
      t: now,
      x: e.clientX,
      visible: wasVisible,
      timer: window.setTimeout(() => setChrome(wasVisible ? !engine.playing : true), 340),
    };
    // a finger has to wait out the double-tap window before the chrome appears, otherwise the
    // second tap of a seek gesture would land on the freshly revealed control row
    if (e.pointerType !== 'touch') wake();
  };

  const isEmbed = Boolean(
    liveReady && (
      live.fallbackToEmbed ||
      (
        !live.info?.master?.includes('.m3u8') &&
        !live.info?.master?.includes('/api/proxy') &&
        live.info?.type !== 'native-extract' &&
        initialServer?.type !== 'native-extract' &&
        (
          live.info?.kind === 'embed' ||
          live.info?.type === 'embed' ||
          initialServer?.type === 'embed'
        )
      )
    )
  );
  const resolvedEmbedUrl = isEmbed ? (live.info?.master || initialServer?.streamUrl) : null;

  /* ---------- caption line ---------- */
  const effectiveCueTime = Math.max(0, engine.time + (prefs.subtitles.offset || 0));
  const liveCues = liveReady ? live.cuesAt(effectiveCueTime) : [];
  /* A paused frame is precisely when a viewer wants to read the line, and the cue still
     covers this instant. Gating on engine.playing deleted the caption the moment anyone
     stopped the video — the audit caught it at 6.13s on Jujutsu Kaisen. "Ended" is the
     one non-playing state where the line goes, because the picture is over. */
  const showCaptions = !isEmbed && !initialServer?.hardcodedSubs && prefs.subtitles.enabled && !engine.ended && liveCues.length > 0;

  const canSeek = engine.canSeek !== false;
  const skipTarget = canSeek
    ? (engine.inIntro ? engine.intro : engine.inOutro ? engine.outro : engine.inRecap ? engine.recap : undefined)
    : undefined;
  const skipLabel = engine.inIntro
    ? 'Skip Opening'
    : engine.inOutro
      ? 'Skip Ending'
      : engine.inRecap
        ? 'Skip Recap'
        : 'Skip';

  useEffect(() => {
    if (!isEmbed || !resolvedEmbedUrl) {
      setShowEmbedEscape(false);
      return;
    }
    const t = window.setTimeout(() => setShowEmbedEscape(true), 3500);
    return () => window.clearTimeout(t);
  }, [isEmbed, resolvedEmbedUrl]);

  return (
    <div
      className="player"
      ref={rootRef}
      data-density={prefs.density}
      data-aspect={prefs.aspect}
      data-theatre={theatre || undefined}
      data-menu={menu.kind === 'none' ? undefined : menu.kind}
      onPointerMove={wake}
      onPointerDown={(e) => {
        // remember the pre-wake chrome state: a tap meant to reveal the controls must not
        // hide them again 340ms later
        tap.current.visible = chrome;
        if (e.pointerType !== 'touch') wake();
      }}
      /* the gesture surface is the whole player, not just the picture: the control row is a
         sibling of the stage, so a double-tap whose first tap revealed the chrome would
         otherwise have its second tap swallowed by the bar and never register */
      onPointerUp={onStageUp}
      onKeyDown={wake}
      onFocus={wake}
    >
      <div className="player__stage" ref={stageRef} data-chrome={chrome ? 'visible' : 'hidden'}>
        {seekRipple && (
          <div className={`player__seek-ripple player__seek-ripple--${seekRipple.dir}`} key={seekRipple.key} aria-hidden="true">
            <span className="player__seek-ripple-pill">
              {seekRipple.dir === 'back' ? '« 10s' : '10s »'}
            </span>
          </div>
        )}
        <AmbilightGlow videoEl={live.videoEl} accentColor={anime.accent} />
        <Art
          sources={[anime.key, anime.poster]}
          alt={`${anime.title} — episode ${episode.n} frame`}
          imgClass="player__frame"
          eager
          hideWhenEmpty
        />
        <video
          ref={live.videoRef}
          className="player__live"
          data-on={(!isEmbed && liveReady) || undefined}
          poster={anime.key || anime.poster}
          playsInline
          crossOrigin="anonymous"
          preload="auto"
          aria-label={`Stream — ${anime.title} episode ${episode.n}`}
          style={isEmbed ? { display: 'none' } : undefined}
        />
        {isEmbed && resolvedEmbedUrl && (
          <div className="player__embed-wrapper" style={{ position: 'absolute', inset: 0, zIndex: 2, overflow: 'hidden', borderRadius: 'inherit' }}>
            <iframe
              src={resolvedEmbedUrl}
              className="player__embed-frame"
              title={`${anime.title} Episode ${episode.n}`}
              allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
              allowFullScreen
              referrerPolicy="strict-origin-when-cross-origin"
              loading="eager"
              style={{
                width: '100%',
                height: '100%',
                border: 'none',
              }}
            />
            {showEmbedEscape && (
              <a
                href={resolvedEmbedUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="pl__embed-escape"
                style={{
                  position: 'absolute',
                  bottom: '16px',
                  right: '16px',
                  zIndex: 10,
                  fontSize: '0.8rem',
                  padding: '6px 12px',
                  background: 'rgba(15, 23, 42, 0.85)',
                  color: '#fff',
                  borderRadius: '6px',
                  border: '1px solid rgba(255, 255, 255, 0.2)',
                  textDecoration: 'none',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  boxShadow: '0 4px 12px rgba(0,0,0,0.4)',
                }}
              >
                <span>Player blocked? Open directly ↗</span>
              </a>
            )}
          </div>
        )}
        <div className="player__grade" />

        <div className="player__top">
          <span className="pl__chip">{anime.title}</span>
          <span className="pl__chip pl__chip--dim">
            {anime.season ? `${anime.season} · ` : ''}EP {episode.n}
          </span>
          {activeServer && props.servers && props.servers.length > 0 && (
            <button
              type="button"
              className="pl__chip pl__chip--server"
              onClick={() => setMenu((m) => (m.kind === 'server' ? { kind: 'none' } : { kind: 'server' }))}
              title="Click to switch streaming server"
            >
              <Server size={12} aria-hidden="true" />
              <span>{cleanServerName(activeServer)}</span>
              <span className={`pl__chip-tag pl__chip-tag--${(activeServer.audio || 'sub').toLowerCase()}`}>
                {(activeServer.audio || 'sub').toUpperCase()}
              </span>
            </button>
          )}
        </div>

        {(live.status === 'resolving' || (!isEmbed && liveReady && live.buffering)) && (
          <div className="pl__buffering" role="status" aria-label="Loading video">
            <Loader2 className="pl__spinner" size={44} aria-hidden="true" />
          </div>
        )}

        {(live.status === 'unavailable' || live.status === 'error') && (
          <div className="pl__offline" role="alert">
            <WifiOff size={26} aria-hidden="true" />
            <b>
              {live.status === 'unavailable'
                ? 'Stream temporarily unavailable'
                : (live.error?.includes('not_yet_available') || live.error?.includes('processing or awaiting')
                  ? 'Episode Still Processing'
                  : 'This episode could not be streamed')}
            </b>
            <p>
              {live.status === 'unavailable'
                ? 'Video stream is reconnecting. Click Retry to reload.'
                : (live.error?.includes('not_yet_available') || live.error?.includes('processing or awaiting')
                  ? 'This episode recently aired. Streaming servers are encoding and uploading the video — please check back shortly or switch mirrors.'
                  : `${live.error ?? 'The stream could not be loaded.'}`)}
            </p>
            <div style={{ display: 'flex', gap: '8px', marginTop: '8px', justifyContent: 'center', flexWrap: 'wrap' }}>
              <button type="button" className="btn btn--sm btn--primary" onClick={live.retry}>
                <RefreshCw size={14} aria-hidden="true" /> Retry
              </button>
              {live.info?.master && (
                <>
                  <a
                    className="btn btn--sm btn--primary"
                    href={`/api/open?u=${encodeURIComponent(
                      live.info.master.startsWith('/') && typeof window !== 'undefined'
                        ? `${window.location.origin}${live.info.master}`
                        : live.info.master
                    )}&name=${encodeURIComponent(`${anime.id}-ep${episode.n}`)}&scheme=vlc`}
                  >
                    Open in player
                  </a>
                  <a
                    className="btn btn--sm btn--ghost"
                    href={`/api/open?u=${encodeURIComponent(
                      live.info.master.startsWith('/') && typeof window !== 'undefined'
                        ? `${window.location.origin}${live.info.master}`
                        : live.info.master
                    )}&name=${encodeURIComponent(`${anime.id}-ep${episode.n}`)}`}
                    download={`${anime.id}-ep${episode.n}.m3u`}
                  >
                    .m3u
                  </a>
                </>
              )}
              {props.servers && props.servers.length > 1 && (
                <button
                  type="button"
                  className="btn btn--sm btn--ghost"
                  onClick={() => setMenu({ kind: 'server' })}
                >
                  <Server size={14} aria-hidden="true" /> Switch Server
                </button>
              )}
            </div>
          </div>
        )}

        {!isEmbed && liveReady && !engine.playing && !engine.ended && (
          <button
            type="button"
            className="player__big"
            onClick={handlePartyTogglePlay}
            aria-label={engine.time > 1 ? `Resume ${anime.title} episode ${episode.n}` : `Play episode ${episode.n}`}
          >
            <Play size={30} fill="currentColor" strokeWidth={0} aria-hidden="true" />
          </button>
        )}

        {liveReady && engine.time > 1 && !engine.ended && (
          <button
            type="button"
            className="pl__resume"
            onClick={() => {
              handlePartySeek(0);
              notify('Restarted this episode from 0:00.');
            }}
            aria-label="Restart from the beginning"
            title={`Resume point saved at ${stamp(engine.time)} — restart from 0:00`}
          >
            <X size={13} aria-hidden="true" />
            Resume {stamp(engine.time)}
          </button>
        )}

        {showCaptions && (
          <p className={`cap ${captionAnchor(prefs.subtitles)}`} style={captionStyle(prefs.subtitles)}>
            {liveCues.map((cue) => (
              <span key={cue} className="cap__text" dir="auto" lang={live.subCode ?? undefined}>
                {cue}
              </span>
            ))}
          </p>
        )}

        {fx && (
          <span className={`pl__fx pl__fx--${fx.dir}`} aria-hidden="true" key={fx.id}>
            <b>{fx.dir === 'fwd' ? '+10' : '−10'}</b>
            {fx.dir === 'fwd' ? <SkipForward size={16} /> : <SkipForward size={16} className="flip" />}
          </span>
        )}

        {hud && (
          <span className="pl__hud" aria-hidden="true" key={hud.id}>
            {hud.text}
          </span>
        )}

        {skipTarget && (
          <button
            type="button"
            className="pl__skip"
            onClick={() => {
              engine.skipTo(skipTarget, 'end');
              notify(
                engine.inIntro
                  ? `Jumped to ${stamp(skipTarget.end)} — opening marker for episode ${episode.n}.`
                  : engine.inOutro
                    ? `Jumped to ${stamp(skipTarget.end)} — ending marker for episode ${episode.n}.`
                    : `Jumped to ${stamp(skipTarget.end)} — recap marker for episode ${episode.n}.`,
              );
            }}
          >
            {skipLabel}
            <small>{stamp(skipTarget.end)}</small>
          </button>
        )}

        {autoNextOpen && (
          <NextEpisodeOverlay
            next={hasNext ? next : null}
            backdrops={[anime.key, anime.poster]}
            auto={prefs.autoNext && hasNext}
            seconds={countdown}
            total={COUNTDOWN}
            onPlay={() => {
              if (hasNext) onNext();
              else notify('No later episode is loaded for this title.');
            }}
            onCancel={() => setDismissed(true)}
            onReplay={() => {
              engine.seek(0);
              engine.play();
              setDismissed(true);
            }}
          />
        )}
      </div>

      {!isEmbed && (
        <div className={`player__bar${chrome ? '' : ' is-hidden'}`} ref={barRef}>
          <PlayerTimeline
            time={engine.time}
            duration={timelineDuration}
            buffered={engine.buffered}
            markers={markers}
            thumbnailsUrl={live.info?.thumbnails?.url || initialServer?.thumbnails?.url || null}
            fallbackArt={episode.thumb || anime.key || anime.poster || null}
            streamUrl={
              live.info?.master
                ? bridgeUrl(live.info.master)
                : (initialServer?.streamUrl && !initialServer.streamUrl.includes('/api/play/resolve')
                  ? bridgeUrl(initialServer.streamUrl)
                  : (live.videoEl?.currentSrc || live.videoEl?.src || null))
            }
            streamKind={
              live.info?.kind ||
              (initialServer?.type === 'mp4' ? 'progressive' : (initialServer?.type === 'embed' ? 'embed' : 'hls'))
            }
            primaryVideoEl={live.videoEl}
            onSeek={handlePartySeek}
            onScrub={setScrubbing}
          />

          <PlayerControls
            playing={engine.playing}
            onToggle={handlePartyTogglePlay}
            onBack10={() => handlePartyJump(-10)}
            onFwd10={() => handlePartyJump(10)}
            hasPrev={hasPrev}
            hasNext={hasNext}
            onPrev={onPrev}
            onNext={onNext}
            volume={prefs.volume}
            muted={prefs.muted}
            onVolume={volume}
            onMute={() => patch({ muted: !prefs.muted })}
            speed={prefs.speed}
            quality={
              live.levels.length > 1
                ? (live.currentLevelIndex >= 0 && live.levels[live.currentLevelIndex]
                    ? live.levels[live.currentLevelIndex].label
                    : 'Auto')
                : (live.levels.length === 1
                    ? live.levels[0].label
                    : (live.info?.quality ? (String(live.info.quality).endsWith('p') ? String(live.info.quality) : `${live.info.quality}p`) : '1080p'))
            }
            onQuality={() => setMenu({ kind: 'settings', tab: 'quality' })}
            subOn={prefs.subtitles.enabled && Boolean(live.subTracks && live.subTracks.length > 0)}
            subLang={prefs.subtitles.language}
            onToggleCaptions={toggleCaptions}
            serverOpen={false}
            onToggleServer={undefined}
            servers={props.servers}
            activeServerId={props.serverId || ''}
            onSelectServer={(s) => {
              props.onSelectServer?.(s);
              props.onServerChange?.(s.id);
              setMenu({ kind: 'none' });
            }}
            onCloseServer={() => setMenu({ kind: 'none' })}
            settingsOpen={menu.kind === 'settings'}
            onSettings={() => setMenu((m) => (m.kind === 'settings' ? { kind: 'none' } : { kind: 'settings', tab: 'root' }))}
            theatre={theatre}
            onTheatre={() => onTheatre(!theatre)}
            full={full}
            onFull={toggleFull}
            partyOpen={partyOpen}
            partyMemberCount={partyClient?.room.members.length || 0}
            onToggleParty={() => setPartyOpen((o) => !o)}
            pipAvailable={liveReady && pipSupported}
            onPip={() => {
              if (!liveReady) {
                notify('Picture-in-picture needs a ready stream.');
                return;
              }
              void live.pip().then((ok) => {
                if (!ok) notify('Picture-in-picture was blocked or is unavailable in this browser.');
              });
            }}
            time={engine.time}
            duration={timelineDuration}
          />

          {menu.kind === 'settings' && (
            <PlayerSettings
              tab={menu.tab}
              onTab={(tab) => setMenu({ kind: 'settings', tab })}
              prefs={prefs}
              patch={patch}
              patchSubs={props.patchSubs}
              restoreSubs={props.restoreSubs}
              restoreAppearance={props.restoreAppearance}
              subTracks={live.subTracks}
              subState={live.subState}
              subReady={liveReady}
              playingAudio={
                (activeServer?.id.includes('hindi') || activeServer?.audio === 'hindi' || live.info?.audio === 'hindi' || prefs.audio === 'hindi')
                  ? 'hindi'
                  : (activeServer?.id.includes('-dub') || activeServer?.audio === 'dub' || live.info?.audio === 'dub' || (prefs.audio === 'dub' && !activeServer?.id.includes('-sub')))
                    ? 'dub'
                    : 'sub'
              }
              activeAudioLabel={
                activeServer?.audioTracks?.[0]?.label ||
                (live.info?.audioTracks?.[0] as any)?.label ||
                live.info?.audioTracks?.[0]?.name ||
                (activeServer?.id.includes('hindi') ? 'Hindi Dub' : undefined) ||
                (activeServer?.id.startsWith('hdrezka:')
                  ? (activeServer.id.includes('ua') || activeServer.id.includes('uk') || activeServer.name?.includes('🇺🇦')
                      ? 'Ukrainian Dub 🇺🇦'
                      : (activeServer.id.includes('dub') ? 'Russian Dub' : 'Japanese (Original)'))
                  : undefined)
              }
              audioList={null}
              audioStatus="ready"
              audioError={null}
              onAudio={setAudio}
              canPlaySub={props.canPlaySub}
              canPlayDub={props.canPlayDub}
              switchableAudio={live.switchableAudio}
              hlsAudioTracks={live.audioTracks}
              currentHlsAudioTrack={live.currentAudioTrack}
              onSwitchHlsAudioTrack={live.setAudioTrack}
              qualities={live.levels.map((l) => ({ id: String(l.height), label: l.label, index: l.index }))}
              currentQualityIndex={live.currentLevelIndex}
              currentQualityLabel={
                live.levels.length > 1
                  ? (live.currentLevelIndex >= 0 && live.levels[live.currentLevelIndex]
                      ? live.levels[live.currentLevelIndex].label
                      : 'Auto')
                  : (live.levels.length === 1
                      ? live.levels[0].label
                      : (live.info?.quality ? (String(live.info.quality).endsWith('p') ? String(live.info.quality) : `${live.info.quality}p`) : '1080p'))
              }
              onQualityPick={(index, label) => {
                live.setQualityLevel(index);
                notify(index === -1 ? 'Quality set to Auto (ABR)' : `Switched video quality to ${label}`);
              }}
            />
          )}
        </div>
      )}

      <WatchPartyPanel
        partyClient={partyClient}
        isOpen={partyOpen}
        onClose={() => setPartyOpen(false)}
        onInitParty={handleInitParty}
        onLeaveParty={handleLeaveParty}
        drift={partyDrift}
      />
    </div>
  );
}
