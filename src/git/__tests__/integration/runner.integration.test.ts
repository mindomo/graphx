import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { GitRunner, type GitActivity } from '../../runner';
import { GitScheduler } from '../../scheduler';
import { GitAbortError, GitError } from '../../git-error';
import { LOG_FORMAT_ARG, LOG_RECORD_SEP } from '../../log-format';
import { parseCommitRecord } from '../../git-parser';
import { createTempRepo, runGit, type TempRepo } from './helpers';

/** `count` commits on main, in one git fast-import. */
function makeHistory(repo: TempRepo, count: number): void {
  let script = '';
  for (let i = 1; i <= count; i++) {
    const msg = `commit ${i} ` + 'x'.repeat(i % 7 === 0 ? 3000 : 10);
    script += `commit refs/heads/main\nmark :${i}\ncommitter T <t@x> ${1700000000 + i} +0000\n`
      + `data ${Buffer.byteLength(msg)}\n${msg}\n` + (i > 1 ? `from :${i - 1}\n` : '') + '\n';
  }
  runGit(repo.path, ['fast-import', '--quiet'], script);
}

describe('GitRunner (real git)', () => {
  let repo: TempRepo;
  let scheduler: GitScheduler;
  let activity: GitActivity[];
  let runner: GitRunner;

  beforeEach(() => {
    repo = createTempRepo();
    scheduler = new GitScheduler(4, 1);
    activity = [];
    runner = new GitRunner({
      cwd: repo.path,
      env: () => ({ ...process.env, LC_ALL: 'C' }),
      defaultTimeoutMs: () => 20_000,
      onActivity: e => activity.push(e),
      scheduler,
    });
  });
  afterEach(() => repo.cleanup());

  it('run: resolves stdout and exit code, and logs the command', async () => {
    const r = await runner.run(['rev-parse', '--is-inside-work-tree']);
    expect(r.code).toBe(0);
    expect(r.stdout.toString().trim()).toBe('true');
    expect(activity.map(a => [a.command, a.success])).toEqual([['git rev-parse --is-inside-work-tree', true]]);
    expect(scheduler.stats.running).toBe(0);
  });

  it('run: a non-zero exit resolves with the code and stderr', async () => {
    const r = await runner.run(['rev-parse', '--verify', 'no-such-ref'], { silent: true });
    expect(r.code).not.toBe(0);
    expect(r.stderr.toString()).toMatch(/fatal|needed a single revision/i);
    expect(activity).toEqual([]);
  });

  it('run: passes stdin', async () => {
    const r = await runner.run(['hash-object', '--stdin'], { stdin: 'hello\n' });
    expect(r.stdout.toString().trim()).toBe('ce013625030ba8dba906f756967f9e9ca394464a');
  });

  it('run: an aborted signal rejects without spawning', async () => {
    await expect(runner.run(['status'], { signal: AbortSignal.abort() })).rejects.toBeInstanceOf(GitAbortError);
    expect(activity).toEqual([]);
    expect(scheduler.stats.running).toBe(0);
  });

  it('records: yields every LOG_FORMAT record, across chunk boundaries', async () => {
    makeHistory(repo, 600);
    const subjects: string[] = [];
    for await (const rec of runner.records(['log', LOG_FORMAT_ARG, 'main'], LOG_RECORD_SEP)) {
      subjects.push(parseCommitRecord(rec.toString('utf8')).subject);
    }
    expect(subjects).toHaveLength(600);
    expect(subjects[0]).toMatch(/^commit 600 /);
    expect(subjects[599]).toMatch(/^commit 1 /);
    expect(subjects.filter(s => s.length > 3000)).toHaveLength(Math.floor(600 / 7));
    expect(scheduler.stats.running).toBe(0);
  });

  it('records: stopping early kills git and frees the slot', async () => {
    makeHistory(repo, 3000);
    let n = 0;
    for await (const rec of runner.records(['log', LOG_FORMAT_ARG, 'main'], LOG_RECORD_SEP)) {
      expect(rec.length).toBeGreaterThan(0);
      if (++n === 5) break;
    }
    expect(n).toBe(5);
    expect(scheduler.stats.running).toBe(0);
  });

  it('records: a failing command throws a GitError after its output', async () => {
    const it = runner.records(['log', LOG_FORMAT_ARG, 'no-such-branch', '--'], LOG_RECORD_SEP);
    await expect((async () => { for await (const _ of it) { /* none */ } })()).rejects.toBeInstanceOf(GitError);
    expect(scheduler.stats.running).toBe(0);
  });

  it('records: aborting mid-stream rejects with GitAbortError', async () => {
    makeHistory(repo, 3000);
    const ctrl = new AbortController();
    const consume = (async () => {
      let n = 0;
      for await (const _ of runner.records(['log', LOG_FORMAT_ARG, 'main'], LOG_RECORD_SEP, { signal: ctrl.signal })) {
        if (++n === 3) ctrl.abort();
        // Slow consumer: give the kill time to land before the next pull.
        await new Promise(r => setTimeout(r, 5));
      }
      return n;
    })();
    await expect(consume).rejects.toBeInstanceOf(GitAbortError);
    expect(scheduler.stats.running).toBe(0);
  });
});
