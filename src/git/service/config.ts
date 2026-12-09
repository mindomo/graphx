// User identity (user.name / user.email) per scope.
// GitService methods, installed on its prototype by git-service.ts; `this` is the service.
import type { GitService } from '../git-service';
import { GitError } from '../git-error';
import type { UserDetails, UserIdentity, UserConfigScope } from '../types';

export const configMethods = {
  /** Reads `user.name` / `user.email` from the local and global scopes, plus
   *  the effective value git resolves for this repo. Unset keys are `null`. */
  async getUserDetails(this: GitService): Promise<UserDetails> {
    const get = async (key: 'user.name' | 'user.email', scope?: UserConfigScope): Promise<string | null> => {
      try {
        const args = scope ? ['config', `--${scope}`, '--get', key] : ['config', '--get', key];
        const v = (await this.exec(args, { silent: true })).trim();
        return v || null;
      } catch {
        return null; // exit 1: key not set
      }
    };
    const read = async (scope?: UserConfigScope): Promise<UserIdentity> => {
      const [name, email] = await Promise.all([get('user.name', scope), get('user.email', scope)]);
      return { name, email };
    };
    const [local, global, effective] = await Promise.all([read('local'), read('global'), read()]);
    return { local, global, effective };
  },

  /** Writes `user.name` and `user.email` to the given scope. Both values are
   *  validated before anything is written, so a bad email can't leave the
   *  scope with only the name changed. */
  async setUserIdentity(this: GitService, scope: UserConfigScope, name: string, email: string): Promise<void> {
    const n = name.trim();
    const e = email.trim();
    this.assertSafeConfigValue(n, 'user.name');
    this.assertSafeConfigValue(e, 'user.email');
    await this.exec(['config', `--${scope}`, 'user.name', n]);
    await this.exec(['config', `--${scope}`, 'user.email', e]);
  },

  /** Removes `user.name` and `user.email` from the given scope. A key that is
   *  already unset is not an error (`git config --unset-all` exits 5). */
  async unsetUserIdentity(this: GitService, scope: UserConfigScope): Promise<void> {
    for (const key of ['user.name', 'user.email']) {
      try {
        await this.exec(['config', `--${scope}`, '--unset-all', key], { silent: true });
      } catch (err) {
        if (!(err instanceof GitError && err.exitCode === 5)) throw err;
      }
    }
  },

  /** Rejects config values git would misread (a leading `-` is parsed as an
   *  option even through spawn argv) or that make no sense as an identity. */
  assertSafeConfigValue(this: GitService, value: string, key: string): void {
    if (value.length === 0) {
      throw new GitError(`${key} must not be empty`, null, []);
    }
    if (value.startsWith('-')) {
      throw new GitError(`${key} must not start with '-'`, null, []);
    }
    // eslint-disable-next-line no-control-regex
    if (/[\x00-\x1f\x7f]/.test(value)) {
      throw new GitError(`${key} contains control characters`, null, []);
    }
  },
};
