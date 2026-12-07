/** Incoming bytes with "read exactly n bytes or time out" for request/response protocols. */
export class ByteQueue {
  private chunks: Uint8Array[] = [];
  private length = 0;
  private waiter?: () => void;

  push(chunk: Uint8Array): void {
    if (!chunk.length) return;
    this.chunks.push(chunk);
    this.length += chunk.length;
    this.waiter?.();
  }

  get available(): number {
    return this.length;
  }

  /** Throw away anything received so far (stale replies, MAVLink noise). */
  discard(): void {
    this.chunks = [];
    this.length = 0;
  }

  async read(n: number, timeoutMs: number): Promise<Uint8Array> {
    const deadline = Date.now() + timeoutMs;
    while (this.length < n) {
      const left = deadline - Date.now();
      if (left <= 0) throw new TimeoutError(`timed out waiting for ${n} byte(s)`);
      await new Promise<void>((resolve) => {
        const t = setTimeout(() => {
          this.waiter = undefined;
          resolve();
        }, left);
        this.waiter = () => {
          clearTimeout(t);
          this.waiter = undefined;
          resolve();
        };
      });
    }
    const out = new Uint8Array(n);
    let filled = 0;
    while (filled < n) {
      const c = this.chunks[0];
      const take = Math.min(c.length, n - filled);
      out.set(c.subarray(0, take), filled);
      filled += take;
      if (take === c.length) this.chunks.shift();
      else this.chunks[0] = c.subarray(take);
    }
    this.length -= n;
    return out;
  }
}

export class TimeoutError extends Error {}
