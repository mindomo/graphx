// One commit's (or stash's) changed files and diffs, and reverting them.
// GitService methods, installed on its prototype by git-service.ts; `this` is the service.
import type { GitService } from '../git-service';
import { GitError } from '../git-error';
import { parseDiff } from '../git-parser';
import { buildReversePatch } from '../patch-builder';
import type { DiffData } from '../types';
import { type FileContentSource, isFullSha } from './diff';

/** Extensions whose content is never shown as text, so the file-diff path
 *  doesn't speculatively read (possibly huge) blobs it would throw away. */
const BINARY_EXTENSIONS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'bmp', 'ico', 'webp', 'tif', 'tiff', 'psd',
  'zip', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar', 'jar', 'war',
  'pdf', 'exe', 'dll', 'so', 'dylib', 'bin', 'o', 'a', 'lib', 'class', 'pyc',
  'mp3', 'mp4', 'mov', 'avi', 'mkv', 'wav', 'flac', 'ogg', 'webm',
  'woff', 'woff2', 'ttf', 'otf', 'eot', 'db', 'sqlite',
]);

function looksBinary(file: string): boolean {
  const dot = file.lastIndexOf('.');
  return dot !== -1 && BINARY_EXTENSIONS.has(file.slice(dot + 1).toLowerCase());
}

type CommitFilesAndDiffs = {
  files: Array<{ path: string; status: string; oldPath?: string }>;
  diffs: DiffData[];
};

type CommitFileDiffPlan = {
  args: string[];
  oldSource: FileContentSource;
  newSource: FileContentSource;
};

