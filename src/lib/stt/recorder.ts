/**
 * Microphone recording. MediaRecorder captures in whatever format the browser
 * prefers (WebM/Opus in Chrome and Firefox, MP4/AAC in Safari); the normal
 * decoder then turns it into 16 kHz audio like any other file.
 */

export type MicErrorKind = 'denied' | 'no-device' | 'busy' | 'insecure' | 'unsupported' | 'other';

export class MicError extends Error {
  constructor(
    readonly kind: MicErrorKind,
    message: string,
    readonly hint: string,
  ) {
    super(message);
    this.name = 'MicError';
  }
}

export interface Recording {
  /** Stop and get everything recorded so far. */
  stop(): Promise<Blob>;
  /** Stop and throw the recording away. */
  cancel(): void;
}

const MIME_TYPES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];

export function pickMimeType(isSupported: (t: string) => boolean): string | undefined {
  return MIME_TYPES.find((t) => isSupported(t));
}

export function describeMicError(err: unknown): MicError {
  if (err instanceof MicError) return err;
  const name = err instanceof DOMException || err instanceof Error ? err.name : '';
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return new MicError(
        'denied',
        'The microphone is blocked.',
        'Click the lock or camera icon in the address bar and allow the microphone for this site, then try again. On a Mac, also check System Settings → Privacy & Security → Microphone and make sure your browser is switched on.',
      );
    case 'NotFoundError':
    case 'OverconstrainedError':
      return new MicError('no-device', 'No microphone was found.', 'Plug in or turn on a microphone, check your system sound settings, and try again.');
    case 'NotReadableError':
    case 'AbortError':
      return new MicError('busy', 'The microphone could not be started.', 'Another app (a call or recorder) may be using it. Close it and try again.');
    default:
      return new MicError('other', 'Recording could not start.', 'Reload the page and try again, or open a recording file instead.');
  }
}

export async function startRecording(onLevel: (level: number) => void): Promise<Recording> {
  if (!globalThis.isSecureContext) {
    throw new MicError('insecure', 'The microphone only works on a secure (https) page.', 'Open the site over https, or on localhost.');
  }
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    throw new MicError('unsupported', 'This browser cannot record from the microphone.', 'Try the latest Chrome, Edge, Firefox or Safari.');
  }

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
  } catch (err) {
    throw describeMicError(err);
  }

  const mimeType = pickMimeType((t) => MediaRecorder.isTypeSupported(t));
  let recorder: MediaRecorder;
  try {
    recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
  } catch (err) {
    stream.getTracks().forEach((t) => t.stop());
    throw describeMicError(err);
  }

  // Level meter, so the person can see that sound is actually arriving.
  let audioCtx: AudioContext | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  try {
    audioCtx = new AudioContext();
    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 1024;
    audioCtx.createMediaStreamSource(stream).connect(analyser);
    const data = new Uint8Array(analyser.fftSize);
    timer = setInterval(() => {
      analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (const v of data) sum += ((v - 128) / 128) ** 2;
      onLevel(Math.min(1, Math.sqrt(sum / data.length) * 4));
    }, 80);
  } catch {
    // The meter is a nicety; recording still works without it.
  }

  const parts: Blob[] = [];
  recorder.addEventListener('dataavailable', (e) => {
    if (e.data.size > 0) parts.push(e.data);
  });

  const cleanup = () => {
    if (timer) clearInterval(timer);
    stream.getTracks().forEach((t) => t.stop());
    void audioCtx?.close();
  };

  recorder.start(1000);

  return {
    stop: () =>
      new Promise<Blob>((resolve, reject) => {
        if (recorder.state === 'inactive') {
          cleanup();
          return resolve(new Blob(parts, { type: recorder.mimeType }));
        }
        recorder.addEventListener(
          'stop',
          () => {
            cleanup();
            resolve(new Blob(parts, { type: recorder.mimeType || mimeType || 'audio/webm' }));
          },
          { once: true },
        );
        recorder.addEventListener('error', () => {
          cleanup();
          reject(describeMicError(new Error('recorder')));
        }, { once: true });
        recorder.stop();
      }),
    cancel: () => {
      if (recorder.state !== 'inactive') recorder.stop();
      cleanup();
    },
  };
}
