// Benchmark suite: replays the extension host's graph pipeline exactly as
// MainPanel runs it (GitService.log → applyGraphFilters → buildFullGraph with
// lane bundling → payload) against a repository, for the moments a user feels:
// first load, Load more, a save in the working tree, and a full refresh.
//
// Run through bench/run.mjs, which bundles this file and counts git spawns.
// Webview-side costs (paint, scroll frame time) are not measured here yet; they
// need a browser and come with the renderer work (rewrite plan, Phase 5).
import { GitService } from '../src/git/git-service';
import { applyGraphFilters } from '../src/git/commit-filter';
import { buildFullGraph } from '../src/git/git-graph-builder';
import type { BranchInfo, Commit, LogOptions } from '../src/git/types';
import { RepoState } from '../src/repo/repo-state';
import { ALL_DOMAINS } from '../src/repo/domains';
import { resolveGitDirs } from '../src/services/file-watcher-helpers';

export interface Sample {
  scenario: string;
  /** Rows in the loaded window. */
  rows: number;
  /** Median / min wall time of the whole step, ms. */
  totalMs: number;
  totalMinMs: number;
  /** Median split: git + parse, filters + layout, serialization (JSON, as webview postMessage does). */
  gitMs: number;
  layoutMs: number;
  serializeMs: number;
  /** Size of the message posted to the webview. */
  payloadBytes: number;
  /** git processes spawned by one run of the step. */
  spawns: number;
}

interface StepResult { gitMs: number; layoutMs: number; serializeMs: number; payloadBytes: number; rows: number }

const now = () => performance.now();
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

/** MainPanel.buildLogPayload without the vscode-bound parts (colour overrides). */
function layoutAndPayload(commits: Commit[], branches: BranchInfo[], limit: number) {
  const filtered = applyGraphFilters(commits, { collapsed: new Set(), simplify: false });
  const layout = buildFullGraph(filtered.commits, branches, undefined, {
    foldState: filtered.foldState,
    foldKind: filtered.foldKind,
    bundleIdleLanes: true,
  });
  return {
    commits: filtered.commits, hasMore: true, currentLimit: limit, graph: [],
    paths: layout.paths, links: layout.links, dots: layout.dots, commitLeftMargin: layout.commitLeftMargin,
  };
}

function finish(t0: number, t1: number, payload: unknown, rows: number): StepResult {
  const t2 = now();
  const json = JSON.stringify({ type: 'logData', payload });
  const t3 = now();
  return { gitMs: t1 - t0, layoutMs: t2 - t1, serializeMs: t3 - t2, payloadBytes: Buffer.byteLength(json), rows };
}

/** MainPanel.logWithRepoState: stash list and working counts from RepoState. */
async function logWithRepoState(git: GitService, state: RepoState, options: LogOptions): Promise<Commit[]> {
  const [stashes, workingChanges] = await Promise.all([state.stashList(), state.workingCounts().catch(() => undefined)]);
  return git.log({ ...options, stashes, workingChanges });
}

/** Load (or Load more) of a window of `limit` rows: today one `git log` over the whole window. */
async function loadWindow(git: GitService, state: RepoState, limit: number): Promise<StepResult> {
  const t0 = now();
  const [log, branches] = await Promise.all([
    logWithRepoState(git, state, { limit: limit + 1, sortOrder: 'topological' }),
    state.branches(),
  ]);
  const commits = log.slice(0, limit);
  const t1 = now();
  return finish(t0, t1, layoutAndPayload(commits, branches, limit), commits.length);
}

/**
 * A save in the working tree: MainPanel's fast path swaps a fresh "Working
 * Changes" row into the last log, which is a new array, so the layout cache
 * misses and the whole window is laid out and posted again.
 */
async function saveRefresh(git: GitService, loaded: Commit[], branches: BranchInfo[], limit: number): Promise<StepResult> {
  const t0 = now();
  const row = await git.uncommittedRow();
  const real = loaded[0]?.hash === 'UNCOMMITTED' ? loaded.slice(1) : loaded;
  const commits = row ? [row, ...real] : real;
  const t1 = now();
  return finish(t0, t1, layoutAndPayload(commits, branches, limit), commits.length);
}

