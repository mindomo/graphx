// What the sidebar graph's hover cards say: a branch label's (what kind of
// ref it is, how far ahead or behind, what clicking it does) and a commit
// dot's (to push, to pull, a merge...). Pure, so it is tested directly.
import type { BranchInfo, Ref } from '../types';
import { t } from '../i18n/index.svelte';

export interface CardFact {
  mark: string;
  tone: 'up' | 'down' | 'muted';
  text: string;
}

export interface LabelCard {
  /** Small caps line above the title (CURRENT BRANCH, TAG...). */
  kind: string;
  title: string;
  body: string;
  facts: CardFact[];
  hints: Array<{ key: string; text: string }>;
}

export interface LabelCardContext {
  branches: readonly BranchInfo[];
  /** The checked-out branch (undefined when detached). */
  current: BranchInfo | undefined;
  /** Branch name → path of the linked worktree that has it checked out. */
  worktrees: ReadonlyMap<string, string>;
  /** Annotated tag messages, by tag name. */
  tagMessages: ReadonlyMap<string, string | undefined>;
  /** The labelled commit's subject (a stash's message). */
  subject: string;
}

const plural = (n: number) => (n === 1 ? '' : 's');

function trackingFacts(ahead: number, behind: number, upstream: string): CardFact[] {
  const facts: CardFact[] = [];
  if (ahead > 0) facts.push({ mark: '↑', tone: 'up', text: t('card.toPush', { count: ahead, plural: plural(ahead), upstream }) });
  if (behind > 0) facts.push({ mark: '↓', tone: 'down', text: t('card.toPull', { count: behind, plural: plural(behind), upstream }) });
  if (ahead === 0 && behind === 0) facts.push({ mark: '☁', tone: 'muted', text: t('card.inSync', { upstream }) });
  return facts;
}

