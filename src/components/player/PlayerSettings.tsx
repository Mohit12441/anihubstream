import { useEffect, useState } from 'react';
import {
  AudioWaveform,
  Captions,
  Clapperboard,
  Gauge,
  Keyboard,
  LayoutTemplate,
  Palette,
  SlidersHorizontal,
} from 'lucide-react';
import {
  ACCENTS,
  ASPECTS,
  SPEEDS,
  SUB_LANG_NAMES,
  subLangLabel,
  type AudioId,
  type PlayerPrefs,
  type SubtitleSettings,
} from '../../lib/playerPrefs';
import type { SubStatus, SubTrack } from '../../lib/useLiveStream';
import type { AudioList } from '../../lib/streamBridge';
import { clearStreamCache, getStreamCacheStats, type CacheStats } from '../../lib/pwa';
import { PopGrid, PopGroup, PopHead, PopRow, PopShell, PopSwitch } from './PopRows';
import { ShortcutsPanel } from './KeyboardShortcuts';
import { SubtitlePanel } from './SubtitlePanel';
import { useMenuNav } from './useMenuNav';

export type SettingsTab =
  | 'root'
  | 'quality'
  | 'speed'
  | 'aspect'
  | 'audio'
  | 'subs'
  | 'behaviour'
  | 'appearance'
  | 'shortcuts';

const TITLES: Record<SettingsTab, string> = {
  root: 'Settings',
  quality: 'Quality',
  speed: 'Playback speed',
  aspect: 'Aspect ratio',
  audio: 'Audio',
  subs: 'Subtitles',
  behaviour: 'Behaviour',
  appearance: 'Appearance',
  shortcuts: 'Keyboard shortcuts',
};

interface Props {
  tab: SettingsTab;
  onTab: (t: SettingsTab) => void;
  prefs: PlayerPrefs;
  patch: (p: Partial<PlayerPrefs>) => void;
  patchSubs: (p: Partial<SubtitleSettings>) => void;
  restoreSubs: () => void;
  restoreAppearance: () => void;
  /** caption tracks the resolved stream actually carries */
  subTracks: SubTrack[];
  subState: SubStatus;
  /** the stream has resolved, so subTracks reflects reality (empty before it does) */
  subReady: boolean;
  /** audio: what is really playing, and the probed availability */
  playingAudio: AudioId;
  activeAudioLabel?: string;
  audioList: AudioList | null;
  audioStatus: 'idle' | 'loading' | 'ready' | 'error';
  audioError: string | null;
  onAudio: (id: AudioId) => void;
  canPlaySub?: boolean;
  canPlayDub?: boolean;
  switchableAudio?: boolean;
  hlsAudioTracks?: { id: number; name: string; lang?: string; default?: boolean }[];
  currentHlsAudioTrack?: number;
  onSwitchHlsAudioTrack?: (id: number) => void;
  qualities?: { id: string; label: string; index: number }[];
  currentQualityIndex?: number;
  currentQualityLabel?: string;
  onQualityPick?: (index: number, label: string) => void;
}

