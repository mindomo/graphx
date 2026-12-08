import type { ChildProcessWithoutNullStreams } from 'child_process';

/** An object `git cat-file --batch[-check]` found. `data` is only set by a
 *  contents reader, and is `undefined` when the object was larger than the
 *  request's `maxBytes` (its bytes are then read and thrown away). */
export interface CatFileObject {
  oid: string;
  type: string;
  size: number;
  data?: Buffer;
}

/** The reader could not answer (spawn failure, crash, timeout, a name it
 *  cannot send). Not "object missing": that resolves to `null`. Callers fall
 *  back to a one-off git command. */
export class CatFileUnavailableError extends Error {}

export interface CatFileReaderOptions {
  /** `batch` returns contents, `batch-check` only `<oid> <type> <size>`. */
  mode: 'batch' | 'batch-check';
  /** Starts `git cat-file --batch` / `--batch-check` in the repo. */
  spawn: () => ChildProcessWithoutNullStreams;
  /** The process is closed after this long without a request, so it doesn't
   *  hold pack files open (on Windows that blocks `git gc` deleting them). */
  idleMs: number;
  /** A request unanswered for this long kills the process. */
  timeoutMs: () => number;
}

interface Pending {
  spec: string;
  maxBytes: number;
  resolve: (obj: CatFileObject | null) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** Consecutive failures (no answer in between) after which the reader gives up
 *  for good and every request fails fast, so a git that can't run batch mode
 *  doesn't cost a doomed spawn before every fallback command. */
const MAX_FAILURES = 3;

const HEADER = /^([0-9a-f]{40}|[0-9a-f]{64}) ([a-z]+) (\d+)$/;

/**
 * One long-lived `git cat-file --batch` (or `--batch-check`) process: object
 * names go in on stdin, one per line, and answers come back in order. Starting
 * a git process costs ~50 ms on Windows, more than most reads themselves; this
 * pays it once per burst of reads instead of once per read.
 *
 * Only for object names whose answer doesn't depend on state the process may
 * have cached when it started. Objects are immutable and refs are re-read on
 * every lookup, so `<sha>`, `<ref>`, `<rev>:<path>` and `<rev>^{commit}` are
 * safe; `:<path>` (the index) is not, as the index is read only once.
 */
export class CatFileReader {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private pending: Pending[] = [];
  private buf: Buffer = Buffer.alloc(0);
  /** Body of the object being read: bytes still to come (incl. trailing LF). */
  private body: { remaining: number; chunks: Buffer[] | null; head: CatFileObject } | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private stderrTail = '';
  private failures = 0;

  constructor(private readonly opts: CatFileReaderOptions) {}

  /** Whether `spec` can be sent: requests are newline-delimited, and git drops
   *  a trailing CR from each line. */
  static canSend(spec: string): boolean {
    return spec.length > 0 && !/[\r\n\0]/.test(spec);
  }

  get disabled(): boolean {
    return this.failures >= MAX_FAILURES;
  }

