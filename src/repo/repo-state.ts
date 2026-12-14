import type { BranchCreator, BranchInfo, HeadInfo, RemoteInfo, StashEntry, TagInfo, WorkingCounts, WorktreeInfo } from '../git/types';
import { ALL_DOMAINS, fingerprint, sameData, type RepoDomain } from './domains';

/** What changed, and who caused it (the `origin` passed to refresh, if any). */
export interface RepoChange {
  readonly domains: ReadonlySet<RepoDomain>;
  readonly origin?: unknown;
  /** True when the data was compared and found different; false when the
   *  watcher only said it may have changed (nobody kept it fresh). */
  readonly verified: boolean;
}

/** The repository's ref data, as the graph's branchData carries it. */
export interface RepoSnapshot {
  head: HeadInfo;
  branches: BranchInfo[];
  tags: TagInfo[];
  remotes: RemoteInfo[];
  stashes: StashEntry[];
  worktrees: WorktreeInfo[];
}

/** What RepoState reads through (a GitService; a stub in tests). */
export interface RepoReader {
  readonly rootPath: string;
  refsSnapshot(): Promise<{ branches: BranchInfo[]; tags: TagInfo[] }>;
  head(): Promise<HeadInfo>;
  remotes(): Promise<RemoteInfo[]>;
  stashList(): Promise<StashEntry[]>;
  worktreeList(): Promise<WorktreeInfo[]>;
  workingCounts(): Promise<WorkingCounts>;
  /** Tags no branch reaches (full ref names); optional: without it every tag is walked. */
  unreachableTagRefs?(): Promise<string[]>;
  /** Who each branch is attributed to, by full ref; optional: without it none is. */
  branchCreators?(): Promise<Record<string, BranchCreator>>;
}

/** The reads the sidebar views use: a RepoState (cached) or a GitService. */
export interface RepoReads {
  readonly rootPath: string;
  branches(): Promise<BranchInfo[]>;
  tags(): Promise<TagInfo[]>;
  head(): Promise<HeadInfo>;
  remotes(): Promise<RemoteInfo[]>;
  stashList(): Promise<StashEntry[]>;
  worktreeList(): Promise<WorktreeInfo[]>;
  /** Who each branch is attributed to, by full ref (BranchCreator). */
  branchCreators?(): Promise<Record<string, BranchCreator>>;
}

export interface RepoStateDeps {
  git: RepoReader;
  gitDir: string;
  commonDir: string;
  /** Working-tree counts someone else keeps current (VS Code's git
   *  extension); undefined = run `git status`. */
  externalCounts?: () => WorkingCounts | undefined;
}

type Listener = (change: RepoChange) => void;
type Refs = { branches: BranchInfo[]; tags: TagInfo[]; head: HeadInfo };
type Fingerprinted = 'stash' | 'worktrees' | 'remotes' | 'operation';

/**
 * One repository's state, shared by everything that shows it (both graph
 * hosts, the sidebar views). Reads are cached until something says they may
 * have changed: the `.git` watcher ({@link invalidate}) or an operation we
 * ran ({@link refresh}). A refresh re-reads refs with one for-each-ref
 * (HEAD comes from the ref files), checks the rarely changing domains by
 * file fingerprint, and tells listeners only what really changed, so the
 * watcher's echo of our own operation costs one process and no redraw.
 *
 * While nobody {@link keepFresh keeps it fresh} (no graph open, no view
 * visible), invalidations run no git at all: they are passed on unverified
 * and the next read re-reads.
 */
export class RepoState {
  readonly gitDir: string;
  readonly commonDir: string;
  private readonly git: RepoStateDeps['git'];
  private readonly externalCounts?: () => WorkingCounts | undefined;
  private readonly listeners = new Set<Listener>();
  private demand = 0;
  /** autoRefresh off: no watcher, so nothing cached can be trusted. */
  private live = true;
  private disposed = false;

