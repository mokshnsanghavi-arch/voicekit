import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../src/lib/storage/db.ts';
import type { ReadDoc, Segment } from '../../src/lib/text/segment.ts';
import {
  audioJobId,
  clearAudio,
  estimateSeconds,
  KEEP_JOBS,
  KEEP_MS,
  loadSentence,
  pruneOldAudio,
  readySet,
  recordGenTime,
  resetAudioCacheForTests,
  storeSentence,
} from '../../src/lib/tts/audio-cache.ts';
import { BackgroundRenderer, nextMissing } from '../../src/lib/tts/background.ts';
import { exportStatus, runExport } from '../../src/lib/tts/export.ts';
import { KokoroPlayer } from '../../src/lib/tts/player.ts';
import { SAMPLE_RATE, silence } from '../../src/lib/tts/wav.ts';

const segs = (n: number): Segment[] =>
  Array.from({ length: n }, (_, i) => ({ i, text: `Sentence number ${i}.`, block: 0, chapter: 0, pauseAfterMs: 200 }));

const docOf = (s: Segment[]): ReadDoc => ({ segments: s, blocks: [{ kind: 'paragraph', segments: s.map((x) => x.i) }], chapters: [{ title: 'All', first: 0, last: s.length - 1 }] });

function fakeClient() {
  const texts: string[] = [];
  return {
    texts,
    run: ({ text }: { text: string }) => {
      texts.push(text);
      return { promise: Promise.resolve({ pcm: new Float32Array(SAMPLE_RATE / 10).fill(0.1), sampleRate: SAMPLE_RATE }), cancel: vi.fn() };
    },
  };
}


async function wipe() {
  const database = await db();
  await database.clear('chunks');
  await database.clear('jobs');
  resetAudioCacheForTests();
}

describe('stored sentence audio', () => {
  beforeEach(wipe);

  it('stores a sentence once and reads it back without its pause', async () => {
    const [seg] = segs(1) as [Segment];
    const pcm = new Int16Array(2400).fill(7);
    await storeSentence('doc1', 'af_heart', seg, pcm);
    expect((await readySet(audioJobId('doc1', 'af_heart'))).has(0)).toBe(true);
    const back = await loadSentence('doc1', 'af_heart', seg);
    expect(back?.length).toBe(2400);
    // The stored chunk itself carries the pause, ready for the export.
    const rec = await (await db()).get('chunks', `${audioJobId('doc1', 'af_heart')}:000000`);
    expect(new Int16Array(rec!.data).length).toBe(2400 + silence(200).length);
  });

  it('keeps voices apart, and clearing removes only that voice', async () => {
    const [seg] = segs(1) as [Segment];
    await storeSentence('doc1', 'af_heart', seg, new Int16Array(10));
    await storeSentence('doc1', 'am_michael', seg, new Int16Array(10));
    await clearAudio('doc1', 'af_heart');
    expect(await loadSentence('doc1', 'af_heart', seg)).toBeNull();
    expect(await loadSentence('doc1', 'am_michael', seg)).not.toBeNull();
  });

  it('deletes audio older than a day and keeps only the most recent documents', async () => {
    const database = await db();
    const now = Date.now();
    const job = (id: string, updatedAt: number) => ({ jobId: id, tool: 'read-aloud-audio', inputKey: id, settings: {}, partials: [], totalPieces: null, status: 'running' as const, updatedAt });
    await database.put('jobs', job('audio:old:v', now - KEEP_MS - 1));
    for (let k = 0; k < KEEP_JOBS + 1; k++) await database.put('jobs', job(`audio:d${k}:v`, now - k * 1000));
    await database.put('chunks', { key: 'audio:old:v:000000', jobId: 'audio:old:v', index: 0, data: new ArrayBuffer(2) });
    await pruneOldAudio(now);
    const left = (await database.getAll('jobs')).map((j) => j.jobId).sort();
    expect(left).toEqual(Array.from({ length: KEEP_JOBS }, (_, k) => `audio:d${k}:v`).sort());
    expect(await database.count('chunks')).toBe(0);
  });

  it('estimates time left from measured sentences', () => {
    expect(estimateSeconds(10)).toBeNull();
    recordGenTime(5);
    expect(estimateSeconds(10)).toBe(50);
  });
});

