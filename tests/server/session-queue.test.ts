import { describe, expect, it } from 'vitest';
import { SessionQueue } from '../../src/server/session-queue.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('SessionQueue', () => {
  it('runs jobs of one session in call order', async () => {
    const q = new SessionQueue();
    const order: string[] = [];
    const a = q.run('s1', async () => {
      await sleep(10);
      order.push('a');
    });
    const b = q.run('s1', async () => {
      order.push('b');
    });
    await Promise.all([a, b]);
    expect(order).toEqual(['a', 'b']);
  });

  it('a rejected job does not block the next', async () => {
    const q = new SessionQueue();
    const first = q.run('s1', async () => {
      throw new Error('boom');
    });
    const second = q.run('s1', async () => 'ok');
    await expect(first).rejects.toThrow('boom');
    await expect(second).resolves.toBe('ok');
  });

  it('different sessions run independently', async () => {
    const q = new SessionQueue();
    const order: string[] = [];
    const slow = q.run('A', async () => {
      await sleep(30);
      order.push('A');
    });
    const fast = q.run('B', async () => {
      order.push('B');
    });
    await Promise.all([slow, fast]);
    expect(order).toEqual(['B', 'A']);
  });
});
