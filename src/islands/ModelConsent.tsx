import type { ComponentChildren } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import './islands.css';
import { describeVariant } from '../lib/models/device.ts';
import { formatBytes, variantBytes, type ModelEntry, type ModelVariant } from '../lib/models/registry.ts';
import type { ModelState } from './useModel.ts';

interface Props {
  model: ModelEntry;
  variant: ModelVariant | null;
  state: ModelState;
  onStart: () => void;
  onCancel: () => void;
  /** Extra line under the title, e.g. why this tier was chosen. */
  reason?: string | undefined;
  /** Shown instead of the card once the model is ready. */
  children?: ComponentChildren;
}

const mb = (n: number) => (n / 1_000_000).toFixed(1);

/** The consent card → progress bar → ready flow for one model. */
export function ModelConsent({ model, variant, state, onStart, onCancel, reason, children }: Props) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const shown = !!variant && state.kind === 'needs-consent';
  // When the card first appears (after the user pressed the tool's main
  // button), bring it into view and move focus to it, so keyboard and screen
  // reader users land on the question being asked.
  useEffect(() => {
    if (!shown || !headingRef.current) return;
    headingRef.current.focus({ preventScroll: true });
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    headingRef.current.closest('section')?.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
  }, [shown]);

  if (!variant || state.kind === 'checking') {
    return (
      <div class="model-card card" aria-busy="true">
        <p class="muted small">Checking this device…</p>
      </div>
    );
  }
  if (state.kind === 'ready') return <>{children}</>;

  const total = variantBytes(variant);
  return (
    <section class="model-card card" aria-labelledby={`mc-${model.id}`}>
      <div class="model-card__head">
        <span class="icon-tile" aria-hidden="true">
          <svg viewBox="0 0 24 24">
            <path d="M12 4v11m0 0-4-4m4 4 4-4M5 19h14" />
          </svg>
        </span>
        <h3 id={`mc-${model.id}`} class="model-card__title" ref={headingRef} tabIndex={-1}>
          Download {model.name} ({formatBytes(total)})
        </h3>
      </div>
      {reason && <p class="model-card__reason small">{reason}</p>}
      <p class="small">
        {model.summary} It downloads once from Hugging Face and then stays on this device, so the tool works offline.
        Runs on your {describeVariant(variant)}.
      </p>

      {state.kind === 'needs-consent' && (
        <div class="model-card__actions">
          <button type="button" class="btn btn--primary" onClick={onStart}>
            {state.bytesCached > 0 ? `Resume download (${formatBytes(total - state.bytesCached)} left)` : `Download ${formatBytes(total)}`}
          </button>
          <span class="small muted">
            {model.license.id} license · <a href="/settings/">Manage storage</a>
          </span>
        </div>
      )}

      {state.kind === 'downloading' && (
        <div class="model-card__progress">
          <progress max={total} value={state.progress.loaded} aria-label={`Downloading ${model.name}`} />
          <div class="model-card__row">
            <span class="small">
              <strong>{Math.floor((state.progress.loaded / total) * 100)}%</strong> · {mb(state.progress.loaded)} MB of {mb(total)} MB
            </span>
            <span class="visually-hidden" aria-live="polite">
              {Math.floor((state.progress.loaded / total) * 10) * 10}% downloaded
            </span>
            <button type="button" class="btn btn--small" onClick={onCancel}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {state.kind === 'error' && (
        <div class="model-card__error" role="alert">
          <p>
            <strong>{state.message}</strong> {state.hint}
          </p>
          <button type="button" class="btn btn--primary" onClick={onStart}>
            Try again
          </button>
        </div>
      )}
    </section>
  );
}