/**
 * A ref change (commit, fetch, checkout): MainPanel.refreshAll('full') after
 * an operation. RepoState re-reads refs (one for-each-ref, HEAD from the
 * files), checks stash/worktrees/remotes by file fingerprint and the
 * working-tree counts, then the log runs with what it already has. Without
 * VS Code's git extension here, the counts cost a `git status` that the
 * editor gets from the extension.
 */
async function fullRefresh(git: GitService, state: RepoState, limit: number): Promise<StepResult> {
  const t0 = now();
  const refreshed = state.refresh(ALL_DOMAINS).then(() => {});
  const [log, branchData] = await Promise.all([
    state.freshStashList().then(stashes => git.log({
      limit: limit + 1, sortOrder: 'topological', stashes,
      workingChanges: refreshed.then(() => state.workingCounts()).catch(() => undefined),
    })),
    refreshed.then(() => state.snapshot()),
    git.bisectStatus().catch(() => null),
  ]);
  const commits = log.slice(0, limit);
  const t1 = now();
  const payload = { logData: layoutAndPayload(commits, branchData.branches, limit), branchData };
  return finish(t0, t1, payload, commits.length);
}

/** The watcher's echo of our own operation: RepoState finds nothing changed, nobody redraws. */
async function echoRefresh(state: RepoState): Promise<StepResult> {
  const t0 = now();
  const changed = await state.refresh(ALL_DOMAINS);
  if (changed.size > 0) throw new Error(`echo refresh saw changes: ${[...changed].join(', ')}`);
  return { gitMs: now() - t0, layoutMs: 0, serializeMs: 0, payloadBytes: 0, rows: 0 };
}

export async function runSuite(
  repoPath: string,
  opts: { runs: number; windows: number[]; countSpawns: () => number; log: (s: string) => void },
): Promise<Sample[]> {
  const git = new GitService(repoPath);
  // No watcher here: the cache stays valid between steps, as it does in the
  // editor between watcher events.
  const state = new RepoState({ git, ...resolveGitDirs(repoPath) });
  const samples: Sample[] = [];
  const measure = async (scenario: string, step: () => Promise<StepResult>) => {
    await step(); // warm-up: OS file cache, git's commit-graph, cat-file readers
    const results: StepResult[] = [];
    const totals: number[] = [];
    let spawns = 0;
    for (let i = 0; i < opts.runs; i++) {
      const before = opts.countSpawns();
      const t = now();
      results.push(await step());
      totals.push(now() - t);
      spawns = opts.countSpawns() - before;
    }
    const s: Sample = {
      scenario,
      rows: results[0].rows,
      totalMs: median(totals),
      totalMinMs: Math.min(...totals),
      gitMs: median(results.map(r => r.gitMs)),
      layoutMs: median(results.map(r => r.layoutMs)),
      serializeMs: median(results.map(r => r.serializeMs)),
      payloadBytes: results[0].payloadBytes,
      spawns,
    };
    samples.push(s);
    opts.log(`  ${scenario.padEnd(28)} ${s.totalMs.toFixed(1).padStart(8)} ms  (${s.rows} rows, ${(s.payloadBytes / 1024).toFixed(0)} KB, ${s.spawns} spawns)`);
  };

  try {
    const [first] = opts.windows;
    await measure(`first load (${first})`, () => loadWindow(git, state, first));
    // Load more re-requests the whole, bigger window; these show how its cost
    // grows with what is already loaded.
    for (const w of opts.windows.slice(1)) await measure(`load window (${w})`, () => loadWindow(git, state, w));

    const branches = await git.branches();
    for (const w of [first, opts.windows[opts.windows.length - 1]]) {
      const loaded = (await git.log({ limit: w, sortOrder: 'topological' })).slice(0, w);
      await measure(`save refresh (${w})`, () => saveRefresh(git, loaded, branches, w));
    }
    await measure(`full refresh (${first})`, () => fullRefresh(git, state, first));
    await measure('echo refresh', () => echoRefresh(state));
  } finally {
    git.dispose();
  }
  return samples;
}
