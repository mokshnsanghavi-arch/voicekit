import { toWorkerError, type FromWorker, type JobId, type LoadInfo, type Port, type ToolSpec, type ToWorker } from './protocol.ts';

export interface JobContext<S extends ToolSpec> {
  jobId: JobId;
  /** Aborted when the page sends `cancel`. Check it between units of work. */
  signal: AbortSignal;
  progress(stage: string, done?: number, total?: number): void;
  partial(data: S['partial'], transfer?: Transferable[]): void;
}

export interface ToolHandlers<S extends ToolSpec> {
  load(payload: S['load'], ctx: JobContext<S>): Promise<LoadInfo>;
  run(payload: S['run'], ctx: JobContext<S>): Promise<{ result: S['result']; transfer?: Transferable[] }>;
}

/**
 * Worker-side end of the protocol. Jobs run one at a time (a model can only do
 * one thing at once); `cancel` is handled immediately, even mid-job.
 */
export function serve<S extends ToolSpec>(port: Port<ToWorker<S>, FromWorker<S>>, handlers: ToolHandlers<S>): void {
  const controllers = new Map<JobId, AbortController>();
  let queue: Promise<void> = Promise.resolve();
  const post = (m: FromWorker<S>, transfer: Transferable[] = []) => port.postMessage(m, transfer);

  port.addEventListener('message', (ev) => {
    const msg = ev.data;
    if (msg.type === 'cancel') {
      controllers.get(msg.jobId)?.abort();
      return;
    }
    const controller = new AbortController();
    controllers.set(msg.jobId, controller);
    queue = queue.then(() => runJob(msg, controller.signal)).finally(() => controllers.delete(msg.jobId));
  });

  async function runJob(msg: Exclude<ToWorker<S>, { type: 'cancel' }>, signal: AbortSignal): Promise<void> {
    const { jobId } = msg;
    if (signal.aborted) return post({ type: 'cancelled', jobId });
    const ctx: JobContext<S> = {
      jobId,
      signal,
      progress: (stage, done, total) => post({ type: 'progress', jobId, stage, ...(done !== undefined && { done }), ...(total !== undefined && { total }) }),
      partial: (data, transfer) => post({ type: 'partial', jobId, data }, transfer),
    };
    try {
      if (msg.type === 'load') {
        const info = await handlers.load(msg.payload, ctx);
        post({ type: 'ready', jobId, info });
      } else {
        const { result, transfer } = await handlers.run(msg.payload, ctx);
        if (signal.aborted) return post({ type: 'cancelled', jobId });
        post({ type: 'result', jobId, data: result }, transfer);
      }
    } catch (err) {
      if (signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
        post({ type: 'cancelled', jobId });
      } else {
        post({ type: 'error', jobId, error: toWorkerError(err) });
      }
    }
  }
}
