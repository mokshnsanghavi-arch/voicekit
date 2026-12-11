/** Kokoro's output sample rate. */
export const SAMPLE_RATE = 24_000;
/** Short fades at each end of a segment so joins never click. */
export const FADE_MS = 6;

/** Float PCM (-1..1) → 16-bit PCM, with a short fade in and out. */
export function toInt16(pcm: Float32Array, sampleRate = SAMPLE_RATE, fadeMs = FADE_MS): Int16Array {
  const n = pcm.length;
  const out = new Int16Array(n);
  const fade = Math.min(Math.floor((sampleRate * fadeMs) / 1000), Math.floor(n / 2));
  for (let i = 0; i < n; i++) {
    let v = pcm[i] ?? 0;
    if (i < fade) v *= i / fade;
    else if (i >= n - fade) v *= (n - 1 - i) / fade;
    v = Math.max(-1, Math.min(1, v));
    out[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
  }
  return out;
}

export function silence(ms: number, sampleRate = SAMPLE_RATE): Int16Array {
  return new Int16Array(Math.round((sampleRate * ms) / 1000));
}

/** 44-byte RIFF/WAVE header for 16-bit mono PCM. */
export function wavHeader(dataBytes: number, sampleRate = SAMPLE_RATE, channels = 1): ArrayBuffer {
  const buf = new ArrayBuffer(44);
  const v = new DataView(buf);
  const str = (o: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i));
  };
  const blockAlign = channels * 2;
  str(0, 'RIFF');
  v.setUint32(4, 36 + dataBytes, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, channels, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * blockAlign, true);
  v.setUint16(32, blockAlign, true);
  v.setUint16(34, 16, true);
  str(36, 'data');
  v.setUint32(40, dataBytes, true);
  return buf;
}

/** A WAV Blob from 16-bit chunks. The browser can keep large Blobs on disk, so this works for long files. */
export function wavBlob(chunks: Int16Array[], sampleRate = SAMPLE_RATE): Blob {
  const bytes = chunks.reduce((n, c) => n + c.byteLength, 0);
  return new Blob([wavHeader(bytes, sampleRate), ...chunks.map((c) => c.buffer.slice(c.byteOffset, c.byteOffset + c.byteLength) as ArrayBuffer)], { type: 'audio/wav' });
}

/** A tiny silent WAV, played inside a tap to unlock audio on iOS before real audio is ready. */
export function silentWavUrl(): string {
  return URL.createObjectURL(wavBlob([silence(50)]));
}
