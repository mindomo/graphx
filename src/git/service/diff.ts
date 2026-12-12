// Diffs and file contents: working tree, index, between refs, external diff tools, images, trees.
// GitService methods, installed on its prototype by git-service.ts; `this` is the service.
import type { GitService } from '../git-service';
import { spawn } from 'child_process';
import { readFile, stat } from 'fs/promises';
import { join } from 'path';
import { mapLimit } from '../../utils/map-limit';
import { getGitBinaryPath } from '../git-binary';
import { GitError } from '../git-error';
import { parseStatusPorcelainZ, parseDiff, parseShortStat, parseNumstatZ } from '../git-parser';
import { decodeContent } from '../text-decoding';
import type { DiffData, ShortStat, LineStat } from '../types';

/** Largest image {@link GitService.getImageBytes} loads. */
const MAX_IMAGE_BYTES = 50 * 1024 * 1024;

/** Largest file side whose full text rides along with a diff (for whole-file
 *  syntax highlighting). The webview stops highlighting whole files at a few
 *  thousand lines anyway, so bigger files are sent as hunks only instead of
 *  shipping megabytes over IPC. */
export const MAX_DIFF_CONTENT_BYTES = 2 * 1024 * 1024;

/** Max `git show` processes reading file contents for one diff at a time. */
const DIFF_CONTENT_CONCURRENCY = 8;

export type FileContentSource =
  | { kind: 'empty' }
  | { kind: 'ref'; ref: string }
  | { kind: 'index' }
  | { kind: 'working' };

/** A full object name (SHA-1 or SHA-256). Facts keyed by one never change, so
 *  they're safe to memoize; anything shorter could be a ref that moves. */
export function isFullSha(ref: string): boolean {
  return /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(ref);
}

// The empty tree object, keyed by the repo's hash algorithm. Used as the diff
// base for root commits (no parent) so the diff renders the file as fully added.
const EMPTY_TREE: Record<string, string> = {
  sha1: '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
  sha256: '6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321',
};
/** Untracked files whose lines uncommittedNumstat counts, and the largest it reads. */
export const MAX_UNTRACKED_COUNTED = 2000;
export const MAX_UNTRACKED_COUNT_BYTES = 2 * 1024 * 1024;

/** A new file's lines as a numstat entry (git's count: a last line without a newline counts); null if binary. */
export function countAddedLines(bytes: Uint8Array): LineStat | null {
  if (bytes.subarray(0, 8000).includes(0)) return null;
  let lines = 0;
  for (const b of bytes) if (b === 10) lines++;
  if (bytes.length > 0 && bytes[bytes.length - 1] !== 10) lines++;
  return { additions: lines, deletions: 0 };
}

