/**
 * Watches the Node.js this server runs on. When every recorded location is gone, the hooks and the guard
 * can no longer start it, and the panel asks the user to restart Agent Console.
 */
import fs from 'node:fs';
import type { FastifyInstance } from 'fastify';
import type { NodeStatus } from '../shared/types.js';
import type { EventBus } from './events.js';
import { fileState, nodeLocations } from './hook-launcher.js';

const INTERVAL_MS = 30_000;

/** One miss can be an installer swapping the file in place. */
const MISSES_BEFORE_MOVED = 2;

export class NodeWatch {
  private readonly bus: EventBus;
  private readonly locations: string[];
  private readonly startsAtLogin: () => boolean;
  private readonly intervalMs: number;
  private readonly stat: (file: string) => Promise<unknown>;
  private current: NodeStatus = { moved: false, startsAtLogin: false };
  private misses = 0;
  /** Counts stop() calls, so that a check which was waiting for the disk then is dropped. */
  private stops = 0;
  private pending: Promise<void> | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(o: {
    bus: EventBus;
    locations?: string[];
    startsAtLogin?: () => boolean;
    intervalMs?: number;
    stat?: (file: string) => Promise<unknown>;
  }) {
    this.bus = o.bus;
    this.locations = o.locations ?? nodeLocations();
    this.startsAtLogin = o.startsAtLogin ?? (() => false);
    this.intervalMs = o.intervalMs ?? INTERVAL_MS;
    this.stat = o.stat ?? ((file) => fs.promises.stat(file));
  }

  status(): NodeStatus {
    return { ...this.current };
  }

  /** While a check is still waiting for the disk, returns that one instead of starting another. */
  check(): Promise<void> {
    this.pending ??= this.look().finally(() => {
      this.pending = null;
    });
    return this.pending;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.check(), this.intervalMs);
    this.timer.unref();
  }

  stop(): void {
    this.stops += 1;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private async look(): Promise<void> {
    const stops = this.stops;
    const states = await Promise.all(this.locations.map((file) => fileState(file, this.stat)));
    if (stops !== this.stops) return;
    if (states.includes('present')) {
      this.misses = 0;
      this.change(false);
    } else if (!states.includes('unknown')) {
      this.misses += 1;
      if (this.misses >= MISSES_BEFORE_MOVED) this.change(true);
    }
  }

  private change(moved: boolean): void {
    if (moved === this.current.moved) return;
    this.current = { moved, startsAtLogin: moved && this.askStartsAtLogin() };
    this.bus.emit({ type: 'node-status.updated', status: this.status() });
  }

  private askStartsAtLogin(): boolean {
    try {
      return this.startsAtLogin();
    } catch {
      // It only picks the wording of the notice.
      return false;
    }
  }
}

export function registerNodeStatusRoutes(app: FastifyInstance, status: () => NodeStatus): void {
  app.get('/api/node-status', async () => status());
}
