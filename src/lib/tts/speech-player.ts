import type { Segment } from '../text/segment.ts';
import type { Player, PlayerEvents, PlayerState } from './player.ts';

/**
 * "Quick voice": the browser's built-in speechSynthesis. Instant, no download,
 * and the only option for Hindi. Speaks one segment per utterance so the
 * current sentence can be highlighted.
 *
 * Note: Android Chrome doesn't support speechSynthesis.pause(), so pausing
 * cancels and resuming restarts the current sentence.
 */
export class SpeechPlayer implements Player {
  readonly kind = 'speech' as const;
  current = 0;
  state: PlayerState = 'idle';
  private token = 0;
  private rate: number;
  private voiceURI: string | null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private waitingForMore: number | null = null;
  private readonly complete: () => boolean;

  constructor(
    private readonly segments: Segment[],
    private readonly lang: string,
    private readonly ev: PlayerEvents,
    opts: { voiceURI: string | null; rate: number; start?: number; complete?: () => boolean },
  ) {
    this.complete = opts.complete ?? (() => true);
    this.rate = opts.rate;
    this.voiceURI = opts.voiceURI;
    this.current = opts.start ?? 0;
  }

  play(from?: number): void {
    if (from !== undefined) this.current = this.clamp(from);
    this.speak(this.current);
  }

  pause(): void {
    this.stop();
    this.setState('paused');
  }

  seek(i: number, autoplay?: boolean): void {
    const wasPlaying = this.state === 'playing' || this.state === 'buffering';
    this.current = this.clamp(i);
    this.ev.onSegment(this.current);
    if (autoplay ?? wasPlaying) this.speak(this.current);
    else {
      this.stop();
      this.setState('paused');
    }
  }

  setRate(rate: number): void {
    this.rate = rate;
    if (this.state === 'playing') this.speak(this.current);
  }

  setVoice(voiceURI: string): void {
    this.voiceURI = voiceURI;
    if (this.state === 'playing') this.speak(this.current);
  }

  appended(): void {
    const n = this.waitingForMore;
    if (n === null) return;
    if (this.segments.length > n) {
      this.waitingForMore = null;
      this.speak(n);
    } else if (this.complete()) {
      this.waitingForMore = null;
      this.setState('ended');
    }
  }

  destroy(): void {
    this.stop();
  }

  private clamp(i: number): number {
    return Math.max(0, Math.min(this.segments.length - 1, i));
  }

  private setState(s: PlayerState, message?: string): void {
    this.state = s;
    this.ev.onState(s, message);
  }

  private stop(): void {
    this.token++;
    clearTimeout(this.timer);
    speechSynthesis.cancel();
  }

  private speak(i: number): void {
    this.stop();
    const token = this.token;
    const seg = this.segments[i];
    if (!seg) return;
    this.current = i;
    this.ev.onSegment(i);
    this.setState('buffering');
    const u = new SpeechSynthesisUtterance(seg.text);
    u.lang = this.lang;
    u.rate = this.rate;
    const voice = speechSynthesis.getVoices().find((v) => v.voiceURI === this.voiceURI);
    if (voice) u.voice = voice;
    u.onstart = () => {
      if (token === this.token) this.setState('playing');
    };
    u.onend = () => {
      if (token !== this.token) return;
      if (i + 1 >= this.segments.length) {
        if (!this.complete()) {
          this.waitingForMore = i + 1;
          this.setState('buffering', 'Preparing the next part…');
          return;
        }
        this.setState('ended');
        return;
      }
      this.timer = setTimeout(() => {
        if (token === this.token) this.speak(i + 1);
      }, seg.pauseAfterMs / this.rate);
    };
    u.onerror = (e) => {
      if (token !== this.token || e.error === 'interrupted' || e.error === 'canceled') return;
      this.setState('error', "Your device's voice stopped working. Try again, or pick a different voice.");
    };
    // Chrome sometimes drops a speak() that comes straight after cancel().
    setTimeout(() => {
      if (token === this.token) speechSynthesis.speak(u);
    }, 0);
  }
}

/** The device's voices for a language, best guesses first (local before network voices). */
export function deviceVoices(lang: string): SpeechSynthesisVoice[] {
  if (typeof speechSynthesis === 'undefined') return [];
  const prefix = lang.toLowerCase().split('-')[0] ?? lang;
  return speechSynthesis
    .getVoices()
    .filter((v) => v.lang.toLowerCase().replace('_', '-').startsWith(prefix))
    .sort((a, b) => Number(b.localService) - Number(a.localService) || Number(b.default) - Number(a.default) || a.name.localeCompare(b.name));
}

/** getVoices() is empty until the browser has loaded them; wait briefly. */
export function whenVoicesReady(timeoutMs = 1500): Promise<void> {
  if (typeof speechSynthesis === 'undefined' || speechSynthesis.getVoices().length > 0) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      speechSynthesis.removeEventListener('voiceschanged', done);
      resolve();
    };
    speechSynthesis.addEventListener('voiceschanged', done);
    setTimeout(done, timeoutMs);
  });
}
