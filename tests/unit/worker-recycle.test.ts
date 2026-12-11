import { describe, expect, it } from 'vitest';
import { WorkerClient } from '../../src/lib/workers/client.ts';

class FakeWorker extends EventTarget {
  static all: FakeWorker[] = [];
  terminated = false;
  handled = 0;
  constructor() {
    super();
    FakeWorker.all.push(this);
  }
  postMessage(msg: { type: string; jobId: string }) {
    if (this.terminated) return;
    this.handled++;
    queueMicrotask(() => {
      const data = msg.type === 'load' ? { type: 'ready', jobId: msg.jobId, info: {} } : { type: 'result', jobId: msg.jobId, data: { from: FakeWorker.all.indexOf(this) } };
      this.dispatchEvent(Object.assign(new Event('message'), { data }));
    });
  }
  terminate() {
    this.terminated = true;
  }
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('WorkerClient recycling', () => {
  it('swaps in a fresh worker after N jobs and terminates the old one, without losing jobs', async () => {
    FakeWorker.all = [];
    const make = () => new FakeWorker() as unknown as Worker;
    const client = WorkerClient.fromWorker<never>(make());
    client.enableRecycling({ every: 3, create: make, load: {} as never });
    const from: number[] = [];
    for (let i = 0; i < 8; i++) {
      const r = (await client.run({} as never).promise) as unknown as { from: number };
      from.push(r.from);
      await tick();
    }
    // First jobs on worker 0, then everything on worker 1 once it was ready; worker 0 is gone.
    expect(from.slice(0, 2)).toEqual([0, 0]);
    // Later jobs run on replacement workers (it recycles again every 3 jobs); the old ones are terminated.
    expect(from.at(-1)).toBeGreaterThanOrEqual(1);
    expect(FakeWorker.all[0]?.terminated).toBe(true);
    expect(FakeWorker.all[from.at(-1)!]?.terminated).toBe(false);
    expect(FakeWorker.all.filter((w) => !w.terminated).length).toBeLessThanOrEqual(2); // the serving worker, plus at most one standby
    client.terminate();
    expect(FakeWorker.all.every((w) => w.terminated)).toBe(true);
  });

  it('never swaps while a job is running', async () => {
    FakeWorker.all = [];
    const make = () => new FakeWorker() as unknown as Worker;
    const client = WorkerClient.fromWorker<never>(make());
    client.enableRecycling({ every: 1, create: make, load: {} as never });
    const job = client.run({} as never); // starts a standby, but this job is still pending
    expect(FakeWorker.all[0]?.terminated).toBe(false);
    await job.promise;
    await tick();
    expect(FakeWorker.all[0]?.terminated).toBe(true);
    client.terminate();
  });
});
