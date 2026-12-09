/**
 * Decides when a git process may start. Every spawn costs tens of ms (more on
 * Windows), and a burst of them (a refresh, the signature batches, the stats
 * view, LFS) competes for the same CPU and disk: without a cap, the commit the
 * user just clicked waits behind work nobody is looking at.
 *
 * - `interactive`: what the user is waiting on right now (a clicked commit's
 *   files and diff, an operation they started). Always starts at once; it
 *   still counts as running, so it delays the others.
 * - `normal`: the default. Starts while fewer than `limit` processes run.
 * - `background`: nobody waits on it (signatures, stats, LFS locks, the
 *   commit-graph write). At most `backgroundLimit` at a time, and only while
 *   no `normal` request waits.
 *
 * A slot is held only while the process runs (a streamed command: until its
 * output is consumed or it is stopped), so callers never wait on a slot while
 * holding one, and the queue can't deadlock.
 */
export type GitPriority = 'interactive' | 'normal' | 'background';

/** Gives the slot back. Safe to call more than once. */
export type Release = () => void;

interface Waiter {
  priority: 'normal' | 'background';
  grant: (release: Release) => void;
}

export class GitScheduler {
  private running = 0;
  private runningBackground = 0;
  private readonly normalQueue: Waiter[] = [];
  private readonly backgroundQueue: Waiter[] = [];

  constructor(readonly limit = 8, readonly backgroundLimit = 2) {}

  /** Processes running now / requests waiting (for tests and diagnostics). */
  get stats(): { running: number; runningBackground: number; waiting: number } {
    return {
      running: this.running,
      runningBackground: this.runningBackground,
      waiting: this.normalQueue.length + this.backgroundQueue.length,
    };
  }

  /** A slot right now, or null when `priority` has to wait. Synchronous, so a
   *  caller that gets one can spawn in the same tick. */
  tryAcquire(priority: GitPriority): Release | null {
    if (!this.canStart(priority)) return null;
    return this.take(priority);
  }

  /** Resolves with a slot; rejects with `signal.reason` if it aborts first. */
  acquire(priority: GitPriority, signal?: AbortSignal): Promise<Release> {
    const now = this.tryAcquire(priority);
    if (now) return Promise.resolve(now);
    if (signal?.aborted) return Promise.reject(signal.reason);
    const queued = priority === 'background' ? 'background' : 'normal';
    const queue = queued === 'background' ? this.backgroundQueue : this.normalQueue;
    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        priority: queued,
        grant: release => {
          signal?.removeEventListener('abort', onAbort);
          resolve(release);
        },
      };
      const onAbort = () => {
        const i = queue.indexOf(waiter);
        if (i !== -1) queue.splice(i, 1);
        reject(signal!.reason);
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      queue.push(waiter);
    });
  }

  private canStart(priority: GitPriority): boolean {
    if (priority === 'interactive') return true;
    if (this.running >= this.limit) return false;
    if (priority === 'normal') return this.normalQueue.length === 0;
    return this.normalQueue.length === 0
      && this.backgroundQueue.length === 0
      && this.runningBackground < this.backgroundLimit;
  }

  private take(priority: GitPriority): Release {
    this.running++;
    if (priority === 'background') this.runningBackground++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.running--;
      if (priority === 'background') this.runningBackground--;
      this.pump();
    };
  }

  private pump(): void {
    while (this.running < this.limit) {
      const next = this.normalQueue.shift()
        ?? (this.runningBackground < this.backgroundLimit ? this.backgroundQueue.shift() : undefined);
      if (!next) return;
      next.grant(this.take(next.priority));
    }
  }
}

/** Shared by every repository: the cost being capped is the machine's. */
export const gitScheduler = new GitScheduler();
