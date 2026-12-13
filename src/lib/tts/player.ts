import type { Segment } from '../text/segment.ts';
import { toSpeakable } from '../text/speakable.ts';
import { JobCancelled, JobError, type Job, type WorkerClient } from '../workers/client.ts';
import type { TtsSpec } from './spec.ts';
import { SAMPLE_RATE, silence, toInt16, wavBlob } from './wav.ts';

export type PlayerState = 'idle' | 'buffering' | 'playing' | 'paused' | 'ended' | 'error';

export interface PlayerEvents {
  onSegment(i: number): void;
  onState(state: PlayerState, message?: string): void;
}

/** What the UI needs from either engine (Kokoro or the browser's own voice). */
export interface Player {
  readonly kind: 'kokoro' | 'speech';
  readonly current: number;
  readonly state: PlayerState;
  play(from?: number): void;
  pause(): void;
  /** Jump to a segment. Keeps playing if it was playing (or if autoplay is true). */
  seek(i: number, autoplay?: boolean): void;
  setRate(rate: number): void;
  setVoice(voice: string): void;
  /** More segments were added to the (still growing) document, or it is now complete. */
  appended(): void;
  destroy(): void;
}

/** Where generated sentences are kept between listening and "Save audio" (see audio-cache.ts). */
export interface SentenceStore {
  save(seg: Segment, voice: string, pcm: Int16Array): void;
  load(seg: Segment, voice: string): Promise<Int16Array | null>;
  /** How long one sentence took to make, for time-left estimates. */
  timed?(seconds: number): void;
}

/**
 * Keep generating in the background until this much speech (in seconds of listening time)
 * is ready beyond the sentence being read, so the next sentence is always prepared
 * while the current one plays. A cap on sentences bounds memory for very short sentences.
 */
export const TARGET_AHEAD_SECONDS = 90;
/** About three playback blocks (MAX_BLOCK_VISIBLE sentences each) of sentences ready ahead. */
export const MAX_AHEAD_SEGMENTS = 26;
/**
 * When playback catches up with generation (the voice is making speech more slowly than it is spoken), wait until
 * this much speech is ready before carrying on. A few clear pauses read better than stopping on every sentence.
 */
export const REBUFFER_SECONDS = 20;
/** If one sentence takes longer than this to generate, tell the person instead of waiting forever. */
const STALL_MS = 60_000;
/** Most segments in one audio file while the page is visible. When hidden (screen locked), everything ready goes in. */
const MAX_BLOCK_VISIBLE = 8;

interface PlayBlock {
  start: number;
  end: number;
  /** Start time of each segment in the block, plus the block's end time. */
  offsets: number[];
  url: string;
}

/**
 * Streams Kokoro speech through a single <audio> element.
 *
 * - The worker generates one segment at a time, staying LOOKAHEAD segments ahead.
 * - Ready segments are joined (with short fades and natural pauses) into one
 *   WAV and played as a block, so playback within a block is seamless. Blocks
 *   always end at a sentence boundary, where there is a pause anyway.
 * - One <audio> element means lock-screen controls (Media Session) work, audio
 *   keeps playing with the screen locked, and speed changes keep the pitch
 *   (playbackRate + preservesPitch).
 */
export class KokoroPlayer implements Player {
  readonly kind = 'kokoro' as const;
  current = 0;
  state: PlayerState = 'idle';

  private ready = new Map<number, Int16Array>();
  private inflight: { index: number; job: Job<TtsSpec['result']> } | null = null;
  /** A stored sentence is being read back instead of generated. */
  private loading: number | null = null;
  private readonly store: SentenceStore | null;
  /** Bumped when the voice changes, so audio generated for the old voice is ignored. */
  private epoch = 0;
  private block: PlayBlock | null = null;
  /** The block that follows the playing one, already joined into a file so the hand-over is instant. */
  private next: PlayBlock | null = null;
  /** Playback ran out of ready speech and is waiting to get a little ahead again. */
  private rebuffering = false;
  private wantPlay = false;
  /** True while we swap the audio source and wait for it to start. */
  private switching = false;
  /** We paused the element ourselves; the "pause" event that follows isn't the user (or the lock screen) pausing. */
  private expectPause = false;
  private raf = 0;
  private rate: number;
  private voice: string;
  /** Index of the next segment when playback caught up with a document that is still being prepared. */
  private waitingForMore: number | null = null;
  private readonly complete: () => boolean;
  private readonly cleanup: (() => void)[] = [];