/** The card of a label; `cloudOnly` is the ☁ chip standing for the upstream at the same commit. */
export function labelCard(ref: Ref, ctx: LabelCardContext, cloudOnly = false): LabelCard {
  const click = { key: t('card.click'), text: t('card.showOnly') };
  if (ref.type === 'head' || ref.type === 'branch') {
    const b = ctx.branches.find(x => !x.remote && x.name === ref.name);
    if (cloudOnly && b?.upstream) {
      return {
        kind: ctx.current?.name === b.name ? t('card.kindUpstreamHere') : t('card.kindUpstreamOfHere', { branch: b.name }),
        title: b.upstream,
        body: t('card.upstreamHereBody', { upstream: b.upstream, branch: b.name }),
        facts: [{ mark: '☁', tone: 'muted', text: t('card.inSync', { upstream: b.upstream }) }],
        hints: [{ key: t('card.click'), text: t('card.showOnlyRef', { ref: b.upstream }) }],
      };
    }
    if (ref.type === 'head' && ref.name === 'HEAD') {
      return {
        kind: t('card.kindDetached'),
        title: t('card.detachedTitle'),
        body: t('card.detachedBody'),
        facts: [{ mark: '!', tone: 'up', text: t('card.detachedFact') }],
        hints: [{ key: t('card.rightClick'), text: t('card.createBranchHere') }],
      };
    }
    const tracking = b?.upstream && !b.upstreamGone ? trackingFacts(b.ahead, b.behind, b.upstream) : [];
    const noUpstream: CardFact[] = b && !b.upstream ? [{ mark: '☁', tone: 'muted', text: t('card.notPublished') }] : [];
    const gone: CardFact[] = b?.upstreamGone ? [{ mark: '☁', tone: 'muted', text: t('card.upstreamGone', { upstream: b.upstream ?? '' }) }] : [];
    if (ref.type === 'head') {
      return {
        kind: t('card.kindCurrent'),
        title: ref.name,
        body: t('card.currentBody'),
        facts: [...tracking, ...noUpstream, ...gone],
        hints: [click, { key: t('card.rightClick'), text: t('card.branchMenu') }],
      };
    }
    const wt = ctx.worktrees.get(ref.name);
    if (wt) {
      return {
        kind: t('card.kindWorktree'),
        title: ref.name,
        body: t('card.worktreeBody'),
        facts: [{ mark: '⌂', tone: 'muted', text: wt }, ...tracking],
        hints: [click, { key: t('card.doubleClick'), text: t('card.openWorktree') }, { key: t('card.rightClick'), text: t('card.worktreeMenu') }],
      };
    }
    return {
      kind: t('card.kindLocal'),
      title: ref.name,
      body: t('card.localBody'),
      facts: [...tracking, ...noUpstream, ...gone],
      hints: [click, { key: t('card.doubleClick'), text: t('card.checkOut') }, { key: t('card.drag'), text: t('card.mergeOrRebase') }],
    };
  }
  if (ref.type === 'remote-branch') {
    const name = `${ref.remote}/${ref.name}`;
    const tracker = ctx.branches.find(x => !x.remote && x.upstream === name);
    if (tracker && ctx.current && tracker.name === ctx.current.name) {
      return {
        kind: t('card.kindUpstream'),
        title: name,
        body: t('card.upstreamBody', { remote: ref.remote ?? '', branch: tracker.name }),
        facts: tracker.behind > 0
          ? [{ mark: '↓', tone: 'down', text: t('card.toPull', { count: tracker.behind, plural: plural(tracker.behind), upstream: name }) }]
          : [{ mark: '☁', tone: 'muted', text: t('card.nothingToPull') }],
        // Double-click brings its commits in: a fast-forward, or the merge/rebase choice once diverged.
        hints: [
          { key: t('card.click'), text: t('card.showOnly') },
          ...(tracker.behind === 0 ? [] : [{ key: t('card.doubleClick'), text: tracker.ahead === 0 ? t('card.ffInto', { branch: tracker.name }) : t('card.mergeOrRebaseInto', { branch: tracker.name }) }]),
        ],
      };
    }
    return {
      kind: t('card.kindRemote'),
      title: name,
      body: tracker ? t('card.remoteTrackedBody', { branch: tracker.name }) : t('card.remoteOnlyBody', { remote: ref.remote ?? '' }),
      facts: [],
      hints: [click, { key: t('card.doubleClick'), text: tracker ? t('card.fastForward', { branch: tracker.name }) : t('card.createAndCheckOut') }],
    };
  }
  if (ref.type === 'tag') {
    const message = ctx.tagMessages.get(ref.name);
    return {
      kind: t('card.kindTag'),
      title: ref.name,
      body: t('card.tagBody'),
      facts: message ? [{ mark: '✎', tone: 'muted', text: message }] : [],
      hints: [{ key: t('card.doubleClick'), text: t('card.checkOutDetached') }],
    };
  }
  if (ref.type === 'stash') {
    return {
      kind: t('card.kindStash'),
      title: ref.name,
      body: ctx.subject,
      facts: [],
      hints: [{ key: t('card.rightClick'), text: t('card.stashMenu') }],
    };
  }
  return { kind: '', title: ref.name, body: '', facts: [], hints: [] };
}

export interface DotCardContext {
  /** To push / to pull / merged in from elsewhere (the node's state). */
  state: 'in' | 'out' | 'merged' | undefined;
  /** Reachable from HEAD. */
  onBranch: boolean;
  parents: number;
  /** Shown commits whose parent it is. */
  children: number;
  branch: string | null;
  upstream: string | null;
}

/** The card of a commit's dot: what kind of commit the node shows. */
export function dotCard(ctx: DotCardContext): { title: string; body: string } {
  const branch = ctx.branch ?? 'HEAD';
  const upstream = ctx.upstream ?? '';
  if (ctx.state === 'out') return { title: t('card.dotOut'), body: t('card.dotOutBody', { branch, upstream }) };
  if (ctx.state === 'in') return { title: t('card.dotIn'), body: t('card.dotInBody', { branch, upstream }) };
  if (ctx.parents > 1) return { title: t('card.dotMerge'), body: t('card.dotMergeBody', { count: ctx.parents }) };
  if (ctx.children > 1) return { title: t('card.dotSplit'), body: t('card.dotSplitBody', { count: ctx.children }) };
  if (ctx.state === 'merged') return { title: t('card.dotMerged'), body: t('card.dotMergedBody', { branch }) };
  if (!ctx.onBranch) return { title: t('card.dotOther'), body: t('card.dotOtherBody', { branch }) };
  return ctx.upstream
    ? { title: t('card.dotShared', { upstream }), body: t('card.dotSharedBody') }
    : { title: t('card.dotLocal', { branch }), body: t('card.dotLocalBody') };
}
