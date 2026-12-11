import type { Device } from '../models/registry.ts';

export interface Segment {
  /** Seconds from the start of the recording. */
  start: number;
  end: number;
  text: string;
}

/** Messages for the Transcribe worker (see src/lib/workers/protocol.ts). */
export interface SttSpec {
  load: { repo: string; device: Device; dtype: string | Record<string, string> };
  /** `pcm` is mono, 16 kHz, -1..1. It is transferred to the worker, not copied. */
  run: { pcm: Float32Array; language: string | null; translate: boolean };
  /** The segments found in one more piece of the audio. */
  partial: { segments: Segment[] };
  result: { segments: Segment[] };
}

export function createSttWorker(): Worker {
  return new Worker(new URL('./stt.worker.ts', import.meta.url), { type: 'module', name: 'transcribe' });
}
