import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanPlainText } from '../../src/lib/text/normalize.ts';
import { batchEnd, BatchedDocument, splitIntoBatches } from '../../src/lib/text/batch.ts';
import { buildDocument, DocumentBuilder } from '../../src/lib/text/segment.ts';
import { plainest, toSpeakable } from '../../src/lib/text/speakable.ts';
import { SpeechPlayer } from '../../src/lib/tts/speech-player.ts';

const RESUME = `# Jane Doe

jane.doe@example.com | +91 98765 43210 | linkedin.com/in/janedoe

## Experience

• Senior Engineer, Acme Corp (2019 – Present) – led 8 engineers building payments APIs
• Cut p99 latency by 43% by moving to gRPC & adding Redis caching; mentored 5 juniors

Software Engineer, Beta Ltd (2016 – 2019). Built React/Node.js dashboards for 50k+ users.

# Education

B.Tech Computer Engineering, Mumbai. CGPA 8.9/10. Dr. Rao supervised the thesis.
`;
const big = (kb: number) => RESUME.repeat(Math.ceil((kb * 1000) / RESUME.length));

describe('splitIntoBatches', () => {
  it('loses and repeats nothing', () => {
    for (const text of [big(1), big(50), 'one line', '', '\n\n\n', 'x'.repeat(20_000), 'word '.repeat(9000)]) {
      expect(splitIntoBatches(text).join('')).toBe(text);
    }
  });

  it('starts with a small batch and then uses larger ones', () => {
    const batches = splitIntoBatches(big(60));
    expect(batches[0]!.length).toBeLessThan(2000);
    expect(batches.slice(1, -1).every((b) => b.length > 1500 && b.length <= 6200)).toBe(true);
  });

  it('prefers to end a batch at a blank line', () => {
    const text = 'A sentence here.\n\n'.repeat(400);
    for (const b of splitIntoBatches(text).slice(0, -1)) expect(b.endsWith('\n\n')).toBe(true);
  });

  it('falls back to line ends, spaces, and finally a hard cut, and always makes progress', () => {
    expect(splitIntoBatches('line of text\n'.repeat(900)).every((b) => b.endsWith('\n'))).toBe(true);
    expect(splitIntoBatches('word '.repeat(5000)).slice(0, -1).every((b) => b.endsWith(' '))).toBe(true);
    const blob = 'a'.repeat(30_000);
    const batches = splitIntoBatches(blob);
    expect(batches.length).toBeGreaterThan(5);
    expect(batches.join('')).toBe(blob);
  });

  it('does not cut an emoji in half', () => {
    const text = '😀'.repeat(5000);
    for (const b of splitIntoBatches(text)) expect(b).toMatch(/^(?:😀)+$/u);
  });

  it('batchEnd returns the end of the text when little is left', () => {
    expect(batchEnd('short text', 0, 1200)).toBe(10);
  });
});

describe('DocumentBuilder', () => {
  it('gives the same document in batches as in one go', () => {
    const text = cleanPlainText(big(30));
    const whole = buildDocument(text, 'en', 'Start');
    const b = new DocumentBuilder('en', 'Start');
    for (const batch of splitIntoBatches(text, 900, 2500)) b.addText(batch);
    const parts = b.finish();
    expect(parts.segments.map((s) => s.text)).toEqual(whole.segments.map((s) => s.text));
    expect(parts.chapters.map((c) => c.title)).toEqual(whole.chapters.map((c) => c.title));
    expect(parts.chapters.length).toBe(whole.chapters.length);
    expect(parts.blocks.filter((x) => x.kind === 'heading').length).toBe(whole.blocks.filter((x) => x.kind === 'heading').length);
    // Indexes stay valid: segment i is at position i.
    expect(parts.segments.every((s, i) => s.i === i)).toBe(true);
  });

  it('keeps earlier segment indexes unchanged as text is added', () => {
    const b = new DocumentBuilder('en');
    b.addText('First sentence. Second sentence.');
    const before = b.doc.segments.map((s) => ({ ...s }));
    b.addText('Third sentence.');
    expect(b.doc.segments.slice(0, before.length)).toEqual(before);
    expect(b.doc.segments).toHaveLength(3);
  });
});

