import { chunkKey, db, type ChunkRecord, type JobRecord } from '../storage/db.ts';
import type { ReadDoc } from '../text/segment.ts';
import { toSpeakable } from '../text/speakable.ts';
import type { WorkerClient } from '../workers/client.ts';
import type { TtsSpec } from './spec.ts';
import { SAMPLE_RATE, silence, toInt16, wavHeader } from './wav.ts';

export type ExportFormat = 'mp3' | 'wav';

export interface ExportRequest {
  doc: ReadDoc;
  docId: string;
  title: string;
  voice: string;
  format: ExportFormat;
  /** One file per chapter (EPUBs and documents with "# " chapters). */
  perChapter: boolean;
}

export interface ExportFile {
  name: string;
  blob: Blob;
}

export interface ExportProgress {
  done: number;
  total: number;
  stage: 'generating' | 'encoding';
}

/** Identifies an export so an interrupted one can be resumed with the same settings. */
export function exportJobId(r: Pick<ExportRequest, 'docId' | 'voice' | 'doc'>): string {
  // Segment count guards against resuming after the text was edited.
  return `export:${r.docId}:${r.voice}:${r.doc.segments.length}`;
}

export async function exportStatus(r: Pick<ExportRequest, 'docId' | 'voice' | 'doc'>): Promise<{ done: number; total: number } | null> {
  try {
    const job = await (await db()).get('jobs', exportJobId(r));
    if (!job || job.status === 'done') return null;
    const done = await (await db()).countFromIndex('chunks', 'jobId', job.jobId);
    return { done, total: job.totalPieces ?? r.doc.segments.length };
  } catch {
    return null;
  }
}

/**
 * Generate audio for every segment, saving each one to IndexedDB as it's made
 * (so a reload or crash resumes rather than restarting), then assemble the
 * file(s). The audio is generated at normal speed; the WAV/MP3 is 24 kHz mono.
 */
export async function runExport(
  r: ExportRequest,
  client: WorkerClient<TtsSpec>,
  opts: { signal: AbortSignal; onProgress: (p: ExportProgress) => void },
): Promise<ExportFile[]> {
  const database = await db();
  const jobId = exportJobId(r);
  const total = r.doc.segments.length;
  const existing = await database.get('jobs', jobId);
  const job: JobRecord = existing ?? {
    jobId,
    tool: 'read-aloud-export',
    inputKey: r.docId,
    settings: { voice: r.voice },
    partials: [],
    totalPieces: total,
    status: 'running',
    updatedAt: Date.now(),
  };
  await database.put('jobs', { ...job, status: 'running', updatedAt: Date.now() });

  const doneKeys = new Set(await database.getAllKeysFromIndex('chunks', 'jobId', jobId));
  let done = doneKeys.size;
  opts.onProgress({ done, total, stage: 'generating' });

  for (const seg of r.doc.segments) {
    const key = chunkKey(jobId, seg.i);
    if (doneKeys.has(key)) continue;
    opts.signal.throwIfAborted();
    const running = client.run({ text: toSpeakable(seg.text), voice: r.voice, speed: 1 });
    const onAbort = () => running.cancel();
    opts.signal.addEventListener('abort', onAbort, { once: true });
    let pcm: Float32Array;
    try {
      pcm = (await running.promise).pcm;
    } finally {
      opts.signal.removeEventListener('abort', onAbort);
    }
    const audio = toInt16(pcm);
    const pause = silence(seg.pauseAfterMs);
    const joined = new Int16Array(audio.length + pause.length);
    joined.set(audio);
    await database.put('chunks', { key, jobId, index: seg.i, data: joined.buffer });
    done++;
    opts.onProgress({ done, total, stage: 'generating' });
  }

  // Assemble: one file for the whole document, or one per chapter.
  const groups =
    r.perChapter && r.doc.chapters.length > 1
      ? r.doc.chapters.map((c, n) => ({ name: `${r.title} - ${String(n + 1).padStart(2, '0')} ${c.title}`, first: c.first, last: c.last }))
      : [{ name: r.title, first: 0, last: total - 1 }];

  const files: ExportFile[] = [];
  let encoded = 0;
  for (const g of groups) {
    opts.signal.throwIfAborted();
    const range = IDBKeyRange.bound(chunkKey(jobId, g.first), chunkKey(jobId, g.last));
    const blob = r.format === 'wav' ? await assembleWav(range) : await encodeMp3(range, opts.signal);
    files.push({ name: `${safeFileName(g.name)}.${r.format}`, blob });
    encoded += g.last - g.first + 1;
    opts.onProgress({ done: encoded, total, stage: 'encoding' });
  }

  // Done: the files are in memory for the user to save; free the stored pieces.
  await database.delete('chunks', IDBKeyRange.bound(`${jobId}:`, `${jobId}:￿`));
  await database.delete('jobs', jobId);
  return files;
}

