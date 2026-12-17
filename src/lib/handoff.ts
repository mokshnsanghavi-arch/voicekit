/**
 * Passing text between the tools ("Summarise this transcript", "Read aloud").
 * The text goes through sessionStorage, which stays in this browser tab: it is
 * never sent anywhere, and it is read once and removed.
 */
export type HandoffTarget = 'summarise' | 'read-aloud';

const key = (to: HandoffTarget) => (to === 'summarise' ? 'vk.handoff' : 'vk.readaloud');

export function sendTo(to: HandoffTarget, text: string, title: string): boolean {
  try {
    sessionStorage.setItem(key(to), JSON.stringify({ text, title }));
  } catch {
    return false;
  }
  location.href = to === 'summarise' ? '/summarise/' : '/read-aloud/';
  return true;
}

export function takeFrom(to: HandoffTarget): { text: string; title: string } | null {
  try {
    const raw = sessionStorage.getItem(key(to));
    if (!raw) return null;
    sessionStorage.removeItem(key(to));
    const h = JSON.parse(raw) as { text?: unknown; title?: unknown };
    if (typeof h.text !== 'string' || !h.text.trim()) return null;
    return { text: h.text, title: typeof h.title === 'string' ? h.title : '' };
  } catch {
    return null;
  }
}
