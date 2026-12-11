import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Segment } from '../../src/lib/text/segment.ts';
import { KokoroPlayer } from '../../src/lib/tts/player.ts';
import { SAMPLE_RATE } from '../../src/lib/tts/wav.ts';

/** A worker client whose jobs finish when the test says so. */
function fakeClient() {
  const calls: { text: string; resolve: (seconds?: number) => void }[] = [];
  const client = {
    run: ({ text }: { text: string }) => {
      let resolve!: (seconds?: number) => void;
      const promise = new Promise<{ pcm: Float32Array }>((res) => {
        resolve = (seconds = 2) => res({ pcm: new Float32Array(SAMPLE_RATE * seconds) });
      });
      calls.push({ text, resolve });
      return { promise, cancel: vi.fn() };
    },
  };
  return { client, calls };
}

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
  finish() {
    this.ended = true;
    this.dispatchEvent(new Event('ended'));
    this.ended = false;
  }
}

const segs = (n: number): Segment[] =>
  Array.from({ length: n }, (_, i) => ({ text: `Sentence number ${i}.`, start: i * 20, end: i * 20 + 19, pauseAfterMs: 200, i, block: 0, chapter: 0 }) as unknown as Segment);

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('KokoroPlayer prefetch', () => {
  let created: string[];
  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', () => 0);
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    created = [];
    let n = 0;
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      const u = `blob:test/${n++}`;
      created.push(u);
      return u;
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('starts preparing the next sentence as soon as the current one is ready, not when it finishes playing', async () => {
    const { client, calls } = fakeClient();
    const audio = new FakeAudio();
    const p = new KokoroPlayer(client as never, segs(20), audio as never, { onSegment: () => undefined, onState: () => undefined }, { voice: 'af_heart', rate: 1 });
    p.play(0);
    expect(calls).toHaveLength(1);
    calls[0]?.resolve();
    await tick();
    // Sentence 0 is playing (audio has not ended) and sentence 1 is already being generated.
    expect(audio.paused).toBe(false);
    expect(calls).toHaveLength(2);
    calls[1]?.resolve();
    await tick();
    expect(calls).toHaveLength(3);
    p.destroy();
  });

  it('stops generating once about 90 seconds of speech (about three blocks) is ready ahead, then continues as playback advances', async () => {
    const { client, calls } = fakeClient();
    const audio = new FakeAudio();
    const p = new KokoroPlayer(client as never, segs(60), audio as never, { onSegment: () => undefined, onState: () => undefined }, { voice: 'af_heart', rate: 1 });
    p.play(0);
    for (let i = 0; i < 40; i++) {
      calls[i]?.resolve(4); // each sentence is 4 s of speech
      await tick();
    }
    // Current sentence + about 22 sentences (90 s) ahead: roughly three blocks, never the whole document.
    expect(calls.length).toBeGreaterThanOrEqual(22);
    expect(calls.length).toBeLessThanOrEqual(26);
    p.destroy();
  });

  it('joins the next block while the current one plays, so the hand-over builds nothing new', async () => {
    const { client, calls } = fakeClient();
    const audio = new FakeAudio();
    const onSegment = vi.fn();
    const p = new KokoroPlayer(client as never, segs(30), audio as never, { onSegment, onState: () => undefined }, { voice: 'af_heart', rate: 1 });
    p.play(0);
    calls[0]?.resolve();
    await tick();
    // The first block is just sentence 0. Let the following sentences arrive while it plays.
    for (let i = 1; i < 5; i++) {
      calls[i]?.resolve();
      await tick();
    }
    const builtBefore = created.length;
    expect(builtBefore).toBeGreaterThanOrEqual(2); // block for 0, plus the prepared next block
    audio.finish(); // sentence 0 ends
    await tick();
    expect(created.length).toBe(builtBefore); // the prepared block was used as is
    expect(audio.src).toBe(created[created.length - 1]); // the most recently refreshed next block
    expect(onSegment).toHaveBeenCalledWith(1);
    p.destroy();
  });

  it('after running dry, waits until about 20 seconds are ready before carrying on', async () => {
    const { client, calls } = fakeClient();
    const audio = new FakeAudio();
    const states: string[] = [];
    const p = new KokoroPlayer(client as never, segs(40), audio as never, { onSegment: () => undefined, onState: (st) => states.push(st) }, { voice: 'af_heart', rate: 1 });
    p.play(0);
    calls[0]?.resolve(4);
    await tick(); // sentence 0 plays; sentence 1 is being generated but is not ready
    const srcBefore = audio.src;
    audio.finish(); // sentence 0 ends and nothing else is ready: playback ran dry
    await tick();
    expect(p.state).toBe('buffering');
    calls[1]?.resolve(4); // 4 s ready: not enough to resume
    await tick();
    expect(p.state).toBe('buffering');
    expect(audio.src).toBe(srcBefore);
    for (let i = 2; i < 6; i++) {
      calls[i]?.resolve(4);
      await tick();
    }
    // 20 s ready now: playback carries on
    expect(audio.src).not.toBe(srcBefore);
    expect(p.state).toBe('playing');
    p.destroy();
  });
});
