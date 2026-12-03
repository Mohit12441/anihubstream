import path from 'node:path';

export const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126 Safari/537.36';
export const SAFE_PIX = new Set(['yuv420p', 'yuvj420p', 'nv12']);

export function hdrArgs(referer) {
  if (!referer) return [];
  return ['-headers', `Referer: ${referer}\r\nUser-Agent: ${UA}\r\n`];
}

export function decide(streams) {
  const v = streams.find((s) => s.codec_type === 'video');
  const a = streams.find((s) => s.codec_type === 'audio');
  if (!v) return { native: false, remuxMode: 'transcode', reason: 'no video stream' };
  const audioOk = !a || ['aac', 'mp3'].includes(a.codec_name);
  const videoOk =
    v.codec_name === 'h264' &&
    SAFE_PIX.has(v.pix_fmt) &&
    (v.height || 0) <= 1080;
  const native = videoOk && audioOk;
  const remuxMode = native ? 'copy' : videoOk ? 'audio-only' : 'transcode';
  return {
    native,
    remuxMode,
    video: { codec: v.codec_name, profile: v.profile, pixFmt: v.pix_fmt, width: v.width, height: v.height },
    audio: a ? { codec: a.codec_name, channels: a.channels } : null,
  };
}

export function demuxerHint(name = '') {
  const ext = path.extname(name.split('?')[0]).toLowerCase();
  if (ext === '.mkv' || ext === '.webm') return ['-f', 'matroska'];
  if (ext === '.mp4' || ext === '.m4v' || ext === '.mov') return ['-f', 'mov'];
  if (ext === '.ts' || ext === '.m2ts') return ['-f', 'mpegts'];
  return [];
}

export function buildFfmpegArgs({ url = '', referer = '', dir, magnet = false, inputUrl = '', remuxMode = 'transcode' }) {
  const inputArgs = inputUrl
    ? ['-i', inputUrl]
    : magnet
      ? ['-i', 'pipe:0']
      : [...hdrArgs(referer), ...demuxerHint(url), '-i', url];

  const videoArgs = remuxMode === 'copy' || remuxMode === 'audio-only'
    ? ['-c:v', 'copy']
    : [
        '-vf', "scale=-2:'min(1080,ih)',format=yuv420p",
        '-c:v', 'libx264', '-preset', 'veryfast', '-profile:v', 'main', '-level', '4.0',
        '-crf', '23', '-maxrate', '5000k', '-bufsize', '10000k',
        '-g', '48', '-keyint_min', '48', '-sc_threshold', '0',
      ];

  const audioArgs = remuxMode === 'copy'
    ? ['-c:a', 'copy']
    : ['-c:a', 'aac', '-b:a', '128k', '-ac', '2', '-ar', '48000'];

  return [
    '-hide_banner', '-loglevel', 'error',
    ...inputArgs,
    '-map', '0:v:0', '-map', '0:a:0?',
    ...videoArgs,
    ...audioArgs,
    '-max_muxing_queue_size', '1024',
    '-f', 'hls', '-hls_time', '4', '-hls_playlist_type', 'event',
    '-hls_flags', 'independent_segments',
    '-hls_segment_filename', path.join(dir, 'seg_%05d.ts'),
    path.join(dir, 'index.m3u8'),
  ];
}