type CommitFileDiffResult = {
  raw: string;
  parsed: DiffData[];
  oldSource: FileContentSource;
  newSource: FileContentSource;
};
export const commitDiffMethods = {
  async commitParents(this: GitService, hash: string): Promise<string[]> {
    const cacheable = isFullSha(hash);
    if (cacheable) {
      const hit = this.parentsCache.get(hash);
      if (hit) return hit;
    }
    const viaReader = await this.commitParentsViaReader(hash);
    if (viaReader !== undefined) {
      if (viaReader === null) return [];
      if (cacheable) this.parentsCache.set(hash, viaReader);
      return viaReader;
    }
    try {
      const raw = await this.exec(['log', '-1', '--format=%P', hash], { silent: true });
      const parents = raw.trim().split(/\s+/).filter(Boolean);
      // Only successful lookups are cached; a failure falls back to [] below
      // and must be retried next time.
      if (cacheable) this.parentsCache.set(hash, parents);
      return parents;
    } catch {
      return [];
    }
  },

  /**
   * A commit's parents, `<hash>^1`, `^2`, … asked of the reader until one is
   * missing. Revision syntax, not the raw commit's `parent` lines, so shallow
   * boundaries and grafts count as `git log --format=%P` counts them.
   * `null` = not a commit; `undefined` = reader unavailable.
   */
  async commitParentsViaReader(this: GitService, hash: string): Promise<string[] | null | undefined> {
    const parents: string[] = [];
    // Most commits have one parent and merges two: ask for both up front,
    // along with whether `hash` is a commit at all.
    let specs = [`${hash}^{commit}`, `${hash}^1`, `${hash}^2`];
    for (let first = true; ; first = false) {
      const objs = await Promise.all(specs.map(s => this.lookupObject('batch-check', s)));
      if (objs.some(o => o === undefined)) return undefined;
      if (first && objs.shift() === null) return null;
      for (const o of objs) {
        if (!o) return parents;
        parents.push(o.oid);
      }
      specs = [`${hash}^${parents.length + 1}`];
    }
  },

  mergeNameStatus(
    this: GitService,
    lists: Array<Array<{ path: string; status: string; oldPath?: string }>>,
  ): Array<{ path: string; status: string; oldPath?: string }> {
    const priority: Record<string, number> = { R: 5, C: 4, A: 3, D: 2, M: 1 };
    const merged = new Map<string, { path: string; status: string; oldPath?: string }>();
    for (const entries of lists) {
      for (const e of entries) {
        const existing = merged.get(e.path);
        if (!existing || (priority[e.status] ?? 0) > (priority[existing.status] ?? 0)) {
          merged.set(e.path, e);
        }
      }
    }
    return Array.from(merged.values());
  },

  /**
   * If `hash` is one of the repo's stashes, returns its parent hashes
   * (parent 1 = base commit, parent 2 = index snapshot, parent 3 = untracked
   * snapshot when the stash was created with --include-untracked). Returns
   * null for ordinary commits.
   *
   * A stash is internally a merge commit, so the generic merge-diff path would
   * union the diff against every parent — including the untracked snapshot,
   * which is a parentless commit holding only the untracked files. Diffing the
   * stash against that snapshot reports nearly every tracked file as "added"
   * and the untracked files as "deleted" (issue #45). Callers special-case
   * stashes so the changes view shows only what the stash actually changed.
   */
  async stashParents(this: GitService, hash: string): Promise<string[] | null> {
    // Memoized per full SHA: a commit's shape never changes, and a new stash
    // is always a brand-new commit, so a hash classified once stays right
    // (a dropped stash keeps its stash shape and still diffs correctly).
    const cacheable = isFullSha(hash);
    if (cacheable && this.stashParentsCache.has(hash)) {
      return this.stashParentsCache.get(hash) ?? null;
    }
    const stashes = await this.stashList();
    const isStash = stashes.some(s =>
      s.hash && (s.hash === hash || s.hash.startsWith(hash) || hash.startsWith(s.hash)),
    );
    const result = isStash ? await this.commitParents(hash) : null;
    if (cacheable) this.stashParentsCache.set(hash, result);
    return result;
  },

  async showCommitFiles(this: GitService, hash: string): Promise<Array<{ path: string; status: string; oldPath?: string }>> {
    this.assertSafeRef(hash, 'show');

    const stashParents = await this.stashParents(hash);
    if (stashParents) {
      return this.showStashFiles(hash, stashParents);
    }

    const parents = await this.commitParents(hash);

    if (parents.length === 0) {
      // Root commit has no parent - --root compares against empty tree
      const raw = await this.exec(['diff-tree', '--no-commit-id', '--name-status', '-r', '--root', hash]);
      return this.parseNameStatus(raw);
    }

    // Single-parent and merge commits alike: diff against the first parent.
    // For a merge that is exactly what the merge brought into the branch it
    // landed on (a PR merge shows the PR's changes), matching `git show
    // --first-parent`, GitHub and other git GUIs. Diffing against every parent
    // and unioning the results would also list everything the target branch
    // gained since the fork point, none of which the merge introduced (#98).
    const raw = await this.exec(['diff', '--name-status', `${hash}^..${hash}`]);
    return this.parseNameStatus(raw);
  },

  /**
   * File list for a stash: tracked changes vs the base commit (first parent),
   * plus the untracked snapshot (third parent, when present) whose files are
   * all additions. See {@link stashParents} for why the generic path is wrong.
   */
  async showStashFiles(
    this: GitService,
    hash: string,
    parents: string[],
  ): Promise<Array<{ path: string; status: string; oldPath?: string }>> {
    const lists: Array<Array<{ path: string; status: string; oldPath?: string }>> = [];

    this.assertSafeRef(parents[0], 'diff');
    const tracked = await this.exec(['diff', '--name-status', `${parents[0]}..${hash}`]);
    lists.push(this.parseNameStatus(tracked));

    if (parents.length >= 3) {
      this.assertSafeRef(parents[2], 'diff');
      const untracked = await this.exec(
        ['diff-tree', '--no-commit-id', '--name-status', '-r', '--root', parents[2]],
      );
      lists.push(this.parseNameStatus(untracked));
    }

    return this.mergeNameStatus(lists);
  },

  async showCommitDiff(this: GitService, hash: string, file?: string): Promise<DiffData[]> {
    this.assertSafeRef(hash, 'show');
    if (file) this.assertSafePath(file, 'show');

    const stashParents = await this.stashParents(hash);
    if (stashParents) {
      return this.showStashDiff(hash, stashParents, file);
    }

    if (file) {
      return this.commitFileDiffWithContent(hash, file);
    }

    // Overview (no specific file).
    const parents = await this.commitParents(hash);
    if (parents.length === 0) {
      // Root commit: diff against empty tree.
      const parsed = parseDiff(await this.exec(['show', '--no-color', '--format=', hash], { decode: 'content' }));
      return this.attachDiffContent(parsed, { kind: 'empty' }, { kind: 'ref', ref: hash });
    }
    // Single-parent commit, or merge overview (first-parent diff).
    const parsed = parseDiff(await this.exec(['diff', '--no-color', `${hash}^..${hash}`], { decode: 'content' }));
    return this.attachDiffContent(parsed, { kind: 'ref', ref: parents[0] }, { kind: 'ref', ref: hash });
  },

  /**
   * Diff for a single file in a commit, against the appropriate parent, returned
   * as both the raw unified text and its parsed form. Centralising the parent
   * selection here guarantees the displayed diff ({@link showCommitDiff}) and the
   * patch we reverse ({@link reverseCommitChanges}) can never pick different
   * parents.
   */
  async commitFileDiff(this: GitService, hash: string, file: string, decode: 'content' | 'binary' = 'content'): Promise<CommitFileDiffResult> {
    const plan = await this.commitFileDiffPlan(hash, file);
    // The diff the user just clicked: ahead of any queued refresh work.
    const raw = await this.exec(plan.args, { decode, priority: 'interactive' });
    return { raw, parsed: parseDiff(raw), oldSource: plan.oldSource, newSource: plan.newSource };
  },

  /** The git command and content sources for one file of a commit. */
  async commitFileDiffPlan(this: GitService, hash: string, file: string): Promise<CommitFileDiffPlan> {
    this.assertSafeRef(hash, 'diff');
    this.assertSafePath(file, 'diff');
    const parents = await this.commitParents(hash);

    if (parents.length === 0) {
      // Root commit: diff against the empty tree.
      return {
        args: ['show', '--no-color', '--format=', hash, '--', file],
        oldSource: { kind: 'empty' },
        newSource: { kind: 'ref', ref: hash },
      };
    }

    // Merge commits use the first parent too, matching showCommitFiles and the
    // whole-commit overview, so the file list, its diffs and the reverse patch
    // all describe the same change (#98).
    return {
      args: ['diff', '--no-color', `${hash}^..${hash}`, '--', file],
      oldSource: { kind: 'ref', ref: parents[0] },
      newSource: { kind: 'ref', ref: hash },
    };
  },

  /**
   * One file's diff in a commit, with both sides' full content for syntax
   * highlighting. The diff and the two snapshots are independent reads, so
   * they run concurrently: one git round trip instead of three in a row.
   * Results for a full SHA are immutable, so they're cached, and concurrent
   * requests for the same file (hover prefetch, then the click) share one run.
   */
  async commitFileDiffWithContent(this: GitService, hash: string, file: string): Promise<DiffData[]> {
    const key = `${hash}\0${file}`;
    const cacheable = isFullSha(hash);
    if (cacheable) {
      const hit = this.fileDiffCache.get(key);
      if (hit) return hit;
    }
    return this.dedupe(`commitFileDiff:${key}`, async () => {
      const { args, oldSource, newSource } = await this.commitFileDiffPlan(hash, file);
      // Speculatively read the snapshots at `file`. A path-limited diff can't
      // pair a rename (the old name is outside the pathspec), so the parsed
      // paths match `file` in practice; any other path is read afterwards.
      // `undefined` = not read yet; `null` = too large to send (the diff then
      // goes without content, as in attachDiffContent).
      const speculate = !looksBinary(file);
      const notRead = Promise.resolve(undefined);
      const [raw, oldAtFile, newAtFile] = await Promise.all([
        this.exec(args, { decode: 'content' }),
        speculate ? this.readFileContent(oldSource, file) : notRead,
        speculate ? this.readFileContent(newSource, file) : notRead,
      ]);
      const result = await Promise.all(parseDiff(raw).map(async (diff): Promise<DiffData> => {
        if (diff.isBinary) return diff;
        const oldPath = diff.oldFile ?? diff.file;
        const newPath = diff.newFile ?? diff.file;
        const [oldText, newText] = await Promise.all([
          oldPath === file && oldAtFile !== undefined ? oldAtFile : this.readFileContent(oldSource, oldPath),
          newPath === file && newAtFile !== undefined ? newAtFile : this.readFileContent(newSource, newPath),
        ]);
        if (oldText === null || newText === null) return diff;
        return { ...diff, content: { oldText, newText, oldPath, newPath } };
      }));
      if (cacheable) this.fileDiffCache.set(key, result);
      return result;
    });
  },

  /**
   * Reverse-apply (undo) a commit's change to one file in the working tree.
   * With no selection, undoes the whole file's change; with a hunk index,
   * undoes that hunk; with line indices, undoes just those changed lines.
   * The result lands in the working tree (unstaged) so the user can review it.
   *
   * `hunkIndex`/`lineIndices` index the diff the way the webview rendered it
   * (see patch-builder / git-parser). Throws if there is nothing to reverse or
   * the patch doesn't apply cleanly (e.g. the working tree has diverged).
   */
  async reverseCommitChanges(
    this: GitService,
    hash: string,
    file: string,
    selection?: { hunkIndex?: number; lineIndices?: number[] },
  ): Promise<void> {
    this.assertSafeRef(hash, 'apply');
    this.assertSafePath(file, 'apply');

    // Read the diff as latin1 (one char per byte) and send it back the same way,
    // so the patch git applies is byte-identical to the file's real content
    // whatever its encoding (UTF-8, EUC-KR, ...). The hunk/line selection only
    // looks at diff structure, which is ASCII.
    const { raw } = await this.commitFileDiff(hash, file, 'binary');
    if (!raw.trim()) {
      throw new GitError(`No changes to reverse for ${file} in ${await this.shortHash(hash)}`, null, []);
    }

    const patch = selection && selection.hunkIndex !== undefined
      ? buildReversePatch(raw, selection.hunkIndex, selection.lineIndices)
      : raw;

    // --recount lets git fix up the line counts of our reconstructed hunks;
    // applying without --cached touches only the working tree.
    await this.exec(['apply', '--reverse', '--recount'], { stdin: Buffer.from(patch, 'latin1') });
  },

  /**
   * Diff for a stash: tracked changes vs the base commit (first parent), plus
   * the untracked snapshot (third parent, when present) shown as additions.
   * See {@link stashParents} for why the generic path is wrong.
   */
  async showStashDiff(this: GitService, hash: string, parents: string[], file?: string): Promise<DiffData[]> {
    this.assertSafeRef(parents[0], 'diff');
    const trackedArgs = ['diff', '--no-color', `${parents[0]}..${hash}`];
    if (file) trackedArgs.push('--', file);
    const tracked = await this.attachDiffContent(
      parseDiff(await this.exec(trackedArgs, { decode: 'content' })),
      { kind: 'ref', ref: parents[0] },
      { kind: 'ref', ref: hash },
    );

    // A requested file that lives in the tracked diff needs no untracked lookup.
    if (file && tracked.length > 0) return tracked;

    let untracked: DiffData[] = [];
    if (parents.length >= 3) {
      this.assertSafeRef(parents[2], 'diff');
      const untrackedArgs = ['show', '--no-color', '--format=', parents[2]];
      if (file) untrackedArgs.push('--', file);
      untracked = await this.attachDiffContent(
        parseDiff(await this.exec(untrackedArgs, { decode: 'content' })),
        { kind: 'empty' },
        { kind: 'ref', ref: parents[2] },
      );
    }

    if (file) return untracked;
    return [...tracked, ...untracked];
  },

  // 3+ multi-select: union file list + per-commit diff sections. Every union file
  // has ≥1 section (it's in the union because some selected commit changed it),
  // so no file is left without a diff. `hashes` is newest-first; sections preserve
  // that order per file.
  async multiCommitSections(this: GitService, hashes: string[]): Promise<{
    files: Array<{ path: string; status: string; oldPath?: string }>;
    sections: Array<{ file: string; commit: string; diff: DiffData }>;
  }> {
    if (hashes.length === 0) throw new GitError('multiCommitSections requires at least one commit', null, []);
    for (const h of hashes) this.assertSafeRef(h, 'diff');
    // Stashes diff their own way (see stashParents); every other commit comes
    // from one `git show` instead of two git processes per commit.
    const stash = await Promise.all(hashes.map(h => this.stashParents(h)));
    const plain = hashes.filter((_, i) => !stash[i]);
    const batch = plain.length > 0 ? await this.commitsFilesAndDiffs(plain) : new Map<string, CommitFilesAndDiffs>();
    const perCommit = await Promise.all(hashes.map(async (commit, i) => {
      const found = stash[i] ? undefined : batch.get(commit) ?? [...batch].find(([full]) => full.startsWith(commit))?.[1];
      if (found) return { commit, ...found };
      // A stash, or (defensively) a commit the batch didn't return.
      const [files, diffs] = await Promise.all([this.showCommitFiles(commit), this.showCommitDiff(commit)]);
      return { commit, files, diffs };
    }));
    const files = this.mergeNameStatus(perCommit.map(p => p.files));
    const sections: Array<{ file: string; commit: string; diff: DiffData }> = [];
    for (const { commit, files: cf, diffs } of perCommit) {
      const byFile = new Map(diffs.map(d => [d.file, d]));
      for (const f of cf) {
        let d = byFile.get(f.path);
        if (!d) {
          // Safety net: a file in the list that the whole-commit diff parse did
          // not key by the same path. Fetch that file's diff on its own.
          const perFile = await this.showCommitDiff(commit, f.path);
          d = perFile[0];
        }
        if (d) sections.push({ file: f.path, commit, diff: d });
      }
    }
    return { files, sections };
  },

  /**
   * Changed files and diffs of several (non-stash) commits from one `git show`:
   * each against its first parent (a root commit against the empty tree), as
   * {@link showCommitFiles} / {@link showCommitDiff} give them one by one.
   * `--raw` lines carry the name-status fields after the modes and object ids;
   * the patch follows them. Keyed by full hash.
   */
  async commitsFilesAndDiffs(this: GitService, hashes: string[]): Promise<Map<string, CommitFilesAndDiffs>> {
    const raw = await this.exec(
      ['show', '--no-color', '--format=%x00%H %P', '-m', '--first-parent', '--raw', '-p', ...hashes],
      { decode: 'content' },
    );
    const out = new Map<string, CommitFilesAndDiffs>();
    for (const chunk of raw.split('\0').slice(1)) {
      const nl = chunk.indexOf('\n');
      const [hash, ...parents] = (nl === -1 ? chunk : chunk.slice(0, nl)).trim().split(' ').filter(Boolean);
      if (!hash) continue;
      const body = nl === -1 ? '' : chunk.slice(nl + 1);
      const patchAt = body.search(/^diff --git /m);
      const nameStatus = (patchAt === -1 ? body : body.slice(0, patchAt))
        .split('\n')
        .filter(line => line.startsWith(':'))
        .map(line => {
          const tab = line.indexOf('\t');
          return tab === -1 ? '' : line.slice(0, tab).split(' ')[4] + line.slice(tab);
        })
        .join('\n');
      const parsed = patchAt === -1 ? [] : parseDiff(body.slice(patchAt));
      const diffs = await this.attachDiffContent(
        parsed,
        parents[0] ? { kind: 'ref', ref: parents[0] } : { kind: 'empty' },
        { kind: 'ref', ref: hash },
      );
      out.set(hash, { files: this.parseNameStatus(nameStatus), diffs });
    }
    return out;
  },
};
