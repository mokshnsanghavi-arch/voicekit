import { describe, expect, it } from 'vitest';
import { PauseSplitter } from '../../src/lib/stt/live.ts';

const SR = 16_000;
const silence = (s: number) => new Float32Array(Math.round(s * SR));
const speech = (s: number) => Float32Array.from({ length: Math.round(s * SR) }, (_, i) => 0.2 * Math.sin((2 * Math.PI * 220 * i) / SR));
const join = (...parts: Float32Array[]) => {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};
// Feed in 4096-sample blocks, like the microphone does.
const feed = (sp: PauseSplitter, pcm: Float32Array) => {
  const out = [];
  for (let i = 0; i < pcm.length; i += 4096) out.push(...sp.push(pcm.subarray(i, i + 4096)));
  return out;
};

describe('PauseSplitter', () => {
  it('cuts at pauses and keeps each piece at its place in time', () => {
    const sp = new PauseSplitter();
    const pieces = feed(sp, join(silence(3), speech(2), silence(1), speech(1.5), silence(1)));
    expect(pieces).toHaveLength(2);
    expect(pieces[0]!.startSec).toBeGreaterThan(2);
    expect(pieces[0]!.startSec).toBeLessThan(3.05);
    expect(pieces[1]!.startSec).toBeGreaterThan(5.4);
    expect(pieces[1]!.startSec).toBeLessThan(6.05);
    expect(pieces[0]!.pcm.length / SR).toBeLessThan(3.5);
  });

  it('never sends silence on its own', () => {
    const sp = new PauseSplitter();
    expect(feed(sp, silence(20))).toHaveLength(0);
    expect(sp.flush()).toBeNull();
  });

  it('cuts long unbroken speech into pieces of at most 12 s', () => {
    const sp = new PauseSplitter();
    const pieces = feed(sp, speech(40));
    expect(pieces.length).toBeGreaterThanOrEqual(3);
    for (const p of pieces) expect(p.pcm.length / SR).toBeLessThanOrEqual(12.01);
    const last = sp.flush();
    expect(last).not.toBeNull();
    const total = pieces.reduce((n, p) => n + p.pcm.length, 0) + last!.pcm.length;
    expect(total / SR).toBeCloseTo(40, 1);
  });

  it('ignores a cough-length sound', () => {
    const sp = new PauseSplitter();
    expect(feed(sp, join(speech(0.2), silence(2)))).toHaveLength(0);
  });
});
