import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { chooseVariant, detectDevice, type DeviceInfo } from '../lib/models/device.ts';
import { modelManager, SizeMismatchError, type DownloadProgress } from '../lib/models/manager.ts';
import type { ModelEntry, ModelVariant } from '../lib/models/registry.ts';
import { createWakeLock } from '../lib/wake-lock.ts';

export function useDevice(): DeviceInfo | null {
  const [info, setInfo] = useState<DeviceInfo | null>(null);
  useEffect(() => {
    let alive = true;
    void detectDevice().then((d) => alive && setInfo(d));
    return () => {
      alive = false;
    };
  }, []);
  return info;
}

export type ModelState =
  | { kind: 'checking' }
  | { kind: 'needs-consent'; bytesCached: number }
  | { kind: 'downloading'; progress: DownloadProgress }
  | { kind: 'ready' }
  | { kind: 'error'; message: string; hint: string };

/**
 * Tracks whether a model variant is on this device and drives its download.
 * Never downloads on its own: `start()` must be called from a user action.
 */
export function useModel(model: ModelEntry | null, device: DeviceInfo | null, forceVariant?: ModelVariant['id']) {
  const forced = forceVariant && model ? model.variants.find((v) => v.id === forceVariant) : undefined;
  const variant: ModelVariant | null = model && device ? (forced ?? chooseVariant(model, device)) : null;
  const [state, setState] = useState<ModelState>({ kind: 'checking' });
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!model || !variant) return;
    let alive = true;
    setState({ kind: 'checking' });
    modelManager()
      .status(model, variant)
      .then((s) => {
        if (!alive) return;
        setState(s.state === 'downloaded' ? { kind: 'ready' } : { kind: 'needs-consent', bytesCached: s.bytesCached });
      })
      .catch(() => alive && setState({ kind: 'needs-consent', bytesCached: 0 }));
    return () => {
      alive = false;
    };
  }, [model?.id, variant?.id]);

  const start = useCallback(async () => {
    if (!model || !variant) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setState({ kind: 'downloading', progress: { loaded: 0, total: 0, file: '' } });
    // Keep a phone's screen on during a long download; it's released when done.
    const wake = createWakeLock();
    void wake.acquire();
    try {
      await modelManager().download(model, variant, {
        signal: controller.signal,
        onProgress: (progress) => setState({ kind: 'downloading', progress }),
      });
      setState({ kind: 'ready' });
    } catch (err) {
      if (controller.signal.aborted) {
        const s = await modelManager().status(model, variant);
        setState({ kind: 'needs-consent', bytesCached: s.bytesCached });
      } else if (err instanceof SizeMismatchError) {
        setState({
          kind: 'error',
          message: `A model file was a different size than expected (${err.file}).`,
          hint: 'The model may have been updated on Hugging Face. Please let us know; meanwhile, try a different model tier.',
        });
      } else if (err instanceof DOMException && err.name === 'QuotaExceededError') {
        setState({
          kind: 'error',
          message: 'Your browser ran out of storage space for the model.',
          hint: 'Free up space on this device, or delete other downloaded models in Settings, then try again.',
        });
      } else {
        setState({
          kind: 'error',
          message: 'The download stopped before it finished.',
          hint: 'Check your internet connection and press Download again. Parts already downloaded are kept.',
        });
      }
    } finally {
      abortRef.current = null;
      wake.dispose();
    }
  }, [model?.id, variant?.id]);

  const cancel = useCallback(() => abortRef.current?.abort(), []);

  useEffect(() => () => abortRef.current?.abort(), []);

  return { variant, state, start, cancel };
}