describe('background preparation', () => {
  beforeEach(wipe);

  it('picks the first missing sentence after the player, wrapping to the start', () => {
    const s = segs(6);
    expect(nextMissing(s, new Set([0, 1, 4, 5]), 4)?.i).toBe(2);
    expect(nextMissing(s, new Set([0, 1, 2, 3, 4, 5]), 0)).toBeNull();
  });

  it('makes every missing sentence, then stops', async () => {
    const s = segs(5);
    await storeSentence('doc2', 'af_heart', s[1]!, new Int16Array(10));
    const client = fakeClient();
    const finished = vi.fn();
    const bg = new BackgroundRenderer(client as never, {
      docId: 'doc2',
      voice: 'af_heart',
      segments: () => s,
      complete: () => true,
      player: () => ({ generating: false, windowEnd: 1 }),
      allowed: () => true,
      onFinished: finished,
    });
    bg.start();
    await vi.waitFor(() => expect(finished).toHaveBeenCalled());
    // Starts after the player's window (sentence 1), wraps round to 0, and skips the stored one.
    expect(client.texts).toEqual(['Sentence number 2.', 'Sentence number 3.', 'Sentence number 4.', 'Sentence number 0.']);
    expect((await readySet(audioJobId('doc2', 'af_heart'))).size).toBe(5);
  });

  it('waits while the player is generating', async () => {
    const client = fakeClient();
    const probe = { generating: true, windowEnd: 0 };
    const bg = new BackgroundRenderer(client as never, {
      docId: 'doc3', voice: 'v', segments: () => segs(3), complete: () => true, player: () => probe, allowed: () => true,
    });
    bg.start();
    await new Promise((r) => setTimeout(r, 50));
    expect(client.texts).toHaveLength(0);
    bg.stop();
  });
});

describe('export reuses stored sentences', () => {
  beforeEach(wipe);
  afterEach(() => vi.restoreAllMocks());

  it('only generates sentences that are missing, and keeps them for the next save', async () => {
    const s = segs(4);
    for (const seg of s.slice(0, 3)) await storeSentence('doc4', 'af_heart', seg, new Int16Array(100));
    const doc = docOf(s);
    expect((await exportStatus({ doc, docId: 'doc4', voice: 'af_heart' })).done).toBe(3);
    const client = fakeClient();
    const files = await runExport({ doc, docId: 'doc4', title: 'Test', voice: 'af_heart', format: 'wav', perChapter: false }, client as never, {
      signal: new AbortController().signal,
      onProgress: () => undefined,
    });
    expect(client.texts).toEqual(['Sentence number 3.']);
    expect(files[0]?.name).toBe('Test.wav');
    expect(files[0]!.blob.size).toBeGreaterThan(44);
    // Saving again makes nothing new.
    const again = fakeClient();
    await runExport({ doc, docId: 'doc4', title: 'Test', voice: 'af_heart', format: 'wav', perChapter: false }, again as never, {
      signal: new AbortController().signal,
      onProgress: () => undefined,
    });
    expect(again.texts).toHaveLength(0);
  });
});

describe('KokoroPlayer with a store', () => {
  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', () => 0);
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:x');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  class FakeAudio extends EventTarget {
    src = '';
    currentTime = 0;
    paused = true;
    ended = false;
    playbackRate = 1;
    defaultPlaybackRate = 1;
    play() {
      this.paused = false;
      queueMicrotask(() => this.dispatchEvent(new Event('playing')));
      return Promise.resolve();
    }
    pause() {
      this.paused = true;
    }
  }

  it('reads stored sentences back instead of generating them, and saves the ones it makes', async () => {
    const stored = new Map<number, Int16Array>([[0, new Int16Array(SAMPLE_RATE)], [1, new Int16Array(SAMPLE_RATE)]]);
    const saved: number[] = [];
    const store = {
      load: async (seg: Segment) => stored.get(seg.i) ?? null,
      save: (seg: Segment) => void saved.push(seg.i),
    };
    const client = fakeClient();
    const p = new KokoroPlayer(client as never, segs(3), new FakeAudio() as never, { onSegment: () => undefined, onState: () => undefined }, { voice: 'af_heart', rate: 1, store });
    p.play(0);
    await vi.waitFor(() => expect(saved).toEqual([2]));
    expect(client.texts).toEqual(['Sentence number 2.']);
    p.destroy();
  });
});
