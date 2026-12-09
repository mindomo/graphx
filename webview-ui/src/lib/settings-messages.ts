import { uiStore } from './stores/ui.svelte';
import { branchStore } from './stores/branches.svelte';
import { defaultsStore } from './stores/defaults.svelte';
import { graphColorsStore } from './stores/graph-colors.svelte';
import { commitLinkRulesStore } from './stores/commit-link-rules.svelte';
import { avatarStore } from './stores/avatars.svelte';
import { commitStatsStore } from './stores/commit-stats.svelte';
import { dateFormatStore } from './stores/date-format.svelte';
import { signatureStore } from './stores/signatures.svelte';

/**
 * Extension → webview messages that only mirror a setting or cache into a
 * store, handled the same way by every graph host (editor App and sidebar).
 * Returns false for messages it doesn't know, so the caller handles those.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function applySettingsMessage(msg: { type: string; payload?: any }): boolean {
  switch (msg.type) {
    case 'branchData':
      branchStore.setData(msg.payload);
      return true;
    case 'setHomeDir':
      if (msg.payload.homeDir) uiStore.homeDir = msg.payload.homeDir;
      return true;
    case 'setDefaults':
      defaultsStore.set(msg.payload);
      return true;
    case 'setBadgeBarThickness':
      uiStore.badgeBarWidth = msg.payload.width;
      return true;
    case 'setLoadMoreCount':
      uiStore.loadMoreCount = msg.payload.count;
      return true;
    case 'setGraphStyle':
      uiStore.graphStyle = msg.payload.style;
      return true;
    case 'setAutoLoadHistory':
      uiStore.autoLoadHistory = msg.payload.enabled;
      return true;
    case 'setCommitDetailsDefaultTab':
      uiStore.commitDetailsDefaultTab = msg.payload.tab;
      return true;
    case 'setShowReflogCommits':
      uiStore.showReflogCommits = msg.payload.enabled;
      return true;
    case 'setShowSignatureStatus':
      uiStore.showSignatureStatus = msg.payload.enabled;
      return true;
    case 'setAvatarMode':
      avatarStore.setMode(msg.payload.mode);
      return true;
    case 'setDateFormat':
      dateFormatStore.set(msg.payload);
      return true;
    case 'signatureStatuses':
      signatureStore.receive(msg.payload.statuses);
      return true;
    case 'setInteractiveRebaseMode':
      uiStore.interactiveRebaseMode = msg.payload.mode;
      return true;
    case 'setGraphColors':
      graphColorsStore.set(msg.payload.colors);
      return true;
    case 'setCommitLinkRules':
      commitLinkRulesStore.set(msg.payload.rules);
      return true;
    case 'avatarsChanged':
      avatarStore.refreshAll();
      return true;
    case 'commitStats':
      commitStatsStore.receive(msg.payload.hash, msg.payload.stats);
      return true;
    case 'commitFileStats':
      commitStatsStore.receiveFiles(msg.payload.hash, msg.payload.stats);
      return true;
    case 'avatarData':
      for (const { email, dataUri } of msg.payload.avatars) avatarStore.receive(email, dataUri, msg.payload.mode);
      return true;
    default:
      return false;
  }
}
