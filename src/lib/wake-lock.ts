/**
 * Keeps the screen on while a long job runs. The browser drops the lock when
 * the tab is hidden, so we take it again when the tab comes back.
 * Does nothing (and never throws) where the Screen Wake Lock API is missing.
 */
interface WakeLockSentinelLike {
  released: boolean;
  release(): Promise<void>;
}
interface NavigatorWithWakeLock {
  wakeLock?: { request(type: 'screen'): Promise<WakeLockSentinelLike> };
}

export function createWakeLock() {
  let sentinel: WakeLockSentinelLike | null = null;
  let wanted = false;

  async function acquire(): Promise<boolean> {
    wanted = true;
    const api = (navigator as unknown as NavigatorWithWakeLock).wakeLock;
    if (!api || document.visibilityState !== 'visible') return false;
    try {
      if (!sentinel || sentinel.released) sentinel = await api.request('screen');
      return true;
    } catch {
      return false;
    }
  }

  const onVisible = () => {
    if (wanted && document.visibilityState === 'visible') void acquire();
  };
  document.addEventListener('visibilitychange', onVisible);

  async function release(): Promise<void> {
    wanted = false;
    const s = sentinel;
    sentinel = null;
    if (s && !s.released) await s.release().catch(() => {});
  }

  function dispose(): void {
    document.removeEventListener('visibilitychange', onVisible);
    void release();
  }

  return { acquire, release, dispose, get active() { return !!sentinel && !sentinel.released; } };
}
