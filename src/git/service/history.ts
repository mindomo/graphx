// Commit history: the graph log, pinned slices, ranges, search, reflog, signatures, stats, commit-graph upkeep.
// GitService methods, installed on its prototype by git-service.ts; `this` is the service.
import type { GitService } from '../git-service';
import { existsSync } from 'fs';
import { stat } from 'fs/promises';
import { join } from 'path';
import { resolveGitDirs } from '../../services/file-watcher-helpers';
import { getGitVersion, gitVersionAtLeast, type GitVersion } from '../git-binary';
import { GitError } from '../git-error';
import { parseLog, parseStatusPorcelainZ, mapSignatureStatus } from '../git-parser';
import { LOG_FORMAT_ARG } from '../log-format';
import { markUnreachable } from '../reachability';
import { LogCursor, spliceStashRows } from '../log-cursor';
import { NETWORK_TIMEOUT_MS } from '../runner';
import type { Commit, StashEntry, LogOptions, WorkingCounts, CommitSignature, SignatureStatus, CompareMode, CompareResult } from '../types';

/** Oldest git trusted to write commit-graph files. 2.36 fixed how generation
 *  number v2 data was handled, and 2.37.2 fixed upgrading generation data from
 *  v1 to v2, which could write wrong generation numbers (and so wrong commit
 *  order) into the file. Older git is left alone. */
export const MIN_COMMIT_GRAPH_GIT: GitVersion = [2, 37, 2];

/** A commit-graph file older than this is rewritten so it covers new commits. */
export const COMMIT_GRAPH_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export type CommitGraphResult =
  | 'written'
  | 'up-to-date'
  | 'old-git'
  | 'shallow'
  | 'disabled-by-config'
  | 'managed-chain'
  | 'failed';

/**
 * Bin an ISO-8601 timestamp (`%aI` from `git log`) by the *author's* local
 * weekday and hour, not the host's. `new Date(iso).getDay()/getHours()` would
 * convert into the machine's timezone — a 10am Seoul commit would land in
 * "evening" for someone running the extension in San Francisco. The ISO string
 * already encodes the wall-clock time and offset, so the easy fix is to parse
 * the date components directly.
 */
export function binCommitTime(iso: string): { weekday: number; hour: number } | null {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/);
  if (!m) return null;
  const [, y, mo, day, h] = m;
  const year = parseInt(y, 10);
  const month = parseInt(mo, 10);
  const date = parseInt(day, 10);
  const hour = parseInt(h, 10);
  if (Number.isNaN(year) || Number.isNaN(month) || Number.isNaN(date) || Number.isNaN(hour)) return null;
  // Day-of-week is independent of timezone if we treat the components as UTC,
  // because the same calendar date (Y/M/D in the author's zone) always has the
  // same day-of-week regardless of the offset.
  const weekday = new Date(Date.UTC(year, month - 1, date)).getUTCDay();
  return { weekday, hour };
}

/** Max hashes per `git log --no-walk` call, keeping the command line well
 *  under Windows' length limit. */
const SIGNATURE_BATCH_SIZE = 100;

/**
 * Splice each stash row in directly above its base commit (the array is
 * newest-first, so splicing at the base's index puts the stash just before,
 * i.e. visually on top of, the commit it was created from). Stashes whose
 * base isn't in `commits` are left out rather than pinned to the top as
 * orphaned badges (#52): `--max-count` cuts the walk at the newest N
 * commits, so an old stash's base is outside the window until the user loads
 * more, and then the stash reappears attached. They stay in the sidebar
 * Stash view. Mutates `commits`.
 */
function sortOrderFlag(sortOrder: LogOptions['sortOrder']): string {
  return sortOrder === 'topological' ? '--topo-order'
    : sortOrder === 'date' ? '--date-order'
    : '--author-date-order';
}

// One commit-graph write per repository at a time, across instances.
const commitGraphWrites = new Map<string, Promise<CommitGraphResult>>();
/** The synthetic "Working Changes" row for these counts (see uncommittedRow). */
export function uncommittedRowFromCounts(counts: WorkingCounts): Commit {
  return {
    hash: 'UNCOMMITTED',
    abbreviatedHash: 'UNCOMMITTED',
    parents: [],
    refs: [],
    subject: `Uncommitted changes (${counts.files})`,
    body: JSON.stringify({ staged: counts.staged, unstaged: counts.unstaged, files: counts.files }),
    author: { name: '', email: '', date: '' },
    committer: { name: '', email: '', date: '' },
  };
}

