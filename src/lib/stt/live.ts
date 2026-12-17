import { describeMicError, MicError } from './recorder.ts';
import { mixToMono, StreamResampler } from './resample.ts';
import { loudestFrameRms, quietestPoint, SAMPLE_RATE } from './chunks.ts';

/**
 * Live transcription: the microphone's sound is cut into pieces at natural
 * pauses, and each piece goes to Whisper while the person keeps talking.
 * Cutting at pauses (not every N seconds) keeps words whole, and each piece is
 * short enough that its text appears a second or two after it is spoken.
 */

export interface LivePiece {
  /** Where the piece starts in the whole recording, in seconds. */
  startSec: number;
  pcm: Float32Array;
}

export interface PieceOptions {
  /** Shortest stretch of speech worth sending, in seconds. */
  minSeconds?: number;
  /** Quiet this long after speech ends a piece, in seconds. */
  pauseSeconds?: number;
  /** A piece is cut by force at this length (at its quietest moment near the end). */
  maxSeconds?: number;
  /** Below this loudness (RMS, 0..1) a 50 ms frame counts as quiet. */
  quietRms?: number;
}

const FRAME = Math.round(SAMPLE_RATE * 0.05);

/** Collects 16 kHz audio and hands back pieces that end at a pause. Pure logic, no browser APIs. */
export class PauseSplitter {
  private buf = new Float32Array(SAMPLE_RATE * 40);
  private len = 0;
  /** Seconds of audio already handed out (or dropped as silence) before buf[0]. */
  private offset = 0;
  private quietRun = 0;
  private heardSpeech = false;
  private readonly o: Required<PieceOptions>;

  constructor(options: PieceOptions = {}) {
    this.o = { minSeconds: 1, pauseSeconds: 0.6, maxSeconds: 12, quietRms: 0.012, ...options };
  }

  push(samples: Float32Array): LivePiece[] {
    const out: LivePiece[] = [];
    for (let i = 0; i < samples.length; i += FRAME) {
      const frame = samples.subarray(i, Math.min(samples.length, i + FRAME));
      this.append(frame);
      let sum = 0;
      for (const v of frame) sum += v * v;
      const rms = Math.sqrt(sum / Math.max(1, frame.length));
      if (rms >= this.o.quietRms) {
        this.heardSpeech = true;
        this.quietRun = 0;
      } else {
        this.quietRun += frame.length / SAMPLE_RATE;
      }
      const seconds = this.len / SAMPLE_RATE;
      if (!this.heardSpeech) {
        // Nothing said yet: keep only the last half second, so a piece starts just before the first word.
        const keep = Math.round(SAMPLE_RATE * 0.5);
        if (this.len > keep + FRAME * 4) this.drop(this.len - keep);
        continue;
      }
      if (this.quietRun >= 2 && seconds - this.quietRun < this.o.minSeconds) {
        // Only a short sound (a cough, a click) before a long quiet: forget it.
        this.heardSpeech = false;
        this.quietRun = 0;
        const keep = Math.round(SAMPLE_RATE * 0.5);
        if (this.len > keep) this.drop(this.len - keep);
      } else if (this.quietRun >= this.o.pauseSeconds && seconds - this.quietRun >= this.o.minSeconds) {
        out.push(this.cut(this.len));
      } else if (seconds >= this.o.maxSeconds) {
        const from = Math.round(SAMPLE_RATE * (this.o.maxSeconds - 3));
        out.push(this.cut(quietestPoint(this.buf.subarray(0, this.len), from, this.len)));
      }
    }
    return out;
  }

  /** Whatever is left when the person stops, if it holds any speech. */
  flush(): LivePiece | null {
    if (!this.heardSpeech || this.len < SAMPLE_RATE * 0.3) return null;
    const pcm = this.buf.slice(0, this.len);
    if (loudestFrameRms(pcm, 0, pcm.length) < this.o.quietRms) return null;
    return this.cut(this.len);
  }

  private append(frame: Float32Array) {
    if (this.len + frame.length > this.buf.length) {
      const bigger = new Float32Array(this.buf.length * 2);
      bigger.set(this.buf.subarray(0, this.len));
      this.buf = bigger;
    }
    this.buf.set(frame, this.len);
    this.len += frame.length;
  }

  private drop(n: number) {
    this.buf.copyWithin(0, n, this.len);
    this.len -= n;
    this.offset += n / SAMPLE_RATE;
  }

  private cut(at: number): LivePiece {
    const piece = { startSec: this.offset, pcm: this.buf.slice(0, at) };
    this.drop(at);
    this.quietRun = 0;
    this.heardSpeech = false;
    return piece;
  }
}

export interface LiveCapture {
  stop(): void;
}

/** Open the microphone and stream its sound, as 16 kHz mono, to `onAudio`. */
export async function startLiveCapture(onAudio: (pcm: Float32Array) => void, onLevel: (level: number) => void): Promise<LiveCapture> {
  if (!globalThis.isSecureContext) {
    throw new MicError('insecure', 'The microphone only works on a secure (https) page.', 'Open the site over https, or on localhost.');
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new MicError('unsupported', 'This browser cannot use the microphone.', 'Try the latest Chrome, Edge, Firefox or Safari.');
  }
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
  } catch (err) {
    throw describeMicError(err);
  }
  const ctx = new AudioContext();
  const src = ctx.createMediaStreamSource(stream);
  // ScriptProcessor is old but works in every browser without loading a separate module file.
  const node = ctx.createScriptProcessor(4096, 1, 1);
  const resampler = new StreamResampler(ctx.sampleRate, SAMPLE_RATE);
  node.onaudioprocess = (e) => {
    const input = e.inputBuffer;
    const channels: Float32Array[] = [];
    for (let c = 0; c < input.numberOfChannels; c++) channels.push(input.getChannelData(c).slice());
    const mono = resampler.push(mixToMono(channels)).slice();
    let sum = 0;
    for (const v of mono) sum += v * v;
    onLevel(Math.min(1, Math.sqrt(sum / Math.max(1, mono.length)) * 4));
    onAudio(mono);
  };
  src.connect(node);
  // Some browsers only run the processor when it is connected to the output; it writes silence there.
  node.connect(ctx.destination);
  return {
    stop() {
      node.onaudioprocess = null;
      node.disconnect();
      src.disconnect();
      stream.getTracks().forEach((t) => t.stop());
      void ctx.close();
    },
  };
}