  /**
   * Looks up `spec`. Resolves `null` when git reports it missing or
   * ambiguous; rejects with {@link CatFileUnavailableError} when the reader
   * can't answer.
   */
  request(spec: string, maxBytes = Number.POSITIVE_INFINITY): Promise<CatFileObject | null> {
    if (this.disabled) return Promise.reject(new CatFileUnavailableError('cat-file reader disabled after repeated failures'));
    if (!CatFileReader.canSend(spec)) return Promise.reject(new CatFileUnavailableError(`cannot send object name: ${JSON.stringify(spec)}`));
    let proc: ChildProcessWithoutNullStreams;
    try {
      proc = this.ensureProcess();
    } catch (err) {
      this.failures++;
      return Promise.reject(new CatFileUnavailableError(`cat-file failed to start: ${(err as Error).message}`));
    }
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
    if (this.pending.length === 0) setRef(proc, true);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.fail(new CatFileUnavailableError(`cat-file timed out after ${this.opts.timeoutMs()}ms`));
      }, this.opts.timeoutMs());
      this.pending.push({ spec, maxBytes, resolve, reject, timer });
      proc.stdin.write(`${spec}\n`);
    });
  }

  /** Closes the process (it exits once stdin ends). Requests still waiting are
   *  rejected; the next request starts a new process. */
  close(): void {
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
    if (!this.proc) return;
    this.fail(new CatFileUnavailableError('cat-file reader closed'), false);
  }

  private ensureProcess(): ChildProcessWithoutNullStreams {
    if (this.proc) return this.proc;
    const proc = this.opts.spawn();
    this.proc = proc;
    this.buf = Buffer.alloc(0);
    this.body = null;
    this.stderrTail = '';
    // git may exit (bad name, crash) with requests still being written.
    proc.stdin.on('error', () => { /* EPIPE: handled by 'close' */ });
    proc.stdout.on('data', (chunk: Buffer) => { if (this.proc === proc) this.onData(chunk); });
    proc.stderr.on('data', (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString()).slice(-2000);
    });
    const onGone = (reason: string) => {
      if (this.proc !== proc) return;
      const detail = this.stderrTail.trim();
      this.fail(new CatFileUnavailableError(detail ? `${reason}: ${detail}` : reason));
    };
    proc.on('error', err => onGone(`cat-file failed: ${err.message}`));
    proc.on('close', code => onGone(`cat-file exited (${code ?? 'signal'})`));
    return proc;
  }

  private onData(chunk: Buffer): void {
    this.buf = this.buf.length === 0 ? chunk : Buffer.concat([this.buf, chunk]);
    while (this.pending.length > 0) {
      if (this.body) {
        if (this.buf.length === 0) return;
        const take = Math.min(this.body.remaining, this.buf.length);
        if (this.body.chunks) this.body.chunks.push(this.buf.subarray(0, take));
        this.body.remaining -= take;
        this.buf = this.buf.subarray(take);
        if (this.body.remaining > 0) return;
        const { head, chunks } = this.body;
        this.body = null;
        if (chunks) {
          // Drop the LF git writes after every object's contents.
          const all = Buffer.concat(chunks);
          head.data = all.subarray(0, all.length - 1);
        }
        this.settle(head);
        continue;
      }
      const nl = this.buf.indexOf(0x0a);
      if (nl === -1) return;
      const line = this.buf.subarray(0, nl).toString('utf8');
      this.buf = this.buf.subarray(nl + 1);
      const head = this.pending[0];
      if (line === `${head.spec} missing` || line === `${head.spec} ambiguous`) {
        this.settle(null);
        continue;
      }
      const m = HEADER.exec(line);
      if (!m) {
        this.fail(new CatFileUnavailableError(`unexpected cat-file output: ${line.slice(0, 200)}`));
        return;
      }
      const obj: CatFileObject = { oid: m[1], type: m[2], size: Number(m[3]) };
      if (this.opts.mode === 'batch-check') {
        this.settle(obj);
        continue;
      }
      this.body = { remaining: obj.size + 1, chunks: obj.size <= head.maxBytes ? [] : null, head: obj };
    }
  }

  private settle(obj: CatFileObject | null): void {
    const head = this.pending.shift();
    if (!head) return;
    clearTimeout(head.timer);
    this.failures = 0;
    head.resolve(obj);
    if (this.pending.length === 0) this.becameIdle();
  }

  private becameIdle(): void {
    const proc = this.proc;
    if (!proc) return;
    setRef(proc, false);
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.proc === proc && this.pending.length === 0) this.close();
    }, this.opts.idleMs);
    this.idleTimer.unref?.();
  }

  /** Drops the process and rejects every waiting request. */
  private fail(err: Error, countsAsFailure = true): void {
    const proc = this.proc;
    this.proc = null;
    this.body = null;
    this.buf = Buffer.alloc(0);
    const waiting = this.pending;
    this.pending = [];
    if (countsAsFailure && waiting.length > 0) this.failures++;
    if (proc) {
      try { proc.stdin.end(); } catch { /* already closed */ }
      // A clean close ends stdin and git exits on EOF; anything else may be
      // stuck mid-object, so kill it.
      if (countsAsFailure) { try { proc.kill(); } catch { /* already dead */ } }
      setRef(proc, false);
    }
    for (const p of waiting) {
      clearTimeout(p.timer);
      p.reject(err);
    }
  }
}

/** Lets the extension host (or a test run) exit while the reader is idle, and
 *  keeps it alive while an answer is awaited. */
function setRef(proc: ChildProcessWithoutNullStreams, ref: boolean): void {
  const toggle = (h: unknown) => {
    const handle = h as { ref?: () => void; unref?: () => void } | null;
    if (ref) handle?.ref?.(); else handle?.unref?.();
  };
  toggle(proc);
  toggle(proc.stdin);
  toggle(proc.stdout);
  toggle(proc.stderr);
}
