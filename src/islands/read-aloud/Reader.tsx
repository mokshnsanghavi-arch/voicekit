import { memo } from 'preact/compat';
import { useEffect, useRef } from 'preact/hooks';
import type { ReadDoc } from '../../lib/text/segment.ts';

interface Props {
  /** Grows while the rest of the text is prepared; the object itself never changes. */
  doc: ReadDoc;
  /** Bumped each time a batch is added, to draw the new blocks. */
  version: number;
  current: number;
  onPick: (i: number) => void;
  onKey: (e: KeyboardEvent) => void;
  lang: string;
}

/**
 * The text being read, one <span> per segment. Blocks are drawn once, as they
 * arrive; the highlight moves by toggling one attribute.
 */
export function Reader({ doc, version, current, onPick, onKey, lang }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const lastScrollByUser = useRef(0);
  const programmatic = useRef(false);

  // Move the highlight and keep it in view (unless the reader is scrolling around).
  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    root.querySelector('.seg[aria-current="true"]')?.removeAttribute('aria-current');
    const el = root.querySelector<HTMLElement>(`.seg[data-i="${current}"]`);
    if (!el) return;
    el.setAttribute('aria-current', 'true');
    if (Date.now() - lastScrollByUser.current < 5000) return;
    const r = el.getBoundingClientRect();
    const vh = window.innerHeight;
    if (r.top < vh * 0.15 || r.bottom > vh * 0.7) {
      const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
      programmatic.current = true;
      el.scrollIntoView({ block: 'center', behavior: reduce ? 'auto' : 'smooth' });
      setTimeout(() => (programmatic.current = false), 800);
    }
  }, [current, doc]);

  useEffect(() => {
    const onScroll = () => {
      if (!programmatic.current) lastScrollByUser.current = Date.now();
    };
    window.addEventListener('wheel', onScroll, { passive: true });
    window.addEventListener('touchmove', onScroll, { passive: true });
    return () => {
      window.removeEventListener('wheel', onScroll);
      window.removeEventListener('touchmove', onScroll);
    };
  }, []);

  return (
    <div
      ref={ref}
      class="reader"
      tabIndex={0}
      role="region"
      lang={lang}
      aria-label="Text being read. Use the up and down arrow keys to move between sentences, and Space to play or pause."
      onClick={(e) => {
        const seg = (e.target as HTMLElement).closest<HTMLElement>('.seg');
        if (seg?.dataset.i) {
          lastScrollByUser.current = 0;
          onPick(Number(seg.dataset.i));
        }
      }}
      onKeyDown={onKey}
    >
      <DocBody doc={doc} version={version} />
    </div>
  );
}

/**
 * One component per block, remembered by block number: when a batch adds blocks
 * only the new ones are drawn. Off-screen blocks are skipped by the browser
 * (content-visibility in read-aloud.css), so even a book stays cheap.
 */
const BlockView = memo(
  function BlockView({ doc, bi }: { doc: ReadDoc; bi: number }) {
    const b = doc.blocks[bi];
    if (!b) return null;
    const spans = b.segments.map((i) => (
      <span key={i} class="seg" data-i={i}>
        {doc.segments[i]?.text}{' '}
      </span>
    ));
    return b.kind === 'heading' ? <h2 class="reader__heading">{spans}</h2> : <p>{spans}</p>;
  },
  (a, b) => a.doc === b.doc && a.bi === b.bi,
);

function DocBody({ doc, version }: { doc: ReadDoc; version: number }) {
  void version;
  const out = [];
  for (let bi = 0; bi < doc.blocks.length; bi++) out.push(<BlockView key={bi} doc={doc} bi={bi} />);
  return <>{out}</>;
}
