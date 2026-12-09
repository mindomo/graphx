/** A git command that failed: non-zero exit (`exitCode` set), or one that
 *  could not run, timed out, overflowed or was aborted (`exitCode` null). */
export class GitError extends Error {
  constructor(
    public stderr: string,
    public exitCode: number | null,
    public args: string[],
    public stdout: string = ''
  ) {
    super(`git ${args.join(' ')} failed (exit ${exitCode}): ${stderr.trim()}`);
    this.name = 'GitError';
  }
}

/** The caller's AbortSignal fired: the process was killed (or never started). */
export class GitAbortError extends GitError {
  constructor(args: string[]) {
    super('Command aborted', null, args);
    this.name = 'GitAbortError';
  }
}
