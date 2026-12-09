// Commit message bodies, fetched when shown: the graph payloads leave them
// out (most of a log's size in repositories with long messages). Bodies of
// a hash never change, so they are kept until the cache is full.

import { SvelteMap } from 'svelte/reactivity';
import { request } from '../host';
import type { Commit } from '../types';

/** Bodies kept before the cache starts over. */
const MAX_BODIES = 20_000;

type HasBody = Pick<Commit, 'hash' | 'body'>;

class BodyStore {
  private readonly known = new SvelteMap<string, string>();
  /** Hashes waiting for the next call, and the call they will be in. */
  private queued = new Set<string>();
  private flush: Promise<void> | null = null;
  private readonly inFlight = new Map<string, Promise<void>>();

  /** The commit's body: its own when it came with one, else a fetched one; undefined until fetched. Reactive. */
  of(commit: HasBody): string | undefined {
    return commit.body ?? this.known.get(commit.hash);
  }

  /**
   * Fetches the bodies of these commits not known yet; the requests of one
   * tick go out as one call. Rejects when the extension can't answer.
   */
  load(commits: readonly HasBody[]): Promise<void> {
    const waits: Array<Promise<void>> = [];
    for (const c of commits) {
      if (c.body !== undefined || this.known.has(c.hash)) continue;
      waits.push(this.inFlight.get(c.hash) ?? this.enqueue(c.hash));
    }
    return waits.length === 0 ? Promise.resolve() : Promise.all(waits).then(() => {});
  }

  /** The commits with their bodies, fetched first if needed (for actions that prefill a message). */
  async withBodies<T extends HasBody>(commits: readonly T[]): Promise<Array<T & { body: string }>> {
    await this.load(commits);
    return commits.map(c => ({ ...c, body: this.of(c) ?? '' }));
  }

  clear(): void {
    this.known.clear();
  }

  private enqueue(hash: string): Promise<void> {
    this.queued.add(hash);
    this.flush ??= Promise.resolve().then(() => this.send());
    const p = this.flush;
    this.inFlight.set(hash, p);
    // Display callers may not wait for it.
    p.catch(() => {});
    return p;
  }

  private async send(): Promise<void> {
    const hashes = [...this.queued];
    this.queued = new Set();
    this.flush = null;
    try {
      const bodies = await request('commitBodies', { hashes });
      if (this.known.size + hashes.length > MAX_BODIES) this.known.clear();
      // A hash git doesn't know any more shows no body.
      for (const h of hashes) this.known.set(h, bodies[h] ?? '');
    } finally {
      for (const h of hashes) this.inFlight.delete(h);
    }
  }
}

export const bodyStore = new BodyStore();

/** Subject and body as one message (a commit's full message). */
export function fullMessage(subject: string, body: string | undefined): string {
  return body ? `${subject}\n\n${body}` : subject;
}