  private readonly stale = new Set<RepoDomain>(ALL_DOMAINS);
  private refs: Refs | undefined;
  /** unreachableTagRefs, and the refs it was found for. */
  private tagRefs: { for: Refs; refs: string[] | undefined; running: boolean } | undefined;
  /** What the last tagRefsForLog() answered, to tell whether a walk missed tags. */
  private tagRefsGiven: string[] | undefined;
  /** branchCreators, and the branches it was found for. */
  private creators: { for: BranchInfo[]; value: Promise<Record<string, BranchCreator>> } | undefined;
  private stashes: StashEntry[] | undefined;
  private worktrees: WorktreeInfo[] | undefined;
  private remotesList: RemoteInfo[] | undefined;
  private counts: WorkingCounts | undefined;
  /** Fingerprint when each domain's data was read (is the cache valid?). */
  private readonly fingerprints = new Map<Fingerprinted, string>();
  /** Fingerprint last reported to listeners (did it change since?). */
  private readonly reported = new Map<Fingerprinted, string>();
  private readonly pending = new Map<string, Promise<unknown>>();
  private refreshChain: Promise<unknown> = Promise.resolve();

  constructor(deps: RepoStateDeps) {
    this.git = deps.git;
    this.gitDir = deps.gitDir;
    this.commonDir = deps.commonDir;
    this.externalCounts = deps.externalCounts;
  }

  get rootPath(): string { return this.git.rootPath; }

  onDidChange(listener: Listener): { dispose(): void } {
    this.listeners.add(listener);
    return { dispose: () => { this.listeners.delete(listener); } };
  }

  /** While held, invalidations are verified at once (someone shows the data). */
  keepFresh(): { dispose(): void } {
    this.demand++;
    let done = false;
    return { dispose: () => { if (!done) { done = true; this.demand--; } } };
  }

  /** With autoRefresh off there is no watcher: every read goes to git. */
  setLive(live: boolean): void {
    this.live = live;
    if (!live) for (const d of ALL_DOMAINS) this.stale.add(d);
  }

  dispose(): void {
    this.disposed = true;
    this.listeners.clear();
  }

  // --- Reads -------------------------------------------------------------

  async refsSnapshot(): Promise<{ branches: BranchInfo[]; tags: TagInfo[] }> {
    return this.readRefs();
  }
  async branches(): Promise<BranchInfo[]> { return (await this.readRefs()).branches; }
  async tags(): Promise<TagInfo[]> { return (await this.readRefs()).tags; }
  async head(): Promise<HeadInfo> { return (await this.readRefs()).head; }

  async stashList(): Promise<StashEntry[]> {
    if (this.stashes && !this.isStale('stash')) return this.stashes;
    return this.once('stash', async () => {
      this.stale.delete('stash');
      const fp = fingerprint('stash', this.gitDir, this.commonDir);
      this.stashes = await this.git.stashList();
      this.noteRead('stash', await fp);
      return this.stashes;
    });
  }

  /**
   * The stash list, checked against its files first (a stat, no process):
   * for a log started alongside a refresh, which can't wait for it.
   */
  async freshStashList(): Promise<StashEntry[]> {
    const fp = await fingerprint('stash', this.gitDir, this.commonDir);
    if (fp !== this.fingerprints.get('stash')) this.stale.add('stash');
    return this.stashList();
  }

  async worktreeList(): Promise<WorktreeInfo[]> {
    if (this.worktrees && !this.isStale('worktrees')) return this.worktrees;
    return this.once('worktrees', async () => {
      this.stale.delete('worktrees');
      const fp = fingerprint('worktrees', this.gitDir, this.commonDir);
      this.worktrees = await this.git.worktreeList();
      this.noteRead('worktrees', await fp);
      return this.worktrees;
    });
  }

  async remotes(): Promise<RemoteInfo[]> {
    if (this.remotesList && !this.isStale('remotes')) return this.remotesList;
    return this.once('remotes', async () => {
      this.stale.delete('remotes');
      const fp = fingerprint('remotes', this.gitDir, this.commonDir);
      this.remotesList = await this.git.remotes();
      this.noteRead('remotes', await fp);
      return this.remotesList;
    });
  }

  /** The Working Changes counts: from VS Code's git extension when it keeps
   *  them, else `git status` (cached until the working tree changes). */
  async workingCounts(): Promise<WorkingCounts> {
    const external = this.externalCounts?.();
    if (external) return external;
    if (this.counts && !this.isStale('workingTree')) return this.counts;
    return this.once('workingTree', async () => {
      this.stale.delete('workingTree');
      this.counts = await this.git.workingCounts();
      return this.counts;
    });
  }

