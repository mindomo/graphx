import { spawn } from 'child_process';
import { getGitBinaryPath } from './git-binary';
import { LruCache } from '../utils/lru-cache';
import { decodeContent, resolveFallbackEncoding } from './text-decoding';
import { resolveGitDirs } from '../services/file-watcher-helpers';
import { CatFileReader, CatFileUnavailableError, type CatFileObject } from './cat-file-batch';
import { GitError } from './git-error';
import { GitRunner, NETWORK_TIMEOUT_MS, type GitActivity } from './runner';
import type { GitPriority } from './scheduler';
import { LOG_RECORD_SEP } from './log-format';
import { parseLogStream } from './git-parser';
import { LogCursor } from './log-cursor';
import type { Commit, DiffData } from './types';
import { historyMethods } from './service/history';
import { refsMethods } from './service/refs';
import { diffMethods } from './service/diff';
import { commitDiffMethods } from './service/commit-diff';
import { branchesMethods } from './service/branches';
import { tagsMethods } from './service/tags';
import { conflictsMethods } from './service/conflicts';
import { rebaseMethods } from './service/rebase';
import { remotesMethods } from './service/remotes';
import { configMethods } from './service/config';
import { stashMethods } from './service/stash';
import { bisectMethods } from './service/bisect';
import { worktreesMethods } from './service/worktrees';
import { lfsMethods } from './service/lfs';
import { flowMethods } from './service/flow';

export { GitError, GitAbortError } from './git-error';
export type { GitPriority } from './scheduler';
export { MAX_DIFF_CONTENT_BYTES } from './service/diff';
export { LFS_LOCKS_RETRY_MS } from './service/lfs';
export { MIN_COMMIT_GRAPH_GIT, COMMIT_GRAPH_MAX_AGE_MS, binCommitTime } from './service/history';
export type { CommitGraphResult } from './service/history';
export type { FastForwardPlan, FastForwardPlace } from './service/branches';
export { buildAmendCommandStr } from './service/rebase';

/** How long an unused `git cat-file` reader stays open. Short, because an
 *  open reader holds pack files, which on Windows `git gc` can't delete. */
const CAT_FILE_IDLE_MS = 5000;

/** The domain modules' methods (src/git/service/*), installed below. */
type DomainMethods =
  & typeof historyMethods
  & typeof refsMethods
  & typeof diffMethods
  & typeof commitDiffMethods
  & typeof branchesMethods
  & typeof tagsMethods
  & typeof conflictsMethods
  & typeof rebaseMethods
  & typeof remotesMethods
  & typeof configMethods
  & typeof stashMethods
  & typeof bisectMethods
  & typeof worktreesMethods
  & typeof lfsMethods
  & typeof flowMethods;

/**
 * Runs git for one repository. This file is the core every command shares:
 * the runner (scheduler, timeouts, activity log), environment, cat-file
 * readers, caches, argument guards. The commands themselves live per domain
 * in src/git/service/*.ts and are installed on the prototype below, so callers
 * see one class. Core members the domain modules use are not `private`; only
 * src/git/ should touch them.
 */
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type -- adds the installed domain methods to the class type
export interface GitService extends DomainMethods {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging -- see the interface above
export class GitService {
  private activityLog: GitActivity[] = [];
  cachedRemoteNames: string[] | null = null;
  private remoteNamesCacheTime = 0;
  private pendingRemoteNames: Promise<string[]> | null = null;
  private extraEnv: Record<string, string> = {};
  // Default per-command timeout (ms). Callers can override per call via the
  // `timeout` option; this is the fallback used when they don't. Configurable
  // via the `graphx.timeout` setting so large repos can extend it.
  defaultTimeoutMs = 60000;
  /** Decoder label for file content that isn't valid UTF-8 (#101); null = UTF-8 only. */
  fallbackEncoding: string | null = null;
  private warningHandler: ((message: string) => void) | null = null;
  /** Epoch ms before which `lfsLocks` skips the server; 0 = ask now. */
  lfsLocksRetryAt = 0;
  private authRetryHandler: ((remote?: string) => Promise<boolean>) | null = null;
  // In-flight read-only operations, keyed by repo path + op name and shared by
  // every GitService instance. The sidebar and the graph panel each own an
  // instance for the same repo and refresh together after every ref change;
  // sharing the map collapses their identical branch/tag/stash/... queries
  // onto a single git subprocess instead of one per instance.
  private static inflight = new Map<string, Promise<unknown>>();
  // Per-commit facts that never change for a full SHA. Every git spawn costs
  // tens of ms (far more on Windows), and opening a file's diff used to re-ask
  // both right after loading the commit's file list had just asked them.
  parentsCache = new LruCache<string, string[]>(5000);
  stashParentsCache = new LruCache<string, string[] | null>(5000);
  // Finished single-file commit diffs (with both sides' content), so going
  // back to a file or commit doesn't hit git again. Kept small: entries hold
  // whole file snapshots.
  fileDiffCache = new LruCache<string, DiffData[]>(40);
  /** The empty tree's id for this repo's hash algorithm (getEmptyTreeRef). */
  emptyTreeRef: Promise<string> | null = null;
  /** Whether `git merge-tree` takes `--merge-base` (git 2.40+); null = not tried yet. */
  mergeBaseSupported: boolean | null = null;
  /** core.abbrev as git applies it (shortHash). */
  abbrevLength: Promise<number> | null = null;

