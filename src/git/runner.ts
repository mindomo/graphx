import { spawn, type ChildProcess } from 'child_process';
import { bufferStream, BufferOverflowError } from '../utils/buffer-stream';
import { getGitBinaryPath } from './git-binary';
import { GitAbortError, GitError } from './git-error';
import { gitScheduler, type GitPriority, type GitScheduler, type Release } from './scheduler';

/** Default max bytes per stdout/stderr stream of a buffered command. Large
 *  enough for big diffs; it stops a pathological command (a binary blob
 *  without a pager) from eating the extension host. Streamed commands only
 *  bound stderr: their stdout is consumed record by record. */
export const DEFAULT_MAX_BUFFER_BYTES = 256 * 1024 * 1024;

/** Timeout floor for network commands (fetch/pull/push) and other long jobs
 *  (commit-graph write): a first clone-sized fetch or a slow link routinely
 *  exceeds the 60 s default, and killing a transfer midway is worse than
 *  waiting. */
export const NETWORK_TIMEOUT_MS = 600_000;

export interface GitRunOptions {
  stdin?: string | Buffer;
  /** Kills the process after this long; default: the runner's default timeout. */
  timeoutMs?: number;
  /** Kills the process (or drops it from the queue) when it fires. */
  signal?: AbortSignal;
  priority?: GitPriority;
  /** Cap per buffered stream (run) / on stderr (records). */
  maxBufferBytes?: number;
  /** Leave it out of the activity log. */
  silent?: boolean;
}

export interface GitRunResult {
  /** Exit code; a non-zero exit is not an error here (merge-tree, diff --exit-code). */
  code: number | null;
  stdout: Buffer;
  stderr: Buffer;
}

export interface GitActivity {
  command: string;
  timestamp: string;
  success: boolean;
  duration: number;
}

export interface GitRunnerOptions {
  cwd: string;
  /** Read per spawn, so a changed environment applies to the next command. */
  env: () => NodeJS.ProcessEnv;
  defaultTimeoutMs: () => number;
  onActivity?: (entry: GitActivity) => void;
  scheduler?: GitScheduler;
}

/**
 * Runs git commands for one repository. Every command gets
 * `-c core.quotePath=false`: with git's default, non-ASCII paths come back
 * dquote-escaped (`"\355\225\234.txt"`), so file lists and diffs disagree on
 * the name. It is left out of the activity log, which shows `git <args>`.
 *
 * - {@link run}: buffered output (bounded), for small commands.
 * - {@link records}: the output as it arrives, split into records, for logs:
 *   nothing holds the whole output, and parsing overlaps with git's walk.
 *
 * Both wait for a {@link GitScheduler} slot, honour an AbortSignal and a
 * timeout (the process is killed: SIGTERM, then SIGKILL after 5 s), and
 * reject with a {@link GitError} when the process can't run, times out,
 * overflows or is aborted.
 */
export class GitRunner {
  private readonly scheduler: GitScheduler;

  constructor(private readonly opts: GitRunnerOptions) {
    this.scheduler = opts.scheduler ?? gitScheduler;
  }

  /** Runs `git <args>` to completion. A non-zero exit resolves (see `code`). */
  run(args: string[], options: GitRunOptions = {}): Promise<GitRunResult> {
    const release = this.scheduler.tryAcquire(options.priority ?? 'normal');
    // Spawning in the same tick when a slot is free keeps the process's
    // listeners attached before anything can be emitted.
    if (release) return this.runWithSlot(args, options, release);
    return this.waitForSlot(args, options).then(r => this.runWithSlot(args, options, r));
  }

  /**
   * Runs `git <args>` and yields its stdout split on `separator`, without the
   * separator; empty and whitespace-only records are skipped. The process is
   * paused while the consumer isn't pulling (backpressure), and killed when the
   * consumer stops early. Throws a {@link GitError} on a non-zero exit, after
   * the records git did print.
   */
  async *records(args: string[], separator: string | Buffer, options: GitRunOptions = {}): AsyncGenerator<Buffer> {
    const sep = typeof separator === 'string' ? Buffer.from(separator, 'latin1') : separator;
    if (sep.length === 0) throw new Error('records: empty separator');
    const release = this.scheduler.tryAcquire(options.priority ?? 'normal') ?? await this.waitForSlot(args, options);
    const run = this.start(args, options, release);
    if (!run.proc.stdout) { await run.done; return; } // aborted before it started: rejects
    let pending: Buffer = Buffer.alloc(0);
    let finished = false;
    try {
      for await (const chunk of run.proc.stdout as AsyncIterable<Buffer>) {
        let buf = pending.length ? Buffer.concat([pending, chunk]) : chunk;
        let at: number;
        while ((at = buf.indexOf(sep)) !== -1) {
          const record = buf.subarray(0, at);
          buf = buf.subarray(at + sep.length);
          // Killed (timeout/abort): stop now rather than drain what's buffered.
          if (run.failed()) break;
          if (!isBlank(record)) yield record;
        }
        if (run.failed()) break;
        pending = buf;
      }
      if (!run.failed() && !isBlank(pending)) yield pending;
      const result = await run.done;
      if (result.code !== 0) {
        throw new GitError(result.stderr.toString(), result.code, args);
      }
      finished = true;
    } catch (err) {
      // The iterator over stdout throws when the timeout/abort kills the
      // process; report why it was killed rather than the stream error.
      throw (await run.done.then(() => err, e => e)) ?? err;
    } finally {
      // Consumer stopped early (break/return), or an error: stop git.
      if (!finished) run.stop(true);
    }
  }

