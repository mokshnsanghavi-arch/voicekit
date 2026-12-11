import { describe, expect, it, vi } from 'vitest';
import { clampText, MAX_READ_CHARS, memoryLimitMB } from '../../src/lib/guard/limits.ts';
import { measureMemoryMB, startMemoryWatchdog } from '../../src/lib/guard/memory.ts';

describe('memoryLimitMB', () => {
  it('scales with device memory within 600 to 1500 MB', () => {
    expect(memoryLimitMB(null)).toBe(1200);
    expect(memoryLimitMB(1)).toBe(600);
    expect(memoryLimitMB(4)).toBe(1024);
    expect(memoryLimitMB(8)).toBe(1500);
  });
});

describe('clampText', () => {
  it('leaves normal text alone', () => {
    expect(clampText('hello', 100)).toEqual({ text: 'hello', truncated: false, omitted: 0 });
  });

  it('cuts long text at a paragraph end and reports what was left out', () => {
    const para = 'Sentence one is here. Sentence two is here.\n\n';
    const text = para.repeat(20);
    const r = clampText(text, 300);
    expect(r.truncated).toBe(true);
    expect(r.text.length).toBeLessThanOrEqual(300);
    expect(r.text.endsWith('here.')).toBe(true);
    expect(r.omitted).toBe(text.length - (r.text.length + (text.slice(r.text.length).match(/^\s*/)?.[0].length ?? 0)) + (text.slice(r.text.length).match(/^\s*/)?.[0].length ?? 0));
  });

  it('caps at the default limit', () => {
    const r = clampText('word '.repeat(MAX_READ_CHARS));
    expect(r.truncated).toBe(true);
    expect(r.text.length).toBeLessThanOrEqual(MAX_READ_CHARS);
  });
});

describe('measureMemoryMB', () => {
  it('prefers the whole-page measurement when the page is isolated', async () => {
    const perf = { measureUserAgentSpecificMemory: async () => ({ bytes: 200 * 1_048_576 }), memory: { usedJSHeapSize: 5 * 1_048_576 } };
    expect(await measureMemoryMB(perf, true)).toBe(200);
  });
  it('falls back to the JS heap, then to nothing', async () => {
    expect(await measureMemoryMB({ memory: { usedJSHeapSize: 10 * 1_048_576 } }, false)).toBe(10);
    expect(await measureMemoryMB({}, true)).toBeNull();
  });
});

describe('startMemoryWatchdog', () => {
  it('calls onExceed once when memory goes over the limit, then stops', async () => {
    vi.useFakeTimers();
    const readings = [100, 400, 900, 5000];
    const measure = vi.fn(async () => readings.shift() ?? 5000);
    const onExceed = vi.fn();
    startMemoryWatchdog({ limitMB: 800, onExceed, intervalMs: 1000, measure });
    for (let i = 0; i < 10; i++) await vi.advanceTimersByTimeAsync(1000);
    expect(onExceed).toHaveBeenCalledTimes(1);
    expect(onExceed).toHaveBeenCalledWith(900);
    expect(measure).toHaveBeenCalledTimes(3);
    vi.useRealTimers();
  });

  it('can be stopped, and does nothing where memory cannot be measured', async () => {
    vi.useFakeTimers();
    const onExceed = vi.fn();
    const stop = startMemoryWatchdog({ limitMB: 1, onExceed, intervalMs: 1000, measure: async () => 999 });
    stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(onExceed).not.toHaveBeenCalled();
    startMemoryWatchdog({ limitMB: 1, onExceed, intervalMs: 1000, measure: async () => null });
    await vi.advanceTimersByTimeAsync(5000);
    expect(onExceed).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});
