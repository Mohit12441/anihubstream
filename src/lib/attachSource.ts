import Hls from 'hls.js';
import mpegts from 'mpegts.js';
import type { PlaybackPlan } from './playback';

export function attachSource(
  video: HTMLVideoElement,
  plan: PlaybackPlan,
  onFatal: () => void,
): () => void {
  if (plan.mode === 'mpegts') {
    if (!mpegts.getFeatureList().mseLivePlayback) {
      onFatal();
      return () => {};
    }
    const p = mpegts.createPlayer(
      { type: 'mse', isLive: false, url: plan.src },
      { enableWorker: true, enableStashBuffer: false },
    );
    p.attachMediaElement(video);
    p.load();
    p.on(mpegts.Events.ERROR, onFatal);
    return () => {
      p.pause();
      p.unload();
      p.detachMediaElement();
      p.destroy();
    };
  }

  const nativeHls = video.canPlayType('application/vnd.apple.mpegurl') !== '';
  const isPlaylistUrl =
    plan.type === 'hls' ||
    plan.src.includes('.m3u8');

  if (plan.type === 'progressive' || (isPlaylistUrl && nativeHls)) {
    video.src = plan.src;
    video.load();
    return () => {
      video.removeAttribute('src');
      video.load();
    };
  }

  if (!Hls.isSupported()) {
    video.src = plan.src;
    video.load();
    return () => {
      video.removeAttribute('src');
      video.load();
    };
  }

  const hls = new Hls({
    maxBufferLength: 30,
    maxMaxBufferLength: 90,
    backBufferLength: 60,
    manifestLoadingMaxRetry: 8,
    manifestLoadingRetryDelay: 500,
    manifestLoadingMaxRetryTimeout: 12000,
    levelLoadingMaxRetry: 8,
    levelLoadingRetryDelay: 500,
    levelLoadingMaxRetryTimeout: 12000,
    fragLoadingMaxRetry: 10,
    fragLoadingRetryDelay: 400,
    fragLoadingMaxRetryTimeout: 20000,
    startLevel: -1,
    lowLatencyMode: false,
  });
  hls.loadSource(plan.src);
  hls.attachMedia(video);
  hls.on(Hls.Events.ERROR, (_e, data) => {
    if (data.fatal) onFatal();
  });
  return () => {
    hls.destroy();
  };
}
