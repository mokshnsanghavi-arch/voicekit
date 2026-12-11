import { openDB, type DBSchema, type IDBPDatabase } from 'idb';

/**
 * One IndexedDB database for the whole site. All stores are created in v1 so
 * later milestones (and later tools) don't need a migration to start using them.
 */
export interface DownloadRecord {
  /** `${modelId}:${variantId}` */
  key: string;
  modelId: string;
  variantId: string;
  bytes: number;
  completedAt: number;
}

/** Read Aloud: where the listener stopped, per document. */
export interface ListeningPosition {
  docId: string;
  title: string;
  sentenceIndex: number;
  sentenceCount: number;
  /** The sentence itself, so the position can be found again if the text was edited. */
  sentenceText: string;
  voice: string;
  speed: number;
  updatedAt: number;
}

/** A long job (transcription, audio export) saved as it goes, so it can resume. */
export interface JobRecord<TPartial = unknown> {
  jobId: string;
  tool: string;
  /** Fingerprint of the input (name + size + lastModified, or a text hash). */
  inputKey: string;
  settings: Record<string, unknown>;
  /** Pieces finished so far, in order. */
  partials: TPartial[];
  totalPieces: number | null;
  status: 'running' | 'paused' | 'done' | 'failed';
  updatedAt: number;
}

/** One finished piece of a long job (e.g. one sentence of exported audio), stored separately so saving is cheap. */
export interface ChunkRecord {
  /** `${jobId}:${index padded to 6 digits}` so keys sort in order. */
  key: string;
  jobId: string;
  index: number;
  data: ArrayBuffer;
}

export const chunkKey = (jobId: string, index: number) => `${jobId}:${String(index).padStart(6, '0')}`;

export interface TranscriptRecord {
  id: string;
  title: string;
  createdAt: number;
  durationSec: number;
  language: string;
  modelId: string;
  segments: { start: number; end: number; text: string }[];
}

interface AppDB extends DBSchema {
  downloads: { key: string; value: DownloadRecord };
  positions: { key: string; value: ListeningPosition; indexes: { updatedAt: number } };
  jobs: { key: string; value: JobRecord; indexes: { inputKey: string; tool: string } };
  transcripts: { key: string; value: TranscriptRecord; indexes: { createdAt: number } };
  chunks: { key: string; value: ChunkRecord; indexes: { jobId: string } };
  settings: { key: string; value: unknown };
}

export const DB_NAME = 'voice-tools';
const DB_VERSION = 2;

let dbPromise: Promise<IDBPDatabase<AppDB>> | null = null;

export function db(): Promise<IDBPDatabase<AppDB>> {
  dbPromise ??= openDB<AppDB>(DB_NAME, DB_VERSION, {
    upgrade(database, oldVersion) {
      if (oldVersion < 1) {
        database.createObjectStore('downloads', { keyPath: 'key' });
        const positions = database.createObjectStore('positions', { keyPath: 'docId' });
        positions.createIndex('updatedAt', 'updatedAt');
        const jobs = database.createObjectStore('jobs', { keyPath: 'jobId' });
        jobs.createIndex('inputKey', 'inputKey');
        jobs.createIndex('tool', 'tool');
        const transcripts = database.createObjectStore('transcripts', { keyPath: 'id' });
        transcripts.createIndex('createdAt', 'createdAt');
        database.createObjectStore('settings');
      }
      if (oldVersion < 2) {
        const chunks = database.createObjectStore('chunks', { keyPath: 'key' });
        chunks.createIndex('jobId', 'jobId');
      }
    },
  });
  return dbPromise;
}

export async function getSetting<T>(key: string): Promise<T | undefined> {
  return (await (await db()).get('settings', key)) as T | undefined;
}

export async function setSetting(key: string, value: unknown): Promise<void> {
  await (await db()).put('settings', value, key);
}
