import { parseCommitRecord } from './git-parser';
import type { Commit } from './types';

/** A paused cursor gives its process back after this long (Windows keeps pack files open). */
export const LOG_CURSOR_IDLE_MS = 15_000;

/**
 * Inserts each stash row right above its base commit, when that commit is in
 * `commits`; returns the rows whose base isn't (yet).
 */
export function spliceStashRows(commits: Commit[], stashCommits: Commit[]): Commit[] {
  if (stashCommits.length === 0) return [];
  const commitHashIndex = new Map<string, number>();
  for (let i = 0; i < commits.length; i++) commitHashIndex.set(commits[i].hash, i);
  const insertions: Array<{ idx: number; commit: Commit }> = [];
  const left: Commit[] = [];
  for (const sc of stashCommits) {
    const parentIdx = commitHashIndex.get(sc.parents[0]);
    if (parentIdx !== undefined) insertions.push({ idx: parentIdx, commit: sc });
    else left.push(sc);
  }
  // Descending, so earlier splices don't shift later indices.
  insertions.sort((a, b) => b.idx - a.idx);
  for (const { idx, commit } of insertions) commits.splice(idx, 0, commit);
  return left;
}

/**
 * The rest of a graph walk: `git log` left running, paused by backpressure
 * once it has written a little ahead of what was read, so Load more reads
 * only the next page instead of walking and parsing the whole window again.
 * One record is always read ahead, so `hasMore` is exact. Closed when the
 * walk ends, on {@link close}, or after {@link LOG_CURSOR_IDLE_MS} unused
 * (the caller then walks again from the start).
 */
export class LogCursor {
  private readonly it: AsyncIterator<Buffer>;
  private names: string[] | undefined;
  private ahead: Commit | null = null;
  private started = false;
  private ended = false;
  private closed = false;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  /** Stash rows whose base commit hasn't been read yet. */
  private stashRows: Commit[] = [];
  /** Walked commits handed out so far (stash rows not counted). */
  taken = 0;

  constructor(
    records: AsyncIterable<Buffer>,
    private readonly remoteNames: () => Promise<string[]> | string[],
    private readonly idleMs = LOG_CURSOR_IDLE_MS,
  ) {
    this.it = records[Symbol.asyncIterator]();
  }

  /** False once closed: no more pages from it. */
  get alive(): boolean {
    return !this.closed;
  }

  /** Stash rows to splice in as their base commits arrive. */
  holdStashRows(rows: Commit[]): void {
    this.stashRows = rows;
  }

  /**
   * Up to `n` more walked commits (stash rows spliced in above their bases),
   * and whether the walk has more. Pages are read one at a time, in order.
   */
  take(n: number): Promise<{ commits: Commit[]; hasMore: boolean }> {
    const page = this.queue.then(() => this.read(n));
    this.queue = page.catch(() => {});
    return page;
  }

  /** The commit after the last page, if any, without taking it. */
  peek(): Commit | null {
    return this.ahead;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    // Ends the records generator, which stops git.
    void this.it.return?.(undefined)?.catch?.(() => {});
  }

  private async read(n: number): Promise<{ commits: Commit[]; hasMore: boolean }> {
    if (this.closed) throw new Error('log cursor closed');
    if (this.idleTimer) clearTimeout(this.idleTimer);
    const commits: Commit[] = [];
    try {
      if (!this.started) {
        this.started = true;
        // Left to right: it.next() starts git before remoteNames() runs.
        const [first, names] = await Promise.all([this.it.next(), this.remoteNames()]);
        this.names = names;
        if (first.done) this.ended = true;
        else this.ahead = parseCommitRecord(first.value.toString('utf8'), names);
      }
      while (commits.length < n && this.ahead) {
        commits.push(this.ahead);
        this.ahead = await this.next();
      }
    } catch (err) {
      this.close();
      throw err;
    }
    this.taken += commits.length;
    this.stashRows = spliceStashRows(commits, this.stashRows);
    if (this.ended) this.close();
    else {
      this.idleTimer = setTimeout(() => this.close(), this.idleMs);
      this.idleTimer.unref?.();
    }
    return { commits, hasMore: this.ahead !== null };
  }

  private async next(): Promise<Commit | null> {
    if (this.ended) return null;
    const r = await this.it.next();
    if (r.done) {
      this.ended = true;
      return null;
    }
    return parseCommitRecord(r.value.toString('utf8'), this.names);
  }
}
