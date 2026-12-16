/**
 * Runs jobs of one session in call order. A rejected job does not block the next one, and the
 * bookkeeping entry of a session is dropped once its queue is empty.
 */
export class SessionQueue {
  private tails = new Map<string, Promise<unknown>>();

  run<T>(sessionId: string, fn: () => Promise<T>): Promise<T> {
    const run = (this.tails.get(sessionId) ?? Promise.resolve()).then(fn, fn);
    const tail = run.catch(() => undefined);
    this.tails.set(sessionId, tail);
    void tail.then(() => {
      if (this.tails.get(sessionId) === tail) this.tails.delete(sessionId);
    });
    return run;
  }
}