  /**
   * The tags the graph walk should start from (LogOptions.tagRefs): those no
   * branch reaches. Answers at once, never holding the walk up: with what is
   * known for the current refs, else what was found before (tags rarely
   * change reach), else none; the probe then runs in the background, and
   * should it find tags the walk went without, a `refs` change is emitted so
   * the graph walks again with them. Undefined (= walk every tag) when the
   * reader can't probe.
   */
  async tagRefsForLog(): Promise<string[] | undefined> {
    if (!this.git.unreachableTagRefs) return undefined;
    const refs = this.refs && !this.isStale('refs') ? this.refs : undefined;
    const known = refs ? this.tagRefsKnownFor(refs) : undefined;
    const given = known ?? this.tagRefsGiven ?? [];
    this.tagRefsGiven = given;
    if (!known) void this.readRefs().then(r => this.probeTagRefs(r), () => {});
    return given;
  }

  private tagRefsKnownFor(refs: Refs): string[] | undefined {
    if (refs.tags.length === 0) return [];
    const entry = this.tagRefs;
    return entry && entry.refs && (entry.for === refs || sameData(entry.for, refs)) ? entry.refs : undefined;
  }

  private probeTagRefs(refs: Refs): void {
    if (this.tagRefsKnownFor(refs) || !this.git.unreachableTagRefs) return;
    const current = this.tagRefs;
    if (current?.running && (current.for === refs || sameData(current.for, refs))) return;
    const entry = { for: refs, refs: undefined as string[] | undefined, running: true };
    this.tagRefs = entry;
    this.git.unreachableTagRefs().then(found => {
      entry.refs = found;
      entry.running = false;
      const given = this.tagRefsGiven ?? [];
      // A walk ran without tags it needed: walk again (as a refs change).
      if (this.tagRefs === entry && !this.disposed && found.some(r => !given.includes(r))) {
        this.emit({ domains: new Set<RepoDomain>(['refs']), verified: true });
      }
    }, () => { entry.running = false; });
  }

  /**
   * Who each branch is attributed to (by full ref): found once per set of
   * branch tips (a background walk), then answered from the cache until a
   * branch moves, appears or goes. Empty when the reader can't tell.
   */
  async branchCreators(): Promise<Record<string, BranchCreator>> {
    if (!this.git.branchCreators) return {};
    const { branches } = await this.readRefs();
    const cached = this.creators;
    if (cached && (cached.for === branches || sameData(cached.for, branches))) return cached.value;
    const value = this.git.branchCreators();
    const entry = { for: branches, value };
    this.creators = entry;
    // A failed walk is tried again by the next caller.
    value.catch(() => { if (this.creators === entry) this.creators = undefined; });
    return value;
  }

  /** Everything the graph's branchData carries, each part fresh. */
  async snapshot(): Promise<RepoSnapshot> {
    const [refs, remotes, stashes, worktrees] = await Promise.all([
      this.readRefs(), this.remotes(), this.stashList(), this.worktreeList(),
    ]);
    return { head: refs.head, branches: refs.branches, tags: refs.tags, remotes, stashes, worktrees };
  }

  // --- Invalidation ------------------------------------------------------

  /**
   * The watcher saw files change that can affect `domains`. Verified at once
   * (refresh) while someone keeps the state fresh; otherwise only marked
   * stale and passed on unverified.
   */
  invalidate(domains: Iterable<RepoDomain>): void {
    if (this.disposed) return;
    const set = new Set(domains);
    if (set.size === 0) return;
    if (this.demand > 0) {
      void this.refresh(set).catch(() => { /* reported by the reads that fail */ });
      return;
    }
    for (const d of set) this.stale.add(d);
    // A ref move can change what a worktree has checked out.
    if (set.has('refs')) { this.stale.add('worktrees'); set.add('worktrees'); }
    this.emit({ domains: set, verified: false });
  }