  dedupe<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const fullKey = `${this.repoPath}\0${key}`;
    const existing = GitService.inflight.get(fullKey) as Promise<T> | undefined;
    if (existing) return existing;
    const p = fn().finally(() => { GitService.inflight.delete(fullKey); });
    GitService.inflight.set(fullKey, p);
    return p;
  }

  /** Every git process this service starts goes through it (scheduler slot,
   *  timeout, abort, activity log); the cat-file readers are long-lived and
   *  start their own. */
  private readonly runner: GitRunner;

  constructor(private repoPath: string) {
    this.runner = new GitRunner({
      cwd: repoPath,
      env: () => this.spawnEnv(),
      defaultTimeoutMs: () => this.defaultTimeoutMs,
      onActivity: entry => {
        this.activityLog.unshift(entry);
        if (this.activityLog.length > 200) this.activityLog.length = 200;
      },
    });
  }

  // Long-lived `git cat-file` processes for object reads (file snapshots,
  // ref → commit, parents, does-this-path-exist): one spawn per burst of reads
  // instead of one per read. See CatFileReader for which names are safe.
  private contentsReader = this.createObjectReader('batch');
  private infoReader = this.createObjectReader('batch-check');

  private createObjectReader(mode: 'batch' | 'batch-check'): CatFileReader {
    return new CatFileReader({
      mode,
      idleMs: CAT_FILE_IDLE_MS,
      timeoutMs: () => this.defaultTimeoutMs,
      spawn: () => spawn(getGitBinaryPath(), ['cat-file', `--${mode}`], { cwd: this.repoPath, env: this.spawnEnv() }),
    });
  }

  /**
   * Looks `spec` up through a long-lived cat-file reader: `batch` gives the
   * object's contents (left out above `maxBytes`), `batch-check` only its
   * oid/type/size. `null` = no such object; `undefined` = the reader can't
   * answer, so the caller runs its one-off git command instead.
   */
  async lookupObject(mode: 'batch' | 'batch-check', spec: string, maxBytes?: number): Promise<CatFileObject | null | undefined> {
    const reader = mode === 'batch' ? this.contentsReader : this.infoReader;
    if (reader.disabled || !CatFileReader.canSend(spec)) return undefined;
    try {
      return await reader.request(spec, maxBytes);
    } catch (err) {
      if (err instanceof CatFileUnavailableError) return undefined;
      throw err;
    }
  }

  /** Closes the long-lived cat-file processes. Not final: the next read starts them again. */
  dispose(): void {
    this.contentsReader.close();
    this.infoReader.close();
  }

  /**
   * Override the default per-command timeout (in milliseconds). Non-positive
   * or non-finite values are ignored, keeping the built-in fallback. Wired to
   * the `graphx.timeout` setting so users with large repos can extend it.
   */
  setDefaultTimeout(ms: number): void {
    if (typeof ms === 'number' && Number.isFinite(ms) && ms > 0) {
      this.defaultTimeoutMs = ms;
    }
  }

  /**
   * Set the encoding used to decode file content (diff bodies, file snapshots)
   * that is not valid UTF-8, e.g. `euc-kr` for legacy Korean sources (#101).
   * Accepts VS Code `files.encoding` ids or WHATWG labels; UTF-8, blank or
   * unsupported names disable the fallback.
   */
  setFallbackEncoding(name: string | null | undefined): void {
    const next = resolveFallbackEncoding(name);
    // Cached diffs were decoded with the old encoding.
    if (next !== this.fallbackEncoding) this.fileDiffCache.clear();
    this.fallbackEncoding = next;
  }

