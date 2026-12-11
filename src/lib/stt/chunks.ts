/**
 * Splits long audio into pieces Whisper can take (it hears at most 30 s at a
 * time). Cutting at a fixed length would slice words in half, so each cut is
 * moved to the quietest moment near the end of the window.
 *
 * Pieces that are close to digital silence are flagged so the worker can skip
 * them: Whisper makes up text ("Thank you for watching") when it is fed
 * silence, which is one of the main reasons transcripts come out wrong.
 */

export const SAMPLE_RATE = 16_000;

export interface Chunk {
  /** Sample indexes into the audio, end exclusive. */
  start: number;
  end: number;
  /** Nothing audible in this piece. */
  silent: boolean;
}

export interface ChunkOptions {
  /** Longest piece, in seconds. Whisper's limit is 30. */
  maxSeconds?: number;
  /** How far back from the limit to look for a quiet moment. */
  searchSeconds?: number;
  /** A piece whose loudest 50 ms is quieter than this (RMS, 0..1) counts as silent. */
  silenceRms?: number;
  sampleRate?: number;
}

const FRAME_SECONDS = 0.05;

function frameRms(pcm: Float32Array, from: number, to: number): number {
  let sum = 0;
  for (let i = from; i < to; i++) {
    const v = pcm[i] ?? 0;
    sum += v * v;
  }
  return to > from ? Math.sqrt(sum / (to - from)) : 0;
}

/** Loudest 50 ms frame in [start, end). */
export function loudestFrameRms(pcm: Float32Array, start: number, end: number, sampleRate = SAMPLE_RATE): number {
  const frame = Math.max(1, Math.round(sampleRate * FRAME_SECONDS));
  let max = 0;
  for (let i = start; i < end; i += frame) {
    max = Math.max(max, frameRms(pcm, i, Math.min(end, i + frame)));
  }
  return max;
}

/** Sample index (centre of the quietest 50 ms frame) in [from, to). */
export function quietestPoint(pcm: Float32Array, from: number, to: number, sampleRate = SAMPLE_RATE): number {
  const frame = Math.max(1, Math.round(sampleRate * FRAME_SECONDS));
  let best = to;
  let bestRms = Infinity;
  for (let i = from; i + frame <= to; i += frame) {
    const r = frameRms(pcm, i, i + frame);
    // `<=` so that, in a long stretch of equal quiet, the later cut wins and pieces stay long.
    if (r <= bestRms) {
      bestRms = r;
      best = i + Math.floor(frame / 2);
    }
  }
  return best;
}

export function planChunks(pcm: Float32Array, options: ChunkOptions = {}): Chunk[] {
  const sampleRate = options.sampleRate ?? SAMPLE_RATE;
  const maxSamples = Math.round((options.maxSeconds ?? 30) * sampleRate);
  const searchSamples = Math.min(maxSamples - 1, Math.round((options.searchSeconds ?? 6) * sampleRate));
  const silenceRms = options.silenceRms ?? 0.004;
  const minSamples = Math.round(0.2 * sampleRate);

  const chunks: Chunk[] = [];
  let start = 0;
  while (start < pcm.length) {
    let end: number;
    if (pcm.length - start <= maxSamples) {
      end = pcm.length;
    } else {
      end = quietestPoint(pcm, start + maxSamples - searchSamples, start + maxSamples, sampleRate);
      if (end <= start) end = start + maxSamples;
    }
    const silent = end - start < minSamples || loudestFrameRms(pcm, start, end, sampleRate) < silenceRms;
    chunks.push({ start, end, silent });
    start = end;
  }
  return chunks;
}