  /**
   * Re-reads what may have changed and tells listeners what did. Refs are
   * compared after one for-each-ref; stash, worktrees, remotes and the
   * operation markers only count as changed when their file fingerprint
   * moved (their data is then re-read by whoever reads it next); the
   * working-tree counts are re-read and compared.
   *
   * @param origin passed on in the change, so the caller can skip its own echo
   * @param force report every given domain as changed (manual Refresh)
   * @returns the domains reported as changed
   */
  refresh(domains: Iterable<RepoDomain> = ALL_DOMAINS, opts: { origin?: unknown; force?: boolean } = {}): Promise<ReadonlySet<RepoDomain>> {
    const wanted = new Set(domains);
    const run = this.refreshChain.then(() => this.doRefresh(wanted, opts));
    this.refreshChain = run.catch(() => {});
    return run;
  }

  /** Resolves once refreshes asked for so far have finished. */
  settled(): Promise<void> {
    return this.refreshChain.then(() => {});
  }

  private async doRefresh(wanted: Set<RepoDomain>, opts: { origin?: unknown; force?: boolean }): Promise<ReadonlySet<RepoDomain>> {
    if (this.disposed) return new Set();
    const changed = new Set<RepoDomain>();
    const checks: Array<Promise<void>> = [];

    if (wanted.has('refs')) {
      checks.push((async () => {
        const before = this.refs;
        // A read already running may have started before the change.
        await this.pending.get('refs')?.catch(() => {});
        this.stale.add('refs');
        const after = await this.readRefs();
        if (!before || !sameData(before, after)) changed.add('refs');
      })());
    }
    for (const d of ['stash', 'worktrees', 'remotes', 'operation'] as const) {
      // The rarely changing domains are always checked: it costs no process.
      checks.push((async () => {
        const fp = await fingerprint(d, this.gitDir, this.commonDir);
        const prev = this.reported.get(d);
        this.reported.set(d, fp);
        // Data read under another fingerprint is out of date.
        if (this.fingerprints.get(d) !== fp) this.stale.add(d);
        if (prev !== fp || (opts.force && wanted.has(d))) {
          if (prev !== undefined || wanted.has(d)) changed.add(d);
        }
      })());
    }
    if (wanted.has('workingTree')) {
      checks.push((async () => {
        const before = this.counts;
        const external = this.externalCounts?.();
        if (!external) {
          await this.pending.get('workingTree')?.catch(() => {});
          this.stale.add('workingTree');
        }
        let after: WorkingCounts;
        try {
          after = external ?? await this.workingCounts();
        } catch {
          // Status failing loses only the Working Changes row: the reader
          // reports it; the other domains still refresh.
          this.stale.add('workingTree');
          return;
        }
        this.counts = after;
        if (!before || !sameData(before, after)) changed.add('workingTree');
      })());
    }
    await Promise.all(checks);

    if (changed.has('refs')) {
      // A ref move can change what a worktree has checked out.
      this.stale.add('worktrees');
      changed.add('worktrees');
    }
    if (opts.force) for (const d of wanted) changed.add(d);
    if (changed.size > 0) this.emit({ domains: changed, origin: opts.origin, verified: true });
    return changed;
  }

  // --- Internals ---------------------------------------------------------

  /** Data read under `fp`; the first read also sets what listeners have seen. */
  private noteRead(domain: Fingerprinted, fp: string): void {
    this.fingerprints.set(domain, fp);
    if (!this.reported.has(domain)) this.reported.set(domain, fp);
  }

  private isStale(domain: RepoDomain): boolean {
    return !this.live || this.stale.has(domain);
  }

  private async readRefs(): Promise<Refs> {
    if (this.refs && !this.isStale('refs')) return this.refs;
    return this.once('refs', async () => {
      this.stale.delete('refs');
      const [snap, head] = await Promise.all([this.git.refsSnapshot(), this.git.head()]);
      this.refs = { branches: snap.branches, tags: snap.tags, head };
      return this.refs;
    });
  }

  /** One read per key at a time; later callers share it. */
  private once<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const running = this.pending.get(key) as Promise<T> | undefined;
    if (running) return running;
    const p = fn().finally(() => this.pending.delete(key));
    this.pending.set(key, p);
    return p;
  }

  private emit(change: RepoChange): void {
    for (const l of [...this.listeners]) {
      try { l(change); } catch (err) { console.warn('Graphx: repo listener failed:', err); }
    }
  }
}