  constructor(
    private readonly client: WorkerClient<TtsSpec>,
    private readonly segments: Segment[],
    private readonly audio: HTMLAudioElement,
    private readonly ev: PlayerEvents,
    opts: { voice: string; rate: number; start?: number; complete?: () => boolean; store?: SentenceStore },
  ) {
    this.store = opts.store ?? null;
    this.complete = opts.complete ?? (() => true);
    this.voice = opts.voice;
    this.rate = opts.rate;
    this.current = opts.start ?? 0;
    setPreservesPitch(audio);

    const on = <K extends keyof HTMLMediaElementEventMap>(type: K, fn: (e: HTMLMediaElementEventMap[K]) => void) => {
      audio.addEventListener(type, fn);
      this.cleanup.push(() => audio.removeEventListener(type, fn));
    };
    on('ended', () => this.onEnded());
    on('timeupdate', () => this.tick());
    on('playing', () => {
      this.switching = false;
      this.setState('playing');
      this.loop();
    });
    on('pause', () => {
      if (this.expectPause) {
        this.expectPause = false;
        return;
      }
      if (this.switching || audio.ended) return;
      // Paused from outside: headphones, the lock screen, another app taking audio focus.
      if (this.wantPlay) {
        this.wantPlay = false;
        this.setState('paused');
      }
    });
    on('play', () => {
      if (!this.wantPlay && !this.switching) this.wantPlay = true;
    });
    on('error', () => {
      if (this.block && audio.src === this.block.url) this.setState('error', 'The audio could not be played. Press play to try again.');
    });
  }

  /** True while the player is waiting on the voice model (background work should not queue ahead of it). */
  get generating(): boolean {
    return this.inflight !== null || this.loading !== null;
  }

  /** The last sentence the player itself will prepare ahead of the one being read. */
  get windowEnd(): number {
    return Math.min(this.segments.length - 1, this.current + MAX_AHEAD_SEGMENTS);
  }

  play(from?: number): void {
    if (from !== undefined) this.current = this.clamp(from);
    this.wantPlay = true;
    const b = this.block;
    if (b && this.current >= b.start && this.current <= b.end && this.audio.src === b.url && !this.audio.ended) {
      void this.audio.play().catch((e) => this.playFailed(e));
    } else {
      this.startOrBuffer(this.current);
    }
  }

  pause(): void {
    this.wantPlay = false;
    this.haltAudio();
    this.setState('paused');
  }

  seek(i: number, autoplay?: boolean): void {
    const target = this.clamp(i);
    const keepPlaying = autoplay ?? this.wantPlay;
    const b = this.block;
    if (b && target >= b.start && target <= b.end && this.audio.src === b.url) {
      this.audio.currentTime = (b.offsets[target - b.start] ?? 0) + 0.001;
      this.setCurrent(target);
      if (keepPlaying) this.play();
      return;
    }
    this.haltAudio();
    this.dropBlock();
    this.rebuffering = false;
    this.setCurrent(target, true);
    // A queued job far from the new position is wasted work.
    if (this.inflight && (this.inflight.index < target || this.inflight.index > target + MAX_AHEAD_SEGMENTS)) this.inflight.job.cancel();
    if (keepPlaying) {
      this.wantPlay = true;
      this.startOrBuffer(target);
    } else {
      this.wantPlay = false;
      this.setState('paused');
      this.pump();
    }
  }

  setRate(rate: number): void {
    this.rate = rate;
    this.audio.defaultPlaybackRate = rate;
    this.audio.playbackRate = rate;
  }

  setVoice(voice: string): void {
    if (voice === this.voice) return;
    this.voice = voice;
    this.epoch++;
    this.ready.clear();
    this.inflight?.job.cancel();
    this.inflight = null;
    this.loading = null;
    const wasPlaying = this.wantPlay;
    this.rebuffering = false;
    this.haltAudio();
    this.dropBlock();
    if (wasPlaying) this.startOrBuffer(this.current);
    else this.pump();
  }

  appended(): void {
    const n = this.waitingForMore;
    if (n !== null) {
      if (this.segments.length > n) {
        this.waitingForMore = null;
        this.setCurrent(n);
        this.startOrBuffer(n);
      } else if (this.complete()) {
        this.waitingForMore = null;
        this.wantPlay = false;
        this.setState('ended');
      }
      return;
    }
    // Keep the worker working ahead of the playhead with the newly available text.
    this.pump();
  }

  destroy(): void {
    this.wantPlay = false;
    this.haltAudio();
    cancelAnimationFrame(this.raf);
    this.inflight?.job.cancel();
    this.dropBlock();
    for (const fn of this.cleanup) fn();
  }

  // ------------------------------------------------------------------ internals

  /** Pause the element, remembering that the "pause" event is ours. */
  private haltAudio(): void {
    if (!this.audio.paused) {
      this.expectPause = true;
      this.audio.pause();
    }
  }

  private clamp(i: number): number {
    return Math.max(0, Math.min(this.segments.length - 1, i));
  }

  private setState(s: PlayerState, message?: string): void {
    if (s === this.state && !message) return;
    this.state = s;
    this.ev.onState(s, message);
  }

