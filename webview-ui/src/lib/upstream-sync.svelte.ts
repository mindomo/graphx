// Bringing fetched commits into the checked-out branch, from the sidebar graph's
// ↓ chip, the incoming bar, a double-click on the upstream label and an incoming
// commit's menu. Behind only: a fast-forward, at once. Diverged: the person
// chooses merge or rebase. Always without fetching, and with uncommitted
// changes stashed and put back (the extension's `integrate`, `--autostash`).
import type { MenuItem } from '../components/common/ContextMenu.svelte';
import { branchStore } from './stores/branches.svelte';
import { commitStore } from './stores/commits.svelte';
import { onAnyMessage } from './host';
import { getVsCodeApi } from './vscode-api';
import { t } from './i18n/index.svelte';
import { MENU_SEPARATOR } from './branch-menu';

export type IntegrateMode = 'ff' | 'merge' | 'rebase';

/** The checked-out branch against its upstream; null without one (detached, none set, gone). */
export interface UpstreamSync {
  branch: string;
  upstream: string;
  ahead: number;
  behind: number;
  /** The upstream's tip as the refs list has it (abbreviated): what a dismissed bar remembers. */
  upstreamHash: string | null;
}

export function upstreamSync(): UpstreamSync | null {
  const b = branchStore.currentBranch;
  if (!b || b.remote || !b.upstream || b.upstreamGone || branchStore.head.detached) return null;
  const up = branchStore.branches.find(x => (x.remote
    ? x.name === b.upstream || `${x.remote}/${x.name}` === b.upstream
    : x.name === b.upstream));
  return { branch: b.name, upstream: b.upstream, ahead: b.ahead, behind: b.behind, upstreamHash: up?.hash ?? null };
}

/** The commit `upstream` (e.g. origin/main) points at, when it is in the loaded graph. */
export function upstreamTipHash(upstream: string | undefined): string | null {
  if (!upstream) return null;
  for (const c of commitStore.commits) {
    if (c.refs.some(r => r.type === 'remote-branch' && `${r.remote}/${r.name}` === upstream)) return c.hash;
  }
  return null;
}

/** The commit local branch `name` points at, when it is in the loaded graph. */
export function branchTipHash(name: string): string | null {
  for (const c of commitStore.commits) {
    if (c.refs.some(r => r.type === 'branch' && r.name === name)) return c.hash;
  }
  return null;
}

const plural = (n: number) => (n === 1 ? '' : 's');

/** One integrate at a time: busy from the request until the extension answers. */
class Integrator {
  busy = $state(false);

  run(target: string, mode: IntegrateMode): void {
    if (this.busy) return;
    this.busy = true;
    // Free again on the answer; a rebase stopped for conflicts answers with conflictData.
    // The timer only guards against an answer that never comes (a reloaded extension).
    const finish = () => { this.busy = false; off(); clearTimeout(timer); };
    const off = onAnyMessage(msg => {
      if ((msg.type === 'operationComplete' && msg.payload.operation === 'integrate')
        || (msg.type === 'error' && (!msg.payload.source || msg.payload.source === 'integrate'))
        || msg.type === 'conflictData') finish();
    });
    const timer = setTimeout(finish, 5 * 60_000);
    getVsCodeApi().postMessage({ type: 'integrate', payload: { target, mode } });
  }
}

export const integrator = new Integrator();

/** Which incoming commits the bar was hidden for: `<upstream>@<its tip>`. New commits bring it back. */
export const incomingKey = (s: UpstreamSync) => `${s.upstream}@${s.upstreamHash ?? ''}`;

function readDismissed(): string | null {
  try {
    const s = getVsCodeApi().getState() as Record<string, unknown> | undefined;
    return typeof s?.incomingDismissed === 'string' ? s.incomingDismissed : null;
  } catch {
    return null;
  }
}

/** The incoming bar's dismissal, kept in the webview state (survives the view being hidden). */
class IncomingBarState {
  dismissed = $state<string | null>(readDismissed());