describe('BatchedDocument', () => {
  it('has the first sentences ready immediately, before any yielding', () => {
    const yieldFn = vi.fn(() => Promise.resolve());
    const doc = new BatchedDocument(big(100), { lang: 'en', title: 'T', clean: cleanPlainText, yieldFn });
    expect(doc.doc.segments.length).toBeGreaterThan(0);
    expect(doc.done).toBe(false);
    expect(doc.doc.segments.length).toBeLessThan(60);
  });

  it('finishes with the same text as a one-shot build, and yields while working', async () => {
    let t = 0;
    const yieldFn = vi.fn(() => Promise.resolve());
    const seen: number[] = [];
    const text = big(200);
    const d = new BatchedDocument(text, {
      lang: 'en',
      title: 'T',
      clean: cleanPlainText,
      now: () => (t += 5), // every batch "takes" 5 ms, so slices of 12 ms end every few batches
      yieldFn,
      onBatch: (b) => seen.push(b.fraction),
    });
    await d.finished;
    expect(d.done).toBe(true);
    expect(yieldFn).toHaveBeenCalled();
    expect(seen.at(-1)).toBe(1);
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    const whole = buildDocument(cleanPlainText(text), 'en', 'T');
    expect(d.doc.segments.length).toBeGreaterThan(1000);
    expect(Math.abs(d.doc.segments.length - whole.segments.length)).toBeLessThan(whole.segments.length * 0.02);
  });

  it('whenSegments resolves as soon as enough text is ready, or when done', async () => {
    const d = new BatchedDocument(big(100), { lang: 'en', title: 'T', clean: cleanPlainText });
    await d.whenSegments(200);
    expect(d.doc.segments.length).toBeGreaterThanOrEqual(200);
    await d.whenSegments(10_000_000);
    expect(d.done).toBe(true);
  });

  it('stops when cancelled and never leaves a waiter hanging', async () => {
    const ac = new AbortController();
    const d = new BatchedDocument(big(300), { lang: 'en', title: 'T', signal: ac.signal, now: () => 1000 * Math.random() * 0 + performance.now() + 100 });
    const waiting = d.whenSegments(10_000_000);
    ac.abort();
    await d.finished;
    await waiting;
    expect(d.doc.segments.length).toBeLessThan(big(300).length / 20);
  });

  it('handles empty and symbol-only text', async () => {
    const empty = new BatchedDocument('', { lang: 'en', title: 'T' });
    await empty.finished;
    expect(empty.done).toBe(true);
    expect(empty.doc.segments).toHaveLength(0);
    const symbols = new BatchedDocument('••• ||| ---', { lang: 'en', title: 'T', clean: cleanPlainText });
    await symbols.finished;
    expect(symbols.doc.segments).toHaveLength(0);
  });

  it('prepares 1 MB of text in small slices rather than one long task', async () => {
    const longest = { ms: 0 };
    let last = performance.now();
    const d = new BatchedDocument(big(1000), {
      lang: 'en',
      title: 'T',
      clean: cleanPlainText,
      yieldFn: async () => {
        longest.ms = Math.max(longest.ms, performance.now() - last);
        await new Promise((r) => setTimeout(r, 0));
        last = performance.now();
      },
    });
    await d.finished;
    expect(d.doc.segments.length).toBeGreaterThan(5000);
    // Each stretch between yields stays near the 12 ms budget (generous bound for slow CI machines).
    expect(longest.ms).toBeLessThan(150);
  });
});

describe('toSpeakable', () => {
  it('makes résumé symbols speakable', () => {
    expect(toSpeakable('jane.doe@example.com | linkedin.com/in/janedoe')).toBe('jane dot doe at example dot com, linkedin dot com');
    expect(toSpeakable('Cut latency by 43% & added Redis')).toBe('Cut latency by 43 percent and added Redis');
    expect(toSpeakable('Skilled in C++ and React/Node')).toBe('Skilled in C plus plus and React Node');
    expect(toSpeakable('See https://example.org/a/very/long/path?x=1 now')).toBe('See example dot org now');
  });
  it('leaves ordinary sentences alone and never returns empty', () => {
    expect(toSpeakable('Hello there. This is fine, really!')).toBe('Hello there. This is fine, really!');
    expect(toSpeakable('***')).toBe('***');
  });
  it('plainest strips everything but words and basic punctuation', () => {
    expect(plainest('Weird ✨ text → here (ok)')).toBe('Weird text here ok');
    expect(plainest('→ ✨')).toBe('');
  });
});

describe('SpeechPlayer with a document that is still growing', () => {
  const g = globalThis as Record<string, unknown>;
  afterEach(() => {
    delete g.speechSynthesis;
    delete g.SpeechSynthesisUtterance;
    vi.useRealTimers();
  });

  function stubSpeech(): string[] {
    const spoken: string[] = [];
    g.SpeechSynthesisUtterance = class {
      onstart?: () => void;
      onend?: () => void;
      onerror?: () => void;
      lang = '';
      rate = 1;
      voice: unknown;
      constructor(readonly text: string) {}
    };
    g.speechSynthesis = {
      cancel() {},
      getVoices: () => [],
      speak(u: { text: string; onstart?: () => void; onend?: () => void }) {
        spoken.push(u.text);
        u.onstart?.();
        queueMicrotask(() => u.onend?.());
      },
    };
    return spoken;
  }

  it('waits at the end of what is ready, carries on when more arrives, and ends only when complete', async () => {
    vi.useFakeTimers();
    const spoken = stubSpeech();
    const segments = buildDocument('One. Two.').segments;
    let complete = false;
    const states: string[] = [];
    const p = new SpeechPlayer(segments, 'en-US', { onSegment() {}, onState: (s, m) => states.push(m ? `${s}:${m}` : s) }, { voiceURI: null, rate: 1, complete: () => complete });
    p.play(0);
    await vi.advanceTimersByTimeAsync(2000);
    expect(spoken).toEqual(['One.', 'Two.']);
    expect(p.state).toBe('buffering');
    expect(states.at(-1)).toBe('buffering:Preparing the next part…');

    segments.push({ i: 2, text: 'Three.', block: 1, chapter: 0, pauseAfterMs: 380 });
    p.appended();
    await vi.advanceTimersByTimeAsync(2000);
    expect(spoken).toEqual(['One.', 'Two.', 'Three.']);
    expect(p.state).toBe('buffering');

    complete = true;
    p.appended();
    expect(p.state).toBe('ended');
  });
});
