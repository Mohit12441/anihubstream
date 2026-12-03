// @ts-check

export const PIKPAK_CLIENT_ID = 'YUMx5nI8ZU8Ap8pm';
export const PIKPAK_CLIENT_VERSION = '2.0.0';
export const PIKPAK_PACKAGE = 'mypikpak.com';
export const PIKPAK_REFERER = 'https://mypikpak.com/';

export const PIKPAK_SALTS = [
  'C9qPpZLN8ucRTaTiUMWYS9cQvWOE',
  '+r6CQVxjzJV6LCV',
  'F',
  'pFJRC',
  '9WXYIDGrwTCz2OiVlgZa90qpECPD6olt',
  '/750aCr4lm/Sly/c',
  'RB+DT/gZCrbV',
  '',
  'CyLsf7hdkIRxRm215hl',
  '7xHvLi2tOYP0Y92b',
  'ZGTXXxu8E/MIWaEDB+Sm/',
  '1UI3',
  'E7fP5Pfijd+7K+t6Tg/NhuLq0eEUVChpJSkrKxpO',
  'ihtqpG6FMt65+Xk+tWUH2',
  'NhXXU9rg4XXdzo7u5o',
];

const DEFAULT_TIMEOUT_MS = 6000;

/**
 * Pure-JS RFC 1321 MD5 (UTF-8) for Cloudflare Workers without nodejs_compat.
 * @param {string} input
 * @returns {string}
 */
