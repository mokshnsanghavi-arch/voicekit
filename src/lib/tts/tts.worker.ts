/// <reference lib="webworker" />
import { KokoroTTS } from 'kokoro-js';
import { plainest } from '../text/speakable.ts';
import { serve } from '../workers/host.ts';
import { configureOnnx } from '../workers/onnx-env.ts';
import type { FromWorker, Port, ToWorker } from '../workers/protocol.ts';
import type { TtsSpec } from './spec.ts';

/**
 * Read Aloud worker: loads Kokoro once, then turns one segment of text into
 * audio per `run` job. The page decides what to generate and when; jobs run
 * one at a time, and queued jobs can be cancelled.
 */
const { threads } = configureOnnx();
let tts: KokoroTTS | null = null;
let loaded: TtsSpec['load'] | null = null;

serve<TtsSpec>(self as unknown as Port<ToWorker<TtsSpec>, FromWorker<TtsSpec>>, {
  async load(p, ctx) {
    if (!tts || loaded?.device !== p.device || loaded.dtype !== p.dtype) {
      ctx.progress('loading', 0, 1);
      // The model manager has already put every file in the browser cache,
      // so this reads from the cache and doesn't touch the network.
      tts = await KokoroTTS.from_pretrained(p.repo, {
        dtype: p.dtype as 'fp32' | 'fp16' | 'q8' | 'q4' | 'q4f16',
        device: p.device,
      });
      loaded = p;
      ctx.progress('loading', 1, 1);
    }
    return { device: p.device, dtype: p.dtype, threads };
  },

  async run(p, ctx) {
    if (!tts) throw new Error('The voice model is not loaded yet.');
    ctx.signal.throwIfAborted();
    const voice = p.voice as keyof KokoroTTS['voices'];
    // Hard ceiling: the page already keeps segments short, this protects the phonemizer from a stray huge one.
    const text = p.text.length > MAX_CHARS ? p.text.slice(0, MAX_CHARS) : p.text;
    let audio;
    try {
      audio = await tts.generate(text, { voice, speed: p.speed });
    } catch (err) {
      // One odd sentence (symbols, a strange script) must not end the whole session:
      // retry with plain text, and if that fails too, skip it with a short pause.
      ctx.signal.throwIfAborted();
      const fallback = plainest(text);
      if (!fallback) return silent();
      try {
        audio = await tts.generate(fallback, { voice, speed: p.speed });
      } catch {
        console.warn('Skipped a sentence the voice model could not read:', err);
        return silent();
      }
    }
    const pcm = audio.audio as Float32Array;
    return { result: { pcm, sampleRate: audio.sampling_rate }, transfer: [pcm.buffer] };
  },
});

const MAX_CHARS = 600;

function silent() {
  const pcm = new Float32Array(24_000 * 0.3);
  return { result: { pcm, sampleRate: 24_000 }, transfer: [pcm.buffer] };
}
