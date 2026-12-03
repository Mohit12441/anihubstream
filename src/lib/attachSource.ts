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
  const isDirectMode = plan.mode === 'direct-hls';
  const isPlaylistUrl =
    plan.type === 'hls' ||
    plan.src.includes('.m3u8') ||
    plan.src.includes('rewrite=1');

  if (plan.type === 'progressive' || (isDirectMode && !isPlaylistUrl) || (isPlaylistUrl && nativeHls)) {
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

  let retried = false;
  const hls = new Hls({
    maxBufferLength: 30,
    maxMaxBufferLength: 90,
    backBufferLength: 60,
  });
  const initialSrc =
    plan.mode === 'direct-hls' && plan.referer && plan.rewriteUrl ? plan.rewriteUrl : plan.src;
  if (plan.mode === 'direct-hls' && initialSrc === plan.rewriteUrl) retried = true;
  hls.loadSource(initialSrc);
  hls.attachMedia(video);
  hls.on(Hls.Events.ERROR, (_e, data) => {
    if (!data.fatal) return;
    if (
      isDirectMode &&
      data.type === Hls.ErrorTypes.NETWORK_ERROR &&
      !retried
    ) {
      retried = true;
      const rewriteSrc =
        plan.rewriteUrl ||
        (plan.src.includes('?') ? `${plan.src}&rewrite=1` : `${plan.src}?rewrite=1`);
      hls.loadSource(rewriteSrc);
      return;
    }
    onFatal();
  });
  return () => {
    hls.destroy();
  };
}
