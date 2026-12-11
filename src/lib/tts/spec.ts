import type { Device } from '../models/registry.ts';

/** Messages for the Read Aloud worker (see src/lib/workers/protocol.ts). */
export interface TtsSpec {
  load: { repo: string; device: Device; dtype: string };
  run: { text: string; voice: string; speed: number };
  partial: never;
  result: { pcm: Float32Array; sampleRate: number };
}

export function createTtsWorker(): Worker {
  return new Worker(new URL('./tts.worker.ts', import.meta.url), { type: 'module', name: 'read-aloud' });
}
