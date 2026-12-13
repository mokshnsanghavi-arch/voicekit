import { chunkKey, db, type ChunkRecord } from '../storage/db.ts';
import { audioJobId, clearAudio, estimateSeconds, readySet, recordGenTime, storeSentence } from './audio-cache.ts';
import { setExportRunning } from './background.ts';
import type { ReadDoc } from '../text/segment.ts';
import { toSpeakable } from '../text/speakable.ts';
import type { WorkerClient } from '../workers/client.ts';
import type { TtsSpec } from './spec.ts';
import { SAMPLE_RATE, wavHeader } from './wav.ts';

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

export interface AudioStatus {
  /** Sentences whose audio is already stored. */
  done: number;
  total: number;
  /** Rough seconds to make the rest, once a sentence has been timed on this device. */
  secondsLeft: number | null;
}

/** How much of the document's audio is already made (by listening, background preparation or an earlier export). */
export async function exportStatus(r: Pick<ExportRequest, 'docId' | 'voice' | 'doc'>): Promise<AudioStatus> {
  const ready = await readySet(audioJobId(r.docId, r.voice));
  const total = r.doc.segments.length;
  const done = r.doc.segments.reduce((n, s) => n + (ready.has(s.i) ? 1 : 0), 0);
  return { done, total, secondsLeft: estimateSeconds(total - done) };
}

/**
 * Make any sentences that are still missing (each is stored as it's made, so a
 * reload or crash resumes rather than restarting), then join and encode the
 * file(s). The audio is generated at normal speed; the WAV/MP3 is 24 kHz mono.
 * Stored sentences are kept afterwards, so saving again (or in the other format)
 * only re-encodes.
 */
export async function runExport(
  r: ExportRequest,
  client: Pick<WorkerClient<TtsSpec>, 'run'>,
  opts: { signal: AbortSignal; onProgress: (p: ExportProgress) => void },
): Promise<ExportFile[]> {
  const jobId = audioJobId(r.docId, r.voice);
  const total = r.doc.segments.length;
  const ready = await readySet(jobId);
  let done = r.doc.segments.reduce((n, s) => n + (ready.has(s.i) ? 1 : 0), 0);
  opts.onProgress({ done, total, stage: 'generating' });

  setExportRunning(true);
  try {
    for (const seg of r.doc.segments) {
      if (ready.has(seg.i)) continue;
      opts.signal.throwIfAborted();
      const started = performance.now();
      const running = client.run({ text: toSpeakable(seg.text), voice: r.voice, speed: 1 });
      const onAbort = () => running.cancel();
      opts.signal.addEventListener('abort', onAbort, { once: true });
      let pcm: Float32Array;
      try {
        pcm = (await running.promise).pcm;
      } finally {
        opts.signal.removeEventListener('abort', onAbort);
      }
      recordGenTime((performance.now() - started) / 1000);
      await storeSentence(r.docId, r.voice, seg, pcm);
      if (!ready.has(seg.i)) throw new Error('Storage is unavailable, so the audio file cannot be assembled.');
      done++;
      opts.onProgress({ done, total, stage: 'generating' });
    }
  } finally {
    setExportRunning(false);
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
  return files;
}

/** "Start over": forget every stored sentence for this document and voice. */
export async function discardExport(r: Pick<ExportRequest, 'docId' | 'voice'>): Promise<void> {
  await clearAudio(r.docId, r.voice);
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
