/**
 * Browser-side Proof-of-Work solver for mfw09.org / AniWatch native-extract.
 * Offloads the memory-hard gr() hash loop from Cloudflare Worker's 10ms CPU limit
 * onto the client browser while yielding every 512 iterations to keep the UI smooth.
 */

const BE = 512;
const LT = BE - 1;
const DR = 2;
const LR = 2654435761;
const HR = 2246822519;

function rotl(t: number, e: number): number {
  return ((t << e) | (t >>> (32 - e))) >>> 0;
}

function mul32(t: number, e: number): number {
  return Math.imul(t, e) >>> 0;
}

function mixState(t: Uint32Array): void {
  t[0] = (t[0] + t[1]) >>> 0;
  t[3] = rotl(t[3] ^ t[0], 16);
  t[2] = (t[2] + t[3]) >>> 0;
  t[1] = rotl(t[1] ^ t[2], 12);
  t[0] = (t[0] + t[1]) >>> 0;
  t[3] = rotl(t[3] ^ t[0], 8);
  t[2] = (t[2] + t[3]) >>> 0;
  t[1] = rotl(t[1] ^ t[2], 7);
}

function grHash(bytes: Uint8Array): Uint32Array {
  const e = new Uint32Array([1779033703, 3144134277, 1013904242, 2773480762]);
  for (let i = 0; i < bytes.length; i++) {
    e[0] = (e[0] + bytes[i]) >>> 0;
    e[0] = rotl(e[0], 7);
    mixState(e);
  }
  for (let i = 0; i < 8; i++) mixState(e);

  const r = new Uint32Array(BE);
  for (let i = 0; i < BE; i++) {
    mixState(e);
    r[i] = (e[0] ^ e[2]) >>> 0;
  }

  for (let i = 0; i < DR; i++) {
    for (let s = 0; s < BE; s++) {
      const a = r[s] & LT;
      let c = (r[s] + r[a]) >>> 0;
      c = rotl(c, 13);
      c = (c ^ mul32(r[(s + 1) & LT], LR)) >>> 0;
      r[s] = c;
      e[0] = (e[0] ^ c) >>> 0;
      mixState(e);
    }
  }

  const out = new Uint32Array(8);
  const o = BE / 8;
  for (let i = 0; i < 8; i++) {
    mixState(e);
    let s = e[0];
    const a = i * o;
    for (let c = 0; c < o; c++) {
      const d = r[a + c];
      s = (s + d) >>> 0;
      s = rotl(s, 5);
      s = (s ^ mul32(d, HR)) >>> 0;
    }
    out[i] = (s ^ e[2]) >>> 0;
  }
  return out;
}

function leadingZeroBits(words: Uint32Array): number {
  let bits = 0;
  for (let r = 0; r < words.length; r++) {
    const n = words[r];
    if (n === 0) {
      bits += 32;
      continue;
    }
    return bits + Math.clz32(n);
  }
  return bits;
}

function toAsciiBytes(str: string): Uint8Array {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 255;
  return out;
}

export async function solveMfw09Pow(
  nonce: string,
  difficulty: number,
  timeoutMs = 25_000,
): Promise<string | null> {
  if (!nonce || difficulty <= 0) return '0';
  const prefix = `${nonce}:`;
  const started = Date.now();
  const chunk = 512;
  let i = 0;
  for (;;) {
    for (let c = 0; c < chunk; c++) {
      const h = grHash(toAsciiBytes(`${prefix}${i}`));
      if (leadingZeroBits(h) >= difficulty) return String(i);
      i++;
    }
    if (Date.now() - started > timeoutMs) return null;
    await new Promise<void>((r) => setTimeout(r, 0));
  }
}