  dismiss(s: UpstreamSync): void {
    this.dismissed = incomingKey(s);
    const api = getVsCodeApi();
    const state = (api.getState() as Record<string, unknown> | undefined) ?? {};
    api.setState({ ...state, incomingDismissed: this.dismissed });
  }

  shows(s: UpstreamSync | null): s is UpstreamSync {
    return !!s && s.behind > 0 && this.dismissed !== incomingKey(s);
  }
}

export const incomingBar = new IncomingBarState();

/** What a click on the ↓ chip (or a double-click on the upstream label) will do. */
export function bringInTooltip(s: UpstreamSync): string {
  return s.ahead === 0
    ? t('sync.ffTooltip', { count: s.behind, plural: plural(s.behind), branch: s.branch, upstream: s.upstream })
    : t('sync.divergedTooltip', { behind: s.behind, ahead: s.ahead, branch: s.branch, upstream: s.upstream });
}

export function ffTooltip(s: UpstreamSync): string {
  return t('sync.ffButtonTooltip', { count: s.behind, plural: plural(s.behind), branch: s.branch, upstream: s.upstream });
}

export function mergeTooltip(s: UpstreamSync): string {
  return t('sync.mergeTooltip', { behind: s.behind, ahead: s.ahead, pa: plural(s.ahead), branch: s.branch, upstream: s.upstream });
}

export function rebaseTooltip(s: UpstreamSync): string {
  return t('sync.rebaseTooltip', { behind: s.behind, ahead: s.ahead, pa: plural(s.ahead), branch: s.branch, upstream: s.upstream });
}

/** Fast-forward when the branch is only behind; Merge and Rebase when it has diverged. */
export function bringInItems(s: UpstreamSync, showIncoming?: () => void): MenuItem[] {
  const items: MenuItem[] = s.ahead === 0
    ? [{ label: t('sync.ff', { branch: s.branch, upstream: s.upstream }), icon: 'arrow-down', action: () => integrator.run(s.upstream, 'ff') }]
    : [
      { label: t('sync.merge', { branch: s.branch, upstream: s.upstream }), icon: 'git-merge', action: () => integrator.run(s.upstream, 'merge') },
      { label: t('sync.rebase', { branch: s.branch, upstream: s.upstream }), icon: 'git-pull-request', action: () => integrator.run(s.upstream, 'rebase') },
    ];
  if (showIncoming) items.push(MENU_SEPARATOR, { label: t('sync.showIncoming'), icon: 'eye', action: showIncoming });
  return items;
}

/** Behind only: fast-forward now. Diverged: hand the choice to `openMenu`. */
export function bringIn(s: UpstreamSync, openMenu: (items: MenuItem[]) => void): void {
  if (s.behind === 0) return;
  if (s.ahead === 0) integrator.run(s.upstream, 'ff');
  else openMenu(bringInItems(s));
}

/** Whether `to` is `from` or one of its ancestors, among the loaded commits. */
function reaches(from: string, to: string): boolean {
  const seen = new Set<string>();
  const queue = [from];
  while (queue.length && seen.size < 20000) {
    const hash = queue.pop()!;
    if (hash === to) return true;
    if (seen.has(hash)) continue;
    seen.add(hash);
    const c = commitStore.getCommit(hash);
    if (c) queue.push(...c.parents);
  }
  return false;
}

/** An incoming commit's menu entries: bring the branch up to it. */
export function incomingCommitItems(hash: string): MenuItem[] {
  const s = upstreamSync();
  if (!s) return [];
  const head = commitStore.headHash;
  if (head && reaches(hash, head)) {
    return [{ label: t('sync.ffHere', { branch: s.branch }), icon: 'arrow-down', action: () => integrator.run(hash, 'ff') }];
  }
  return [
    { label: t('sync.mergeHere', { branch: s.branch }), icon: 'git-merge', action: () => integrator.run(hash, 'merge') },
    { label: t('sync.rebaseHere', { branch: s.branch }), icon: 'git-pull-request', action: () => integrator.run(hash, 'rebase') },
  ];
}
