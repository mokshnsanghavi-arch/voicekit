/**
 * Memory watchdog. While a job runs it checks how much memory the page uses
 * (including its workers) and calls `onExceed` once if that goes over the limit,
 * so the job can be stopped before the browser or the computer runs out of memory.
 *
 * Uses performance.measureUserAgentSpecificMemory() where available (Chrome and
 * Edge, on cross-origin-isolated pages like this one), else the older
 * performance.memory. Where neither exists it does nothing.
 */
interface MemoryResult {
  bytes: number;
}
interface PerfWithMemory {
  measureUserAgentSpecificMemory?: () => Promise<MemoryResult>;
  memory?: { usedJSHeapSize: number };
}

export async function measureMemoryMB(perf: PerfWithMemory = performance as unknown as PerfWithMemory, isolated = globalThis.crossOriginIsolated === true): Promise<number | null> {
  try {
    if (isolated && perf.measureUserAgentSpecificMemory) return (await perf.measureUserAgentSpecificMemory()).bytes / 1_048_576;
  } catch {
    /* not allowed here; fall through */
  }
  if (perf.memory) return perf.memory.usedJSHeapSize / 1_048_576;
  return null;
}

export interface WatchdogOptions {
  limitMB: number;
  onExceed: (usedMB: number) => void;
  intervalMs?: number;
  /** Injected in tests. */
  measure?: () => Promise<number | null>;
}

/** Returns a function that stops the watchdog. */
export function startMemoryWatchdog({ limitMB, onExceed, intervalMs = 3000, measure = () => measureMemoryMB() }: WatchdogOptions): () => void {
  let stopped = false;
  let tripped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const tick = async () => {
    if (stopped) return;
    const used = await measure();
    if (stopped) return;
    if (used !== null && used > limitMB && !tripped) {
      tripped = true;
      onExceed(used);
      return;
    }
    // Schedule the next check only after this one finished, so measurements never pile up.
    timer = setTimeout(() => void tick(), intervalMs);
  };
  timer = setTimeout(() => void tick(), intervalMs);

  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
