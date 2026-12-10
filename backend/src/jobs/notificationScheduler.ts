import type pg from 'pg';
import type { Logger } from 'pino';
import { onChange } from '../modules/notifications/changeNotifier.js';
import { recomputeNotifications, type RecomputeResult } from '../modules/notifications/service.js';

export interface NotificationSchedulerOptions {
  pool: pg.Pool;
  logger: Logger;
  /** Periodic run interval (default 15 minutes). */
  intervalMs?: number;
  /** Delay between a committed change and the recompute it triggers (default 5 s, max 60 s). */
  debounceMs?: number;
  /** Test hook; defaults to the real computation. */
  recompute?: (pool: pg.Pool) => Promise<RecomputeResult>;
}

export interface NotificationScheduler {
  /** Runs now (or queues one more run when one is in flight). Never rejects. */
  runNow(): Promise<void>;
  stop(): void;
}

export const DEFAULT_INTERVAL_MS = 15 * 60 * 1000;
export const DEFAULT_DEBOUNCE_MS = 5_000;
export const MAX_DEBOUNCE_MS = 60_000;

/**
 * Recomputes notifications every `intervalMs` and shortly after `notifyChange()`. Timers are
 * unref'd so they never keep the process alive. A failed run is logged and the existing
 * notifications stay as they were (the recompute is transactional); the next run retries.
 * Start it from server.ts, not from createApp.
 */
export function startNotificationScheduler(opts: NotificationSchedulerOptions): NotificationScheduler {
  const { pool, logger } = opts;
  const intervalMs = opts.intervalMs ?? DEFAULT_INTERVAL_MS;
  const debounceMs = Math.min(opts.debounceMs ?? DEFAULT_DEBOUNCE_MS, MAX_DEBOUNCE_MS);
  const recompute = opts.recompute ?? recomputeNotifications;

  let running: Promise<void> | null = null;
  let dirty = false;
  let debounce: NodeJS.Timeout | null = null;
  let stopped = false;

  async function once(): Promise<void> {
    try {
      const r = await recompute(pool);
      logger.debug({ ...r }, 'notifications recomputed');
    } catch (err) {
      logger.error({ err }, 'notification recompute failed; existing notifications kept, retrying next run');
    }
  }

  function runNow(): Promise<void> {
    if (stopped) return Promise.resolve();
    if (running) {
      dirty = true;
      return running;
    }
    running = (async () => {
      do {
        dirty = false;
        await once();
      } while (dirty && !stopped);
    })().finally(() => {
      running = null;
    });
    return running;
  }

  const interval = setInterval(() => void runNow(), intervalMs);
  interval.unref();

  const off = onChange(() => {
    if (stopped || debounce) return;
    debounce = setTimeout(() => {
      debounce = null;
      void runNow();
    }, debounceMs);
    debounce.unref();
  });

  void runNow();

  return {
    runNow,
    stop() {
      stopped = true;
      clearInterval(interval);
      if (debounce) clearTimeout(debounce);
      debounce = null;
      off();
    },
  };
}