export const historyMethods = {
  async getReflog(this: GitService, limit = 200, ref = 'HEAD'): Promise<{ entries: Array<{
    hash: string;
    shortHash: string;
    selector: string;
    message: string;
    date: string;
    dangling: boolean;
  }>; hasMore: boolean }> {
    const SEP = '\x1f';
    try {
      const out = await this.exec([
        'reflog', 'show', ref,
        `--format=%H${SEP}%h${SEP}%gd${SEP}%gs`,
        `--date=iso`,
        `-n`, String(limit + 1),
      ], { silent: true });

      const refName = ref === 'HEAD' ? 'HEAD' : ref.replace(/^refs\/(heads|remotes)\//, '');
      const allLines = out.trim().split('\n').filter(Boolean);
      const hasMore = allLines.length > limit;
      const lines = hasMore ? allLines.slice(0, limit) : allLines;

      const entries = lines.map((line, i) => {
        const parts = line.split(SEP);
        // %gd with --date=iso gives "HEAD@{2026-05-02 10:00:00 +0900}" — extract the date inside {}
        const rawSelector = parts[2] ?? '';
        const dateMatch = rawSelector.match(/\{([^}]+)\}/);
        return {
          hash:      parts[0] ?? '',
          shortHash: parts[1] ?? '',
          selector:  `${refName}@{${i}}`,
          message:   parts[3] ?? '',
          date:      dateMatch ? dateMatch[1] : '',
          dangling:  false,
        };
      });

      if (entries.length > 0) {
        // Probe the exact reflog hashes with `cat-file --batch-check` instead
        // of walking the 5000 newest reachable commits. The old cap caused
        // false-positive dangling flags on any repo larger than 5000 commits.
        // cat-file emits "<hash> missing" for objects that no longer exist
        // and "<hash> <type> <size>" for ones that do, so we treat the
        // entry as dangling only when explicitly reported missing.
        const uniqueHashes = Array.from(new Set(entries.map(e => e.hash).filter(Boolean)));
        if (uniqueHashes.length > 0) {
          try {
            const out = await this.exec(['cat-file', '--batch-check'], {
              silent: true,
              stdin: uniqueHashes.join('\n') + '\n',
            });
            const missing = new Set<string>();
            for (const line of out.split('\n')) {
              const m = line.match(/^([0-9a-f]+)\s+missing\b/);
              if (m) missing.add(m[1]);
            }
            for (const entry of entries) {
              entry.dangling = missing.has(entry.hash);
            }
          } catch (err) {
            this.warn(`reflog dangling detection failed: ${err instanceof Error ? err.message : err}`);
          }
        }
      }

      return { entries, hasMore };
    } catch (err) {
      // Surface real failures so the user sees that the reflog tab didn't load
      // for a reason (bad ref, permission, missing HEAD), not just an empty list.
      this.warn(`failed to get reflog: ${err instanceof Error ? err.message : err}`);
      return { entries: [], hasMore: false };
    }
  },

  /**
   * Verify a single commit's signature on demand (for the Commit Details
   * panel). Unlike the graph-wide setting, this only verifies one commit so it
   * is cheap regardless of repo size. Failures degrade to "no signature" rather
   * than throwing, so the panel never breaks on an unverifiable commit.
   */
  async getCommitSignature(this: GitService, hash: string): Promise<CommitSignature> {
    this.assertSafeRef(hash, 'getCommitSignature');
    try {
      const out = await this.exec(
        ['show', '--no-patch', '--format=%G?%x00%GS%x00%GK', hash],
        { silent: true },
      );
      const [code = '', signer = '', keyId = ''] = out.split('\x00');
      const sig: CommitSignature = { status: mapSignatureStatus(code) ?? 'none' };
      const signerTrimmed = signer.trim();
      const keyIdTrimmed = keyId.trim();
      if (signerTrimmed) sig.signer = signerTrimmed;
      if (keyIdTrimmed) sig.keyId = keyIdTrimmed;
      return sig;
    } catch (err) {
      this.warn(`failed to get commit signature: ${err instanceof Error ? err.message : err}`);
      return { status: 'none' };
    }
  },

  /**
   * Verify the signatures of specific commits (the graph's visible rows) in
   * batches. Only the given hashes are verified, so the cost is bounded by
   * what the user is looking at, not by repo size (issue #73). A failing batch
   * is logged and skipped: missing statuses just mean no icon.
   */
  async getSignatureStatuses(this: GitService, hashes: string[]): Promise<Record<string, SignatureStatus>> {
    const unique = [...new Set(hashes)];
    for (const h of unique) this.assertSafeRef(h, 'getSignatureStatuses');
    const result: Record<string, SignatureStatus> = {};
    for (let i = 0; i < unique.length; i += SIGNATURE_BATCH_SIZE) {
      const batch = unique.slice(i, i + SIGNATURE_BATCH_SIZE);
      try {
        const out = await this.exec(
          // --ignore-missing: a hash gone from the repo (pruned reflog commit,
          // a stale request right after a repo switch) is skipped instead of
          // failing the whole batch with "bad object".
          ['log', '--no-walk=unsorted', '--ignore-missing', '--format=%H%x00%G?', ...batch],
          // Verifying signatures is slow and nobody waits on it.
          { silent: true, priority: 'background' },
        );
        for (const line of out.split('\n')) {
          const [hash, code = ''] = line.trim().split('\x00');
          if (hash) result[hash] = mapSignatureStatus(code) ?? 'none';
        }
      } catch (err) {
        // Console only, not warn(): that surfaces an error toast, and a missing
        // status just means no icon. The webview retries on the next refresh.
        console.warn('Git Graph Next: failed to get signature statuses:', err instanceof Error ? err.message : err);
      }
    }
    return result;
  },

  /**
   * The stash commits (one `git log --no-walk`), shaped as graph rows: only
   * the first parent (the base commit; index/untracked parents dropped), the
   * stash badge as the only ref, the stash message as subject. [] when there
   * are none or the command fails (a warning).
   */
  async stashRowCommits(this: GitService, stashes: StashEntry[], remoteNames: Promise<string[]>): Promise<Commit[]> {
    const stashHashes = stashes.map(s => s.hash).filter(Boolean) as string[];
    if (stashHashes.length === 0) return [];
    try {
      const [stashRaw, names] = await Promise.all([
        this.exec(['log', '--no-walk', LOG_FORMAT_ARG, '--decorate=full', ...stashHashes]),
        remoteNames,
      ]);
      const stashCommits = parseLog(stashRaw, names);
      const stashMap = new Map(stashes.map(s => [s.hash, s]));
      stashCommits.forEach((sc, i) => {
        const stash = stashMap.get(sc.hash);
        sc.parents = sc.parents.length > 0 ? [sc.parents[0]] : [];
        sc.refs = [{ type: 'stash' as const, name: `stash@{${stash?.index ?? i}}` }];
        if (stash?.message) sc.subject = stash.message;
      });
      return stashCommits;
    } catch (err) {
      this.warn(`stash log error: ${err instanceof Error ? err.message : err}`);
      return [];
    }
  },

  /**
   * The graph's commits. On the critical path: the stash list (and, with
   * "show reflog commits", the reflog tips) in parallel, then the log itself,
   * streamed and parsed as git prints it. Alongside the log run `git status`
   * (the Working Changes row), the remote names and the stash rows' own
   * `git log --no-walk`, none of which the walk waits for.
   */
  async log(this: GitService, options?: LogOptions): Promise<Commit[]> {
    return (await this.runLog(options, false)).commits;
  },

  /**
   * The first `options.limit` commits of the graph walk (stash rows and the
   * Working Changes row added, not counted), whether more follow, and a
   * cursor that reads the next pages without walking these again (null when
   * there are none, or with reflog commits shown: their reachability needs
   * the whole list). `skip` is not supported.
   */
  async logPage(this: GitService, options: LogOptions & { limit: number }): Promise<{ commits: Commit[]; hasMore: boolean; cursor: LogCursor | null }> {
    if (options.includeReflog || options.skip) {
      const fetched = await this.runLog({ ...options, limit: options.limit + 1 }, false);
      const commits = fetched.commits;
      const extra = commits[0]?.hash === 'UNCOMMITTED' ? 1 : 0;
      const walked = commits.filter(c => !c.refs.some(r => r.type === 'stash')).length - extra;
      if (walked <= options.limit) return { commits, hasMore: false, cursor: null };
      // Drop the look-ahead commit (the last walked one).
      for (let i = commits.length - 1; i >= 0; i--) {
        if (!commits[i].refs.some(r => r.type === 'stash')) { commits.splice(i, 1); break; }
      }
      return { commits, hasMore: true, cursor: null };
    }
    const { commits, hasMore, cursor } = await this.runLog(options, true);
    return { commits, hasMore, cursor: hasMore ? cursor : null };
  },

  async runLog(this: GitService, options: LogOptions | undefined, paged: boolean): Promise<{ commits: Commit[]; hasMore: boolean; cursor: LogCursor | null }> {
    // Start points passed on stdin (no command-line length limit).
    const extraTips: string[] = [];
    const args = [
      'log',
      LOG_FORMAT_ARG,
      // Full ref names in %D, so parseRefs can tell local from remote branches.
      '--decorate=full',
    ];

    if (options?.branches && options.branches.length > 0) {
      for (const branch of options.branches) {
        this.assertSafeRef(branch, 'log');
        args.push(branch);
      }
    } else if (!options?.remoteFilter || options.remoteFilter.length === 0) {
      // Include HEAD itself as a start point: in a detached HEAD the current
      // commit is reachable from no branch/tag, so the globs alone would omit
      // it entirely (issue #63).
      args.push('--glob=refs/heads', '--glob=refs/remotes', 'HEAD');
      if (!options?.tagRefs) args.push('--glob=refs/tags');
      else extraTips.push(...options.tagRefs);
    } else {
      for (const source of options.remoteFilter) {
        if (source === 'local') {
          args.push('--glob=refs/heads');
        } else {
          args.push(`--glob=refs/remotes/${source}`);
        }
      }
      // Omit --glob=refs/tags when filtering: tags on reachable commits still appear via %D,
      // but tag-only commits outside the selected scope are correctly excluded.
    }

    args.push(sortOrderFlag(options?.sortOrder));

    // A paged walk reads as far as it needs (the cursor pauses git).
    if (options?.limit && !paged) {
      args.push(`--max-count=${options.limit}`);
    }

    if (options?.skip) {
      args.push(`--skip=${options.skip}`);
    }

    if (options?.branch) {
      this.assertSafeRef(options.branch, 'log');
      args.push(options.branch);
    }

    // Spawn order matters: starting a process blocks this thread for ~10 ms
    // on Windows, so what the walk waits on is started first, and the rest
    // right after the walk itself.

    // Stash bases and reflog tips become extra walk start points (below), so
    // they are needed before the log starts. Only on the unfiltered first
    // page: with branch/remote filters or pagination the extra ancestry would
    // leak commits outside the requested scope.
    const unfiltered =
      !options?.skip &&
      !options?.branch &&
      (!options?.branches || options.branches.length === 0) &&
      (!options?.remoteFilter || options.remoteFilter.length === 0);
    const startPoints = Promise.all([
      options?.stashes ?? this.stashList(),
      // "Show reflog commits" (#64): every commit the HEAD/local-branch
      // reflogs remember, so pre-rebase/amend/reset copies show up.
      unfiltered && options?.includeReflog ? this.reflogTips() : Promise.resolve([] as string[]),
    ]);
    // The Working Changes row is independent of the walk; pages past the
    // first don't show it. It never rejects (failures become a warning).
    const given = options?.workingChanges;
    const uncommittedRow = options?.skip ? Promise.resolve(null)
      : given ? Promise.resolve(given).then(c => c ? uncommittedRowFromCounts(c) : this.uncommittedRow(), () => this.uncommittedRow())
      : this.uncommittedRow();
    const [stashes, reflogTips] = await startPoints;

    // Each stash's base commit as a start point, so git walks the stash's
    // ancestry down to where it rejoins the main history. Without it, a stash
    // whose branch was rebased or deleted has a base no branch/tag reaches,
    // and it would float orphaned instead of attaching to the tree (#52).
    if (unfiltered) {
      const seen = new Set<string>();
      for (const s of stashes) {
        const base = s.parentHash;
        if (base && /^[0-9a-f]{7,64}$/i.test(base) && !seen.has(base)) {
          seen.add(base);
          args.push(base);
        }
      }
    }

    // Reflog tips (and given tags) go through --stdin: a long list would
    // overflow the Windows command-line limit as arguments.
    for (const ref of extraTips) this.assertSafeRef(ref, 'log');
    const stdinTips = [...extraTips, ...reflogTips];
    if (stdinTips.length > 0) args.push('--stdin');

    // A selected branch can share its name with a working-tree path. Must come
    // after every revision option (including --stdin): anything past `--` is a path.
    args.push('--');

    const stdin = stdinTips.length > 0 ? { stdin: stdinTips.join('\n') + '\n' } : undefined;
    let commits: Commit[];
    let hasMore = false;
    let cursor: LogCursor | null = null;
    if (paged) {
      cursor = this.openLogCursor(args, () => this.getRemoteNames(), stdin);
      // The first page starts git before the stash rows' own log.
      const first = cursor.take(options?.limit ?? Infinity);
      const stashRows = this.stashRowCommits(stashes, this.getRemoteNames());
      let page: { commits: Commit[]; hasMore: boolean };
      try {
        page = await first;
      } catch (err) {
        cursor.close();
        throw err;
      }
      ({ commits, hasMore } = page);
      cursor.holdStashRows(spliceStashRows(commits, await stashRows));
      if (!hasMore) { cursor.close(); cursor = null; }
    } else {
      // execLog starts git log before asking for the remote names.
      const log = this.execLog(args, () => this.getRemoteNames(), stdin);
      const stashRows = this.stashRowCommits(stashes, this.getRemoteNames());
      commits = await log;
      spliceStashRows(commits, await stashRows);
    }

    if (reflogTips.length > 0) markUnreachable(commits);

    // The Working Changes row belongs only at the very top of the graph.
    if (commits.length > 0 && !options?.skip) {
      const row = await uncommittedRow;
      if (row) commits.unshift(row);
    }

    return { commits, hasMore, cursor };
  },

  /**
   * Write or refresh the repository's commit-graph file when that is safe and
   * useful. Without it `git log --topo-order` (the graph's order) reads every
   * commit before printing the first one: ~7.8s for the first page of a
   * 1M-commit repo, ~0.7s with the file. It is the same file `git gc` writes by
   * default; it never changes history, and git falls back to reading commits
   * when it is missing or stale. Skipped when:
   * - git is older than {@link MIN_COMMIT_GRAPH_GIT};
   * - the clone is shallow (git doesn't use the file there);
   * - `core.commitGraph` or `gc.writeCommitGraph` is false (the user opted out);
   * - a split chain exists (`git maintenance` or the user manages it);
   * - the single file is younger than `maxAgeMs`.
   * Never throws; a failed write is only recorded in the activity log.
   */
  async ensureCommitGraph(this: GitService, maxAgeMs = COMMIT_GRAPH_MAX_AGE_MS): Promise<CommitGraphResult> {
    const key = this.rootPath;
    const running = commitGraphWrites.get(key);
    if (running) return running;
    const p = this.doEnsureCommitGraph(maxAgeMs).finally(() => commitGraphWrites.delete(key));
    commitGraphWrites.set(key, p);
    return p;
  },

  async doEnsureCommitGraph(this: GitService, maxAgeMs: number): Promise<CommitGraphResult> {
    try {
      const version = await getGitVersion();
      if (!version || !gitVersionAtLeast(version, MIN_COMMIT_GRAPH_GIT)) return 'old-git';

      const { gitDir, commonDir } = resolveGitDirs(this.rootPath);
      if (existsSync(join(commonDir, 'shallow')) || existsSync(join(gitDir, 'shallow'))) return 'shallow';

      // `--type=bool` normalizes yes/on/1 and friends; exit 1 = neither is set.
      const cfg = await this.exec(
        ['config', '--type=bool', '--get-regexp', '^(core\\.commitgraph|gc\\.writecommitgraph)$'],
        { silent: true },
      ).catch(() => '');
      if (/ false$/m.test(cfg)) return 'disabled-by-config';

      const info = join(commonDir, 'objects', 'info');
      if (existsSync(join(info, 'commit-graphs', 'commit-graph-chain'))) return 'managed-chain';
      const file = await stat(join(info, 'commit-graph')).catch(() => null);
      if (file && Date.now() - file.mtimeMs < maxAgeMs) return 'up-to-date';

      // A full rewrite rather than an incremental (--split) layer: simpler,
      // and the file stays a single layer like `git gc` leaves it.
      await this.exec(['commit-graph', 'write', '--reachable', '--no-progress'], {
        timeout: Math.max(this.defaultTimeoutMs, NETWORK_TIMEOUT_MS),
        priority: 'background',
      });
      return 'written';
    } catch (err) {
      console.warn('Git Graph Next: commit-graph write skipped:', err instanceof Error ? err.message : err);
      return 'failed';
    }
  },

  /**
   * The synthetic "Working Changes" row shown at the top of the graph, also
   * when the working tree and index are clean (its counts are then 0); null
   * only when status fails, which is reported as a warning. Its body is JSON:
   * `{ staged, unstaged, files }` (files = changed paths). Used by log() and by
   * the panel's status-only refresh, which swaps just this row into the last
   * loaded log.
   */
  async uncommittedRow(this: GitService): Promise<Commit | null> {
    try {
      return uncommittedRowFromCounts(await this.workingCounts());
    } catch (err) {
      this.warn(`failed to check uncommitted status: ${err instanceof Error ? err.message : err}`);
      return null;
    }
  },

  /** Working-tree counts from `git status`. */
  async workingCounts(this: GitService): Promise<WorkingCounts> {
    // `-uall` is intentional: it lists every untracked file individually
    // (instead of collapsing untracked directories like the default
    // `-unormal`) so the "Uncommitted changes (N)" summary row and the
    // staged/unstaged counts match what the detail panel shows file-for-file.
    // .gitignore is still honored, so on a normal repo this stays cheap; the
    // only pathological case is a large *non-ignored* untracked tree, which
    // is rare and which we accept in exchange for accurate counts.
    const entries = parseStatusPorcelainZ(await this.exec(['status', '--porcelain', '-z', '-uall']));
    let staged = 0, unstaged = 0;
    for (const { x, y } of entries) {
      if (x !== ' ' && x !== '?') staged++;
      if (y !== ' ' && y !== '?') unstaged++;
      if (x === '?' && y === '?') unstaged++;
    }
    return { staged, unstaged, files: entries.length };
  },

  /**
   * Unique commits recorded in the HEAD and local-branch reflogs. `refs/stash`
   * is deliberately left out (its WIP/index/untracked commits already render
   * as stash rows), which is why this isn't `git log --reflog`: `--exclude`
   * doesn't apply to `--reflog`. Empty when there is no reflog to read
   * (e.g. an unborn branch), so the graph falls back to its normal content.
   */
  /**
   * The tags no branch, remote branch or HEAD reaches, as full ref names
   * (usually none): the only tags the graph walk needs as start points
   * (LogOptions.tagRefs). Costs a walk of the history (~0.4 s at 500K
   * commits), so it runs at background priority and RepoState caches it per
   * refs snapshot.
   */
  async unreachableTagRefs(this: GitService): Promise<string[]> {
    const [reachedOnlyByTags, tags] = await Promise.all([
      this.exec(['rev-list', '--glob=refs/tags', '--not', '--glob=refs/heads', '--glob=refs/remotes', 'HEAD'], { priority: 'background' }),
      this.exec(['for-each-ref', '--format=%(refname)%00%(if)%(*objectname)%(then)%(*objectname)%(else)%(objectname)%(end)', 'refs/tags'], { priority: 'background' }),
    ]);
    const commits = new Set(reachedOnlyByTags.split('\n').map(l => l.trim()).filter(Boolean));
    if (commits.size === 0) return [];
    const refs: string[] = [];
    for (const line of tags.split('\n')) {
      const [ref, target] = line.split('\0');
      if (ref && target && commits.has(target.trim())) refs.push(ref.trim());
    }
    return refs;
  },

  async reflogTips(this: GitService): Promise<string[]> {
    try {
      const raw = await this.exec(['log', '-g', '--format=%H', 'HEAD', '--glob=refs/heads'], { silent: true });
      return [...new Set(raw.split('\n').map(l => l.trim()).filter(l => /^[0-9a-f]{40,64}$/i.test(l)))];
    } catch {
      return [];
    }
  },

  /**
   * Fetches one pinned slice of history starting at `hash` — the commit the
   * user asked to reveal from the reflog. The hash is the sole walk start
   * point (no `--all`, no ref globs), so this also works for dangling or
   * otherwise unreachable commits: `git log <hash>` walks the object's
   * ancestry regardless of which refs (if any) point at it.
   */
  async logPinnedCommit(
    this: GitService,
    hash: string,
    limit?: number,
    options?: Pick<LogOptions, 'sortOrder'>,
  ): Promise<Commit[]> {
    this.assertSafeRef(hash, 'logPinnedCommit');
    if (!/^[0-9a-f]{4,64}$/i.test(hash)) {
      throw new GitError(`Invalid commit hash: ${hash}`, null, []);
    }
    // Same format and ordering as log(), so the pinned slice lays out and
    // renders like the normal graph under the user's settings.
    const args = [
      'log',
      LOG_FORMAT_ARG,
      // Full ref names in %D, so parseRefs can tell local from remote branches.
      '--decorate=full',
      sortOrderFlag(options?.sortOrder),
      `--max-count=${limit ?? 200}`,
      hash,
    ];
    // The walk first (see log() on spawn order).
    const walk = this.exec(args);
    const remoteNames = this.getRemoteNames();
    // Stashes based on commits in the slice show up attached, as in log().
    const stashRows = this.stashList().then(stashes => this.stashRowCommits(stashes, remoteNames));
    const [raw, names] = await Promise.all([walk, remoteNames]);
    const commits = parseLog(raw, names);
    spliceStashRows(commits, await stashRows);
    return commits;
  },

  /** Commits reachable from `include` but not from `exclude` (`git log exclude..include`), newest first. */
  async logRange(this: GitService, exclude: string, include: string, limit = 200): Promise<Commit[]> {
    this.assertSafeRef(exclude, 'log');
    this.assertSafeRef(include, 'log');
    const args = [
      'log',
      LOG_FORMAT_ARG,
      '--decorate=full',
      '--topo-order',
      `--max-count=${limit}`,
      `${exclude}..${include}`,
      '--',
    ];
    const [raw, remoteNames] = await Promise.all([this.exec(args), this.getRemoteNames()]);
    return parseLog(raw, remoteNames);
  },

  /**
   * A comparison of two refs: changed files and ahead/behind commits. `mode` picks the file diff:
   * 'three-dot' is what `compare` added since it split from `base`
   * (`git diff base...compare`, i.e. merge-base → compare); 'two-dot' diffs the
   * two tips directly (`git diff base compare`). The ahead/behind commit lists
   * don't depend on the mode. `leftRef`/`rightRef` are the revisions the file
   * list was diffed between, so a file opens against the same sides.
   */
  async compareRefs(this: GitService, base: string, compare: string, mode: CompareMode, limit = 200): Promise<CompareResult> {
    const [mergeBase, counts, aheadCommits, behindCommits] = await Promise.all([
      this.mergeBase(base, compare),
      this.aheadBehind(base, compare),
      this.logRange(base, compare, limit),
      this.logRange(compare, base, limit),
    ]);
    let leftRef = base;
    if (mode === 'three-dot') {
      if (!mergeBase) {
        throw new GitError(`${base} and ${compare} have no common ancestor; compare the tips instead.`, null, ['merge-base', base, compare]);
      }
      leftRef = mergeBase;
    }
    const files = await this.diffFiles(leftRef, compare);
    return {
      base, compare, mode, mergeBase, leftRef, rightRef: compare, files,
      ahead: counts.ahead, behind: counts.behind, aheadCommits, behindCommits,
    };
  },

  /**
   * Get commits between base and HEAD for interactive rebase preview.
   */
  async getRebaseCommits(this: GitService, base: string): Promise<Commit[]> {
    this.assertSafeRef(base, 'log');
    const args = [
      'log',
      LOG_FORMAT_ARG,
      '--decorate=full',
      '--topo-order',
      '--reverse',
      `${base}..HEAD`,
    ];
    const [raw, remoteNames] = await Promise.all([this.exec(args), this.getRemoteNames()]);
    return parseLog(raw, remoteNames);
  },

  async searchCommits(this: GitService, query: string, options?: { author?: string; after?: string; before?: string; limit?: number }): Promise<Commit[]> {
    // Defense-in-depth: reject control characters that could inject extra git
    // arguments. spawn() with explicit argv already prevents shell injection,
    // but a newline inside --grep=... lets a single user value carry multiple
    // tokens once git's own argv parser splits on whitespace in some configs.
    const reject = (v: string) => { throw new GitError(`Invalid search input: ${v}`, null, ['log']); };
    // Reject ASCII control chars (newline, CR, NUL, etc.). Spaces and printable
    // punctuation are legitimate in user queries.
    // eslint-disable-next-line no-control-regex
    const hasControl = (v: string) => /[\x00-\x1f\x7f]/.test(v);
    if (query && hasControl(query)) reject(query);
    if (options?.author && hasControl(options.author)) reject(options.author);
    if (options?.after && hasControl(options.after)) reject(options.after);
    if (options?.before && hasControl(options.before)) reject(options.before);

    const args = [
      'log',
      LOG_FORMAT_ARG,
      '--decorate=full',
      '--all',
      '--topo-order',
      `--max-count=${options?.limit ?? 200}`,
    ];

    // Plain substring match: the search box takes text, not a regex, and a
    // query like `[WIP` made git fail with "Unmatched [". Also applies to
    // --author.
    args.push('--fixed-strings');
    if (query) {
      args.push(`--grep=${query}`, '-i');
    }
    if (options?.author) {
      args.push(`--author=${options.author}`);
    }
    if (options?.after) {
      args.push(`--after=${options.after}`);
    }
    if (options?.before) {
      args.push(`--before=${options.before}`);
    }

    const [raw, remoteNames] = await Promise.all([this.exec(args), this.getRemoteNames()]);
    const commits = parseLog(raw, remoteNames);
    return commits;
  },

  async searchByFile(this: GitService, filePath: string, limit: number = 100): Promise<Commit[]> {
    this.assertSafePath(filePath, 'log');
    const args = [
      'log',
      LOG_FORMAT_ARG,
      '--decorate=full',
      '--all',
      `--max-count=${limit}`,
      '--',
      filePath,
    ];
    const [raw, remoteNames] = await Promise.all([this.exec(args), this.getRemoteNames()]);
    const commits = parseLog(raw, remoteNames);
    return commits;
  },

  /**
   * The message bodies (`%b`, trimmed, as in LOG_FORMAT) of these commits, in
   * one `git log`. A hash git doesn't know is left out.
   */
  async commitBodies(this: GitService, hashes: string[]): Promise<Record<string, string>> {
    const valid = hashes.filter(h => /^[0-9a-f]{4,64}$/i.test(h));
    if (valid.length === 0) return {};
    const run = (list: string[]) => this.exec(
      ['log', '--no-walk=unsorted', '--format=%x01%x02%x03%H%x00%b', '--stdin', '--'],
      { stdin: list.join('\n') + '\n', priority: 'interactive' },
    );
    let out: string;
    try {
      out = await run(valid);
    } catch {
      // One unknown hash fails the whole call: ask for each on its own.
      const parts = await Promise.all(valid.map(h => run([h]).catch(() => '')));
      out = parts.join('');
    }
    const bodies: Record<string, string> = {};
    for (const record of out.split('\x01\x02\x03')) {
      const at = record.indexOf('\x00');
      if (at > 0) bodies[record.slice(0, at).trim()] = record.slice(at + 1).trim();
    }
    return bodies;
  },

  async searchByHash(this: GitService, hash: string): Promise<Commit | null> {
    try {
      this.assertSafeRef(hash, 'log');
      const args = [
        'log',
        LOG_FORMAT_ARG,
        '--decorate=full',
        '-1',
        hash,
      ];
      const [raw, remoteNames] = await Promise.all([this.exec(args), this.getRemoteNames()]);
      const commits = parseLog(raw, remoteNames);
      return commits[0] ?? null;
    } catch (err) {
      console.warn('Git Graph Next: failed to get commit by hash:', err instanceof Error ? err.message : err);
      return null;
    }
  },

  /**
   * The Stats view's numbers from one walk of every ref (merges left out),
   * streamed: commits per author as `git shortlog -sne` counts them (.mailmap
   * applied; most commits first, then by name) and per weekday/hour of the
   * author date.
   */
  async commitStats(this: GitService): Promise<{
    byAuthor: Array<{ author: string; email: string; count: number }>;
    byWeekdayHour: Array<{ weekday: number; hour: number; count: number }>;
  }> {
    const authors = new Map<string, { author: string; email: string; count: number }>();
    const grid = new Map<string, number>();
    const records = this.execRecords(['log', '--all', '--no-merges', '--format=%aN%x00%aE%x00%aI'], '\n', { priority: 'background' });
    for await (const record of records) {
      const [name = '', email = '', date = ''] = record.toString('utf8').split('\0');
      const key = `${name}\0${email}`;
      const author = authors.get(key);
      if (author) author.count++;
      else authors.set(key, { author: name.trim(), email: email.trim(), count: 1 });
      const bin = binCommitTime(date.trim());
      if (!bin) continue;
      const cell = `${bin.weekday}-${bin.hour}`;
      grid.set(cell, (grid.get(cell) ?? 0) + 1);
    }
    const byAuthor = [...authors.values()].sort((a, b) => b.count - a.count || a.author.localeCompare(b.author));
    const byWeekdayHour = [...grid].map(([cell, count]) => {
      const [weekday, hour] = cell.split('-').map(Number);
      return { weekday, hour, count };
    });
    return { byAuthor, byWeekdayHour };
  },
};
