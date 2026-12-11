import { useEffect, useRef, useState } from 'preact/hooks';
import { formatBytes } from '../../lib/models/registry.ts';
import type { ReadDoc } from '../../lib/text/segment.ts';
import { discardExport, exportStatus, runExport, type ExportFile, type ExportFormat, type ExportProgress } from '../../lib/tts/export.ts';
import type { TtsSpec } from '../../lib/tts/spec.ts';
import { createWakeLock } from '../../lib/wake-lock.ts';
import { JobCancelled, JobError, type WorkerClient } from '../../lib/workers/client.ts';

interface Props {
  doc: ReadDoc;
  docId: string;
  title: string;
  voice: string;
  client: WorkerClient<TtsSpec> | null;
  onClose: () => void;
}

/** Rough duration from character count (about 15 characters a second at normal speed). */
const estimateMinutes = (doc: ReadDoc) => Math.max(1, Math.round(doc.segments.reduce((n, s) => n + s.text.length, 0) / 15 / 60));

export function ExportPanel({ doc, docId, title, voice, client, onClose }: Props) {
  const [format, setFormat] = useState<ExportFormat>('mp3');
  const [perChapter, setPerChapter] = useState(doc.chapters.length > 1);
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [files, setFiles] = useState<{ name: string; url: string; size: number }[]>([]);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState<{ done: number; total: number } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const req = { doc, docId, voice };

  useEffect(() => {
    void exportStatus(req).then(setSaved);
    return () => {
      abortRef.current?.abort();
    };
  }, [docId, voice, doc]);

  useEffect(() => () => files.forEach((f) => URL.revokeObjectURL(f.url)), [files]);

  async function start() {
    if (!client) return;
    setError('');
    setFiles([]);
    const controller = new AbortController();
    abortRef.current = controller;
    const wake = createWakeLock();
    await wake.acquire();
    try {
      const out: ExportFile[] = await runExport({ doc, docId, title, voice, format, perChapter }, client, {
        signal: controller.signal,
        onProgress: setProgress,
      });
      setFiles(out.map((f) => ({ name: f.name, url: URL.createObjectURL(f.blob), size: f.blob.size })));
      setSaved(null);
    } catch (err) {
      if (controller.signal.aborted || err instanceof JobCancelled) {
        setSaved(await exportStatus(req));
      } else {
        setError(
          err instanceof JobError
            ? `${err.detail.message} ${err.detail.hint}`
            : "The audio file couldn't be finished. Your progress is saved; press the button again to continue.",
        );
        setSaved(await exportStatus(req));
      }
    } finally {
      abortRef.current = null;
      setProgress(null);
      wake.dispose();
    }
  }

  const running = progress !== null;
  const pct = progress ? Math.round((progress.done / Math.max(1, progress.total)) * 100) : 0;

  return (
    <section class="panel card" aria-labelledby="export-h">
      <div class="panel__head">
        <h2 id="export-h" class="panel__title">
          Save as an audio file
        </h2>
        <button type="button" class="btn btn--small" onClick={onClose} disabled={running}>
          Close
        </button>
      </div>

      {!client ? (
        <p class="small">Creating audio files uses the natural voice. Download the Kokoro model first, then come back here.</p>
      ) : (
        <>
          <p class="small muted">
            About {estimateMinutes(doc)} {estimateMinutes(doc) === 1 ? 'minute' : 'minutes'} of audio. It's made on this device, so it takes a while for long documents; keep this tab open.
            Your progress is saved as it goes.
          </p>
          <div class="options-row">
            <fieldset class="fieldset">
              <legend>Format</legend>
              <div class="segmented">
                <label class="segmented__opt">
                  <input type="radio" name="fmt" checked={format === 'mp3'} disabled={running} onChange={() => setFormat('mp3')} />
                  <span>MP3 (smaller)</span>
                </label>
                <label class="segmented__opt">
                  <input type="radio" name="fmt" checked={format === 'wav'} disabled={running} onChange={() => setFormat('wav')} />
                  <span>WAV</span>
                </label>
              </div>
            </fieldset>
            {doc.chapters.length > 1 && (
              <label class="check">
                <input type="checkbox" checked={perChapter} disabled={running} onChange={(e) => setPerChapter((e.currentTarget as HTMLInputElement).checked)} />
                One file per chapter ({doc.chapters.length})
              </label>
            )}
          </div>

          {!running && (
            <div class="tool__bar">
              <button type="button" class="btn btn--primary" onClick={start}>
                {saved ? `Continue (${saved.done} of ${saved.total} done)` : 'Create audio file'}
              </button>
              {saved && (
                <button
                  type="button"
                  class="btn"
                  onClick={async () => {
                    await discardExport(req);
                    setSaved(null);
                  }}
                >
                  Start over
                </button>
              )}
            </div>
          )}

          {running && progress && (
            <div class="model-card__progress">
              <progress max={progress.total} value={progress.done} aria-label="Creating audio" />
              <div class="model-card__row">
                <span class="small">
                  {progress.stage === 'generating' ? `Sentence ${progress.done} of ${progress.total}` : 'Putting the file together…'}
                </span>
                <button type="button" class="btn btn--small" onClick={() => abortRef.current?.abort()}>
                  Stop
                </button>
              </div>
              <span class="visually-hidden" aria-live="polite">
                {Math.floor(pct / 10) * 10}% done
              </span>
            </div>
          )}
        </>
      )}

      {error && (
        <p class="error-text" role="alert">
          {error}
        </p>
      )}

      {files.length > 0 && (
        <div role="status">
          <p>
            <strong>Ready.</strong> {files.length > 1 ? 'Save each file:' : 'Save your file:'}
          </p>
          <ul class="file-list">
            {files.map((f) => (
              <li key={f.url}>
                <a class="btn btn--small" href={f.url} download={f.name}>
                  Save {f.name}
                </a>{' '}
                <span class="small muted">{formatBytes(f.size)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
