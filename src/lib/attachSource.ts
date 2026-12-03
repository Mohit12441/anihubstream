import Hls from 'hls.js';
import type { PlaybackPlan } from './playback';

export function attachSource(
  video: HTMLVideoElement,
  plan: PlaybackPlan,
  onFatal: () => void,
): () => void {
  const nativeHls = video.canPlayType('application/vnd.apple.mpegurl') !== '';

  if (plan.type === 'progressive' || (plan.type === 'hls' && nativeHls)) {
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
  });
  hls.loadSource(plan.src);
  hls.attachMedia(video);
  hls.on(Hls.Events.ERROR, (_e, d) => {
    if (d.fatal) onFatal();
  });
  return () => {
    hls.destroy();
  };
}
