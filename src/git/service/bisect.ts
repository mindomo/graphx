// git bisect.
// GitService methods, installed on its prototype by git-service.ts; `this` is the service.
import type { GitService } from '../git-service';
import { existsSync } from 'fs';
import { join } from 'path';
import { parseBisectCulprit } from '../git-parser';

export const bisectMethods = {
  async bisectStart(this: GitService, bad?: string, good?: string): Promise<string> {
    const args = ['bisect', 'start'];
    if (bad) { this.assertSafeRef(bad, 'bisect start'); args.push(bad); }
    if (good) { this.assertSafeRef(good, 'bisect start'); args.push(good); }
    return this.exec(args);
  },

  async bisectGood(this: GitService, ref?: string): Promise<string> {
    const args = ['bisect', 'good'];
    if (ref) { this.assertSafeRef(ref, 'bisect good'); args.push(ref); }
    return this.exec(args);
  },

  async bisectBad(this: GitService, ref?: string): Promise<string> {
    const args = ['bisect', 'bad'];
    if (ref) { this.assertSafeRef(ref, 'bisect bad'); args.push(ref); }
    return this.exec(args);
  },

  async bisectSkip(this: GitService): Promise<string> {
    return this.exec(['bisect', 'skip']);
  },

  async bisectReset(this: GitService): Promise<string> {
    return this.exec(['bisect', 'reset']);
  },

  async bisectLog(this: GitService): Promise<string> {
    return this.exec(['bisect', 'log']);
  },

  /**
   * The bisect banner's message, read from the repository itself so a bisect
   * started, advanced or reset in a terminal shows the same way as one driven
   * from the UI. Mirrors what `git bisect good/bad` print (the banner parses
   * that text): `Bisecting: N revisions left to test after this (roughly K
   * steps)` + `[<sha>] <subject>`, or `<sha> is the first bad commit`.
   * `null` when no bisect is in progress.
   */
  async bisectStatus(this: GitService): Promise<string | null> {
    // Per-worktree state: BISECT_START lives in the worktree's own gitdir.
    if (!existsSync(join(this.gitDir(), 'BISECT_START'))) return null;

    const log = await this.exec(['bisect', 'log']).catch(() => '');
    const found = parseBisectCulprit(log);
    if (found) return `${found.sha} is the first bad commit\ncommit ${found.sha}\n\n    ${found.subject}`;

    const refs = (await this.exec(['for-each-ref', '--format=%(refname)', 'refs/bisect/'])).split('\n').filter(Boolean);
    const goods = refs.filter((r) => r.startsWith('refs/bisect/good-'));
    if (!refs.includes('refs/bisect/bad') || goods.length === 0) {
      return 'Bisecting: waiting for both good and bad commits';
    }
    const vars = await this.exec(['rev-list', '--bisect-vars', 'refs/bisect/bad', '--not', ...goods]);
    const nr = Number(vars.match(/^bisect_nr=(\d+)/m)?.[1] ?? 0);
    const steps = Number(vars.match(/^bisect_steps=(\d+)/m)?.[1] ?? 0);
    const current = (await this.exec(['log', '-1', '--format=%H %s', 'HEAD'])).trim();
    const space = current.indexOf(' ');
    const sha = space < 0 ? current : current.slice(0, space);
    const subject = space < 0 ? '' : current.slice(space + 1);
    return `Bisecting: ${nr} ${nr === 1 ? 'revision' : 'revisions'} left to test after this (roughly ${steps} ${steps === 1 ? 'step' : 'steps'})\n[${sha}] ${subject}`;
  },
};