export function PlayerSettings({
  tab,
  onTab,
  prefs,
  patch,
  patchSubs,
  restoreSubs,
  restoreAppearance,
  subTracks,
  subState,
  subReady,
  playingAudio,
  activeAudioLabel,
  audioList: _audioList,
  audioStatus: _audioStatus,
  audioError: _audioError,
  onAudio,
  canPlaySub = true,
  canPlayDub = true,
  switchableAudio: _switchableAudio,
  hlsAudioTracks,
  currentHlsAudioTrack,
  onSwitchHlsAudioTrack,
  qualities,
  currentQualityIndex,
  currentQualityLabel,
  onQualityPick,
}: Props) {
  const { ref, focusFirst } = useMenuNav<HTMLDivElement>(true);
  const [cacheStats, setCacheStats] = useState<CacheStats | null>(null);

  useEffect(() => {
    if (tab === 'behaviour') {
      getStreamCacheStats().then(setCacheStats);
    }
  }, [tab]);

  useEffect(() => {
    focusFirst();
  }, [tab, focusFirst]);

  return (
    <PopShell
      label="Player settings"
      head={tab === 'root' ? undefined : <PopHead title={TITLES[tab]} onBack={() => onTab('root')} />}
      innerRef={ref}
      footer={
        tab === 'root'
          ? 'Preferences are stored on this device only.'
          : tab === 'quality'
            ? (qualities && qualities.length <= 1
                ? 'Server provides direct single-quality source. Adaptive bitrate is not required.'
                : 'Quality switches instantly via adaptive bitrate levels.')
            : tab === 'aspect'
              ? 'Fit letterboxes and Fill crops the frame. Ratios never stretch the artwork.'
              : tab === 'subs'
                ? 'Captions use the provider track that arrives with the stream, when it carries one.'
                : undefined
      }
    >
      {tab === 'root' && (
        <>
          <PopRow
            icon={<SlidersHorizontal size={16} aria-hidden="true" />}
            label="Quality"
            value={currentQualityLabel ?? (prefs.quality === 'auto' ? 'Auto' : prefs.quality)}
            onClick={() => onTab('quality')}
          />
          <PopRow
            icon={<Gauge size={16} aria-hidden="true" />}
            label="Playback speed"
            value={`${prefs.speed}×`}
            onClick={() => onTab('speed')}
          />
          <PopRow
            icon={<Clapperboard size={16} aria-hidden="true" />}
            label="Aspect ratio"
            value={ASPECTS.find((a) => a.id === prefs.aspect)?.label}
            onClick={() => onTab('aspect')}
          />
          <PopRow
            icon={<AudioWaveform size={16} aria-hidden="true" />}
            label="Audio"
            value={
              activeAudioLabel ||
              (hlsAudioTracks && hlsAudioTracks.length > 0 && currentHlsAudioTrack !== undefined && currentHlsAudioTrack !== -1 && hlsAudioTracks[currentHlsAudioTrack]
                ? (hlsAudioTracks[currentHlsAudioTrack].name && !hlsAudioTracks[currentHlsAudioTrack].name.startsWith('Audio Track')
                    ? hlsAudioTracks[currentHlsAudioTrack].name
                    : (playingAudio === 'dub' ? 'English (Dub)' : 'Japanese (Original)'))
                : (playingAudio === 'dub'
                    ? 'English (Dub)'
                    : playingAudio === 'hindi'
                      ? 'Hindi Dub'
                      : 'Japanese (Original)'))
            }
            onClick={() => onTab('audio')}
          />
          <PopRow
            icon={<Captions size={16} aria-hidden="true" />}
            label="Subtitles"
            value={
              (!subTracks || subTracks.length === 0)
                ? 'None'
                : prefs.subtitles.enabled
                  ? (subTracks.find((t) => t.key === prefs.subtitles.language || t.name === prefs.subtitles.language)?.label ??
                    subLangLabel(prefs.subtitles.language))
                  : 'Off'
            }
            onClick={() => onTab('subs')}
          />
          <PopRow
            icon={<LayoutTemplate size={16} aria-hidden="true" />}
            label="Behaviour"
            value={prefs.autoNext ? 'Auto-next on' : 'Auto-next off'}
            onClick={() => onTab('behaviour')}
          />
          <PopRow
            icon={<Palette size={16} aria-hidden="true" />}
            label="Appearance"
            value={ACCENTS.find((a) => a.id === prefs.accent)?.label}
            onClick={() => onTab('appearance')}
          />
          <PopRow
            icon={<Keyboard size={16} aria-hidden="true" />}
            label="Keyboard shortcuts"
            onClick={() => onTab('shortcuts')}
          />
        </>
      )}

      {tab === 'quality' && (
        <PopGroup title="Resolution">
          {qualities && qualities.length > 1 ? (
            <>
              <PopRow
                radio
                label="Auto"
                note="Adaptive Bitrate (ABR)"
                active={currentQualityIndex === -1}
                onClick={() => {
                  patch({ quality: 'auto' });
                  onQualityPick?.(-1, 'Auto');
                }}
              />
              {qualities.map((q) => (
                <PopRow
                  key={q.id}
                  radio
                  label={q.label}
                  active={currentQualityIndex === q.index}
                  onClick={() => {
                    patch({ quality: q.label as any });
                    onQualityPick?.(q.index, q.label);
                  }}
                />
              ))}
            </>
          ) : qualities && qualities.length === 1 ? (
            <PopRow
              radio
              label={qualities[0].label}
              note="Direct Source (Server Default)"
              active={true}
              onClick={() => {
                patch({ quality: qualities[0].label as any });
                onQualityPick?.(qualities[0].index, qualities[0].label);
              }}
            />
          ) : (
            <PopRow
              radio
              label={currentQualityLabel && currentQualityLabel !== 'Auto' ? currentQualityLabel : '1080p'}
              note="Direct Source (Server Default)"
              active={true}
              onClick={() => {}}
            />
          )}
        </PopGroup>
      )}

      {tab === 'speed' && (
        <>
          <PopGroup title="Rate">
            <div className="pop__grid">
              {SPEEDS.map((s) => (
                <button
                  key={s}
                  type="button"
                  role="menuitemradio"
                  aria-checked={prefs.speed === s}
                  className={`pop__chip${prefs.speed === s ? ' is-on' : ''}`}
                  onClick={() => patch({ speed: s })}
                >
                  {s}×
                </button>
              ))}
            </div>
          </PopGroup>
          <p className="pop__hint">
            Speed applies directly to the video playback rate without re-buffering.
          </p>
        </>
      )}

      {tab === 'aspect' &&
        ASPECTS.map((a) => (
          <PopRow
            key={a.id}
            radio
            label={a.label}
            note={a.hint}
            active={prefs.aspect === a.id}
            onClick={() => patch({ aspect: a.id })}
          />
        ))}

      {tab === 'audio' &&
        (() => {
          const hasMultiHlsTracks = Boolean(hlsAudioTracks && hlsAudioTracks.length > 1);
          const jaHlsTrack = hlsAudioTracks?.find(
            (t) => /^(ja|jpn)/i.test(t.lang || '') || /japanese|original/i.test(t.name || ''),
          );
          const enHlsTrack = hlsAudioTracks?.find(
            (t) => /^(en|eng)/i.test(t.lang || '') || /^english(?:\b|\s|\()/i.test(t.name || ''),
          );
          const effectiveCanSub = canPlaySub || Boolean(jaHlsTrack);
          const effectiveCanDub = canPlayDub || Boolean(enHlsTrack);
          const currentTrackObj = hasMultiHlsTracks
            ? hlsAudioTracks?.find((t) => t.id === currentHlsAudioTrack) || hlsAudioTracks?.[0]
            : null;
          const isHlsEnglishActive = Boolean(
            hasMultiHlsTracks && currentTrackObj && enHlsTrack && currentTrackObj.id === enHlsTrack.id,
          );
          const isHlsJapaneseActive = Boolean(
            hasMultiHlsTracks && currentTrackObj && jaHlsTrack && currentTrackObj.id === jaHlsTrack.id,
          );
          const serverSubActive = hasMultiHlsTracks
            ? (isHlsJapaneseActive || (!isHlsEnglishActive && playingAudio === 'sub'))
            : playingAudio === 'sub';
          const serverDubActive = hasMultiHlsTracks
            ? (isHlsEnglishActive || (!isHlsJapaneseActive && playingAudio === 'dub'))
            : playingAudio === 'dub';
          const isSpecialLabel = Boolean(
            activeAudioLabel &&
              !/japanese|english|original|sub|dub/i.test(activeAudioLabel),
          );
          return (
            <>
              {hasMultiHlsTracks && hlsAudioTracks && (
                <PopGroup title="Stream Audio Tracks">
                  {hlsAudioTracks.map((t, idx) => {
                    const defaultLabel = playingAudio === 'dub' ? 'English (Dub)' : 'Japanese (Original)';
                    const trackLabel =
                      t.name && !t.name.startsWith('Audio Track')
                        ? t.name
                        : idx === 0
                          ? defaultLabel
                          : t.name || `Audio Track ${idx + 1}`;
                    const isCurrent =
                      currentHlsAudioTrack === t.id || (currentHlsAudioTrack === -1 && idx === 0);
                    return (
                      <PopRow
                        key={t.id}
                        radio
                        label={trackLabel}
                        note={isCurrent ? 'playing now' : undefined}
                        active={isCurrent}
                        onClick={() => onSwitchHlsAudioTrack?.(t.id)}
                      />
                    );
                  })}
                </PopGroup>
              )}

              <PopGroup title={hasMultiHlsTracks ? 'Server Audio Mode' : 'Audio Language'}>
                <PopRow
                  radio
                  label="Japanese (Original · SUB)"
                  note={serverSubActive ? 'active' : !effectiveCanSub ? 'unavailable on this provider' : undefined}
                  active={serverSubActive}
                  onClick={() => {
                    if (!effectiveCanSub) return;
                    if (!canPlaySub && jaHlsTrack) {
                      onSwitchHlsAudioTrack?.(jaHlsTrack.id);
                    } else if (playingAudio !== 'sub') {
                      onAudio('sub');
                    } else if (jaHlsTrack && !isHlsJapaneseActive) {
                      onSwitchHlsAudioTrack?.(jaHlsTrack.id);
                    }
                  }}
                />
                <PopRow
                  radio
                  label="English (Dubbed · DUB)"
                  note={serverDubActive ? 'active' : !effectiveCanDub ? 'unavailable on this provider' : undefined}
                  active={serverDubActive}
                  onClick={() => {
                    if (!effectiveCanDub) return;
                    if (!canPlayDub && enHlsTrack) {
                      onSwitchHlsAudioTrack?.(enHlsTrack.id);
                    } else if (playingAudio !== 'dub') {
                      onAudio('dub');
                    } else if (enHlsTrack && !isHlsEnglishActive) {
                      onSwitchHlsAudioTrack?.(enHlsTrack.id);
                    }
                  }}
                />
                {isSpecialLabel && (
                  <PopRow
                    radio
                    label={activeAudioLabel!}
                    note="active track"
                    active={true}
                    onClick={() => {}}
                  />
                )}
              </PopGroup>
            </>
          );
        })()}

      {tab === 'subs' && (
        <SubtitlePanel
          subs={prefs.subtitles}
          patch={patchSubs}
          restore={restoreSubs}
          tracks={subTracks}
          state={subState}
          loaded={subReady}
          hardsub={false}
        />
      )}

      {tab === 'behaviour' && (
        <>
          <PopGroup title="Playback">
            <PopSwitch
              label="Auto-play next episode"
              hint="Only when an episode actually reaches its end"
              checked={prefs.autoNext}
              onChange={(v) => patch({ autoNext: v })}
            />
            <PopSwitch
              label="Auto-skip opening"
              hint="Jumps the opening window the provider reports"
              checked={prefs.autoSkipIntro}
              onChange={(v) => patch({ autoSkipIntro: v })}
            />
            <PopSwitch
              label="Auto-skip ending"
              checked={prefs.autoSkipOutro}
              onChange={(v) => patch({ autoSkipOutro: v })}
            />
            <PopSwitch
              label="Remember my position"
              hint="Resumes this episode where you stopped"
              checked={prefs.rememberPosition}
              onChange={(v) => patch({ rememberPosition: v })}
            />
            <PopSwitch
              label="P2P Mesh Streaming (Experimental)"
              hint="Shares buffered video chunks directly with concurrent peers via WebRTC to reduce server bandwidth"
              checked={prefs.enableP2P ?? false}
              onChange={(v) => patch({ enableP2P: v })}
            />
          </PopGroup>

          <PopGroup title="Offline Stream Buffer (PWA)">
            <PopRow
              label="Stream Segment Cache"
              value={cacheStats ? `${cacheStats.streamSegments} / ${cacheStats.maxSegments} segments` : 'Active'}
              note="Cached HLS chunks enable instant rewind and offline buffering. Click to clear."
              onClick={() => {
                clearStreamCache().then(() => {
                  getStreamCacheStats().then(setCacheStats);
                });
              }}
            />
          </PopGroup>

          <PopGroup title="Defaults for new episodes">
            <p className="pop__hint">Default speed</p>
            <PopGrid
              options={[{ id: 'last', label: 'Last used' }, ...SPEEDS.map((s) => ({ id: String(s), label: `${s}×` }))]}
              value={prefs.defaultSpeed === null ? 'last' : String(prefs.defaultSpeed)}
              onPick={(id) => patch({ defaultSpeed: id === 'last' ? null : Number(id) })}
            />
            <p className="pop__hint">Default subtitle language</p>
            <PopGrid
              options={[
                { id: 'last', label: 'Last used' },
                ...Object.entries(SUB_LANG_NAMES).map(([id, label]) => ({ id, label })),
              ]}
              value={prefs.defaultSubLang === null ? 'last' : prefs.defaultSubLang}
              onPick={(id) =>
                patch({
                  defaultSubLang: id === 'last' ? null : id,
                  subtitles: id === 'last' ? prefs.subtitles : { ...prefs.subtitles, language: id, enabled: true },
                })
              }
            />
          </PopGroup>
        </>
      )}

      {tab === 'appearance' && (
        <>
          <PopGroup title="Accent">
            <div className="pop__accents" role="radiogroup" aria-label="Player accent colour">
              {ACCENTS.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  role="radio"
                  aria-checked={prefs.accent === a.id}
                  className={`pop__accent${prefs.accent === a.id ? ' is-on' : ''}`}
                  onClick={() => patch({ accent: a.id })}
                >
                  <i style={{ background: a.color }} aria-hidden="true" />
                  {a.label}
                </button>
              ))}
            </div>
          </PopGroup>
          <PopGroup title="Control spacing">
            <PopGrid
              options={[
                { id: 'comfortable', label: 'Comfortable' },
                { id: 'compact', label: 'Compact' },
              ]}
              value={prefs.density}
              onPick={(id) => patch({ density: id === 'compact' ? 'compact' : 'comfortable' })}
            />
          </PopGroup>
          <PopRow
            icon={<LayoutTemplate size={16} aria-hidden="true" />}
            label="Restore default appearance"
            onClick={restoreAppearance}
          />
          <p className="pop__hint">Accent affects the player, timeline, selected episode and focus rings.</p>
        </>
      )}

      {tab === 'shortcuts' && <ShortcutsPanel />}
    </PopShell>
  );
}
