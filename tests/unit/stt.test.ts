import { describe, expect, it } from 'vitest';
import { planChunks, SAMPLE_RATE } from '../../src/lib/stt/chunks.ts';
import { cleanDegenerate, clock, isDegenerate, normalizeSegments, splitLongSegments, srtTime, toSrt, toText, toVtt, vttTime } from '../../src/lib/stt/format.ts';
import { describeMicError, pickMimeType } from '../../src/lib/stt/recorder.ts';
import { mixToMono, StreamResampler } from '../../src/lib/stt/resample.ts';

const tone = (seconds: number, amp = 0.2, rate = SAMPLE_RATE) => {
  const out = new Float32Array(Math.round(seconds * rate));
  for (let i = 0; i < out.length; i++) out[i] = amp * Math.sin((2 * Math.PI * 220 * i) / rate);
  return out;
};
const silence = (seconds: number) => new Float32Array(Math.round(seconds * SAMPLE_RATE));
const join = (...parts: Float32Array[]) => {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

describe('planChunks', () => {
  it('keeps short audio in one piece', () => {
    const c = planChunks(tone(10));
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ start: 0, end: 10 * SAMPLE_RATE, silent: false });
  });

  it('covers all samples with no gaps and no piece over 30 s', () => {
    const pcm = tone(95);
    const chunks = planChunks(pcm);
    expect(chunks[0]!.start).toBe(0);
    expect(chunks.at(-1)!.end).toBe(pcm.length);
    chunks.forEach((c, i) => {
      expect(c.end - c.start).toBeLessThanOrEqual(30 * SAMPLE_RATE);
      if (i > 0) expect(c.start).toBe(chunks[i - 1]!.end);
    });
  });

  it('cuts in a pause rather than through speech', () => {
    // 27 s of tone, a 1 s pause, then 20 s of tone: the cut must land in the pause.
    const pcm = join(tone(27), silence(1), tone(20));
    const [first] = planChunks(pcm);
    expect(first!.end).toBeGreaterThanOrEqual(27 * SAMPLE_RATE);
    expect(first!.end).toBeLessThanOrEqual(28 * SAMPLE_RATE);
  });

  it('flags silent pieces so Whisper is never fed silence', () => {
    const chunks = planChunks(join(tone(5), silence(40)));
    expect(chunks[0]!.silent).toBe(false);
    expect(chunks.at(-1)!.silent).toBe(true);
  });

  it('treats a sliver of audio as silent', () => {
    expect(planChunks(tone(0.1))[0]!.silent).toBe(true);
  });

  it('handles empty input', () => {
    expect(planChunks(new Float32Array(0))).toEqual([]);
  });
});

describe('StreamResampler', () => {
  it('passes audio through at the same rate', () => {
    const r = new StreamResampler(16000, 16000);
    const x = tone(1);
    expect(r.push(x)).toBe(x);
  });

  it('turns 48 kHz into 16 kHz with the right length', () => {
    const r = new StreamResampler(48000, 16000);
    const out = [r.push(tone(2, 0.2, 48000)), r.flush()];
    const n = out.reduce((s, p) => s + p.length, 0);
    expect(n).toBe(2 * 16000);
  });

  it('gives the same result however the input is split into pieces', () => {
    const x = tone(1.5, 0.3, 44100);
    const whole = new StreamResampler(44100, 16000);
    const a = [...whole.push(x), ...whole.flush()];
    const parts = new StreamResampler(44100, 16000);
    const b: number[] = [];
    for (let i = 0; i < x.length; i += 1000) b.push(...parts.push(x.subarray(i, i + 1000)));
    b.push(...parts.flush());
    expect(b).toHaveLength(a.length);
    for (let i = 0; i < a.length; i++) expect(b[i]).toBeCloseTo(a[i]!, 5);
  });

  it('keeps a steady level steady (no gain change)', () => {
    const r = new StreamResampler(48000, 16000);
    const out = r.push(new Float32Array(4800).fill(0.5));
    for (const v of out) expect(v).toBeCloseTo(0.5, 6);
  });

  it('upsamples too', () => {
    const r = new StreamResampler(8000, 16000);
    const out = [...r.push(new Float32Array(8000).fill(0.25)), ...r.flush()];
    expect(out).toHaveLength(16000);
  });
});

describe('mixToMono', () => {
  it('averages channels', () => {
    const out = mixToMono([Float32Array.of(1, 0), Float32Array.of(0, 1)]);
    expect([...out]).toEqual([0.5, 0.5]);
  });
});

