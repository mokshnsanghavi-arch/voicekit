import { chunkKey, db } from '../storage/db.ts';
import type { Segment } from '../text/segment.ts';
import { silence, toInt16 } from './wav.ts';

/**
 * Sentence audio shared by listening, background preparation and "Save audio".
 *
 * Every sentence the voice makes is stored once, per document and voice, in the
 * same format the export joins into a file: 16-bit samples with the sentence's
 * pause already added. Listening therefore fills the export as it goes, and an
 * export of text that was already heard only has to encode the file.
 *
 * The document id comes from the text (or the file's name, size and date), so
 * edited text gets a new id and never reuses old audio.
 */

export const AUDIO_TOOL = 'read-aloud-audio';
/** Stored audio older than this is deleted the next time the page opens. */
export const KEEP_MS = 24 * 60 * 60 * 1000;
/** Most documents whose audio is kept; the least recently used go first. */
export const KEEP_JOBS = 3;

export const audioJobId = (docId: string, voice: string): string => `audio:${docId}:${voice}`;

/** Indexes of sentences already stored, per job. Filled from the database once, then kept in step. */
const known = new Map<string, Promise<Set<number>>>();
const listeners = new Set<() => void>();

/** Called whenever a sentence is stored or audio is cleared. */
export function onAudioChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
const changed = () => listeners.forEach((fn) => fn());

let pruned: Promise<void> | null = null;

/** Delete stale audio once per page load: anything past KEEP_MS, and all but the KEEP_JOBS most recent documents. */
export function pruneOldAudio(now = Date.now()): Promise<void> {
  pruned ??= (async () => {
    try {
      const database = await db();
      const jobs = (await database.getAll('jobs')).filter((j) => j.tool === AUDIO_TOOL || j.tool === 'read-aloud-export');
      jobs.sort((a, b) => b.updatedAt - a.updatedAt);
      const stale = jobs.filter((j, n) => j.tool !== AUDIO_TOOL || n >= KEEP_JOBS || now - j.updatedAt > KEEP_MS);
      for (const j of stale) await deleteJob(j.jobId);
    } catch {
      /* Storage unavailable: nothing to prune. */
    }
  })();
  return pruned;
}

async function deleteJob(jobId: string): Promise<void> {
  const database = await db();
  await database.delete('chunks', IDBKeyRange.bound(`${jobId}:`, `${jobId}:￿`));
  await database.delete('jobs', jobId);
  known.delete(jobId);
}

export function readySet(jobId: string): Promise<Set<number>> {
  let p = known.get(jobId);
  if (!p) {
    p = (async () => {
      try {
        await pruneOldAudio();
        const keys = await (await db()).getAllKeysFromIndex('chunks', 'jobId', jobId);
        return new Set(keys.map((k) => Number(String(k).slice(jobId.length + 1))));
      } catch {
        return new Set<number>();
      }
    })();
    known.set(jobId, p);
  }
  return p;
}

const ensured = new Set<string>();

async function touchJob(jobId: string, docId: string, voice: string): Promise<void> {
  const database = await db();
  const now = Date.now();
  if (!ensured.has(jobId)) {
    ensured.add(jobId);
    const existing = await database.get('jobs', jobId);
    await database.put('jobs', {
      ...(existing ?? { jobId, tool: AUDIO_TOOL, inputKey: docId, settings: { voice }, partials: [], totalPieces: null }),
      status: 'running',
      updatedAt: now,
    });
  }
}

/** Store one sentence's audio (as the voice returned it). Failures are ignored: storage is a speed-up, not required. */
export async function storeSentence(docId: string, voice: string, seg: Segment, pcm: Float32Array | Int16Array): Promise<void> {
  const jobId = audioJobId(docId, voice);
  try {
    const set = await readySet(jobId);
    if (set.has(seg.i)) return;
    await touchJob(jobId, docId, voice);
    const audio = pcm instanceof Int16Array ? pcm : toInt16(pcm);
    const pause = silence(seg.pauseAfterMs);
    const joined = new Int16Array(audio.length + pause.length);
    joined.set(audio);
    await (await db()).put('chunks', { key: chunkKey(jobId, seg.i), jobId, index: seg.i, data: joined.buffer });
    set.add(seg.i);
    changed();
  } catch {
    /* Private browsing or a full disk: listening and exporting still work, just without reuse. */
  }
}

/** A stored sentence without its trailing pause (the player adds pauses itself), or null. */
export async function loadSentence(docId: string, voice: string, seg: Segment): Promise<Int16Array | null> {
  const jobId = audioJobId(docId, voice);
  try {
    if (!(await readySet(jobId)).has(seg.i)) return null;
    const rec = await (await db()).get('chunks', chunkKey(jobId, seg.i));
    if (!rec) return null;
    const all = new Int16Array(rec.data);
    const pause = silence(seg.pauseAfterMs).length;
    return all.subarray(0, Math.max(0, all.length - pause));
  } catch {
    return null;
  }
}

export async function clearAudio(docId: string, voice: string): Promise<void> {
  try {
    await deleteJob(audioJobId(docId, voice));
  } catch {
    /* ignore */
  }
  ensured.delete(audioJobId(docId, voice));
  changed();
}

// ---------------------------------------------------------------- timing, for "about N min left"

let avgSeconds: number | null = null;

/** Record how long one sentence took to make. */
export function recordGenTime(seconds: number): void {
  avgSeconds = avgSeconds === null ? seconds : avgSeconds * 0.8 + seconds * 0.2;
}

/** Estimated seconds to make `count` more sentences, or null before anything has been measured. */
export function estimateSeconds(count: number): number | null {
  return avgSeconds === null ? null : count * avgSeconds;
}

/** Test hook: forget in-memory state (the database is reset separately). */
export function resetAudioCacheForTests(): void {
  known.clear();
  ensured.clear();
  listeners.clear();
  pruned = null;
  avgSeconds = null;
}
