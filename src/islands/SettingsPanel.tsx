import { useEffect, useState } from 'preact/hooks';
import { chooseTranscribeTier, describeVariant, chooseVariant } from '../lib/models/device.ts';
import { modelManager } from '../lib/models/manager.ts';
import { formatBytes, getModel, type ModelEntry } from '../lib/models/registry.ts';
import { useDevice } from './useModel.ts';
import './islands.css';

interface Row {
  model: ModelEntry;
  bytes: number;
  complete: boolean;
}

export default function SettingsPanel() {
  const device = useDevice();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [estimate, setEstimate] = useState<{ usage: number; quota: number; persisted: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');

  async function refresh() {
    const mm = modelManager();
    const [list, est] = await Promise.all([mm.listOnDevice(), mm.estimate()]);
    setRows(list);
    setEstimate(est);
  }

  useEffect(() => {
    void refresh();
  }, []);

  async function removeOne(model: ModelEntry) {
    if (!confirm(`Delete ${model.name} from this device? You can download it again later.`)) return;
    setBusy(true);
    await modelManager().remove(model);
    await refresh();
    setBusy(false);
    setStatus(`${model.name} deleted.`);
  }

  async function removeAll() {
    if (!confirm('Delete all downloaded models from this device? You can download them again later.')) return;
    setBusy(true);
    await modelManager().removeAll();
    await refresh();
    setBusy(false);
    setStatus('All models deleted.');
  }

  const tier = device ? chooseTranscribeTier(device) : null;
  const kokoro = getModel('kokoro-82m');

  return (
    <div class="settings">
      <section class="card" aria-labelledby="dl-heading">
        <h2 id="dl-heading" class="settings__h">Downloaded models</h2>
        {rows === null && <p class="muted">Checking storage…</p>}
        {rows && rows.length === 0 && <p class="muted">No models are stored on this device yet.</p>}
        {rows && rows.length > 0 && (
          <ul class="models-list">
            {rows.map((r) => (
              <li key={r.model.id}>
                <span>
                  <strong>{r.model.name}</strong>
                  <span class="small muted">
                    {' '}
                    · {formatBytes(r.bytes)}
                    {!r.complete && ' · partly downloaded'}
                  </span>
                </span>
                <button type="button" class="btn btn--small btn--danger" disabled={busy} onClick={() => removeOne(r.model)}>
                  Delete
                </button>
              </li>
            ))}
          </ul>
        )}
        {rows && rows.length > 0 && (
          <p>
            <button type="button" class="btn btn--danger" disabled={busy} onClick={removeAll}>
              Delete all models
            </button>
          </p>
        )}
        <p class="small" role="status" aria-live="polite">
          {status}
        </p>

        {estimate && (
          <div class="meter">
            <progress max={estimate.quota || 1} value={estimate.usage} aria-label="Storage used by this site" />
            <p class="small muted">
              This site uses {formatBytes(estimate.usage)} of the {formatBytes(estimate.quota)} your browser allows it.{' '}
              {estimate.persisted
                ? 'Your browser has agreed to keep these files even when space runs low.'
                : 'Your browser may clear these files if the device runs low on space.'}
            </p>
          </div>
        )}
      </section>

      <section class="card" aria-labelledby="dev-heading">
        <h2 id="dev-heading" class="settings__h">This device</h2>
        {!device && <p class="muted">Checking…</p>}
        {device && (
          <dl class="kv small">
            <dt>Type</dt>
            <dd>{device.platform === 'desktop' ? 'Computer' : device.platform === 'ios' ? 'iPhone or iPad' : 'Android'}</dd>
            <dt>Graphics chip</dt>
            <dd>Not used. Everything runs on the processor to keep memory use low.</dd>
            <dt>Memory</dt>
            <dd>{device.deviceMemoryGB ? `About ${device.deviceMemoryGB} GB` : 'Not reported by this browser'}</dd>
            <dt>Processor threads</dt>
            <dd>
              {device.cores}
              {device.crossOriginIsolated ? ' (multi-threaded models enabled)' : ' (models run on one thread)'}
            </dd>
            <dt>Transcribe default</dt>
            <dd>{tier?.reason}</dd>
            <dt>Read Aloud runs on</dt>
            <dd>{describeVariant(chooseVariant(kokoro, device))}</dd>
          </dl>
        )}
      </section>
    </div>
  );
}
