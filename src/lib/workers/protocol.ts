/**
 * Typed messages between a tool page and its worker.
 *
 * Each tool describes itself with a ToolSpec (what "load" and "run" take, what
 * partial and final results look like). The message unions below are generic
 * over that spec, so a new tool gets a fully typed channel by declaring one
 * interface — nothing here changes.
 *
 * Flow for one job:
 *   page  → worker  { type: 'load' }                 load/prepare a model
 *   worker → page   { type: 'progress' }*            0..n
 *   worker → page   { type: 'ready' }                model is usable
 *   page  → worker  { type: 'run' }                  do the work
 *   worker → page   { type: 'progress' | 'partial' }* 0..n
 *   worker → page   { type: 'result' | 'error' | 'cancelled' }   exactly one
 *   page  → worker  { type: 'cancel' }               any time
 */

export interface ToolSpec {
  load: unknown;
  run: unknown;
  partial: unknown;
  result: unknown;
}

export type JobId = string;

export type ErrorCode =
  | 'model-load-failed'
  | 'out-of-memory'
  | 'unsupported-input'
  | 'unsupported-device'
  | 'network'
  | 'internal';

export interface WorkerError {
  code: ErrorCode;
  /** What happened, in plain words. */
  message: string;
  /** What the user can do next. */
  hint: string;
}

export interface LoadInfo {
  device: 'webgpu' | 'wasm';
  dtype: string | Record<string, string>;
  threads: number;
}

export type ToWorker<S extends ToolSpec> =
  | { type: 'load'; jobId: JobId; payload: S['load'] }
  | { type: 'run'; jobId: JobId; payload: S['run'] }
  | { type: 'cancel'; jobId: JobId };

export type FromWorker<S extends ToolSpec> =
  | { type: 'progress'; jobId: JobId; stage: string; done?: number; total?: number }
  | { type: 'ready'; jobId: JobId; info: LoadInfo }
  | { type: 'partial'; jobId: JobId; data: S['partial'] }
  | { type: 'result'; jobId: JobId; data: S['result'] }
  | { type: 'error'; jobId: JobId; error: WorkerError }
  | { type: 'cancelled'; jobId: JobId };

/** Messages that end a job. */
export type Terminal<S extends ToolSpec> = Extract<FromWorker<S>, { type: 'result' | 'error' | 'cancelled' | 'ready' }>;

export function isTerminal<S extends ToolSpec>(m: FromWorker<S>): m is Terminal<S> {
  return m.type === 'result' || m.type === 'error' || m.type === 'cancelled' || m.type === 'ready';
}

/** Minimal port interface so the client and host work with Worker, MessagePort or a test double. */
export interface Port<In, Out> {
  postMessage(message: Out, transfer?: Transferable[]): void;
  addEventListener(type: 'message', listener: (ev: MessageEvent<In>) => void): void;
  removeEventListener(type: 'message', listener: (ev: MessageEvent<In>) => void): void;
}

/** Turn any thrown value into a WorkerError a person can act on. */
export function toWorkerError(err: unknown): WorkerError {
  const msg = err instanceof Error ? err.message : String(err);
  if (/out of memory|allocation failed|RangeError: Array buffer allocation|memory access out of bounds/i.test(msg)) {
    return {
      code: 'out-of-memory',
      message: 'This device ran out of memory.',
      hint: 'Close other tabs and try again, or pick a smaller model in the settings above.',
    };
  }
  if (/fetch|network|Failed to load|NetworkError/i.test(msg)) {
    return {
      code: 'network',
      message: 'A model file could not be loaded.',
      hint: 'Check your connection and try the download again. Files already downloaded are kept.',
    };
  }
  return { code: 'internal', message: `Something went wrong: ${msg}`, hint: 'Reload the page and try again. If it keeps happening, try a different browser.' };
}