  /** Register a callback for non-fatal warnings (e.g., auxiliary git command failures). */
  setWarningHandler(handler: ((message: string) => void) | null): void {
    this.warningHandler = handler;
  }

  /**
   * Register a callback invoked when a remote git command (fetch/pull/push)
   * fails for authentication reasons. The handler is expected to surface
   * VS Code's credential prompt (e.g., by routing through the built-in
   * `vscode.git` extension). Returning `true` means "auth flow ran; please
   * retry"; `false` means "no retry possible".
   */
  setAuthRetryHandler(handler: ((remote?: string) => Promise<boolean>) | null): void {
    this.authRetryHandler = handler;
  }

  warn(message: string): void {
    console.warn(`Graphx: ${message}`);
    try { this.warningHandler?.(message); } catch { /* never let a handler break a git call */ }
  }

  /**
   * Heuristic match against stderr fragments git emits when credentials are
   * missing or wrong. SSH-key failures (`Permission denied (publickey)`) are
   * intentionally excluded — VS Code's askpass can't resolve those, so a
   * retry would just fail again.
   */
  private isAuthError(err: unknown): boolean {
    if (!(err instanceof GitError)) return false;
    const text = `${err.stderr ?? ''}\n${err.message ?? ''}`.toLowerCase();
    return (
      text.includes('authentication failed') ||
      text.includes('could not read username') ||
      text.includes('could not read password') ||
      text.includes('terminal prompts disabled') ||
      text.includes('invalid username or password') ||
      text.includes('authentication required') ||
      text.includes('http basic: access denied')
    );
  }

  /**
   * Runs a git command; on an authentication failure, asks the registered
   * auth retry handler to drive VS Code's credential prompt (same flow the
   * SCM panel uses), then retries the command once.
   */
  async execWithAuthRetry(args: string[], remote?: string): Promise<string> {
    // Honour a user-raised default if it's larger, but never go below the
    // network floor.
    const timeout = Math.max(this.defaultTimeoutMs, NETWORK_TIMEOUT_MS);
    try {
      return await this.exec(args, { timeout, priority: 'interactive' });
    } catch (err) {
      if (!this.isAuthError(err) || !this.authRetryHandler) throw err;
      const retried = await this.authRetryHandler(remote).catch(() => false);
      if (!retried) throw err;
      return this.exec(args, { timeout, priority: 'interactive' });
    }
  }

  assertSafeRef(ref: string, context: string): void {
    if (typeof ref !== 'string' || ref.length === 0) {
      throw new GitError(`Invalid ref for ${context}`, null, []);
    }
    if (ref.startsWith('-')) {
      throw new GitError(`Ref must not start with '-': ${ref}`, null, []);
    }
  }

  /** Reject paths that escape the repo (absolute, parent traversal) or that git
   * could misinterpret as a flag. Paired with `--` in the actual command. */
  assertSafePath(filePath: string, context: string): void {
    if (typeof filePath !== 'string' || filePath.length === 0) {
      throw new GitError(`Invalid path for ${context}`, null, []);
    }
    if (filePath.startsWith('-')) {
      throw new GitError(`Path must not start with '-': ${filePath}`, null, []);
    }
    // Reject absolute paths (POSIX `/...` and Windows `C:\...` / `C:/...`) and
    // any `..` traversal so a path can't escape the repo root.
    if (filePath.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(filePath) || filePath.split(/[\\/]/).includes('..')) {
      throw new GitError(`Unsafe path for ${context}: ${filePath}`, null, []);
    }
  }

  setExtraEnv(env: Record<string, string>): void {
    this.extraEnv = env;
    // Running readers keep the environment they started with.
    this.dispose();
  }

  /**
   * Environment for every git process. `GIT_OPTIONAL_LOCKS=0` stops read-only
   * commands (`git status` above all) from taking `index.lock` and rewriting
   * the index to refresh its stat cache. Without it each refresh's own
   * `git status` rewrote `.git/index`, the file watcher saw that as a new
   * working-tree change and ran a second, redundant refresh after every save,
   * and a concurrent `git` in the user's terminal could hit `index.lock exists`.
   * Commands that write the index still lock it as usual.
   */
  spawnEnv(extra?: Record<string, string>): NodeJS.ProcessEnv {
    return {
      ...process.env,
      ...this.extraEnv,
      GIT_TERMINAL_PROMPT: '0',
      GIT_OPTIONAL_LOCKS: '0',
      LC_ALL: 'C',
      GIT_MERGE_AUTOEDIT: 'no',
      GIT_EDITOR: 'true',
      EDITOR: 'true',
      ...extra,
    };
  }

