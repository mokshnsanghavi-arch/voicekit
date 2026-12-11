/// <reference lib="webworker" />
import { pipeline } from '@huggingface/transformers';
import { serve } from '../workers/host.ts';
import { configureOnnx } from '../workers/onnx-env.ts';
import type { FromWorker, Port, ToWorker } from '../workers/protocol.ts';
import { COOL_DOWN_MS } from '../guard/limits.ts';
import { planChunks, SAMPLE_RATE } from './chunks.ts';
import { cleanDegenerate, isDegenerate, normalizeSegments, splitLongSegments } from './format.ts';
import type { Segment, SttSpec } from './spec.ts';

/**
 * Transcribe worker. Loads Whisper once, then for each `run` job walks the
 * audio in pieces of at most 30 s: silent pieces are skipped, every other piece
 * goes through Whisper, and the new text is sent back straight away. Doing it
 * piece by piece (and in a worker) keeps the page responsive, shows text as it
 * appears, and lets Cancel stop within one piece.
 */
const { threads } = configureOnnx();

interface WhisperOutput {
  text: string;
  chunks?: { timestamp: [number, number | null]; text: string }[];
}
type Asr = (audio: Float32Array, options: Record<string, unknown>) => Promise<WhisperOutput | WhisperOutput[]>;

function toSegments(raw: WhisperOutput | WhisperOutput[], offset: number, length: number): Segment[] {
  const out = Array.isArray(raw) ? raw[0] : raw;
  const found: Segment[] = [];
  if (out?.chunks?.length) {
    for (const c of out.chunks) {
      const start = Math.min(length, Math.max(0, c.timestamp[0] ?? 0));
      const end = Math.min(length, Math.max(start, c.timestamp[1] ?? length));
      found.push({ start: offset + start, end: offset + end, text: c.text });
    }
  } else if (out?.text) {
    found.push({ start: offset, end: offset + length, text: out.text });
  }
  return found;
}

let asr: Asr | null = null;
let loadedKey = '';

serve<SttSpec>(self as unknown as Port<ToWorker<SttSpec>, FromWorker<SttSpec>>, {
  async load(p, ctx) {
    const key = `${p.repo}|${p.device}|${JSON.stringify(p.dtype)}`;
    if (!asr || loadedKey !== key) {
      ctx.progress('loading', 0, 1);
      const make = pipeline as unknown as (task: string, model: string, options: Record<string, unknown>) => Promise<unknown>;
      // The model manager already put every file in the browser cache, so this
      // reads from the cache and doesn't touch the network.
      asr = (await make('automatic-speech-recognition', p.repo, { device: p.device, dtype: p.dtype })) as Asr;
      loadedKey = key;
      ctx.progress('loading', 1, 1);
    }
    return { device: p.device, dtype: p.dtype, threads };
  },

  async run(p, ctx) {
    if (!asr) throw new Error('The speech model is not loaded yet.');
    const total = p.pcm.length / SAMPLE_RATE;
    const options: Record<string, unknown> = { return_timestamps: true, task: p.translate ? 'translate' : 'transcribe' };
    if (p.language) options['language'] = p.language;

    const all: Segment[] = [];
    for (const chunk of planChunks(p.pcm)) {
      ctx.signal.throwIfAborted();
      if (!chunk.silent) {
        const audio = p.pcm.slice(chunk.start, chunk.end);
        const offset = chunk.start / SAMPLE_RATE;
        const length = (chunk.end - chunk.start) / SAMPLE_RATE;
        // A piece can never need more than about this many tokens; the cap stops a stuck
        // decoder from running on (and slowing the page's work) for minutes.
        const capped = { ...options, max_new_tokens: Math.min(440, Math.ceil(length * 12) + 40) };
        let found = toSegments(await asr(audio, capped), offset, length);
        if (found.some((f) => isDegenerate(f.text))) {
          // Whisper got stuck. Try once more with repeats discouraged.
          found = toSegments(await asr(audio, { ...capped, no_repeat_ngram_size: 3, repetition_penalty: 1.15 }), offset, length);
        }
        found = found.map((f) => (isDegenerate(f.text) || f.text.includes('\uFFFD') ? { ...f, text: cleanDegenerate(f.text) } : f));
        const fresh = splitLongSegments(normalizeSegments(found));
        if (fresh.length) {
          all.push(...fresh);
          ctx.partial({ segments: fresh });
        }
      }
      ctx.progress('transcribing', chunk.end / SAMPLE_RATE, total);
      // Brief rest between pieces so the processor isn't pinned for the whole job.
      await new Promise((r) => setTimeout(r, COOL_DOWN_MS));
    }
    return { result: { segments: normalizeSegments(all) } };
  },
});