export const diffMethods = {
  /**
   * Resolves the base revision a single-commit diff compares against — the
   * commit's first parent — to a full SHA. Markdown-diff tooling (mddiff and
   * similar) can't parse the `<sha>~1` shorthand and so can't tell which
   * revisions a diff compares (#51); it needs a plain object name. Root commits
   * have no parent, so we return the empty tree object instead.
   */
  async resolveDiffBaseRef(this: GitService, commitHash: string): Promise<string> {
    this.assertSafeRef(commitHash, 'resolveDiffBaseRef');
    const parent = await this.lookupObject('batch-check', `${commitHash}~1`);
    if (parent) return parent.oid;
    if (parent === null) return this.getEmptyTreeRef();
    try {
      const parent = (await this.exec(['rev-parse', '--verify', '--quiet', `${commitHash}~1`], { silent: true })).trim();
      if (parent) return parent;
    } catch {
      // `--quiet` exits non-zero with no output when the parent doesn't exist
      // (root commit) — fall through to the empty tree.
    }
    return this.getEmptyTreeRef();
  },

  /**
   * The empty tree object name for this repo's hash algorithm. Diffing against
   * it renders a file as fully added — the only ref the built-in git content
   * provider treats as "missing file ⇒ empty content" instead of throwing
   * `FileNotFound`. Used as the base side when opening a new file's changes in
   * the editor (a brand-new file has no HEAD/index version to diff against).
   */
  async getEmptyTreeRef(this: GitService): Promise<string> {
    // A repo's hash algorithm never changes: ask once (a failure is retried).
    this.emptyTreeRef ??= this.exec(['rev-parse', '--show-object-format'], { silent: true })
      .then(out => EMPTY_TREE[out.trim()] ?? EMPTY_TREE.sha1)
      .catch(err => { this.emptyTreeRef = null; throw err; });
    return this.emptyTreeRef;
  },

  /** Files changed and lines added/removed by a commit, against its first
   *  parent (the empty tree for a root commit), as `git diff --shortstat`. */
  async commitShortStat(this: GitService, commitHash: string): Promise<ShortStat> {
    this.assertSafeRef(commitHash, 'commitShortStat');
    const base = await this.resolveDiffBaseRef(commitHash);
    return parseShortStat(await this.exec(['diff', '--shortstat', base, commitHash], { silent: true }));
  },

  /** Lines added/removed per file between two revisions, keyed by path (null
   *  = binary); same pairing and rename detection as {@link diffFiles}. */
  async diffNumstat(this: GitService, ref1: string, ref2: string): Promise<Record<string, LineStat | null>> {
    this.assertSafeRef(ref1, 'diffNumstat');
    this.assertSafeRef(ref2, 'diffNumstat');
    return parseNumstatZ(await this.exec(['diff', '--numstat', '-z', ref1, ref2], { silent: true }));
  },

  /** Lines added/removed per file by a commit, against its first parent like
   *  {@link showCommitFiles} (a stash's untracked files are not counted). */
  async commitNumstat(this: GitService, commitHash: string): Promise<Record<string, LineStat | null>> {
    this.assertSafeRef(commitHash, 'commitNumstat');
    return this.diffNumstat(await this.resolveDiffBaseRef(commitHash), commitHash);
  },

  /**
   * Hand a single file's change in a commit to git's configured external diff
   * tool (#83) - the built-in editor can't render binary files. The base is the
   * same one the built-in diff uses ({@link resolveDiffBaseRef}: first parent,
   * empty tree for a root commit).
   *
   * Resolves `false` without launching anything when no difftool is configured
   * (none of diff.tool / merge.tool / diff.guitool / merge.guitool): git would
   * otherwise guess a tool, typically a terminal one like vimdiff, which hangs
   * invisibly with no TTY in a detached, stdio-less process.
   *
   * `git difftool` opens a GUI and stays alive until the user closes it, so
   * the process is spawned detached and this method resolves `true` as soon
   * as the launch succeeds - callers must not wait for the tool to exit.
   * Spawn failures reject so the caller can report them.
   */
  async openExternalDiff(this: GitService, hash: string, file: string): Promise<boolean> {
    this.assertSafeRef(hash, 'openExternalDiff');
    this.assertSafePath(file, 'openExternalDiff');

    const tools = await this.getConfiguredDiffTools();
    if (!tools.tool && !tools.guiTool) return false;

    const base = await this.resolveDiffBaseRef(hash);
    this.assertSafeRef(base, 'openExternalDiff');

    // `--no-prompt` keeps git from stopping to ask before launching. Prefer the
    // GUI tool (`--gui`) when one is configured, since the process has no TTY.
    const args = ['difftool', '--no-prompt', ...(tools.guiTool ? ['--gui'] : []), base, hash, '--', file];

    const proc = spawn(getGitBinaryPath(), ['-c', 'core.quotePath=false', ...args], {
      cwd: this.rootPath,
      env: this.spawnEnv(),
      // Detach and discard stdio: neither the extension host nor VS Code's
      // shutdown may be held open by a GUI the user leaves running, and an
      // ignored stdio pipe means no data event can keep the loop alive.
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });

    await new Promise<void>((resolve, reject) => {
      proc.once('spawn', () => resolve());
      proc.once('error', (err: Error) => reject(new GitError(err.message, null, args)));
    });

    // Nothing awaits the tool after launch, but a non-zero exit (e.g. the
    // configured tool isn't installed) is worth a log line. The listener does
    // not keep the event loop alive once the child is unref'd.
    proc.once('exit', (code: number | null) => {
      if (code) this.warn(`external difftool exited with code ${code}`);
    });
    proc.unref();
    return true;
  },

  /**
   * The difftool settings `git difftool` falls back through: diff.tool then
   * merge.tool, and diff.guitool then merge.guitool for `--gui`.
   */
  async getConfiguredDiffTools(this: GitService): Promise<{ tool: string | null; guiTool: string | null }> {
    const get = async (key: string): Promise<string | null> => {
      try {
        const v = (await this.exec(['config', '--get', key], { silent: true })).trim();
        return v || null;
      } catch {
        return null; // exit 1: key not set
      }
    };
    const [diffTool, mergeTool, diffGui, mergeGui] = await Promise.all([
      get('diff.tool'), get('merge.tool'), get('diff.guitool'), get('merge.guitool'),
    ]);
    return { tool: diffTool ?? mergeTool, guiTool: diffGui ?? mergeGui };
  },

  /**
   * Whether `file` exists at `ref` (`ref === ''` checks the index, `:<path>`).
   * Used to pick a diff side's base: a file that's absent at a ref — added or
   * deleted across the diff — must fall back to the empty tree, the only ref
   * the built-in git content provider renders as empty content instead of
   * throwing `FileNotFound` (which surfaces as "cannot open editor, file not
   * found").
   */
  async fileExistsAtRef(this: GitService, ref: string, file: string): Promise<boolean> {
    if (ref !== '') this.assertSafeRef(ref, 'fileExistsAtRef');
    this.assertSafePath(file, 'fileExistsAtRef');
    // `:<path>` reads the index, which a long-lived reader would see stale.
    if (ref !== '') {
      const obj = await this.lookupObject('batch-check', `${ref}:${file}`);
      if (obj !== undefined) return obj !== null;
    }
    try {
      await this.exec(['cat-file', '-e', `${ref}:${file}`], { silent: true });
      return true;
    } catch {
      return false;
    }
  },

  async diff(this: GitService, options?: { file?: string; ref1?: string; ref2?: string }): Promise<DiffData[]> {
    const args = ['diff', '--no-color'];

    if (options?.ref1) {
      this.assertSafeRef(options.ref1, 'diff');
      args.push(options.ref1);
      if (options?.ref2) {
        this.assertSafeRef(options.ref2, 'diff');
        args.push(options.ref2);
      }
    }

    if (options?.file) {
      this.assertSafePath(options.file, 'diff');
      args.push('--', options.file);
    }

    const raw = await this.exec(args, { decode: 'content' });
    const parsed = parseDiff(raw, options?.file);
    if (options?.ref1 && options?.ref2) {
      return this.attachDiffContent(parsed, { kind: 'ref', ref: options.ref1 }, { kind: 'ref', ref: options.ref2 });
    }
    if (options?.ref1) {
      return this.attachDiffContent(parsed, { kind: 'ref', ref: options.ref1 }, { kind: 'working' });
    }
    return this.attachDiffContent(parsed, { kind: 'index' }, { kind: 'working' });
  },

  /** Tracked files changed (untracked ones don't count); in `worktreePath`
   *  (another worktree of this repository) when given. */
  async isDirty(this: GitService, worktreePath?: string): Promise<boolean> {
    const raw = await this.exec([...(worktreePath ? ['-C', worktreePath] : []), 'status', '--porcelain', '-uno']);
    return raw.trim().length > 0;
  },

  async getUncommittedDiff(this: GitService): Promise<{ staged: Array<{ path: string; status: string }>; unstaged: Array<{ path: string; status: string }> }> {
    const raw = await this.exec(['status', '--porcelain', '-z', '-uall']);
    const staged: Array<{ path: string; status: string }> = [];
    const unstaged: Array<{ path: string; status: string }> = [];
    for (const { x, y, path: entryPath } of parseStatusPorcelainZ(raw)) {
      let path = entryPath;
      // Untracked entries with a trailing slash are nested git repositories that
      // aren't registered as submodules — git refuses to descend into them, so
      // they surface as a single directory entry. Strip the slash and mark them
      // so the UI can show a meaningful label instead of an empty diff.
      const isNestedRepo = x === '?' && y === '?' && path.endsWith('/');
      if (isNestedRepo) path = path.slice(0, -1);
      if (x !== ' ' && x !== '?') staged.push({ path, status: x });
      if (y !== ' ' && y !== '?') unstaged.push({ path, status: y });
      if (x === '?' && y === '?') unstaged.push({ path, status: isNestedRepo ? 'N' : 'U' });
    }
    return { staged, unstaged };
  },

  /**
   * Lines added/removed per uncommitted file: `staged` index against HEAD,
   * `unstaged` working tree against the index. Untracked files (`untracked`,
   * from getUncommittedDiff) count all their lines as added, read from disk:
   * at most {@link MAX_UNTRACKED_COUNTED} of them, each up to
   * {@link MAX_UNTRACKED_COUNT_BYTES} (larger ones are left out); a NUL byte = binary (null).
   */
  async uncommittedNumstat(this: GitService, untracked: readonly string[] = []): Promise<{ staged: Record<string, LineStat | null>; unstaged: Record<string, LineStat | null> }> {
    const [stagedRaw, unstagedRaw, added] = await Promise.all([
      this.exec(['diff', '--cached', '--numstat', '-z'], { silent: true }).catch(() => ''),
      this.exec(['diff', '--numstat', '-z'], { silent: true }).catch(() => ''),
      mapLimit(untracked.slice(0, MAX_UNTRACKED_COUNTED), 8, async (file): Promise<[string, LineStat | null] | null> => {
        try {
          this.assertSafePath(file, 'numstat');
          const full = join(this.rootPath, file);
          if ((await stat(full)).size > MAX_UNTRACKED_COUNT_BYTES) return null;
          return [file, countAddedLines(await readFile(full))];
        } catch {
          return null;
        }
      }),
    ]);
    const unstaged = parseNumstatZ(unstagedRaw);
    for (const entry of added) if (entry) unstaged[entry[0]] = entry[1];
    return { staged: parseNumstatZ(stagedRaw), unstaged };
  },

  async getUncommittedFileDiff(this: GitService, file: string, staged: boolean): Promise<DiffData | null> {
    this.assertSafePath(file, 'diff');
    if (staged) {
      const raw = await this.exec(['diff', '--no-color', '--cached', '--', file], { decode: 'content' }).catch(() => '');
      const parsed = await this.attachDiffContent(parseDiff(raw, file), { kind: 'ref', ref: 'HEAD' }, { kind: 'index' });
      return parsed[0] ?? null;
    }
    const isTracked = await this.exec(['ls-files', '--error-unmatch', '--', file]).then(() => true).catch(() => false);
    if (!isTracked) {
      // --no-index exits with code 1 when differences found (normal); stdout has the diff
      const raw = await this.exec(['diff', '--no-color', '--no-index', '--', '/dev/null', file], { decode: 'content' })
        .catch(err => (err instanceof GitError && err.exitCode === 1) ? err.stdout : '');
      const parsed = await this.attachDiffContent(parseDiff(raw, file), { kind: 'empty' }, { kind: 'working' });
      return parsed[0] ?? null;
    }
    const raw = await this.exec(['diff', '--no-color', '--', file], { decode: 'content' }).catch(() => '');
    const parsed = await this.attachDiffContent(parseDiff(raw, file), { kind: 'index' }, { kind: 'working' });
    return parsed[0] ?? null;
  },

  /** File text for one side of a diff; null when it is larger than
   *  {@link MAX_DIFF_CONTENT_BYTES} (the diff is then sent without content). */
  async readFileContent(this: GitService, source: FileContentSource, file: string): Promise<string | null> {
    this.assertSafePath(file, 'read file content');
    try {
      if (source.kind === 'empty') return '';
      if (source.kind === 'working') {
        const full = join(this.rootPath, file);
        if ((await stat(full)).size > MAX_DIFF_CONTENT_BYTES) return null;
        return decodeContent(await readFile(full), this.fallbackEncoding);
      }
      const spec = source.kind === 'index' ? `:${file}` : `${source.ref}:${file}`;
      if (source.kind === 'ref') {
        this.assertSafeRef(source.ref, 'read file content');
        // Not the index side: a long-lived reader would see a stale index.
        const obj = await this.lookupObject('batch', spec, MAX_DIFF_CONTENT_BYTES);
        if (obj !== undefined) {
          // Missing (one side of an add/delete) or not a file (a submodule): empty, as below.
          if (obj === null || obj.type !== 'blob') return '';
          return obj.data === undefined ? null : decodeContent(obj.data, this.fallbackEncoding);
        }
      }
      return await this.exec(['show', spec], { silent: true, decode: 'content', maxBufferBytes: MAX_DIFF_CONTENT_BYTES, priority: 'interactive' });
    } catch (err) {
      if (err instanceof GitError && err.exitCode === null && / exceeded \d+ bytes$/.test(err.stderr)) return null;
      // Added/deleted/renamed files may be absent on one side. Treat that side as
      // empty so full-file tokenization can still map the present side accurately.
      return '';
    }
  },

  async attachDiffContent(
    this: GitService,
    diffs: DiffData[],
    oldSource: FileContentSource,
    newSource: FileContentSource,
  ): Promise<DiffData[]> {
    // Bounded: a diff over thousands of files would otherwise spawn two
    // `git show` processes per file all at once.
    return mapLimit(diffs, DIFF_CONTENT_CONCURRENCY, async diff => {
      if (diff.isBinary) return diff;
      const oldPath = diff.oldFile ?? diff.file;
      const newPath = diff.newFile ?? diff.file;
      const [oldText, newText] = await Promise.all([
        this.readFileContent(oldSource, oldPath),
        this.readFileContent(newSource, newPath),
      ]);
      if (oldText === null || newText === null) return diff;
      return {
        ...diff,
        content: { oldText, newText, oldPath, newPath },
      };
    });
  },

  parseNameStatus(this: GitService, raw: string): Array<{ path: string; status: string; oldPath?: string }> {
    return raw.trim().split('\n').filter(Boolean).map(line => {
      const parts = line.split('\t');
      const status = parts[0].charAt(0);
      // Renames/copies: `Rxxx\told\tnew` — expose the new path and old path.
      if ((status === 'R' || status === 'C') && parts.length >= 3) {
        return { path: parts[parts.length - 1], status, oldPath: parts[1] };
      }
      return { path: parts.slice(1).join('\t'), status };
    });
  },

  /** Diff between two refs; `paths` narrows it to those files (pass a
   *  rename's old and new path together so git still pairs them). */
  async diffCommits(this: GitService, ref1: string, ref2: string, paths?: string[]): Promise<DiffData[]> {
    this.assertSafeRef(ref1, 'diff');
    this.assertSafeRef(ref2, 'diff');
    const args = ['diff', '--no-color', ref1, ref2];
    if (paths?.length) {
      for (const p of paths) this.assertSafePath(p, 'diff');
      args.push('--', ...paths);
    }
    const raw = await this.exec(args, { decode: 'content' });
    return this.attachDiffContent(parseDiff(raw), { kind: 'ref', ref: ref1 }, { kind: 'ref', ref: ref2 });
  },

  async diffFiles(this: GitService, ref1: string, ref2?: string): Promise<Array<{ path: string; status: string; oldPath?: string }>> {
    this.assertSafeRef(ref1, 'diff');
    if (ref2) this.assertSafeRef(ref2, 'diff');
    const args = ['diff', '--name-status'];
    args.push(ref1);
    if (ref2) args.push(ref2);
    const raw = await this.exec(args);
    return this.parseNameStatus(raw);
  },

  async lsTree(this: GitService, ref: string, path?: string): Promise<Array<{ mode: string; type: 'blob' | 'tree'; hash: string; name: string }>> {
    this.assertSafeRef(ref, 'ls-tree');
    const args = ['ls-tree', ref];
    if (path) {
      this.assertSafePath(path, 'ls-tree');
      args.push('--', path);
    }
    const raw = await this.exec(args);
    if (!raw.trim()) { return []; }
    return raw.trim().split('\n').filter(Boolean).map(line => {
      const match = line.match(/^(\d+)\s+(blob|tree)\s+([0-9a-f]+)\s+(.+)$/);
      if (!match) { return { mode: '', type: 'blob' as const, hash: '', name: line }; }
      return { mode: match[1], type: match[2] as 'blob' | 'tree', hash: match[3], name: match[4] };
    });
  },

  /**
   * `git format-patch` for one commit, as a latin1 string (one char per byte)
   * so the caller can write it back with `Buffer.from(patch, 'latin1')` and
   * keep file content in any encoding byte-exact (#101).
   */
  async formatPatch(this: GitService, hash: string, paths?: string[]): Promise<string> {
    this.assertSafeRef(hash, 'format-patch');
    const args = ['format-patch', '-1', hash, '--stdout'];
    if (paths && paths.length > 0) {
      for (const p of paths) {
        this.assertSafePath(p, 'format-patch');
      }
      args.push('--', ...paths);
    }
    return this.exec(args, { decode: 'binary' });
  },

  /** Diff from `hash` to the working tree; `paths` narrows it like {@link diffCommits}. */
  async diffCommitToWorking(this: GitService, hash: string, paths?: string[]): Promise<DiffData[]> {
    this.assertSafeRef(hash, 'diff');
    const args = ['diff', '--no-color', hash];
    if (paths?.length) {
      for (const p of paths) this.assertSafePath(p, 'diff');
      args.push('--', ...paths);
    }
    const raw = await this.exec(args, { decode: 'content' });
    return this.attachDiffContent(parseDiff(raw), { kind: 'ref', ref: hash }, { kind: 'working' });
  },

  async getImageBytes(this: GitService, ref: string, filePath: string): Promise<Buffer> {
    this.assertSafeRef(ref, 'show');
    if (typeof filePath !== 'string' || filePath.length === 0) {
      throw new GitError('Invalid filePath for show', null, []);
    }
    // Reject absolute paths and any segment equal to '..' to keep reads within the repo tree.
    if (filePath.startsWith('/') || filePath.split(/[\\/]/).includes('..')) {
      throw new GitError(`Unsafe filePath: ${filePath}`, null, []);
    }
    const MAX_IMAGE_SIZE = MAX_IMAGE_BYTES;
    const obj = await this.lookupObject('batch', `${ref}:${filePath}`, MAX_IMAGE_SIZE);
    if (obj !== undefined) {
      const args = ['show', `${ref}:${filePath}`];
      if (obj === null || obj.type !== 'blob') throw new GitError(`fatal: path '${filePath}' does not exist in '${ref}'`, 128, args);
      if (obj.data === undefined) throw new GitError('Image file too large', null, args);
      return obj.data;
    }
    return new Promise((resolve, reject) => {
      const proc = spawn(getGitBinaryPath(), ['show', `${ref}:${filePath}`], {
        cwd: this.rootPath,
        env: this.spawnEnv(),
      });

      const timer = setTimeout(() => { proc.kill('SIGTERM'); reject(new GitError('Image load timed out', null, ['show'])); }, 30000);
      const chunks: Buffer[] = [];
      let totalSize = 0;
      proc.stdout.on('data', (data: Buffer) => {
        totalSize += data.length;
        if (totalSize > MAX_IMAGE_SIZE) { proc.kill('SIGTERM'); return; }
        chunks.push(data);
      });

      let stderr = '';
      proc.stderr.on('data', (data: Buffer) => { stderr += data.toString(); });

      proc.on('close', (code) => {
        clearTimeout(timer);
        if (totalSize > MAX_IMAGE_SIZE) {
          reject(new GitError('Image file too large', null, ['show', `${ref}:${filePath}`]));
        } else if (code === 0) {
          resolve(Buffer.concat(chunks));
        } else {
          reject(new GitError(stderr, code, ['show', `${ref}:${filePath}`]));
        }
      });
      proc.on('error', (err) => {
        clearTimeout(timer);
        reject(new GitError(err.message, null, ['show', `${ref}:${filePath}`]));
      });
    });
  },
};