  private setCurrent(i: number, force = false): void {
    if (i === this.current && !force) return;
    this.current = i;
    this.ev.onSegment(i);
    // Keep memory small: drop audio for sentences already played.
    for (const k of this.ready.keys()) {
      if (k < i - 1 && !(this.block && k >= this.block.start && k <= this.block.end)) this.ready.delete(k);
    }
    this.pump();
  }

  private startOrBuffer(i: number, stalled = false): void {
    if (stalled && !this.ready.has(i)) this.rebuffering = true;
    if (this.ready.has(i)) {
      if (this.rebuffering && !this.enoughAhead(i)) {
        this.setState('buffering', 'Getting a little ahead so it reads smoothly…');
        this.pump();
        return;
      }
      this.rebuffering = false;
      this.startBlock(i);
    } else {
      this.setState('buffering', this.rebuffering ? 'Getting a little ahead so it reads smoothly…' : undefined);
      this.pump();
    }
  }

  /** Is there enough speech ready from `i` on (or is that everything there is)? */
  private enoughAhead(i: number): boolean {
    let seconds = 0;
    let k = i;
    for (; k < this.segments.length; k++) {
      const pcm = this.ready.get(k);
      if (!pcm) break;
      seconds += pcm.length / SAMPLE_RATE / this.rate;
      if (seconds >= REBUFFER_SECONDS) return true;
    }
    return k >= this.segments.length && this.complete();
  }

  /** Join the ready segments from `i` into one playable file (no side effects on playback). */
  private buildBlock(i: number): PlayBlock {
    const max = typeof document !== 'undefined' && document.hidden ? Number.POSITIVE_INFINITY : MAX_BLOCK_VISIBLE;
    const parts: Int16Array[] = [];
    const offsets: number[] = [];
    let t = 0;
    let j = i;
    while (j < this.segments.length && j - i < max) {
      const pcm = this.ready.get(j);
      if (!pcm) break;
      const pause = silence(this.segments[j]?.pauseAfterMs ?? 0);
      offsets.push(t);
      parts.push(pcm, pause);
      t += (pcm.length + pause.length) / SAMPLE_RATE;
      j++;
    }
    offsets.push(t);
    return { start: i, end: j - 1, offsets, url: URL.createObjectURL(wavBlob(parts)) };
  }

  /**
   * While one block plays, join the sentences that are already ready after it into the
   * next block, and refresh it as more arrive. When the block ends the next one starts
   * at once instead of being built at that moment.
   */
  private prepareNext(): void {
    const b = this.block;
    if (!b) return;
    const start = b.end + 1;
    if (start >= this.segments.length || !this.ready.has(start)) return;
    const max = typeof document !== 'undefined' && document.hidden ? Number.POSITIVE_INFINITY : MAX_BLOCK_VISIBLE;
    let end = start;
    while (end + 1 < this.segments.length && end + 1 - start < max - 1 && this.ready.has(end + 1)) end++;
    if (this.next && this.next.start === start && this.next.end >= end) return;
    this.dropNext();
    this.next = this.buildBlock(start);
  }

  private dropNext(): void {
    if (this.next) URL.revokeObjectURL(this.next.url);
    this.next = null;
  }

  private startBlock(i: number): void {
    let block: PlayBlock;
    if (this.next && this.next.start === i) {
      block = this.next;
      this.next = null;
    } else {
      this.dropNext();
      block = this.buildBlock(i);
    }
    const { url } = block;
    this.switching = true;
    this.dropBlock();
    this.block = block;
    this.audio.src = url;
    this.audio.defaultPlaybackRate = this.rate;
    this.audio.playbackRate = this.rate;
    setPreservesPitch(this.audio);
    this.setCurrent(i, true);
    if (this.wantPlay) {
      void this.audio.play().catch((e) => this.playFailed(e));
    } else {
      this.switching = false;
    }
    this.prepareNext();
    this.pump();
  }

  private playFailed(e: unknown): void {
    this.switching = false;
    this.wantPlay = false;
    // Usually the browser's autoplay rule: audio needs a tap first.
    const blocked = e instanceof DOMException && e.name === 'NotAllowedError';
    this.setState('paused', blocked ? 'Press play to start listening.' : undefined);
  }

  private dropBlock(): void {
    if (this.block) URL.revokeObjectURL(this.block.url);
    this.block = null;
    this.dropNext();
  }

  private onEnded(): void {
    const b = this.block;
    if (!b) return;
    const next = b.end + 1;
    if (next >= this.segments.length) {
      if (!this.complete()) {
        // The rest of the text is still being prepared; carry on the moment it arrives.
        this.waitingForMore = next;
        this.setState('buffering', 'Preparing the next part…');
        return;
      }
      this.wantPlay = false;
      this.setState('ended');
      return;
    }
    this.setCurrent(next);
    this.startOrBuffer(next, true);
  }

