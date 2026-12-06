import { SvelteMap } from 'svelte/reactivity';
import { getVsCodeApi } from '../vscode-api';

/** Size of a commit's change (`git diff --shortstat` against its first parent). */
export interface CommitStats {
  files: number;
  additions: number;
  deletions: number;
}

/** Lines one file gained and lost. */
export interface LineStat {
  additions: number;
  deletions: number;
}

/** Per-file line counts by path; a null entry is a binary file. */
export type FileLineStats = Record<string, LineStat | null>;

/**
 * Commit stats from the extension, fetched once per commit (a commit's change
 * never changes): the totals for the sidebar hover card, and per-file line
 * counts for its changed-files list. The getters are meant to be read in
 * markup: the first read asks the extension, and the value fills in reactively.
 */
class CommitStatsStore {
  // hash -> value; null = could not be read.
  private totals = new SvelteMap<string, CommitStats | null>();
  private perFile = new SvelteMap<string, FileLineStats | null>();
  private requested = new Set<string>();

  private ask(type: 'getCommitStats' | 'getCommitFileStats', hash: string): void {
    const key = `${type}:${hash}`;
    if (this.requested.has(key)) return;
    this.requested.add(key);
    getVsCodeApi().postMessage({ type, payload: { hash } });
  }

  /** The totals, undefined while pending, or null when they could not be read. */
  get(hash: string): CommitStats | null | undefined {
    this.ask('getCommitStats', hash);
    return this.totals.get(hash);
  }

  /** Per-file line counts, undefined while pending, or null when they could not be read. */
  files(hash: string): FileLineStats | null | undefined {
    this.ask('getCommitFileStats', hash);
    return this.perFile.get(hash);
  }

  receive(hash: string, stats: CommitStats | null): void {
    this.totals.set(hash, stats);
  }

  receiveFiles(hash: string, stats: FileLineStats | null): void {
    this.perFile.set(hash, stats);
  }
}

export const commitStatsStore = new CommitStatsStore();
