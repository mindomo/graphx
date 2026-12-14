import { SvelteMap } from 'svelte/reactivity';
import { getVsCodeApi } from '../vscode-api';

/** Lines one file gained and lost. */
export interface LineStat {
  additions: number;
  deletions: number;
}

/** Per-file line counts by path; a null entry is a binary file. */
export type FileLineStats = Record<string, LineStat | null>;

/**
 * Per-file line counts of a commit, from the extension, fetched once per commit
 * (a commit's change never changes), for the sidebar's changed-files list. The
 * getter is meant to be read in markup: the first read asks the extension, and
 * the value fills in reactively.
 */
class CommitStatsStore {
  // hash -> value; null = could not be read.
  private perFile = new SvelteMap<string, FileLineStats | null>();
  private requested = new Set<string>();

  /** Per-file line counts, undefined while pending, or null when they could not be read. */
  files(hash: string): FileLineStats | null | undefined {
    if (!this.requested.has(hash)) {
      this.requested.add(hash);
      getVsCodeApi().postMessage({ type: 'getCommitFileStats', payload: { hash } });
    }
    return this.perFile.get(hash);
  }

  receiveFiles(hash: string, stats: FileLineStats | null): void {
    this.perFile.set(hash, stats);
  }
}

export const commitStatsStore = new CommitStatsStore();
