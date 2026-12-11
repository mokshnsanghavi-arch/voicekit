import { useEffect, useState } from 'preact/hooks';
import type { ModelEntry, ModelVariant } from '../lib/models/registry.ts';
import { createSttWorker, type SttSpec } from '../lib/stt/spec.ts';
import { JobError, WorkerClient } from '../lib/workers/client.ts';

export type SttStatus =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'ready'; client: WorkerClient<SttSpec>; device: string }
  | { kind: 'error'; message: string; hint: string };

/**
 * Starts the Transcribe worker and loads Whisper into it once the model files
 * are on the device. Pass a null variant to keep the worker stopped.
 */
export function useSttWorker(model: ModelEntry | null, variant: ModelVariant | null): SttStatus {
  const [status, setStatus] = useState<SttStatus>({ kind: 'idle' });

  useEffect(() => {
    if (!model || !variant) return;
    let alive = true;
    const client = WorkerClient.fromWorker<SttSpec>(createSttWorker());
    setStatus({ kind: 'loading' });
    client
      .load({ repo: model.repo, device: variant.device, dtype: variant.dtype as string | Record<string, string> }).promise
      .then(() => alive && setStatus({ kind: 'ready', client, device: variant.device }))
      .catch((err: unknown) => {
        if (!alive) return;
        const detail = err instanceof JobError ? err.detail : null;
        setStatus({
          kind: 'error',
          message: detail?.message ?? 'The speech model could not be started.',
          hint:
            detail?.hint ??
            (variant.device === 'webgpu'
              ? 'Your graphics card may not support this. Reload the page and pick the Fast model.'
              : 'Reload the page and try again.'),
        });
      });
    return () => {
      alive = false;
      client.terminate();
      setStatus({ kind: 'idle' });
    };
  }, [model?.id, variant?.id]);

  return status;
}
