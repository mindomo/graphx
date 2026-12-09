import * as vscode from 'vscode';
import * as path from 'path';
import { GitService } from '../git/git-service';
import type { WorkingCounts } from '../git/types';
import { resolveGitDirs } from '../services/file-watcher-helpers';
import { pathKey, samePath } from '../utils/path';
import { readTimeoutMs } from '../utils/config';
import { RepoState } from './repo-state';
import { countsFromGitExtension, domainsForGitPath, type GitExtensionState, type RepoDomain } from './domains';

/** A RepoState held by one user (a graph host, the sidebar); dispose to let go. */
export interface RepoHandle {
  readonly state: RepoState;
  dispose(): void;
}

/** The parts of the `vscode.git` API the registry listens to. */
interface GitExtRepository {
  rootUri: vscode.Uri;
  state: GitExtensionState & { onDidChange: vscode.Event<void> };
}
interface GitExtApi {
  repositories: GitExtRepository[];
  onDidOpenRepository: vscode.Event<GitExtRepository>;
  onDidCloseRepository: vscode.Event<GitExtRepository>;
}

const DEBOUNCE_MS = 300;
/** At most one flush per this long: a build writing files nonstop costs a
 *  `git status` a second (without the git extension), not one per burst. */
const MIN_INTERVAL_MS = 1000;

// Directories never worth a status for (only when we watch the working tree).
const IGNORE_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', 'out', '.next',
  '.nuxt', '__pycache__', '.venv', 'vendor', 'target',
  '.gradle', '.idea', '.vs', 'coverage', '.nyc_output',
]);

/**
 * One RepoState per repository, shared by everyone showing it, with one
 * `.git` watcher. Working-tree changes come from VS Code's git extension
 * (which already runs `git status`); only when it can't give them (disabled,
 * repo not opened there, autorefresh off, untracked hidden, status limit
 * hit) does the registry watch the working tree and run `git status` itself.
 */
class Entry {
  readonly state: RepoState;
  private refs = 0;
  private readonly git: GitService;
  private readonly disposables: vscode.Disposable[] = [];
  private workingTreeWatcher: vscode.Disposable | undefined;
  private gitExtRepo: GitExtRepository | undefined;
  private gitExtSub: vscode.Disposable | undefined;
  private pending = new Set<RepoDomain>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private enabled: boolean;
  private lastFlush = 0;

  constructor(readonly repoPath: string, private api: GitExtApi | undefined) {
    const { gitDir, commonDir } = resolveGitDirs(repoPath);
    this.git = new GitService(repoPath);
    this.git.setDefaultTimeout(readTimeoutMs());
    this.state = new RepoState({
      git: this.git, gitDir, commonDir,
      externalCounts: () => this.externalCounts(),
    });
    this.enabled = readAutoRefresh();
    this.state.setLive(this.enabled);

    const watch = (base: string, glob: string) => {
      const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(base, glob));
      const on = (uri: vscode.Uri) => this.queue(domainsForGitPath(uri.fsPath, gitDir, commonDir));
      w.onDidCreate(on); w.onDidChange(on); w.onDidDelete(on);
      this.disposables.push(w);
    };
    // Per-worktree files (in a plain repo gitDir === commonDir).
    watch(gitDir, '{HEAD,index,MERGE_HEAD,REBASE_HEAD,CHERRY_PICK_HEAD,REVERT_HEAD,BISECT_START}');
    watch(gitDir, '{rebase-merge,rebase-apply}');
    // Shared: refs, packed-refs, reftable, config, the worktree registry
    // (not worktrees/** — that is every worktree's private state, index included).
    watch(commonDir, '{refs/**,packed-refs,reftable/**,config,logs/refs/stash}');
    watch(commonDir, 'worktrees/*/{HEAD,gitdir,locked}');

