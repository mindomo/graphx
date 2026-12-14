// Who each branch is attributed to (BranchCreator): pure parsing and the
// first-parent walk, so they are tested without git. GitService.branchCreators
// runs the two git commands (service/branches.ts).
import type { BranchCreator } from './types';

/** `git for-each-ref` over refs/heads and refs/remotes: one line per ref. */
export const BRANCH_TIPS_FORMAT = '%(refname)%00%(objectname)%00%(symref)%00%(authorname)%00%(authoremail)%00%(authordate:unix)';

/** `git log` record of the walk: hash, parents, author name, email, date;
 *  .mailmap-aware like the graph's own log (for-each-ref has no mailmap before git 2.47). */
export const CREATOR_LOG_FORMAT = '%H%x00%P%x00%aN%x00%aE%x00%at';

export interface BranchTip {
  /** Full ref name (refs/heads/x, refs/remotes/origin/x). */
  ref: string;
  hash: string;
  /** What a symbolic ref points at (refs/remotes/origin/HEAD), else ''. */
  symref: string;
  name: string;
  email: string;
  date: number;
}

export interface WalkedCommit {
  /** First parent ('' for a root commit). */
  parent: string;
  name: string;
  email: string;
  date: number;
}

const stripBrackets = (email: string) => email.trim().replace(/^<(.*)>$/, '$1');

export function parseBranchTips(raw: string): BranchTip[] {
  const tips: BranchTip[] = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    const [ref = '', hash = '', symref = '', name = '', email = '', date = ''] = line.split('\0');
    if (!ref || !hash) continue;
    tips.push({ ref: ref.trim(), hash: hash.trim(), symref: symref.trim(), name, email: stripBrackets(email), date: Number(date) || 0 });
  }
  return tips;
}

/** One CREATOR_LOG_FORMAT line into `into` (keyed by hash). */
export function addWalkedCommit(into: Map<string, WalkedCommit>, line: string): void {
  if (!line.trim()) return;
  const [hash = '', parents = '', name = '', email = '', date = ''] = line.split('\0');
  const h = hash.trim();
  if (!h) return;
  into.set(h, { parent: parents.trim().split(' ')[0] ?? '', name, email: email.trim(), date: Number(date) || 0 });
}

const DEFAULT_NAMES = ['main', 'master', 'trunk', 'develop'];

/**
 * The refs whose history counts as nobody's branch: each remote's default
 * branch (its `<remote>/HEAD`) and the local branch of the same name; without
 * any remote HEAD, the first of main / master / trunk / develop there is
 * (locally or on a remote). Empty: no default branch is known.
 */
export function creatorBaseRefs(tips: readonly BranchTip[]): string[] {
  const refs = new Set(tips.filter(t => !t.symref).map(t => t.ref));
  const bases = new Set<string>();
  const addName = (name: string) => {
    if (refs.has(`refs/heads/${name}`)) bases.add(`refs/heads/${name}`);
    for (const r of refs) {
      if (r.startsWith('refs/remotes/') && r.endsWith(`/${name}`) && r.split('/').length === 4) bases.add(r);
    }
  };
  for (const t of tips) {
    const m = /^refs\/remotes\/([^/]+)\/HEAD$/.exec(t.ref);
    if (!m || !t.symref.startsWith(`refs/remotes/${m[1]}/`) || !refs.has(t.symref)) continue;
    bases.add(t.symref);
    const local = `refs/heads/${t.symref.slice(`refs/remotes/${m[1]}/`.length)}`;
    if (refs.has(local)) bases.add(local);
  }
  if (bases.size === 0) {
    const found = DEFAULT_NAMES.find(n => refs.has(`refs/heads/${n}`) || [...refs].some(r => r.startsWith('refs/remotes/') && r.endsWith(`/${n}`) && r.split('/').length === 4));
    if (found) addName(found);
  }
  return [...bases];
}

/**
 * Each branch's creator (by full ref; symbolic refs left out). `commits`: the
 * first-parent walk from every tip, without what the base refs reach. A
 * branch's first own commit is the last one on its first-parent chain still in
 * `commits`; a tip not in it (nothing of its own) falls back to its author.
 */
export function computeBranchCreators(tips: readonly BranchTip[], commits: ReadonlyMap<string, WalkedCommit>): Record<string, BranchCreator> {
  // Chain walks share their tails (stacked branches, a local branch and its
  // upstream): each commit's answer is kept once found.
  const firstOf = new Map<string, string>();
  const first = (start: string): string => {
    const path: string[] = [];
    let at = start;
    let found: string | undefined;
    for (;;) {
      const known = firstOf.get(at);
      if (known !== undefined) { found = known; break; }
      path.push(at);
      const parent = commits.get(at)?.parent ?? '';
      if (!parent || !commits.has(parent)) { found = at; break; }
      at = parent;
    }
    for (const h of path) firstOf.set(h, found);
    return found;
  };

  const out: Record<string, BranchCreator> = {};
  for (const tip of tips) {
    if (tip.symref) continue;
    if (commits.has(tip.hash)) {
      const c = commits.get(first(tip.hash))!;
      out[tip.ref] = { name: c.name, email: c.email, date: c.date, source: 'first' };
    } else if (tip.email || tip.name) {
      out[tip.ref] = { name: tip.name, email: tip.email, date: tip.date, source: 'tip' };
    }
  }
  return out;
}
