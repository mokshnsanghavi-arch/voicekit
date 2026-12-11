/**
 * Streaming mono resampler. Each output sample is the average of the input
 * samples it covers (weighted at the edges), which also low-passes the audio
 * when going from 44.1/48 kHz down to Whisper's 16 kHz. It works on pieces as
 * they arrive, so a long video never has to be held at its original rate.
 */
export class StreamResampler {
  private readonly ratio: number;
  private pending = new Float32Array(0);
  /** Global index of pending[0] in the input. */
  private base = 0;
  /** Index of the next output sample. */
  private outIndex = 0;

  constructor(
    readonly inRate: number,
    readonly outRate: number,
  ) {
    if (!(inRate > 0) || !(outRate > 0)) throw new RangeError('Sample rates must be positive');
    this.ratio = inRate / outRate;
  }

  push(input: Float32Array): Float32Array {
    if (this.inRate === this.outRate) return input;
    const data = new Float32Array(this.pending.length + input.length);
    data.set(this.pending);
    data.set(input, this.pending.length);
    const endGlobal = this.base + data.length;

    const out = new Float32Array(Math.max(0, Math.floor(endGlobal / this.ratio) - this.outIndex + 1));
    let n = 0;
    while ((this.outIndex + 1) * this.ratio <= endGlobal) {
      out[n++] = this.average(data, this.outIndex * this.ratio, (this.outIndex + 1) * this.ratio);
      this.outIndex++;
    }
    const keepFrom = Math.max(this.base, Math.floor(this.outIndex * this.ratio));
    this.pending = data.slice(keepFrom - this.base);
    this.base = keepFrom;
    return out.subarray(0, n);
  }

  /** The last, partly filled output sample, if there is any input left over. */
  flush(): Float32Array {
    if (this.inRate === this.outRate) return new Float32Array(0);
    const endGlobal = this.base + this.pending.length;
    const s = this.outIndex * this.ratio;
    if (endGlobal - s < 1e-9) return new Float32Array(0);
    const v = this.average(this.pending, s, endGlobal);
    this.outIndex++;
    this.pending = new Float32Array(0);
    this.base = endGlobal;
    return Float32Array.of(v);
  }

  /** Mean of the input over [s, e) in global sample coordinates. */
  private average(data: Float32Array, s: number, e: number): number {
    let sum = 0;
    for (let i = Math.floor(s); i < Math.ceil(e); i++) {
      const weight = Math.min(i + 1, e) - Math.max(i, s);
      sum += (data[i - this.base] ?? 0) * weight;
    }
    return sum / (e - s);
  }
}

/** Average all channels of an AudioBuffer-like object into one. */
export function mixToMono(channels: Float32Array[]): Float32Array {
  const first = channels[0];
  if (!first) return new Float32Array(0);
  if (channels.length === 1) return first;
  const out = new Float32Array(first.length);
  for (const ch of channels) {
    for (let i = 0; i < out.length; i++) out[i]! += ch[i] ?? 0;
  }
  const k = 1 / channels.length;
  for (let i = 0; i < out.length; i++) out[i]! *= k;
  return out;
}
