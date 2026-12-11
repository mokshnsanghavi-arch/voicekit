/**
 * Prepares long text without ever blocking the page.
 *
 * A pasted résumé or a whole book used to be cleaned, split into sentences and
 * drawn in one go on the main thread. Here the text is cut into batches at
 * paragraph (or line, or sentence) boundaries, and each batch is cleaned and
 * segmented in turn, yielding to the browser whenever a time slice is used up.
 * The first batch is small so the first sentences exist within a few
 * milliseconds; the rest follows in the background while playback has already
 * started. Segment indexes never change as batches arrive.
 */
import { DocumentBuilder, type DocLanguage, type ReadDoc } from './segment.ts';

/** Characters in the first batch (kept small so listening can start at once) and in each later one. */
export const FIRST_BATCH_CHARS = 1200;
export const NEXT_BATCH_CHARS = 4000;
/** Longest stretch of work before handing control back to the browser. */
export const SLICE_MS = 12;

const TERMINAL_LINE = /[.!?।॥…:;"')\]]\s*\n/g;

/**
 * Where to end a batch that starts at `pos` and should be about `target`
 * characters long, in order of preference: a blank line, the end of a line that
 * ends a sentence, any line break, any space. Always returns more than `pos`.
 */
export function batchEnd(text: string, pos: number, target: number): number {
  const ideal = pos + target;
  const lo = pos + Math.floor(target * 0.5);
  const hi = Math.min(text.length, pos + Math.ceil(target * 1.5));
  if (hi >= text.length && text.length - pos <= Math.ceil(target * 1.5)) return text.length;

  // 1. A blank line: the one after the ideal point, else the last one before it.
  const after = text.indexOf('\n\n', ideal);
  if (after !== -1 && after <= hi) return after + 2;
  const before = text.lastIndexOf('\n\n', ideal);
  if (before >= lo) return before + 2;

  // 2. A line that ends a sentence.
  TERMINAL_LINE.lastIndex = ideal;
  const m = TERMINAL_LINE.exec(text);
  if (m && m.index + m[0].length <= hi) return m.index + m[0].length;

  // 3. Any line break.
  const nl = text.indexOf('\n', ideal);
  if (nl !== -1 && nl < hi) return nl + 1;
  const nlBefore = text.lastIndexOf('\n', ideal);
  if (nlBefore >= lo) return nlBefore + 1;

  // 4. Any space.
  const sp = text.indexOf(' ', ideal);
  if (sp !== -1 && sp < hi) return sp + 1;
  const spBefore = text.lastIndexOf(' ', ideal);
  if (spBefore >= lo) return spBefore + 1;

  // 5. One unbroken run (a long URL, say): cut it, but never between the halves of an emoji.
  let end = Math.min(ideal, text.length);
  const unit = text.charCodeAt(end - 1);
  if (unit >= 0xd800 && unit <= 0xdbff) end--;
  return Math.max(pos + 1, end);
}

export function splitIntoBatches(text: string, first = FIRST_BATCH_CHARS, next = NEXT_BATCH_CHARS): string[] {
  const out: string[] = [];
  let pos = 0;
  let target = first;
  while (pos < text.length) {
    const end = batchEnd(text, pos, target);
    out.push(text.slice(pos, end));
    pos = end;
    target = next;
  }
  return out;
}

/** Let the browser paint and handle input. */
export function yieldToMain(): Promise<void> {
  const s = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  if (s?.yield) return s.yield();
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export interface BatchedOptions {
  lang: DocLanguage;
  title: string;
  /** Tidy one batch (cleanPlainText for pasted text). Omit when the text is already clean. */
  clean?: (batch: string) => string;
  firstChars?: number;
  nextChars?: number;
  sliceMs?: number;
  signal?: AbortSignal;
  /** Called after every batch, so the page can show the new sentences. */
  onBatch?: (state: { segments: number; fraction: number; done: boolean }) => void;
  /** Injected in tests. */
  now?: () => number;
  yieldFn?: () => Promise<void>;
}

/**
 * A document that fills itself in. `doc` is the same object throughout (its
 * arrays only grow), so players and readers can hold on to it.
 */
export class BatchedDocument {
  readonly doc: ReadDoc;
  done = false;
  /** 0..1 of the text that has been prepared. */
  fraction = 0;
  /** Resolves once the first batch is in `doc`. */
  readonly firstReady: Promise<void>;
  /** Resolves when everything is prepared (or the work was cancelled). */
  readonly finished: Promise<void>;

  private readonly builder: DocumentBuilder;
  private waiters: { n: number; resolve: () => void }[] = [];
  private resolveFirst!: () => void;

  constructor(
    text: string,
    private readonly opts: BatchedOptions,
  ) {
    this.builder = new DocumentBuilder(opts.lang, opts.title);
    this.doc = this.builder.doc;
    this.firstReady = new Promise((r) => (this.resolveFirst = r));
    this.finished = this.run(splitIntoBatches(text, opts.firstChars, opts.nextChars));
  }

  /** Resolves when at least `n` segments exist, or when everything has been prepared. */
  whenSegments(n: number): Promise<void> {
    if (this.doc.segments.length >= n || this.done) return Promise.resolve();
    return new Promise((resolve) => this.waiters.push({ n, resolve }));
  }

  private release(): void {
    this.waiters = this.waiters.filter((w) => {
      const ready = this.done || this.doc.segments.length >= w.n;
      if (ready) w.resolve();
      return !ready;
    });
  }

  private async run(batches: string[]): Promise<void> {
    const { clean, signal, onBatch, sliceMs = SLICE_MS, now = () => performance.now(), yieldFn = yieldToMain } = this.opts;
    const total = batches.reduce((n, b) => n + b.length, 0) || 1;
    let doneChars = 0;
    let sliceStart = now();
    try {
      for (let k = 0; k < batches.length; k++) {
        if (signal?.aborted) return;
        const batch = batches[k] ?? '';
        this.builder.addText(clean ? clean(batch) : batch);
        doneChars += batch.length;
        const last = k === batches.length - 1;
        if (last) {
          this.builder.finish();
          this.done = true;
        }
        this.fraction = last ? 1 : doneChars / total;
        if (k === 0) this.resolveFirst();
        this.release();
        onBatch?.({ segments: this.doc.segments.length, fraction: this.fraction, done: this.done });
        // Always let the page draw after the first batch, so the first sentences appear before the rest is prepared.
        if (!last && (k === 0 || now() - sliceStart >= sliceMs)) {
          await yieldFn();
          sliceStart = now();
        }
      }
      if (batches.length === 0) {
        this.builder.finish();
        this.done = true;
        this.fraction = 1;
        this.resolveFirst();
        this.release();
        onBatch?.({ segments: 0, fraction: 1, done: true });
      }
    } finally {
      // Cancelled or failed: nobody should be left waiting.
      this.resolveFirst();
      this.done = this.done || !!signal?.aborted;
      this.release();
    }
  }
}
