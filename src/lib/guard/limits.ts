/**
 * Hard limits that keep a tab from using so much memory or processor time that
 * the computer struggles. Every limit has a plain-language message so a person
 * knows what happened and what to do instead.
 */

/** Longest audio or video we will transcribe in one go. 30 minutes of 16 kHz audio is about 115 MB. */
export const MAX_AUDIO_MINUTES = 30;
export const MAX_AUDIO_SECONDS = MAX_AUDIO_MINUTES * 60;

/** Without streaming support the whole file is decoded in memory, so only small files take that route. */
export const MAX_FALLBACK_DECODE_BYTES = 100 * 1024 * 1024;

/** A microphone recording stops by itself after this long. */
export const MAX_RECORDING_SECONDS = 20 * 60;

/** Most text Read Aloud prepares in one session (about 40,000 words). */
export const MAX_READ_CHARS = 250_000;

/** ONNX Runtime threads. Leaves cores free for the rest of the computer; speech generation speed depends on this. */
export const MAX_ONNX_THREADS = 4;

/** Pause between pieces of work so the processor is not pinned at 100% the whole time. */
export const COOL_DOWN_MS = 40;

/**
 * How much memory this tab may use before a job is stopped. Scales with the
 * device's reported memory, and never above 1.5 GB or below 600 MB.
 */
export function memoryLimitMB(deviceMemoryGB: number | null): number {
  if (deviceMemoryGB === null) return 1200;
  return Math.round(Math.min(1500, Math.max(600, deviceMemoryGB * 1024 * 0.25)));
}

export interface Clamped {
  text: string;
  truncated: boolean;
  /** Characters left out. */
  omitted: number;
}

/** Keep at most `max` characters, cutting at a paragraph or sentence end where possible. */
export function clampText(text: string, max = MAX_READ_CHARS): Clamped {
  if (text.length <= max) return { text, truncated: false, omitted: 0 };
  const window = text.slice(Math.floor(max * 0.9), max);
  const rel = Math.max(window.lastIndexOf('\n\n'), window.lastIndexOf('\n'), window.lastIndexOf('. '), window.lastIndexOf('। '));
  const cut = rel >= 0 ? Math.floor(max * 0.9) + rel + 1 : max;
  return { text: text.slice(0, cut).trimEnd(), truncated: true, omitted: text.length - cut };
}

export const messages = {
  tooLong: (minutes: number) =>
    `That recording is about ${Math.ceil(minutes)} minutes long. To keep your computer safe, Transcribe handles up to ${MAX_AUDIO_MINUTES} minutes at a time.`,
  tooLongHint: 'Cut the file into shorter parts (most video apps can trim) and transcribe them one by one.',
  tooBig: 'This file is too large to open safely in the browser without streaming support.',
  tooBigHint: `Try a smaller file (under ${Math.round(MAX_FALLBACK_DECODE_BYTES / 1_048_576)} MB), or an MP4, MP3 or M4A file in Chrome or Edge.`,
  memory: (usedMB: number, limitMB: number) =>
    `Stopped to protect your computer: this tab was using ${Math.round(usedMB)} MB of memory (the limit is ${limitMB} MB).`,
  memoryHint: 'Close other tabs and apps, then try again with a shorter file or less text.',
  recordingCap: `Recording stopped after ${MAX_RECORDING_SECONDS / 60} minutes to keep your computer safe. You can transcribe it now.`,
  textCap: (omitted: number) =>
    `This text is very long, so only the first part is being read (about ${MAX_READ_CHARS.toLocaleString('en-IN')} characters). About ${omitted.toLocaleString('en-IN')} characters at the end were left out. Paste the rest in as a second part afterwards.`,
};
