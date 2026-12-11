import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { KOKORO_VOICES, VOICES_BY_QUALITY } from '../../src/config/kokoro-voices.ts';
import { safeFileName } from '../../src/lib/tts/export.ts';
import { resolvePosition } from '../../src/lib/tts/positions.ts';
import { buildDocument } from '../../src/lib/text/segment.ts';
import { silence, toInt16, wavBlob, wavHeader } from '../../src/lib/tts/wav.ts';

describe('Kokoro voices', () => {
  it('match the voice table inside kokoro-js', () => {
    const src = readFileSync('node_modules/kokoro-js/dist/kokoro.js', 'utf8');
    const ids = [...src.matchAll(/(\w+):\{name:"[^"]+",language:"en-(?:us|gb)"/g)].map((m) => m[1]);
    expect(KOKORO_VOICES.map((v) => v.id).sort()).toEqual([...new Set(ids)].sort());
  });
  it('lists the best voices first within each accent', () => {
    expect(VOICES_BY_QUALITY[0]?.id).toBe('af_heart');
    expect(VOICES_BY_QUALITY.findIndex((v) => v.accent === 'British')).toBeGreaterThan(0);
  });
  it('has no Hindi voices (kokoro-js 1.2.1 only phonemizes English)', () => {
    const src = readFileSync('node_modules/kokoro-js/dist/kokoro.js', 'utf8');
    expect(src).not.toMatch(/hf_alpha:\{/);
  });
});

describe('WAV', () => {
  it('writes a valid 16-bit mono header', () => {
    const v = new DataView(wavHeader(48000, 24000));
    const str = (o: number) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
    expect(str(0)).toBe('RIFF');
    expect(str(8)).toBe('WAVE');
    expect(v.getUint32(4, true)).toBe(36 + 48000);
    expect(v.getUint16(22, true)).toBe(1);
    expect(v.getUint32(24, true)).toBe(24000);
    expect(v.getUint16(34, true)).toBe(16);
    expect(v.getUint32(40, true)).toBe(48000);
  });

  it('fades the ends so segments join without clicks, and clamps', () => {
    const pcm = new Float32Array(2400).fill(1);
    pcm[1200] = 2;
    const out = toInt16(pcm, 24000, 6);
    expect(out[0]).toBe(0);
    expect(out[out.length - 1]).toBe(0);
    expect(out[1200]).toBe(32767);
    expect(Math.abs(out[72] ?? 0)).toBeLessThan(32767);
  });

  it('builds a Blob whose size is header plus samples', () => {
    const blob = wavBlob([new Int16Array(100), silence(10, 24000)]);
    expect(blob.size).toBe(44 + 2 * (100 + 240));
    expect(blob.type).toBe('audio/wav');
  });
});

describe('listening positions', () => {
  const doc = buildDocument('One. Two. Three. Four.');
  it('resumes at the saved sentence', () => {
    expect(resolvePosition({ sentenceIndex: 2, sentenceText: 'Three.' }, doc.segments)).toBe(2);
  });
  it('finds the sentence again after the text was edited', () => {
    const edited = buildDocument('New intro. One. Two. Three. Four.');
    expect(resolvePosition({ sentenceIndex: 2, sentenceText: 'Three.' }, edited.segments)).toBe(3);
  });
  it('falls back to a valid index', () => {
    expect(resolvePosition({ sentenceIndex: 99, sentenceText: 'Gone.' }, doc.segments)).toBe(3);
  });
});

describe('file names', () => {
  it('keeps only safe characters', () => {
    expect(safeFileName('My Book: Part 1 / "Draft" #2')).toBe('My Book Part 1 Draft 2');
    expect(safeFileName('अध्याय १')).toBe('अध्याय १');
    expect(safeFileName('???')).toBe('audio');
  });
});
