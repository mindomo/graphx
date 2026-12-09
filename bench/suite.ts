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
import { buildFullGraph, GraphLayout, type FullGraphData } from '../src/git/git-graph-builder';
import type { BranchInfo, Commit, LogOptions } from '../src/git/types';
import { RepoState } from '../src/repo/repo-state';
import { ALL_DOMAINS } from '../src/repo/domains';
import { uncommittedRowFromCounts } from '../src/git/service/history';
import type { LogCursor } from '../src/git/log-cursor';
import { diffGraph } from '../shared/graph/append';
import type { CommitGraphData } from '../shared/model/graph';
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
/** MainPanel.toWire: a commit as posted, without its body (one copy per commit). */
const wireCommits = new WeakMap<Commit, Commit>();
function toWire(c: Commit): Commit {
  if (c.body === undefined || c.hash === 'UNCOMMITTED') return c;
  let w = wireCommits.get(c);
  if (!w) {
    const { body: _body, ...rest } = c;
    w = rest;
    wireCommits.set(c, w);
  }
  return w;
}

/** MainPanel.buildLogPayload; `kept` = the GraphLayout of a prefix of these rows (layoutRows), continued. */
function layoutAndPayload(commits: Commit[], branches: BranchInfo[], limit: number, kept?: GraphLayout): CommitGraphData {
  const filtered = applyGraphFilters(commits, { collapsed: new Set(), simplify: false });
  const options = { foldState: filtered.foldState, foldKind: filtered.foldKind, bundleIdleLanes: true };
  let layout: FullGraphData;
  if (kept) {
    kept.push(filtered.commits.slice(kept.rows));
    layout = kept.result(filtered.commits, branches, options);
  } else {
    layout = buildFullGraph(filtered.commits, branches, undefined, options);
  }
  return {
    commits: filtered.commits.map(toWire), hasMore: true, currentLimit: limit, graph: [],
    paths: layout.paths, links: layout.links, dots: layout.dots, commitLeftMargin: layout.commitLeftMargin,
  };
}

function finish(t0: number, t1: number, payload: unknown, rows: number): StepResult {
  const t2 = now();
  const json = JSON.stringify({ type: 'logData', payload });
  const t3 = now();
  return { gitMs: t1 - t0, layoutMs: t2 - t1, serializeMs: t3 - t2, payloadBytes: Buffer.byteLength(json), rows };
}

const LOAD_MORE = 50; // gitGraphPlus.loadMoreCommitCount's default

async function logPageWithRepoState(git: GitService, state: RepoState, options: LogOptions & { limit: number }) {
  const [stashes, workingChanges, tagRefs] = await Promise.all([state.stashList(), state.workingCounts().catch(() => undefined), state.tagRefsForLog()]);
  return git.logPage({ ...options, stashes, workingChanges, tagRefs });
}

type Loaded = { commits: Commit[]; cursor: LogCursor | null; posted: CommitGraphData | null; layout: GraphLayout | null };

/** Load more: MainPanel.loadLogWindow continuing the walk, the window's layout, and the logAppend against what was posted. */
async function loadMore(loaded: Loaded, n: number): Promise<StepResult> {
  if (!loaded.cursor || !loaded.posted || !loaded.layout) throw new Error('no cursor: the window is the whole history');
  const t0 = now();
  const page = await loaded.cursor.take(n);
  const commits = [...loaded.commits, ...page.commits];
  const t1 = now();
  const next = layoutAndPayload(commits, [], commits.length, loaded.layout);
  const delta = diffGraph(loaded.posted, next, 1, 2);
  if (!delta) throw new Error('Load more was not an append');
  return finish(t0, t1, delta, commits.length);
}

/** A window of `limit` rows walked from the top (first load, or after a refresh). */
async function loadWindow(git: GitService, state: RepoState, limit: number): Promise<StepResult> {
  const t0 = now();
  const [page, branches] = await Promise.all([
    logPageWithRepoState(git, state, { limit, sortOrder: 'topological' }),
    state.branches(),
  ]);
  page.cursor?.close();
  const commits = page.commits;
  const t1 = now();
  return finish(t0, t1, layoutAndPayload(commits, branches, limit), commits.length);
}

/**
 * A save in the working tree: MainPanel re-reads the counts (here `git
 * status`; in the editor VS Code's git extension has them) and, the Working
 * Changes row being there already, posts just that row. No log, no layout.
 */