  private waitForSlot(args: string[], options: GitRunOptions): Promise<Release> {
    return this.scheduler.acquire(options.priority ?? 'normal', options.signal)
      .catch(() => { throw new GitAbortError(args); });
  }

  private runWithSlot(args: string[], options: GitRunOptions, release: Release): Promise<GitRunResult> {
    const run = this.start(args, options, release);
    if (!run.proc.stdout) return run.done; // aborted before it started
    const maxBytes = options.maxBufferBytes ?? DEFAULT_MAX_BUFFER_BYTES;
    const stdoutP = bufferStream(run.proc.stdout!, maxBytes);
    stdoutP.catch(err => {
      if (err instanceof BufferOverflowError) run.fail(new GitError(`git ${args[0] ?? ''}: stdout exceeded ${err.limitBytes} bytes`, null, args));
    });
    return run.done.then(async r => ({ ...r, stdout: await stdoutP.catch(() => Buffer.alloc(0)) }));
  }

  /**
   * Spawns the process and wires up what both modes share: stdin, bounded
   * stderr, timeout, abort, exit, activity log and the slot's release.
   * `done` settles once: with the exit (stdout left to the caller) or with
   * the first failure.
   */
  private start(args: string[], options: GitRunOptions, release: Release) {
    const startTime = Date.now();
    const timeoutMs = options.timeoutMs ?? this.opts.defaultTimeoutMs();
    const maxBytes = options.maxBufferBytes ?? DEFAULT_MAX_BUFFER_BYTES;

    let settle!: { resolve: (r: GitRunResult) => void; reject: (e: unknown) => void };
    const done = new Promise<GitRunResult>((resolve, reject) => { settle = { resolve, reject }; });
    // `records` may never await `done` (consumer stopped early).
    done.catch(() => { /* observed by the caller when it cares */ });

    if (options.signal?.aborted) {
      release();
      settle.reject(new GitAbortError(args));
      return { proc: idleProcess(), done, stop: () => {}, fail: () => {}, failed: () => true };
    }

    const proc = spawn(getGitBinaryPath(), ['-c', 'core.quotePath=false', ...args], {
      cwd: this.opts.cwd,
      env: this.opts.env(),
    });

    let settled = false;
    let failure = false;
    const finish = (success: boolean) => {
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      release();
      if (!options.silent) this.record(args, success, startTime);
    };
    const killHard = () => {
      try { proc.kill('SIGTERM'); } catch { /* already dead */ }
      setTimeout(() => { try { proc.kill('SIGKILL'); } catch { /* already dead */ } }, 5000).unref?.();
    };
    /** Kill the process and reject `done` with `err` (first failure wins). */
    const fail = (err: unknown) => {
      if (settled) return;
      failure = true;
      finish(false);
      killHard();
      settle.reject(err);
    };
    /** Stop on the caller's behalf (records consumer gone): kill, keep `done` quiet. */
    const stop = (success: boolean) => {
      if (settled) return;
      finish(success);
      killHard();
      settle.resolve({ code: null, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) });
    };

    // 0 = no time limit (a paused log cursor; its owner closes it when idle).
    const timer = timeoutMs > 0 ? setTimeout(() => fail(new GitError(`Command timed out after ${timeoutMs}ms`, null, args)), timeoutMs) : undefined;
    const onAbort = () => fail(new GitAbortError(args));
    options.signal?.addEventListener('abort', onAbort, { once: true });

    if (options.stdin !== undefined && proc.stdin) {
      // git may close stdin before reading it all (e.g. it rejects a patch
      // early); without a listener the EPIPE would be rethrown as an
      // uncaughtException and take down the extension host.
      proc.stdin.on('error', () => { /* EPIPE on early git exit */ });
      proc.stdin.write(options.stdin);
      proc.stdin.end();
    }

    const stderrP = bufferStream(proc.stderr!, maxBytes);
    stderrP.catch(err => {
      if (err instanceof BufferOverflowError) fail(new GitError(`git ${args[0] ?? ''}: stderr exceeded ${err.limitBytes} bytes`, null, args));
    });

    proc.on('close', async (code: number | null) => {
      const stderr = await stderrP.catch(() => Buffer.alloc(0));
      // A timeout/overflow/abort may have settled while stderr drained.
      if (settled) return;
      finish(code === 0);
      settle.resolve({ code, stdout: Buffer.alloc(0), stderr });
    });
    proc.on('error', (err: Error) => {
      if (settled) return;
      failure = true;
      finish(false);
      settle.reject(new GitError(err.message, null, args));
    });

    return { proc, done, stop, fail, failed: () => failure };
  }

  private record(args: string[], success: boolean, startTime: number): void {
    if (!this.opts.onActivity) return;
    const command = `git ${args.join(' ')}`;
    this.opts.onActivity({
      command: command.length > 500 ? command.substring(0, 500) + '…' : command,
      timestamp: new Date().toISOString(),
      success,
      duration: Date.now() - startTime,
    });
  }
}

function isBlank(buf: Buffer): boolean {
  for (let i = 0; i < buf.length; i++) {
    const c = buf[i];
    if (c !== 0x20 && c !== 0x0a && c !== 0x0d && c !== 0x09) return false;
  }
  return true;
}

/** Stand-in for a process that was never started (aborted before spawn). */
function idleProcess(): ChildProcess {
  return { stdout: null, stderr: null, kill: () => false } as unknown as ChildProcess;
}