  get rootPath(): string { return this.repoPath; }

  /**
   * The real gitdir. In a submodule or linked worktree `.git` is a file
   * pointing at it, so build gitdir paths from here, not by joining `'.git'`.
   */
  gitDir(): string {
    return resolveGitDirs(this.repoPath).gitDir;
  }

  getActivityLog() {
    return this.activityLog;
  }

  /**
   * How stdout is turned into a string:
   * - `utf8` (default): git's own output (refs, log formats, porcelain).
   * - `content`: carries file bytes (diffs, `show <ref>:<file>`); decoded via
   *   {@link decodeContent} so non-UTF-8 files honour the fallback encoding.
   * - `binary`: latin1, one char per byte, for patches that are fed back to
   *   git and must round-trip byte-exact whatever the file's encoding.
   */
  async exec(args: string[], options?: { stdin?: string | Buffer; timeout?: number; silent?: boolean; maxBufferBytes?: number; decode?: 'utf8' | 'content' | 'binary'; priority?: GitPriority; signal?: AbortSignal }): Promise<string> {
    const result = await this.runner.run(args, {
      stdin: options?.stdin,
      timeoutMs: options?.timeout,
      silent: options?.silent,
      maxBufferBytes: options?.maxBufferBytes,
      priority: options?.priority,
      signal: options?.signal,
    });
    const stdout = options?.decode === 'content'
      ? decodeContent(result.stdout, this.fallbackEncoding)
      : result.stdout.toString(options?.decode === 'binary' ? 'latin1' : 'utf8');
    if (result.code === 0) return stdout;
    throw new GitError(result.stderr.toString(), result.code, args, stdout);
  }

  /** `git <args>`'s stdout as LOG_FORMAT records, parsed as they arrive.
   *  `remoteNames` is called once git has been started. */
  execLog(args: string[], remoteNames: () => Promise<string[]>, options?: { stdin?: string; priority?: GitPriority; signal?: AbortSignal }): Promise<Commit[]> {
    return parseLogStream(this.runner.records(args, LOG_RECORD_SEP, options), remoteNames);
  }

  /** `git <args>`'s stdout split on `separator`, as it arrives (not buffered whole). */
  execRecords(args: string[], separator: string, options?: { stdin?: string; priority?: GitPriority; signal?: AbortSignal }): AsyncGenerator<Buffer> {
    return this.runner.records(args, separator, options);
  }

  /** A LOG_FORMAT walk read page by page (LogCursor); git isn't started until the first page. */
  openLogCursor(args: string[], remoteNames: () => Promise<string[]>, options?: { stdin?: string }): LogCursor {
    // No time limit: the cursor closes itself when unused.
    return new LogCursor(this.runner.records(args, LOG_RECORD_SEP, { ...options, timeoutMs: 0 }), remoteNames);
  }

  async getRemoteNames(): Promise<string[]> {
    const now = Date.now();
    if (this.cachedRemoteNames && now - this.remoteNamesCacheTime < 30000) {
      return this.cachedRemoteNames;
    }
    // Dedupe concurrent callers: if a request is already in flight, await it
    // instead of spawning a duplicate `git remote` process.
    if (this.pendingRemoteNames) {
      return this.pendingRemoteNames;
    }
    const inflight = (async () => {
      try {
        const raw = await this.exec(['remote']);
        const names = raw.trim().split('\n').filter(Boolean);
        this.cachedRemoteNames = names;
        this.remoteNamesCacheTime = Date.now();
        return names;
      } catch (err) {
        this.warn(`failed to get remote names: ${err instanceof Error ? err.message : err}`);
        return [];
      } finally {
        this.pendingRemoteNames = null;
      }
    })();
    this.pendingRemoteNames = inflight;
    return inflight;
  }

}

for (const methods of [historyMethods, refsMethods, diffMethods, commitDiffMethods, branchesMethods, tagsMethods, conflictsMethods, rebaseMethods, remotesMethods, configMethods, stashMethods, bisectMethods, worktreesMethods, lfsMethods, flowMethods]) {
  for (const [name, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(methods))) {
    // Non-enumerable, like methods declared in the class body.
    Object.defineProperty(GitService.prototype, name, { ...descriptor, enumerable: false });
  }
}
