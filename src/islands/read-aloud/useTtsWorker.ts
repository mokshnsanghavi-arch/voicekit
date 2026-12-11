import { useEffect, useRef, useState } from 'preact/hooks';
import type { ModelEntry, ModelVariant } from '../../lib/models/registry.ts';
import { createTtsWorker, type TtsSpec } from '../../lib/tts/spec.ts';
import { JobError, WorkerClient } from '../../lib/workers/client.ts';

/** Sentences generated before the voice worker is replaced by a fresh one. */
const RECYCLE_AFTER = 25;

export type TtsStatus =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'ready'; client: WorkerClient<TtsSpec>; device: string }
  | { kind: 'error'; message: string; hint: string; device: string };

/**
 * Starts the Read Aloud worker and loads Kokoro into it once the model files
 * are on the device. Pass null to keep (or put) the worker idle.
 */
export function useTtsWorker(model: ModelEntry, variant: ModelVariant | null): TtsStatus {
  const [status, setStatus] = useState<TtsStatus>({ kind: 'idle' });
  const clientRef = useRef<WorkerClient<TtsSpec> | null>(null);

  useEffect(() => {
    if (!variant) return;
    let alive = true;
    const client = WorkerClient.fromWorker<TtsSpec>(createTtsWorker());
    clientRef.current = client;
    setStatus({ kind: 'loading' });
    const dtype = typeof variant.dtype === 'string' ? variant.dtype : 'q8';
    // Swap in a fresh worker every so often so memory doesn't pile up over a long reading session.
    client.enableRecycling({ every: RECYCLE_AFTER, create: createTtsWorker, load: { repo: model.repo, device: variant.device, dtype } });
    client
      .load({ repo: model.repo, device: variant.device, dtype }).promise
      .then(() => alive && setStatus({ kind: 'ready', client, device: variant.device }))
      .catch((err: unknown) => {
        if (!alive) return;
        const detail = err instanceof JobError ? err.detail : null;
        setStatus({
          kind: 'error',
          device: variant.device,
          message: detail?.message ?? 'The voice model could not be started.',
          hint: detail?.hint ?? 'Reload the page and try again.',
        });
      });
    return () => {
      alive = false;
      client.terminate();
      clientRef.current = null;
      setStatus({ kind: 'idle' });
    };
  }, [model.id, variant?.id]);

  return status;
}
