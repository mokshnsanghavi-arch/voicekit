import type { Segment } from '../text/segment.ts';
import { toSpeakable } from '../text/speakable.ts';
import type { WorkerClient } from '../workers/client.ts';
import { audioJobId, readySet, recordGenTime, storeSentence } from './audio-cache.ts';
import type { TtsSpec } from './spec.ts';

/** What background preparation needs to know about the player, so it never makes the listener wait. */
export interface PlayerProbe {
  readonly generating: boolean;
  readonly windowEnd: number;
}

interface Options {
  docId: string;
  voice: string;
  segments: () => readonly Segment[];
  /** False while the document is still being split into sentences. */
  complete: () => boolean;
  player: () => PlayerProbe | null;
  /** Checked before every sentence: charging, and no export running. */
  allowed: () => boolean;
  onFinished?: () => void;
}

let exportRunning = false;
/** An export makes its own missing sentences; background work stands aside meanwhile. */
export function setExportRunning(v: boolean): void {
  exportRunning = v;
}

/**
 * Makes the rest of the document's audio one sentence at a time, after the
 * player's own look-ahead, so "Save audio" has little or nothing left to do.
 * It only starts a sentence when the player is not waiting on the voice model,
 * so at worst playback waits for one sentence to finish.
 */
export class BackgroundRenderer {
  private stopped = false;
  private job: { cancel(): void } | null = null;
  private wake: (() => void) | null = null;

  constructor(
    private readonly client: Pick<WorkerClient<TtsSpec>, 'run'>,
    private readonly o: Options,
  ) {}

  start(): void {
    void this.loop();
  }

  stop(): void {
    this.stopped = true;
    this.job?.cancel();
    this.wake?.();
  }

  /** Re-check now (charging started, the export finished). */
  poke(): void {
    this.wake?.();
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const t = setTimeout(done, ms);
      function done() {
        clearTimeout(t);
        resolve();
      }
      this.wake = done;
    });
  }

  private async loop(): Promise<void> {
    const jobId = audioJobId(this.o.docId, this.o.voice);
    while (!this.stopped) {
      if (!this.o.allowed() || exportRunning) {
        await this.sleep(3000);
        continue;
      }
      const p = this.o.player();
      if (p?.generating) {
        await this.sleep(400);
        continue;
      }
      const ready = await readySet(jobId);
      const segs = this.o.segments();
      const seg = nextMissing(segs, ready, p ? p.windowEnd + 1 : 0);
      if (!seg) {
        if (this.o.complete()) {
          this.o.onFinished?.();
          return;
        }
        await this.sleep(1000);
        continue;
      }
      const started = performance.now();
      const running = this.client.run({ text: toSpeakable(seg.text), voice: this.o.voice, speed: 1 });
      this.job = running;
      try {
        const { pcm } = await running.promise;
        if (this.stopped) return;
        recordGenTime((performance.now() - started) / 1000);
        await storeSentence(this.o.docId, this.o.voice, seg, pcm);
      } catch {
        if (this.stopped) return;
        // A failed sentence is left for the export to retry; slow down rather than spin.
        await this.sleep(5000);
      } finally {
        this.job = null;
      }
    }
  }
}

/** The first sentence without audio, starting at `from` and wrapping round to the beginning. */
export function nextMissing(segs: readonly Segment[], ready: ReadonlySet<number>, from: number): Segment | null {
  const n = segs.length;
  if (n === 0) return null;
  const start = Math.max(0, Math.min(from, n));
  for (let k = 0; k < n; k++) {
    const seg = segs[(start + k) % n];
    if (seg && !ready.has(seg.i)) return seg;
  }
  return null;
}

/** Calls back with true/false as the device starts or stops charging. Browsers that can't tell (Safari, Firefox) never call back. */
export function watchCharging(cb: (charging: boolean) => void): () => void {
  type Battery = EventTarget & { charging: boolean };
  const nav = navigator as Navigator & { getBattery?: () => Promise<Battery> };
  let battery: Battery | null = null;
  let off = false;
  const update = () => battery && cb(battery.charging);
  if (!nav.getBattery) return () => {};
  nav
    .getBattery()
    .then((b) => {
      if (off) return;
      battery = b;
      b.addEventListener('chargingchange', update);
      update();
    })
    .catch(() => {});
  return () => {
    off = true;
    battery?.removeEventListener('chargingchange', update);
  };
}