async function saveRefresh(state: RepoState, loaded: Commit[]): Promise<StepResult> {
  const t0 = now();
  await state.refresh(['workingTree']);
  const row = uncommittedRowFromCounts(await state.workingCounts());
  const t1 = now();
  if (loaded[0]?.hash === 'UNCOMMITTED') {
    loaded[0] = row;
    const t2 = now();
    const json = JSON.stringify({ type: 'workingChanges', payload: { row } });
    return { gitMs: t1 - t0, layoutMs: 0, serializeMs: now() - t2, payloadBytes: Buffer.byteLength(json), rows: loaded.length };
  }
  throw new Error('no Working Changes row in the loaded log');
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
  const [page, branchData] = await Promise.all([
    Promise.all([state.freshStashList(), state.tagRefsForLog()]).then(([stashes, tagRefs]) => git.logPage({
      limit, sortOrder: 'topological', stashes, tagRefs,
      workingChanges: refreshed.then(() => state.workingCounts()).catch(() => undefined),
    })),
    refreshed.then(() => state.snapshot()),
    git.bisectStatus().catch(() => null),
  ]);
  page.cursor?.close();
  const commits = page.commits;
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
  const measure = async (scenario: string, step: () => Promise<StepResult>, setup?: () => Promise<void>) => {
    await setup?.();
    await step(); // warm-up: OS file cache, git's commit-graph, cat-file readers
    const results: StepResult[] = [];
    const totals: number[] = [];
    let spawns = 0;
    for (let i = 0; i < opts.runs; i++) {
      await setup?.(); // untimed: e.g. the window Load more extends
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

    // Load more: the next page read from the paused walk of the loaded window
    // (the whole window is still laid out and posted: Phase 5).
    for (const w of [1000, opts.windows[opts.windows.length - 1]]) {
      // Nothing to load more when the window is the whole history.
      const probe = await logPageWithRepoState(git, state, { limit: w, sortOrder: 'topological' });
      probe.cursor?.close();
      if (!probe.hasMore) continue;
      let loaded: Loaded = { commits: [], cursor: null, posted: null, layout: null };
      await measure(`load more (+${LOAD_MORE} after ${w})`, () => loadMore(loaded, LOAD_MORE), async () => {
        loaded.cursor?.close();
        const page = await logPageWithRepoState(git, state, { limit: w, sortOrder: 'topological' });
        const layout = new GraphLayout();
        loaded = { commits: page.commits, cursor: page.cursor, layout, posted: layoutAndPayload(page.commits, [], w, layout) };
      });
      loaded.cursor?.close();
    }

    for (const w of [first, opts.windows[opts.windows.length - 1]]) {
      const loaded = (await git.log({ limit: w, sortOrder: 'topological' })).slice(0, w);
      await measure(`save refresh (${w})`, () => saveRefresh(state, loaded));
    }
    await measure(`full refresh (${first})`, () => fullRefresh(git, state, first));
    await measure('echo refresh', () => echoRefresh(state));
  } finally {
    git.dispose();
  }
  return samples;
}

/**
 * Graph payloads as MainPanel posts them, for the webview bench
 * (bench/webview.mjs): `logData` for each window size, and the `logAppend`
 * a Load more of `appendRows` after the largest window sends.
 */
export async function webviewPayloads(repoPath: string, windows: number[], appendRows: number) {
  const git = new GitService(repoPath);
  try {
    const state = new RepoState({ git, ...resolveGitDirs(repoPath) });
    const branchData = await state.snapshot();
    const branches = branchData.branches;
    const largest = Math.max(...windows);
    const page = await logPageWithRepoState(git, state, { limit: largest, sortOrder: 'topological' });
    const more = page.cursor ? (await page.cursor.take(appendRows)).commits : [];
    page.cursor?.close();
    const logData: Record<number, CommitGraphData> = {};
    let version = 0;
    for (const w of windows) {
      // Rows past the window: the Working Changes row isn't counted.
      const rows = w === largest ? page.commits : page.commits.slice(0, w + (page.commits[0]?.hash === 'UNCOMMITTED' ? 1 : 0));
      logData[w] = { ...layoutAndPayload(rows, branches, w), hasMore: true, version: ++version };
    }
    const base = logData[largest];
    const layout = new GraphLayout();
    layoutAndPayload(page.commits, branches, largest, layout);
    const next = layoutAndPayload([...page.commits, ...more], branches, largest + appendRows, layout);
    const append = more.length > 0 ? diffGraph(base, { ...next, hasMore: true }, base.version!, base.version! + 100) : null;
    return { branchData, logData, append };
  } finally {
    git.dispose();
  }
}
