import { parseLog } from '../git-parser';
import type { GitService } from '../git-service';

/**
 * GitService streams the graph's `git log` (execLog → GitRunner.records)
 * instead of going through `exec`. Tests that stub `exec` call this so the
 * log reaches their stub too: the stub's output is parsed as one string.
 * Reads `exec` at call time, so a stub assigned later still applies.
 */
export function routeLogThroughExec(service: GitService): void {
  const s = service as unknown as {
    exec: (args: string[], opts?: object) => Promise<string>;
    execLog: (args: string[], remoteNames: () => Promise<string[]>, opts?: object) => Promise<unknown>;
  };
  s.execLog = async (args, remoteNames, opts) => parseLog(await s.exec(args, opts), await remoteNames());
}
