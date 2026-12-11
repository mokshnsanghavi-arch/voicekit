import { describe, expect, it } from 'vitest';
import { JobCancelled, JobError, WorkerClient } from '../../src/lib/workers/client.ts';
import { serve } from '../../src/lib/workers/host.ts';
import type { FromWorker, Port, ToWorker } from '../../src/lib/workers/protocol.ts';

/** A toy tool: "run" counts up to n, sending each number as a partial. */
interface CountSpec {
  load: { fail?: boolean };
  run: { n: number; stepMs?: number; throwAt?: number };
  partial: number;
  result: { sum: number };
}

function connect() {
  const { port1, port2 } = new MessageChannel();
  serve<CountSpec>(port2 as unknown as Port<ToWorker<CountSpec>, FromWorker<CountSpec>>, {
    async load(payload, ctx) {
      ctx.progress('loading', 1, 2);
      if (payload.fail) throw new Error('failed to fetch model');
      ctx.progress('loading', 2, 2);
      return { device: 'wasm', dtype: 'q8', threads: 1 };
    },
    async run({ n, stepMs = 0, throwAt }, ctx) {
      let sum = 0;
      for (let i = 1; i <= n; i++) {
        ctx.signal.throwIfAborted();
        if (i === throwAt) throw new Error('RangeError: Array buffer allocation failed');
        if (stepMs) await new Promise((r) => setTimeout(r, stepMs));
        sum += i;
        ctx.partial(i);
      }
      return { result: { sum } };
    },
  });
  port1.start();
  port2.start();
  const client = new WorkerClient<CountSpec>(port1 as unknown as Port<FromWorker<CountSpec>, ToWorker<CountSpec>>, () => {
    port1.close();
    port2.close();
  });
  return client;
}

describe('worker protocol', () => {
  it('load reports progress then resolves with device info', async () => {
    const client = connect();
    const progress: unknown[] = [];
    const info = await client.load({}, { onProgress: (p) => progress.push(p) }).promise;
    expect(info).toEqual({ device: 'wasm', dtype: 'q8', threads: 1 });
    expect(progress).toEqual([
      { stage: 'loading', done: 1, total: 2 },
      { stage: 'loading', done: 2, total: 2 },
    ]);
    client.terminate();
  });

  it('run streams partials in order, then the result', async () => {
    const client = connect();
    const partials: number[] = [];
    const result = await client.run({ n: 5 }, { onPartial: (p) => partials.push(p) }).promise;
    expect(partials).toEqual([1, 2, 3, 4, 5]);
    expect(result).toEqual({ sum: 15 });
    client.terminate();
  });

  it('turns errors into a message and a next step', async () => {
    const client = connect();
    const err = await client.load({ fail: true }).promise.catch((e) => e);
    expect(err).toBeInstanceOf(JobError);
    expect((err as JobError).detail.code).toBe('network');
    expect((err as JobError).detail.hint).toMatch(/try/i);

    const oom = await client.run({ n: 5, throwAt: 3 }).promise.catch((e) => e);
    expect((oom as JobError).detail.code).toBe('out-of-memory');
    client.terminate();
  });

  it('cancels a running job partway through', async () => {
    const client = connect();
    const partials: number[] = [];
    const job = client.run({ n: 100, stepMs: 5 }, { onPartial: (p) => partials.push(p) });
    setTimeout(() => job.cancel(), 30);
    await expect(job.promise).rejects.toBeInstanceOf(JobCancelled);
    expect(partials.length).toBeGreaterThan(0);
    expect(partials.length).toBeLessThan(100);
    client.terminate();
  });

  it('runs queued jobs one at a time, and the worker stays usable after a cancel', async () => {
    const client = connect();
    const a = client.run({ n: 3, stepMs: 5 });
    const b = client.run({ n: 4 });
    a.cancel();
    await expect(a.promise).rejects.toBeInstanceOf(JobCancelled);
    await expect(b.promise).resolves.toEqual({ sum: 10 });
    client.terminate();
  });

  it('terminate rejects pending jobs as cancelled', async () => {
    const client = connect();
    const job = client.run({ n: 1000, stepMs: 5 });
    client.terminate();
    await expect(job.promise).rejects.toBeInstanceOf(JobCancelled);
  });
});