  /** Follow the audio's position to know which sentence is being read. */
  private tick(): void {
    const b = this.block;
    if (!b || this.switching) return;
    const t = this.audio.currentTime;
    let k = 0;
    while (k < b.offsets.length - 2 && t >= (b.offsets[k + 1] ?? Infinity)) k++;
    this.setCurrent(b.start + k);
  }

  /** timeupdate fires only ~4 times a second; while visible, follow more closely. */
  private loop(): void {
    cancelAnimationFrame(this.raf);
    const step = () => {
      if (this.state !== 'playing') return;
      this.tick();
      this.raf = requestAnimationFrame(step);
    };
    this.raf = requestAnimationFrame(step);
  }

  /**
   * Keep the worker busy generating the next missing sentence, without waiting for the
   * current one to finish, until TARGET_AHEAD_SECONDS of speech is ready beyond it.
   */
  private pump(): void {
    if (this.inflight || this.loading !== null) return;
    let n = -1;
    let aheadSeconds = 0;
    const limit = Math.min(this.segments.length - 1, this.current + MAX_AHEAD_SEGMENTS);
    for (let k = this.current; k <= limit; k++) {
      const pcm = this.ready.get(k);
      if (!pcm) {
        n = k;
        break;
      }
      if (k > this.current) aheadSeconds += (pcm.length / SAMPLE_RATE) / this.rate;
      if (aheadSeconds >= TARGET_AHEAD_SECONDS) return;
    }
    if (n === -1) return;
    const seg = this.segments[n];
    if (!seg) return;
    if (!this.store) return this.generate(n, seg);
    // Already made (while listening earlier, or by background preparation)? Read it back instead.
    const epoch = this.epoch;
    const voice = this.voice;
    this.loading = n;
    this.store
      .load(seg, voice)
      .catch(() => null)
      .then((pcm) => {
        if (this.loading === n) this.loading = null;
        if (epoch !== this.epoch || this.state === 'error') return;
        if (!pcm) return this.generate(n, seg);
        this.ready.set(n, pcm);
        this.prepareNext();
        if (this.state === 'buffering' && this.wantPlay && this.ready.has(this.current)) this.startOrBuffer(this.current);
        this.pump();
      });
  }

  private generate(n: number, seg: Segment): void {
    if (this.inflight) return;
    const epoch = this.epoch;
    const startedAt = performance.now();
    const job = this.client.run({ text: toSpeakable(seg.text), voice: this.voice, speed: 1 });
    this.inflight = { index: n, job };
    // A worker that died without saying so would otherwise leave "Preparing the next sentence…" on screen for ever.
    const stall = setTimeout(() => {
      if (this.inflight?.job === job && epoch === this.epoch && this.state === 'buffering') {
        job.cancel();
        this.wantPlay = false;
        this.setState('error', 'The voice model stopped responding. Reload the page and try again.');
      }
    }, STALL_MS);
    job.promise
      .then(({ pcm }) => {
        if (epoch !== this.epoch) return;
        this.store?.timed?.((performance.now() - startedAt) / 1000);
        recordStat({ genSeconds: (performance.now() - startedAt) / 1000, audioSeconds: pcm.length / SAMPLE_RATE, ready: this.ready.size, state: this.state });
        const audio = toInt16(pcm);
        this.ready.set(n, audio);
        this.store?.save(seg, this.voice, audio);
        this.prepareNext();
        if (this.state === 'buffering' && this.wantPlay && this.ready.has(this.current)) this.startOrBuffer(this.current);
      })
      .catch((err: unknown) => {
        if (err instanceof JobCancelled || epoch !== this.epoch) return;
        const msg = err instanceof JobError ? `${err.detail.message} ${err.detail.hint}` : 'The voice model stopped working. Reload the page and try again.';
        this.wantPlay = false;
        this.setState('error', msg);
      })
      .finally(() => {
        clearTimeout(stall);
        if (this.inflight?.job === job) this.inflight = null;
        if (this.state !== 'error') this.pump();
      });
  }
}

export function setPreservesPitch(audio: HTMLAudioElement): void {
  const a = audio as HTMLAudioElement & { webkitPreservesPitch?: boolean; mozPreservesPitch?: boolean };
  a.preservesPitch = true;
  a.webkitPreservesPitch = true;
  a.mozPreservesPitch = true;
}

/** Timing of each generated sentence, readable in the browser console as window.__ttsStats (for diagnosing pauses). */
function recordStat(stat: { genSeconds: number; audioSeconds: number; ready: number; state: string }): void {
  const w = globalThis as { __ttsStats?: unknown[] };
  const list = (w.__ttsStats ??= []);
  list.push(stat);
  if (list.length > 300) list.shift();
}