export async function discardExport(r: Pick<ExportRequest, 'docId' | 'voice' | 'doc'>): Promise<void> {
  const database = await db();
  const jobId = exportJobId(r);
  await database.delete('chunks', IDBKeyRange.bound(`${jobId}:`, `${jobId}:￿`));
  await database.delete('jobs', jobId);
}

/**
 * Read stored chunks in order, a batch at a time, so a long chapter never has
 * to be held in memory all at once.
 */
async function* readChunks(range: IDBKeyRange, batch = 200): AsyncGenerator<Int16Array[]> {
  const database = await db();
  let lower: IDBKeyRange | null = range;
  while (lower) {
    const values: ChunkRecord[] = await database.getAll('chunks', lower, batch);
    if (values.length === 0) return;
    yield values.map((v) => new Int16Array(v.data));
    const lastKey = values.at(-1)?.key;
    lower = values.length < batch || !lastKey ? null : IDBKeyRange.bound(lastKey, range.upper as string, true, false);
  }
}

async function assembleWav(range: IDBKeyRange): Promise<Blob> {
  const parts: Blob[] = [];
  let bytes = 0;
  for await (const chunks of readChunks(range)) {
    // Each batch becomes a Blob, which the browser may keep on disk instead of in memory.
    parts.push(new Blob(chunks.map((c) => c.buffer as ArrayBuffer)));
    bytes += chunks.reduce((n, c) => n + c.byteLength, 0);
  }
  return new Blob([wavHeader(bytes), ...parts], { type: 'audio/wav' });
}

let mp3Registered: Promise<void> | null = null;

/**
 * MP3 encoding uses Mediabunny with its LAME encoder extension, which runs
 * the encoder in its own Web Worker (WASM), so the page stays responsive.
 */
async function encodeMp3(range: IDBKeyRange, signal: AbortSignal): Promise<Blob> {
  const mb = await import('mediabunny');
  mp3Registered ??= (async () => {
    if (!(await mb.canEncodeAudio('mp3'))) {
      const { registerMp3Encoder } = await import('@mediabunny/mp3-encoder');
      registerMp3Encoder();
    }
  })();
  await mp3Registered;

  const output = new mb.Output({ format: new mb.Mp3OutputFormat(), target: new mb.BufferTarget() });
  const source = new mb.AudioSampleSource({ codec: 'mp3', bitrate: 64_000 });
  output.addAudioTrack(source);
  await output.start();
  let timestamp = 0;
  for await (const chunks of readChunks(range)) {
    for (const c of chunks) {
      if (signal.aborted) {
        await output.cancel();
        signal.throwIfAborted();
      }
      if (c.length === 0) continue;
      const sample = new mb.AudioSample({ data: c, format: 's16', numberOfChannels: 1, sampleRate: SAMPLE_RATE, timestamp });
      await source.add(sample);
      sample.close();
      timestamp += c.length / SAMPLE_RATE;
    }
  }
  await output.finalize();
  const buffer = output.target.buffer;
  if (!buffer) throw new Error('MP3 encoding produced no data.');
  return new Blob([buffer], { type: 'audio/mpeg' });
}

/** File names: letters, digits, spaces and . _ - only. */
export function safeFileName(s: string): string {
  return (
    s
      .normalize('NFC')
      .replace(/[^\p{L}\p{M}\p{N} ._-]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120) || 'audio'
  );
}
