import type { DflogRequest, OpenResult, SeriesRequest } from '../worker/dflog.worker.ts';
import type { Series } from '@gcs/dflog';

type Req = DflogRequest extends infer R ? (R extends { id: number } ? Omit<R, 'id'> : never) : never;

/** Promise wrapper around the log parsing worker. One worker per open log. */
export class LogReader {
  private worker = new Worker(new URL('../worker/dflog.worker.ts', import.meta.url), { type: 'module' });
  private next = 1;
  private calls = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

  constructor() {
    this.worker.onmessage = (ev: MessageEvent<{ id: number; ok: boolean; value?: unknown; error?: string }>) => {
      const c = this.calls.get(ev.data.id);
      this.calls.delete(ev.data.id);
      if (ev.data.ok) c?.resolve(ev.data.value);
      else c?.reject(new Error(ev.data.error));
    };
  }

  private call<T>(req: Req, transfer: Transferable[] = []): Promise<T> {
    const id = this.next++;
    return new Promise<T>((resolve, reject) => {
      this.calls.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.worker.postMessage({ ...req, id }, transfer);
    });
  }

  /** The bytes are moved to the worker (the caller's copy becomes unusable). */
  open(bytes: Uint8Array): Promise<OpenResult> {
    return this.call({ t: 'open', bytes }, [bytes.buffer]);
  }

  series(reqs: SeriesRequest[], maxPoints: number, t0?: number, t1?: number): Promise<Series[]> {
    return this.call({ t: 'series', reqs, maxPoints, t0, t1 });
  }

  dispose(): void {
    this.worker.terminate();
  }
}
