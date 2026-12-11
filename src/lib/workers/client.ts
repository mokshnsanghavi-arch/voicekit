import type { FromWorker, JobId, LoadInfo, Port, ToolSpec, ToWorker, WorkerError } from './protocol.ts';

export class JobError extends Error {
  constructor(readonly detail: WorkerError) {
    super(detail.message);
    this.name = 'JobError';
  }
}

export class JobCancelled extends Error {
  constructor() {
    super('Cancelled');
    this.name = 'JobCancelled';
  }
}

export interface JobHandlers<S extends ToolSpec> {
  onProgress?: (p: { stage: string; done?: number | undefined; total?: number | undefined }) => void;
  onPartial?: (data: S['partial']) => void;
}

export interface Job<T> {
  id: JobId;
  promise: Promise<T>;
  /** Ask the worker to stop at the next safe point (between sentences or audio pieces). */
  cancel(): void;
}

let counter = 0;
const newJobId = (): JobId => `${Date.now().toString(36)}-${(counter++).toString(36)}`;

/**
 * Page-side end of a tool worker. Tracks jobs by id and turns the message
 * stream into promises plus progress callbacks.
 */
export class WorkerClient<S extends ToolSpec> {
  private pending = new Map<JobId, { resolve: (v: unknown) => void; reject: (e: Error) => void; handlers: JobHandlers<S> }>();

  /** Set when this client's worker was adopted by another client (see enableRecycling). */
  private adoptedBy: WorkerClient<S> | null = null;
  private runs = 0;
  private recycling: { every: number; create: () => Worker; load: S['load'] } | null = null;
  private standby: { client: WorkerClient<S>; ready: boolean } | null = null;

  constructor(
    private port: Port<FromWorker<S>, ToWorker<S>>,
    private terminateFn?: () => void,
  ) {
    port.addEventListener('message', this.onMessage);
  }

  /**
   * WebAssembly memory only ever grows, and a long session leaves a model's worker holding far more than it
   * needs. Every `every` jobs a second worker is started and loaded in the background; as soon as no job is
   * running, new jobs go to it and the old worker is terminated, which gives all of its memory back.
   */
  enableRecycling(opts: { every: number; create: () => Worker; load: S['load'] }): void {
    this.recycling = opts;
  }

  private startStandby(): void {
    const rec = this.recycling;
    if (!rec || this.standby) return;
    const client = WorkerClient.fromWorker<S>(rec.create());
    const entry = { client, ready: false };
    this.standby = entry;
    client.load(rec.load).promise.then(
      () => {
        if (this.standby !== entry) return;
        entry.ready = true;
        this.maybeSwap();
      },
      () => {
        // Could not start a second worker: carry on with this one and try again later.
        client.terminate();
        if (this.standby === entry) this.standby = null;
        this.runs = 0;
      },
    );
  }

  private maybeSwap(): void {
    const sb = this.standby;
    if (!sb || !sb.ready || this.pending.size > 0) return;
    this.standby = null;
    const next = sb.client;
    this.port.removeEventListener('message', this.onMessage);
    this.terminateFn?.(); // frees everything the old worker held
    next.port.removeEventListener('message', next.onMessage);
    this.port = next.port;
    this.terminateFn = next.terminateFn;
    next.adoptedBy = this;
    this.port.addEventListener('message', this.onMessage);
    this.runs = 0;
  }

  static fromWorker<S extends ToolSpec>(worker: Worker): WorkerClient<S> {
    const client = new WorkerClient<S>(worker as unknown as Port<FromWorker<S>, ToWorker<S>>, () => worker.terminate());
    worker.addEventListener('error', (ev) => {
      client.failAll({ code: 'internal', message: `The worker stopped: ${ev.message || 'unknown error'}`, hint: 'Reload the page and try again.' });
    });
    return client;
  }

  load(payload: S['load'], handlers: JobHandlers<S> = {}): Job<LoadInfo> {
    return this.start<LoadInfo>({ type: 'load', jobId: newJobId(), payload } as ToWorker<S> & { jobId: JobId }, handlers);
  }

  run(payload: S['run'], handlers: JobHandlers<S> = {}, transfer: Transferable[] = []): Job<S['result']> {
    this.maybeSwap();
    if (this.recycling && ++this.runs >= this.recycling.every) this.startStandby();
    return this.start<S['result']>({ type: 'run', jobId: newJobId(), payload } as ToWorker<S> & { jobId: JobId }, handlers, transfer);
  }

  cancel(jobId: JobId): void {
    if (this.pending.has(jobId)) this.port.postMessage({ type: 'cancel', jobId });
  }

  /** Hard stop: kills the worker (and any model in it). Pending jobs reject as cancelled. */
  terminate(): void {
    this.standby?.client.terminate();
    this.standby = null;
    this.port.removeEventListener('message', this.onMessage);
    this.terminateFn?.();
    for (const [, p] of this.pending) p.reject(new JobCancelled());
    this.pending.clear();
  }

  private start<T>(msg: ToWorker<S>, handlers: JobHandlers<S>, transfer: Transferable[] = []): Job<T> {
    const { jobId } = msg;
    const promise = new Promise<T>((resolve, reject) => {
      this.pending.set(jobId, { resolve: resolve as (v: unknown) => void, reject, handlers });
    });
    this.port.postMessage(msg, transfer);
    return { id: jobId, promise, cancel: () => this.cancel(jobId) };
  }

  private failAll(error: WorkerError): void {
    if (this.adoptedBy) return this.adoptedBy.failAll(error);
    for (const [, p] of this.pending) p.reject(new JobError(error));
    this.pending.clear();
  }

  private onMessage = (ev: MessageEvent<FromWorker<S>>): void => {
    const m = ev.data;
    const p = this.pending.get(m.jobId);
    if (!p) return;
    switch (m.type) {
      case 'progress':
        p.handlers.onProgress?.({ stage: m.stage, done: m.done, total: m.total });
        break;
      case 'partial':
        p.handlers.onPartial?.(m.data);
        break;
      case 'ready':
        this.pending.delete(m.jobId);
        p.resolve(m.info);
        break;
      case 'result':
        this.pending.delete(m.jobId);
        p.resolve(m.data);
        this.maybeSwap();
        break;
      case 'error':
        this.pending.delete(m.jobId);
        p.reject(new JobError(m.error));
        break;
      case 'cancelled':
        this.pending.delete(m.jobId);
        p.reject(new JobCancelled());
        this.maybeSwap();
        break;
      default: {
        const never: never = m;
        throw new Error(`Unknown message ${JSON.stringify(never)}`);
      }
    }
  };
}
