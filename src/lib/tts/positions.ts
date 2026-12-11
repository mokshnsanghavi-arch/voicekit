import { db, type ListeningPosition } from '../storage/db.ts';
import type { Segment } from '../text/segment.ts';

export async function docIdFor(sourceKey: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sourceKey));
  return Array.from(new Uint8Array(hash).slice(0, 12), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function loadPosition(docId: string): Promise<ListeningPosition | undefined> {
  try {
    return await (await db()).get('positions', docId);
  } catch {
    return undefined;
  }
}

export async function savePosition(p: Omit<ListeningPosition, 'updatedAt'>): Promise<void> {
  try {
    await (await db()).put('positions', { ...p, updatedAt: Date.now() });
  } catch {
    /* Storage can be unavailable (private browsing); listening still works. */
  }
}

export async function forgetPosition(docId: string): Promise<void> {
  try {
    await (await db()).delete('positions', docId);
  } catch {
    /* ignore */
  }
}

/**
 * Where to resume: the saved index if that sentence is still there, otherwise
 * the nearest sentence with the same text (the user may have edited the text).
 */
export function resolvePosition(saved: Pick<ListeningPosition, 'sentenceIndex' | 'sentenceText'>, segments: Segment[]): number {
  const i = saved.sentenceIndex;
  if (segments[i]?.text === saved.sentenceText) return i;
  let best = -1;
  for (const s of segments) {
    if (s.text === saved.sentenceText && (best === -1 || Math.abs(s.i - i) < Math.abs(best - i))) best = s.i;
  }
  if (best !== -1) return best;
  return Math.max(0, Math.min(segments.length - 1, i));
}
