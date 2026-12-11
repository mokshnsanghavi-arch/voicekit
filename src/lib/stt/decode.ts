import { mixToMono, StreamResampler } from './resample.ts';
import { SAMPLE_RATE } from './chunks.ts';
import { MAX_AUDIO_SECONDS, MAX_FALLBACK_DECODE_BYTES, messages } from '../guard/limits.ts';

export class DecodeError extends Error {
  constructor(
    message: string,
    readonly hint: string,
  ) {
    super(message);
    this.name = 'DecodeError';
  }
}

export interface DecodeOptions {
  signal?: AbortSignal;
  /** 0..1 */
  onProgress?: (fraction: number) => void;
}

export interface Decoded {
  /** Mono, 16 kHz, -1..1: what Whisper expects. */
  pcm: Float32Array;
  seconds: number;
}

const NO_AUDIO = new DecodeError('This file has no sound.', 'Try a different file. A video needs an audio track.');
const UNREADABLE = new DecodeError(
  'This browser could not read the audio in that file.',
  'Try an MP3, M4A, WAV or MP4 file, or Chrome or Edge on a computer.',
);

function concat(chunks: Float32Array[], length: number): Float32Array {
  const out = new Float32Array(length);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/**
 * Turn any audio or video file (or a microphone recording) into 16 kHz mono
 * samples. Mediabunny reads the file in small slices and decodes one piece at
 * a time, so a long video never has to fit in memory at its full quality.
 * If it can't handle the format, the browser's own decoder is the fallback.
 */
export async function decodeToMono16k(source: Blob, options: DecodeOptions = {}): Promise<Decoded> {
  try {
    return await decodeStreaming(source, options);
  } catch (err) {
    if (options.signal?.aborted) throw err;
    if (err === NO_AUDIO || err instanceof DecodeError) throw err;
    return await decodeWhole(source, options);
  }
}

async function decodeStreaming(source: Blob, { signal, onProgress }: DecodeOptions): Promise<Decoded> {
  const mb = await import('mediabunny');
  const input = new mb.Input({ source: new mb.BlobSource(source), formats: mb.ALL_FORMATS });
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track) throw NO_AUDIO;
    if (!(await track.canDecode())) throw new Error('Audio codec not supported by this browser');
    const duration = await track.computeDuration();
    if (duration > MAX_AUDIO_SECONDS) throw new DecodeError(messages.tooLong(duration / 60), messages.tooLongHint);
    const sink = new mb.AudioBufferSink(track);

    const pieces: Float32Array[] = [];
    let total = 0;
    let resampler: StreamResampler | null = null;
    const add = (samples: Float32Array) => {
      if (samples.length === 0) return;
      // Copy: the resampler may hand back a view into its own buffer.
      const copy = samples.slice();
      pieces.push(copy);
      total += copy.length;
    };

    for await (const { buffer, timestamp, duration: len } of sink.buffers()) {
      signal?.throwIfAborted();
      // Belt and braces: never decode past the limit, even if the stated duration was wrong.
      if (timestamp > MAX_AUDIO_SECONDS + 5) throw new DecodeError(messages.tooLong(timestamp / 60), messages.tooLongHint);
      if (!resampler || resampler.inRate !== buffer.sampleRate) {
        if (resampler) add(resampler.flush());
        resampler = new StreamResampler(buffer.sampleRate, SAMPLE_RATE);
      }
      // Keep the audio lined up with the video's clock if the sound starts late
      // or has a gap, so timestamps match what the person sees on screen.
      const expected = Math.round(timestamp * SAMPLE_RATE);
      if (expected - total > SAMPLE_RATE / 20) add(new Float32Array(Math.min(expected - total, SAMPLE_RATE * 600)));

      const channels: Float32Array[] = [];
      for (let c = 0; c < buffer.numberOfChannels; c++) channels.push(buffer.getChannelData(c));
      add(resampler.push(mixToMono(channels)));
      if (duration > 0) onProgress?.(Math.min(1, (timestamp + len) / duration));
    }
    if (resampler) add(resampler.flush());
    if (total === 0) throw NO_AUDIO;
    onProgress?.(1);
    return { pcm: concat(pieces, total), seconds: total / SAMPLE_RATE };
  } finally {
    (input as { dispose?: () => void }).dispose?.();
  }
}

/** Fallback: the browser decodes the whole file at once, already at 16 kHz. */
async function decodeWhole(source: Blob, { signal, onProgress }: DecodeOptions): Promise<Decoded> {
  if (source.size > MAX_FALLBACK_DECODE_BYTES) throw new DecodeError(messages.tooBig, messages.tooBigHint);
  const Ctx = globalThis.AudioContext ?? (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) throw UNREADABLE;
  const ctx = new Ctx({ sampleRate: SAMPLE_RATE });
  try {
    const bytes = await source.arrayBuffer();
    signal?.throwIfAborted();
    const decoded = await ctx.decodeAudioData(bytes);
    if (decoded.duration > MAX_AUDIO_SECONDS) throw new DecodeError(messages.tooLong(decoded.duration / 60), messages.tooLongHint);
    const channels: Float32Array[] = [];
    for (let c = 0; c < decoded.numberOfChannels; c++) channels.push(decoded.getChannelData(c));
    const mono = mixToMono(channels);
    const pcm = decoded.sampleRate === SAMPLE_RATE ? mono.slice() : (() => {
      const r = new StreamResampler(decoded.sampleRate, SAMPLE_RATE);
      const a = r.push(mono).slice();
      const b = r.flush();
      return concat([a, b], a.length + b.length);
    })();
    if (pcm.length === 0) throw NO_AUDIO;
    onProgress?.(1);
    return { pcm, seconds: pcm.length / SAMPLE_RATE };
  } catch (err) {
    if (err instanceof DecodeError || signal?.aborted) throw err;
    throw UNREADABLE;
  } finally {
    void ctx.close();
  }
}