    if (api) {
      this.disposables.push(
        api.onDidOpenRepository(() => this.attachGitExtension()),
        api.onDidCloseRepository(r => { if (r === this.gitExtRepo) this.attachGitExtension(); }),
      );
    }
    this.disposables.push(vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('gitGraphPlus.autoRefresh')) {
        this.enabled = readAutoRefresh();
        this.state.setLive(this.enabled);
      }
      if (e.affectsConfiguration('gitGraphPlus.timeout')) this.git.setDefaultTimeout(readTimeoutMs());
      if (e.affectsConfiguration('git.autorefresh') || e.affectsConfiguration('git.untrackedChanges') || e.affectsConfiguration('git.statusLimit')) {
        this.attachGitExtension();
      }
    }));
    this.attachGitExtension();
  }

  acquire(): RepoHandle {
    this.refs++;
    let released = false;
    return {
      state: this.state,
      dispose: () => {
        if (released) return;
        released = true;
        if (--this.refs === 0) registry.release(this);
      },
    };
  }

  setExtraEnv(env: Record<string, string>): void { this.git.setExtraEnv(env); }

  /** The git extension's API arrived after this entry was made. */
  useGitExtension(api: GitExtApi): void {
    if (this.api === api) return;
    this.api = api;
    this.disposables.push(
      api.onDidOpenRepository(() => this.attachGitExtension()),
      api.onDidCloseRepository(r => { if (r === this.gitExtRepo) this.attachGitExtension(); }),
    );
    this.attachGitExtension();
  }

  /** Follow the git extension's repository for this path, or watch the working tree ourselves. */
  private attachGitExtension(): void {
    const repo = this.api && gitExtensionUsable(this.repoPath)
      ? this.api.repositories.find(r => samePath(r.rootUri.fsPath, this.repoPath))
      : undefined;
    if (repo === this.gitExtRepo && (repo || this.workingTreeWatcher)) return;
    this.gitExtSub?.dispose();
    this.gitExtSub = undefined;
    this.gitExtRepo = repo;
    if (repo) {
      this.workingTreeWatcher?.dispose();
      this.workingTreeWatcher = undefined;
      this.gitExtSub = repo.state.onDidChange(() => this.queue(['workingTree']));
    } else if (!this.workingTreeWatcher) {
      const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(this.repoPath, '**'));
      const on = (uri: vscode.Uri) => {
        if (uri.fsPath.split(path.sep).some(seg => IGNORE_DIRS.has(seg))) return;
        this.queue(['workingTree']);
      };
      w.onDidCreate(on); w.onDidChange(on); w.onDidDelete(on);
      this.workingTreeWatcher = w;
    }
    // Counts may now come from elsewhere: compare on the next refresh.
    this.queue(['workingTree']);
  }

  private externalCounts(): WorkingCounts | undefined {
    const repo = this.gitExtRepo;
    if (!repo) return undefined;
    const counts = countsFromGitExtension(repo.state);
    // Past git.statusLimit the extension stops listing: its counts are short.
    const limit = vscode.workspace.getConfiguration('git', vscode.Uri.file(this.repoPath)).get<number>('statusLimit', 10000);
    if (limit > 0 && counts.files >= limit) return undefined;
    return counts;
  }

  private queue(domains: Iterable<RepoDomain>): void {
    if (!this.enabled) return;
    for (const d of domains) this.pending.add(d);
    if (this.pending.size === 0) return;
    if (this.timer) clearTimeout(this.timer);
    const wait = Math.max(DEBOUNCE_MS, this.lastFlush + MIN_INTERVAL_MS - Date.now());
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.lastFlush = Date.now();
      const set = this.pending;
      this.pending = new Set();
      this.state.invalidate(set);
    }, wait);
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.gitExtSub?.dispose();
    this.workingTreeWatcher?.dispose();
    for (const d of this.disposables) d.dispose();
    this.state.dispose();
    this.git.dispose();
  }
}

/** The git extension's lists are complete only with its own status running and untracked files listed. */
function gitExtensionUsable(repoPath: string): boolean {
  const cfg = vscode.workspace.getConfiguration('git', vscode.Uri.file(repoPath));
  return cfg.get<boolean>('enabled', true)
    && cfg.get<boolean>('autorefresh', true)
    && cfg.get<string>('untrackedChanges', 'mixed') !== 'hidden';
}

function readAutoRefresh(): boolean {
  return vscode.workspace.getConfiguration('gitGraphPlus').get<boolean>('autoRefresh', true);
}

class RepoRegistry {
  private readonly entries = new Map<string, Entry>();
  private api: GitExtApi | undefined;
  private extraEnv: Record<string, string> | undefined;

  /** Called once the built-in git extension's API is available. */
  setGitExtensionApi(api: GitExtApi | undefined): void {
    this.api = api;
    if (api) for (const entry of this.entries.values()) entry.useGitExtension(api);
  }

  setExtraEnv(env: Record<string, string>): void {
    this.extraEnv = env;
    for (const e of this.entries.values()) e.setExtraEnv(env);
  }

  acquire(repoPath: string): RepoHandle {
    const key = pathKey(repoPath);
    let entry = this.entries.get(key);
    if (!entry) {
      entry = new Entry(repoPath, this.api);
      if (this.extraEnv) entry.setExtraEnv(this.extraEnv);
      this.entries.set(key, entry);
    }
    return entry.acquire();
  }

  release(entry: Entry): void {
    const key = pathKey(entry.repoPath);
    if (this.entries.get(key) === entry) this.entries.delete(key);
    entry.dispose();
  }

  disposeAll(): void {
    for (const e of this.entries.values()) e.dispose();
    this.entries.clear();
  }
}

export const registry = new RepoRegistry();

/** Hands the registry the built-in git extension's API (once it has activated). */
export async function connectGitExtension(): Promise<void> {
  const ext = vscode.extensions.getExtension<{ getAPI(v: 1): GitExtApi }>('vscode.git');
  if (!ext) return;
  try {
    const exports = ext.isActive ? ext.exports : await ext.activate();
    registry.setGitExtensionApi(exports.getAPI(1));
  } catch { /* git extension disabled or failed: we run status ourselves */ }
}
