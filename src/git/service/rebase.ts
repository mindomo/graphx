// Rewriting commits: rebase (plain and interactive), amend, cherry-pick, revert, fixup/squash.
// GitService methods, installed on its prototype by git-service.ts; `this` is the service.
import type { GitService } from '../git-service';
import { spawn } from 'child_process';
import { randomUUID } from 'crypto';
import { existsSync } from 'fs';
import { writeFile, unlink } from 'fs/promises';
import { join } from 'path';
import { getGitBinaryPath } from '../git-binary';
import { GitError } from '../git-error';
import { NETWORK_TIMEOUT_MS } from '../runner';

/**
 * Build a `git commit --amend` command for use in interactive rebase exec lines.
 * Single-line messages → `--no-edit -m 'msg'`.
 * Multi-line messages → POSIX printf pipeline to preserve newlines.
 */
export function buildAmendCommandStr(message: string, escape: (s: string) => string): string {
  if (!message.includes('\n')) {
    return `git commit --amend --no-edit -m ${escape(message)}`;
  }
  const parts = message.split('\n').map(l => escape(l));
  return `printf '%s\\n' ${parts.join(' ')} | git commit --amend -F -`;
}
export const rebaseMethods = {
  async rebase(this: GitService, onto: string, options?: { autostash?: boolean }): Promise<void> {
    this.assertSafeRef(onto, 'rebase');
    const args = ['rebase'];
    if (options?.autostash) {
      args.push('--autostash');
    }
    args.push(onto);
    await this.exec(args);
  },

  async abortRebase(this: GitService): Promise<void> {
    await this.exec(['rebase', '--abort']);
  },

  async continueRebase(this: GitService): Promise<void> {
    await this.exec(['rebase', '--continue']);
  },

  async skipRebase(this: GitService): Promise<void> {
    await this.exec(['rebase', '--skip']);
  },

  shellEscapeForExec(this: GitService, s: string): string {
    return `'${s.replace(/'/g, "'\\''")}'`;
  },

  /** Build amend command for interactive rebase exec lines.
   *  Single-line → `git commit --amend --no-edit -m 'msg'`.
   *  Multi-line → `printf '%s\n' ... | git commit --amend -F -` (POSIX, no temp files). */
  buildAmendCommand(this: GitService, message: string): string {
    return buildAmendCommandStr(message, s => this.shellEscapeForExec(s));
  },

  /**
   * Interactive rebase: takes a list of todo entries and applies them.
   * Each entry: { action: 'pick'|'squash'|'fixup'|'edit'|'reword'|'drop', hash: string }
   */
  async interactiveRebase(
    this: GitService,
    base: string,
    todos: Array<{ action: string; hash: string; subject: string; message?: string }>
  ): Promise<void> {
    this.assertSafeRef(base, 'rebase -i');
    // Validate inputs to prevent injection
    const validActions = ['pick', 'squash', 'fixup', 'reword', 'edit', 'drop'];
    for (const todo of todos) {
      if (!validActions.includes(todo.action)) {
        throw new GitError(`Invalid rebase action: ${todo.action}`, null, ['rebase', '-i']);
      }
      if (!/^[0-9a-f]+$/i.test(todo.hash)) {
        throw new GitError(`Invalid commit hash: ${todo.hash}`, null, ['rebase', '-i']);
      }
    }

    if (todos.length > 0 && (todos[0].action === 'squash' || todos[0].action === 'fixup')) {
      throw new GitError(
        'First rebase entry cannot be squash or fixup',
        null,
        ['rebase', '-i']
      );
    }

    const isSquashLike = (a: string) => a === 'squash' || a === 'fixup';
    const lines: string[] = [];
    let i = 0;

    while (i < todos.length) {
      const todo = todos[i];

      // Squash group: a non-squash target followed by one or more squash/fixup members.
      // Checked before the standalone reword path so that "reword + squash" honors the
      // user's typed final message instead of letting git's default-editor combine messages.
      const isGroupTarget =
        !isSquashLike(todo.action) &&
        i + 1 < todos.length &&
        isSquashLike(todos[i + 1].action);

      if (isGroupTarget) {
        // reword as a group target is equivalent to pick + amend, which we already do via exec below.
        const targetAction = todo.action === 'reword' ? 'pick' : todo.action;
        lines.push(`${targetAction} ${todo.hash}`);

        const finalMessage = (todo.message ?? todo.subject).trim();
        const messageChanged = finalMessage !== todo.subject.trim();
        const userWantsReword = todo.action === 'reword';
        i++;
        while (i < todos.length && isSquashLike(todos[i].action)) {
          lines.push(`${todos[i].action} ${todos[i].hash}`);
          i++;
        }
        // Force the final message when the user changed it OR explicitly chose reword on the target.
        // Without this, fixup-only groups would silently discard the user's edited message, and
        // squash groups would inherit git's default-editor combined message.
        if (finalMessage && (messageChanged || userWantsReword)) {
          lines.push(`exec ${this.buildAmendCommand(finalMessage)}`);
        }
        continue;
      }

      // Standalone reword (no squash/fixup following).
      if (todo.action === 'reword') {
        const msg = (todo.message ?? todo.subject).trim();
        lines.push(`pick ${todo.hash}`);
        if (msg) {
          lines.push(`exec ${this.buildAmendCommand(msg)}`);
        }
        i++;
        continue;
      }
      lines.push(`${todo.action} ${todo.hash}`);
      i++;
    }

    const todoContent = lines.join('\n') + '\n';
    const todoFile = join(this.gitDir(), `ghg-rebase-todo-${randomUUID()}`);

    try {
      await writeFile(todoFile, todoContent, 'utf-8');

      // Use cp/copy to overlay the rebase-todo with our prebuilt one. The path
      // is passed via env var rather than spliced into the command string so
      // that cmd.exe / sh expansion handles repo paths containing &, |, (, ),
      // ^, etc. safely without manual escaping.
      await new Promise<void>((resolve, reject) => {
        // Same environment as every other git call (askpass included, for
        // hooks that reach a remote), plus the todo overlay.
        const proc = spawn(getGitBinaryPath(), ['rebase', '-i', base], {
          cwd: this.rootPath,
          env: this.spawnEnv({
            GHG_TODO_FILE: todoFile,
            GIT_SEQUENCE_EDITOR: `cp -- "$GHG_TODO_FILE"`,
          }),
        });

        // A hook or `exec` line that waits for input would otherwise keep this
        // promise (and the UI's busy state) pending forever. Long rebases are
        // legitimate, so allow at least the network-operation budget.
        let settled = false;
        const timeoutMs = Math.max(this.defaultTimeoutMs, NETWORK_TIMEOUT_MS);
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          try { proc.kill('SIGTERM'); } catch { /* already dead */ }
          reject(new GitError(`Command timed out after ${timeoutMs}ms`, null, ['rebase', '-i', base]));
        }, timeoutMs);

        let stderr = '';
        proc.stderr.on('data', (data: Buffer) => { stderr += data.toString(); });
        proc.on('close', async (code) => {
          clearTimeout(timer);
          if (settled) return;
          settled = true;
          if (code === 0) { resolve(); return; }
          // git rebase -i exits non-zero when it intentionally pauses for an `edit`
          // step or a conflict. In both cases `.git/rebase-merge` (or rebase-apply)
          // remains on disk and the UI banner will guide the user to continue / abort.
          // Treat that as a successful "paused" outcome instead of throwing, which
          // would surface a redundant error dialog on top of the banner.
          const gitDir = this.gitDir();
          const paused =
            existsSync(join(gitDir, 'rebase-merge')) ||
            existsSync(join(gitDir, 'rebase-apply'));
          if (paused) { resolve(); return; }
          reject(new GitError(stderr, code, ['rebase', '-i', base]));
        });
        proc.on('error', (err) => {
          clearTimeout(timer);
          if (settled) return;
          settled = true;
          reject(new GitError(err.message, null, ['rebase', '-i', base]));
        });
      });
    } finally {
      await unlink(todoFile).catch(() => {});
    }
  },

  /**
   * Amend the last commit (HEAD). Folds whatever is currently staged into HEAD
   * (standard `git commit --amend`); unstaged changes are left untouched.
   * - keepMessage → `--no-edit` (reuse the existing message)
   * - otherwise the (required) message replaces it via `-m`
   * - resetDate → `--date=now` (author date to now)
   * - resetAuthor → `--reset-author` (author identity + date to the current user/now)
   * - only → `--only` (amend message/metadata only; do NOT fold staged changes in)
   */
  async amendCommit(this: GitService, options?: { message?: string; keepMessage?: boolean; resetDate?: boolean; resetAuthor?: boolean; only?: boolean }): Promise<void> {
    const args = ['commit', '--amend'];
    if (options?.only) {
      args.push('--only');
    }
    if (options?.keepMessage) {
      args.push('--no-edit');
    } else {
      const msg = (options?.message ?? '').trim();
      if (!msg) {
        throw new GitError('Commit message is required to amend', null, ['commit', '--amend']);
      }
      // A single -m value keeps embedded newlines verbatim (subject + body),
      // and spawn passes it as one argv entry so no shell escaping is needed.
      args.push('-m', msg);
    }
    if (options?.resetDate) {
      args.push('--date=now');
    }
    if (options?.resetAuthor) {
      args.push('--reset-author');
    }
    await this.exec(args);
  },

  async cherryPick(this: GitService, hashes: string | string[], options?: { noCommit?: boolean }): Promise<void> {
    const list = Array.isArray(hashes) ? hashes : [hashes];
    for (const hash of list) {
      this.assertSafeRef(hash, 'cherry-pick');
    }
    const args = ['cherry-pick'];
    if (options?.noCommit) {
      args.push('--no-commit');
    }
    // git refuses to pick a merge commit unless a mainline is chosen; apply it
    // relative to its first parent, the same parent the conflict predictor
    // (`${commit}^`) and merge diffs use (#99). -m applies to the whole
    // sequence, and git (2.21+) accepts it on non-merge commits too, so a
    // mixed selection works. Pure non-merge picks keep the plain command.
    const parents = await Promise.all(list.map(h => this.commitParents(h)));
    if (parents.some(p => p.length > 1)) {
      args.push('-m', '1');
    }
    // git applies the listed commits in order, so callers pass them oldest→newest.
    args.push(...list);
    await this.exec(args);
  },

  async revert(this: GitService, hash: string, options?: { noCommit?: boolean }): Promise<void> {
    this.assertSafeRef(hash, 'revert');
    const args = ['revert'];
    if (options?.noCommit) {
      args.push('--no-commit');
    }
    // `git revert` refuses merge commits unless a mainline is chosen. Undoing
    // the merge relative to its first parent is the standard semantics (the
    // same parent the conflict predictor and merge diffs use). Non-merge
    // commits must not get -m: git rejects a mainline on them.
    const parents = await this.commitParents(hash);
    if (parents.length > 1) {
      args.push('-m', '1');
    }
    args.push(hash);
    await this.exec(args);
  },

  async commitFixup(this: GitService, hash: string): Promise<void> {
    this.assertSafeRef(hash, 'commit');
    await this.exec(['commit', '--fixup', hash]);
  },

  async commitSquash(this: GitService, hash: string): Promise<void> {
    this.assertSafeRef(hash, 'commit');
    await this.exec(['commit', '--squash', hash]);
  },

  /**
   * Records an `amend!` marker for `hash` — what `git commit --fixup=amend:<hash>`
   * makes, minus the editor: `amend! <target subject>`, a blank line, then the
   * new message. `rebase --autosquash` folds it in as `fixup -C`. With nothing
   * staged it is a message-only marker (git's `--fixup=reword:`).
   */
  async commitAmendFixup(this: GitService, hash: string, message: string): Promise<void> {
    this.assertSafeRef(hash, 'commit');
    const newMessage = message.trim();
    if (!newMessage) throw new Error('Commit message must not be empty');
    const subject = (await this.exec(['log', '-1', '--format=%s', hash])).trim();
    // `amend! ` with nothing after it is not a marker git (or our rebase
    // editor) recognises, so the commit would never fold into its target.
    if (!subject) throw new Error('Target commit has no subject to amend');
    const staged = (await this.exec(['diff', '--cached', '--name-only'])).trim() !== '';
    // --cleanup=whitespace keeps lines starting with `#` (e.g. issue refs),
    // which the default cleanup would strip as comments.
    await this.exec(
      ['commit', '--cleanup=whitespace', ...(staged ? [] : ['--allow-empty']), '-F', '-'],
      { stdin: `amend! ${subject}\n\n${newMessage}\n` },
    );
  },
};