describe('transcript formats', () => {
  const segs = [
    { start: 0, end: 2.5, text: 'Hello there.' },
    { start: 3661.007, end: 3663, text: 'Namaste.' },
  ];

  it('formats times', () => {
    expect(srtTime(3661.007)).toBe('01:01:01,007');
    expect(vttTime(3661.007)).toBe('01:01:01.007');
    expect(clock(65)).toBe('1:05');
    expect(clock(3723)).toBe('1:02:03');
  });

  it('writes SRT and VTT', () => {
    expect(toSrt(segs)).toBe('1\n00:00:00,000 --> 00:00:02,500\nHello there.\n\n2\n01:01:01,007 --> 01:01:03,000\nNamaste.\n');
    expect(toVtt(segs).startsWith('WEBVTT\n\n00:00:00.000 --> 00:00:02.500\nHello there.')).toBe(true);
  });

  it('writes plain text with or without timestamps', () => {
    expect(toText(segs)).toBe('Hello there. Namaste.');
    expect(toText(segs, true)).toBe('[0:00] Hello there.\n[1:01:01] Namaste.');
  });
});

describe('normalizeSegments', () => {
  it('drops empties, tidies spaces and merges exact repeats', () => {
    const out = normalizeSegments([
      { start: 0, end: 2, text: '  Thank   you. ' },
      { start: 2, end: 4, text: 'thank you.' },
      { start: 4, end: 5, text: '   ' },
      { start: 5, end: 6, text: 'Next.' },
    ]);
    expect(out).toEqual([
      { start: 0, end: 4, text: 'Thank you.' },
      { start: 5, end: 6, text: 'Next.' },
    ]);
  });

  it('keeps times in order', () => {
    const out = normalizeSegments([
      { start: 0, end: 5, text: 'a' },
      { start: 3, end: 4, text: 'b' },
    ]);
    expect(out[1]).toEqual({ start: 5, end: 5, text: 'b' });
  });
});

describe('microphone helpers', () => {
  it('picks the first supported recording format', () => {
    expect(pickMimeType((t) => t === 'audio/mp4')).toBe('audio/mp4');
    expect(pickMimeType(() => false)).toBeUndefined();
  });

  it('explains common microphone errors', () => {
    expect(describeMicError(new DOMException('x', 'NotAllowedError')).kind).toBe('denied');
    expect(describeMicError(new DOMException('x', 'NotFoundError')).kind).toBe('no-device');
    expect(describeMicError(new DOMException('x', 'NotReadableError')).kind).toBe('busy');
    expect(describeMicError(new Error('boom')).kind).toBe('other');
  });
});

describe('Whisper failure guards', () => {
  it('spots broken characters and loops', () => {
    expect(isDegenerate('Today we are checking that the \uFFFD \uFFFD \uFFFD \uFFFD \uFFFD \uFFFD')).toBe(true);
    expect(isDegenerate('thank you thank you thank you thank you thank you thank you')).toBe(true);
    expect(isDegenerate('The weather in Mumbai is warm and sunny this morning.')).toBe(false);
    expect(isDegenerate('No, no, no. I said no.')).toBe(false);
    expect(isDegenerate('')).toBe(false);
  });

  it('cleans what is left', () => {
    expect(cleanDegenerate('Hello \uFFFD\uFFFD \uFFFD there')).toBe('Hello there');
    expect(cleanDegenerate('so so so so so so so we go')).toBe('so we go');
  });
});

describe('splitLongSegments', () => {
  const para = 'Hello and welcome to this short test recording. Today we are checking the tool. The weather is warm and sunny this morning. Please send your reports before noon. Thank you very much for listening.';

  it('splits a long block at sentence ends and keeps the span', () => {
    const out = splitLongSegments([{ start: 10, end: 40, text: para }]);
    expect(out.length).toBeGreaterThan(2);
    expect(out[0]!.start).toBe(10);
    expect(out.at(-1)!.end).toBeCloseTo(40, 6);
    out.forEach((s, i) => {
      expect(s.end).toBeGreaterThan(s.start);
      if (i > 0) expect(s.start).toBeCloseTo(out[i - 1]!.end, 6);
    });
    expect(out.map((s) => s.text).join(' ')).toBe(para);
  });

  it('leaves short or single-sentence segments alone', () => {
    const a = { start: 0, end: 5, text: para };
    const b = { start: 0, end: 30, text: 'One long sentence without a stop' };
    expect(splitLongSegments([a, b])).toEqual([a, b]);
  });
});
