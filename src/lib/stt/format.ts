import type { Segment } from './spec.ts';

/**
 * Tidy Whisper's output: trim text, drop empty pieces and the exact repeats it
 * produces when it loops, and keep times in order.
 */
export function normalizeSegments(segments: readonly Segment[]): Segment[] {
  const out: Segment[] = [];
  for (const s of segments) {
    const text = s.text.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const prev = out[out.length - 1];
    if (prev && prev.text.toLowerCase() === text.toLowerCase()) {
      prev.end = Math.max(prev.end, s.end);
      continue;
    }
    const start = Math.max(prev ? prev.end : 0, s.start);
    out.push({ start, end: Math.max(start, s.end), text });
  }
  return out;
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

function parts(seconds: number) {
  const ms = Math.max(0, Math.round(seconds * 1000));
  return { h: Math.floor(ms / 3_600_000), m: Math.floor(ms / 60_000) % 60, s: Math.floor(ms / 1000) % 60, ms: ms % 1000 };
}

/** 1:05 or 1:02:03, for showing next to a line of text. */
export function clock(seconds: number): string {
  const { h, m, s } = parts(seconds);
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

export function srtTime(seconds: number): string {
  const { h, m, s, ms } = parts(seconds);
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms, 3)}`;
}

export function vttTime(seconds: number): string {
  return srtTime(seconds).replace(',', '.');
}

export function toText(segments: readonly Segment[], withTimestamps = false): string {
  return segments.map((s) => (withTimestamps ? `[${clock(s.start)}] ${s.text}` : s.text)).join(withTimestamps ? '\n' : ' ');
}

export function toSrt(segments: readonly Segment[]): string {
  return segments.map((s, i) => `${i + 1}\n${srtTime(s.start)} --> ${srtTime(s.end)}\n${s.text}\n`).join('\n');
}

export function toVtt(segments: readonly Segment[]): string {
  return `WEBVTT\n\n${segments.map((s) => `${vttTime(s.start)} --> ${vttTime(s.end)}\n${s.text}\n`).join('\n')}`;
}

export function toJson(segments: readonly Segment[]): string {
  return JSON.stringify({ segments }, null, 2);
}

// ------------------------------------------------------------ Whisper failure guards

/**
 * Whisper sometimes gets stuck, especially on audio that stops mid-sentence: it
 * repeats one phrase over and over, or fills the line with broken characters.
 */
export function isDegenerate(text: string): boolean {
  if (!text) return false;
  const broken = (text.match(/�/g) ?? []).length;
  if (broken >= 3 && broken / text.length > 0.05) return true;
  // The same 1 to 8 words, five or more times in a row.
  return /(\b[^\s]+(?:\s+[^\s]+){0,7}?)(?:[\s,.]+\1){4,}/iu.test(text);
}

/** Last resort for text that is still broken after a retry: drop broken characters and long repeats. */
export function cleanDegenerate(text: string): string {
  return text
    .replace(/�+/g, ' ')
    .replace(/(\b[^\s]+(?:\s+[^\s]+){0,7}?)(?:[\s,.]+\1){2,}/giu, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

const SENTENCE_END = /(?<=[.!?।॥])\s+/u;

/**
 * Whisper sometimes returns a whole 30-second window as one line. Split such
 * lines at sentence ends, with times shared out by length, so subtitles and
 * the timestamp column stay useful.
 */
export function splitLongSegments(segments: readonly Segment[], maxSeconds = 12): Segment[] {
  const out: Segment[] = [];
  for (const seg of segments) {
    const sentences = seg.text.split(SENTENCE_END).filter(Boolean);
    if (seg.end - seg.start <= maxSeconds || sentences.length < 2) {
      out.push(seg);
      continue;
    }
    // Group sentences so that pieces are not tiny.
    const groups: string[] = [];
    let current = '';
    for (const s of sentences) {
      current = current ? `${current} ${s}` : s;
      if (current.length >= 40) {
        groups.push(current);
        current = '';
      }
    }
    if (current) groups.length ? (groups[groups.length - 1] += ` ${current}`) : groups.push(current);

    const total = groups.reduce((n, g) => n + g.length, 0);
    const span = seg.end - seg.start;
    let at = seg.start;
    for (const g of groups) {
      const end = at + (span * g.length) / total;
      out.push({ start: at, end, text: g });
      at = end;
    }
  }
  return out;
}
