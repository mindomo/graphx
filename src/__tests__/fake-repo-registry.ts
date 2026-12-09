// A stand-in for src/repo/repo-registry in unit tests that mock vscode and
// GitService: RepoStates read through the test's GitService stub, with no
// watcher, and "not live", so every read reaches the stub as it did before
// RepoState cached them. Use from a vi.mock factory:
//   vi.mock('../../repo/repo-registry', () => fakeRepoRegistry(() => H.git));
import { RepoState, type RepoReader } from '../repo/repo-state';
import type { WorkingCounts } from '../git/types';

export function fakeRepoRegistry(git: () => object) {
  const call = <T>(name: string, fallback: T): Promise<T> => {
    const fn = (git() as Record<string, unknown>)[name] as (() => Promise<T>) | undefined;
    return fn ? fn() : Promise.resolve(fallback);
  };
  const acquire = (repoPath: string) => {
    const reader: RepoReader = {
      rootPath: repoPath,
      refsSnapshot: async () => {
        const [branches, tags] = await Promise.all([call('branches', []), call('tags', [])]);
        return { branches, tags };
      },
      head: () => call('head', { detached: false, hash: '' }),
      remotes: () => call('remotes', []),
      stashList: () => call('stashList', []),
      worktreeList: () => call('worktreeList', []),
      // From the stub's uncommittedRow (the row's body carries the counts).
      workingCounts: async (): Promise<WorkingCounts> => {
        const row = await call<{ body?: string; subject?: string } | null>('uncommittedRow', null);
        if (!row) throw new Error('status failed');
        try {
          return JSON.parse(row.body ?? '') as WorkingCounts;
        } catch {
          // A fixture row without counts in its body: "Uncommitted changes (N)".
          const files = Number(/\((\d+)\)/.exec(row.subject ?? '')?.[1] ?? 0);
          return { staged: 0, unstaged: files, files };
        }
      },
    };
    const state = new RepoState({ git: reader, gitDir: `${repoPath}/.git`, commonDir: `${repoPath}/.git` });
    state.setLive(false);
    return { state, dispose: () => state.dispose() };
  };
  return {
    registry: { acquire, setExtraEnv: () => {}, setGitExtensionApi: () => {}, disposeAll: () => {} },
    connectGitExtension: async () => {},
  };
}
