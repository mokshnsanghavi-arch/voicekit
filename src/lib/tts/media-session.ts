import { SITE_NAME } from '../../config/site.ts';
import type { Player, PlayerState } from './player.ts';

/**
 * Lock-screen and notification controls. Previous/next move by one sentence,
 * the seek buttons move by one sentence too (sentence boundaries are where
 * jumping sounds natural).
 */
export function bindMediaSession(getPlayer: () => Player | null): () => void {
  if (!('mediaSession' in navigator)) return () => {};
  const ms = navigator.mediaSession;
  const handlers: [MediaSessionAction, MediaSessionActionHandler][] = [
    ['play', () => getPlayer()?.play()],
    ['pause', () => getPlayer()?.pause()],
    ['stop', () => getPlayer()?.pause()],
    ['previoustrack', () => step(-1)],
    ['nexttrack', () => step(1)],
    ['seekbackward', () => step(-1)],
    ['seekforward', () => step(1)],
  ];
  const step = (d: number) => {
    const p = getPlayer();
    if (p) p.seek(p.current + d);
  };
  for (const [action, fn] of handlers) {
    try {
      ms.setActionHandler(action, fn);
    } catch {
      /* action not supported on this browser */
    }
  }
  return () => {
    for (const [action] of handlers) {
      try {
        ms.setActionHandler(action, null);
      } catch {
        /* ignore */
      }
    }
    ms.metadata = null;
  };
}

export function updateMediaSession(meta: { title: string; chapter?: string | undefined }, state: PlayerState): void {
  if (!('mediaSession' in navigator)) return;
  const ms = navigator.mediaSession;
  const album = meta.chapter && meta.chapter !== meta.title ? meta.chapter : 'Read Aloud';
  if (ms.metadata?.title !== meta.title || ms.metadata?.album !== album) {
    ms.metadata = new MediaMetadata({
      title: meta.title,
      artist: SITE_NAME,
      album,
      artwork: [
        { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
        { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
      ],
    });
  }
  ms.playbackState = state === 'playing' || state === 'buffering' ? 'playing' : state === 'paused' ? 'paused' : 'none';
}