export function md5Hex(input) {
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const paddedLen = (((bytes.length + 8) >> 6) + 1) << 6;
  const buf = new Uint8Array(paddedLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;

  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, bitLen >>> 0, true);
  view.setUint32(paddedLen - 4, Math.floor(bitLen / 0x100000000), true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;

  const S = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
  ];
  const K = new Uint32Array(64);
  for (let i = 0; i < 64; i++) {
    K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0;
  }

  for (let offset = 0; offset < paddedLen; offset += 64) {
    const M = new Uint32Array(16);
    for (let j = 0; j < 16; j++) {
      M[j] = view.getUint32(offset + j * 4, true);
    }

    let A = a0;
    let B = b0;
    let C = c0;
    let D = d0;

    for (let i = 0; i < 64; i++) {
      let F = 0;
      let g = 0;
      if (i < 16) {
        F = (B & C) | (~B & D);
        g = i;
      } else if (i < 32) {
        F = (D & B) | (~D & C);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        F = B ^ C ^ D;
        g = (3 * i + 5) % 16;
      } else {
        F = C ^ (B | ~D);
        g = (7 * i) % 16;
      }
      F = (F + A + K[i] + M[g]) >>> 0;
      A = D;
      D = C;
      C = B;
      const rot = S[i];
      B = (B + ((F << rot) | (F >>> (32 - rot)))) >>> 0;
    }

    a0 = (a0 + A) >>> 0;
    b0 = (b0 + B) >>> 0;
    c0 = (c0 + C) >>> 0;
    d0 = (d0 + D) >>> 0;
  }

  const out = new Uint8Array(16);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, a0, true);
  outView.setUint32(4, b0, true);
  outView.setUint32(8, c0, true);
  outView.setUint32(12, d0, true);
  return Array.from(out, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Generates a random 32-char lowercase hex device_id.
 * @returns {string}
 */
export function generatePikPakDeviceId() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Computes PikPak's 15-salt MD5 captcha_sign.
 * @param {string} deviceId
 * @param {string} timestamp
 * @returns {string}
 */
export function buildPikPakCaptchaSign(deviceId, timestamp) {
  let s = `${PIKPAK_CLIENT_ID}${PIKPAK_CLIENT_VERSION}${PIKPAK_PACKAGE}${deviceId}${timestamp}`;
  for (const salt of PIKPAK_SALTS) {
    s = md5Hex(s + salt);
  }
  return `1.${s}`;
}

/**
 * Parses a PikPak share URL or structured reference into { shareId, fileId }.
 * @param {string | { shareId?: string, share_id?: string, fileId?: string, file_id?: string }} input
 * @returns {{ shareId: string, fileId: string } | null}
 */
export function parsePikPakShareInput(input) {
  if (!input) return null;
  if (typeof input === 'object') {
    const shareId = String(input.shareId || input.share_id || '').trim();
    const fileId = String(input.fileId || input.file_id || '').trim();
    return shareId ? { shareId, fileId } : null;
  }

  const raw = String(input).trim();
  if (!raw) return null;

  try {
    const u = new URL(raw);
    if (!/(?:^|\.)mypikpak\.com$/i.test(u.hostname)) return null;
    const parts = u.pathname.split('/').filter(Boolean);
    const sIdx = parts.indexOf('s');
    if (sIdx === -1 || !parts[sIdx + 1]) return null;
    const shareId = parts[sIdx + 1].trim();
    const fileId = (parts[sIdx + 2] || u.searchParams.get('file_id') || '').trim();
    return shareId ? { shareId, fileId } : null;
  } catch {
    return null;
  }
}

/**
 * Classifies PikPak media variants for browser playback vs external player / download.
 * @param {any} fileInfo
 */
export function selectPikPakMedias(fileInfo) {
  const medias = Array.isArray(fileInfo?.medias) ? fileInfo.medias : [];
  const variants = medias
    .filter((m) => m?.link?.url)
    .map((m) => {
      const container = String(m.video?.video_type || '').toLowerCase();
      const videoCodec = String(m.video?.video_codec || '').toLowerCase();
      const audioCodec = String(m.video?.audio_codec || '').toLowerCase();
      const mediaName = String(m.media_name || (m.video?.height ? `${m.video.height}P` : 'Original'));
      const isMpegTs = container.includes('mpegts');
      const isHevc = videoCodec.includes('hevc') || videoCodec.includes('h265') || videoCodec.includes('265');
      const browserPlayable = !isMpegTs && !isHevc;

      return {
        mediaName,
        url: String(m.link.url),
        expire: m.link.expire ? String(m.link.expire) : '',
        height: Number(m.video?.height) || 0,
        width: Number(m.video?.width) || 0,
        duration: Number(m.video?.duration) || 0,
        videoCodec,
        audioCodec,
        container,
        browserPlayable,
      };
    });

  const primary =
    variants.find((v) => v.mediaName.toLowerCase() === 'original') ||
    variants.find((v) => v.browserPlayable) ||
    variants[0] ||
    null;

  return {
    fileId: String(fileInfo?.id || ''),
    fileName: String(fileInfo?.name || ''),
    totalBytes: Number(fileInfo?.size) || 0,
    mimeType: String(fileInfo?.mime_type || ''),
    primary,
    variants,
  };
}

/**
 * Requests a short-lived X-Captcha-Token from PikPak shield.
 * @param {string} action
 * @param {string} deviceId
 * @param {AbortSignal} [signal]
 */
async function initPikPakCaptcha(action, deviceId, signal) {
  const timestamp = String(Date.now());
  const captchaSign = buildPikPakCaptchaSign(deviceId, timestamp);
  const res = await fetch(`https://user.mypikpak.com/v1/shield/captcha/init?client_id=${PIKPAK_CLIENT_ID}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Client-ID': PIKPAK_CLIENT_ID,
      'X-Device-ID': deviceId,
    },
    body: JSON.stringify({
      action,
      captcha_token: '',
      client_id: PIKPAK_CLIENT_ID,
      device_id: deviceId,
      meta: {
        captcha_sign: captchaSign,
        client_version: PIKPAK_CLIENT_VERSION,
        package_name: PIKPAK_PACKAGE,
        timestamp,
      },
      redirect_uri: 'xlaccsdk01://xbase.cloud/callback?state=harbor',
    }),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(DEFAULT_TIMEOUT_MS)]) : AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
  });

  if (!res.ok) return '';
  const data = await res.json().catch(() => null);
  return String(data?.captcha_token || '');
}

/**
 * Resolves an anonymous PikPak share into direct byte-range media URLs.
 * @param {string | { shareId?: string, share_id?: string, fileId?: string, file_id?: string }} input
 * @param {{ passCodeToken?: string, signal?: AbortSignal }} [options]
 */
export async function resolvePikPakShare(input, options = {}) {
  const parsed = parsePikPakShareInput(input);
  if (!parsed) return null;

  const deviceId = generatePikPakDeviceId();
  const passCodeToken = String(options.passCodeToken || '');
  let targetFileId = parsed.fileId;

  if (!targetFileId) {
    const detailCaptcha = await initPikPakCaptcha('GET:/drive/v1/share/detail', deviceId, options.signal);
    if (!detailCaptcha) return null;

    const detailUrl = `https://api-drive.mypikpak.com/drive/v1/share/detail?share_id=${encodeURIComponent(parsed.shareId)}&pass_code_token=${encodeURIComponent(passCodeToken)}`;
    const detailRes = await fetch(detailUrl, {
      headers: {
        'X-Client-ID': PIKPAK_CLIENT_ID,
        'X-Device-ID': deviceId,
        'X-Captcha-Token': detailCaptcha,
      },
      signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(DEFAULT_TIMEOUT_MS)]) : AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
    });
    if (!detailRes.ok) return null;
    const detailData = await detailRes.json().catch(() => null);
    const files = Array.isArray(detailData?.files) ? detailData.files : [];
    const videoFile = files.find((f) => String(f?.mime_type || '').startsWith('video/')) || files[0];
    targetFileId = String(videoFile?.id || '');
    if (!targetFileId) return null;
  }

  const infoCaptcha = await initPikPakCaptcha('GET:/drive/v1/share/file_info', deviceId, options.signal);
  if (!infoCaptcha) return null;

  const infoUrl = `https://api-drive.mypikpak.com/drive/v1/share/file_info?share_id=${encodeURIComponent(parsed.shareId)}&file_id=${encodeURIComponent(targetFileId)}&pass_code_token=${encodeURIComponent(passCodeToken)}`;
  const infoRes = await fetch(infoUrl, {
    headers: {
      'X-Client-ID': PIKPAK_CLIENT_ID,
      'X-Device-ID': deviceId,
      'X-Captcha-Token': infoCaptcha,
    },
    signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(DEFAULT_TIMEOUT_MS)]) : AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
  });
  if (!infoRes.ok) return null;

  const infoData = await infoRes.json().catch(() => null);
  const fileInfo = infoData?.file_info;
  if (!fileInfo) return null;

  const selected = selectPikPakMedias(fileInfo);
  if (!selected.primary && selected.variants.length === 0) return null;

  return {
    shareId: parsed.shareId,
    ...selected,
    referer: PIKPAK_REFERER,
  };
}
