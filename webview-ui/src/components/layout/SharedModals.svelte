<script lang="ts">
  /**
   * The modal dialogs a graph can open, shared by the editor graph (App) and
   * the sidebar graph (SidebarApp): everything driven by modalStore, plus the
   * few the extension opens directly (`showModal`, `tagDetailsData`).
   */
  import { onMount } from 'svelte';
  import { getVsCodeApi } from '../../lib/vscode-api';
  import { branchStore } from '../../lib/stores/branches.svelte';
  import { uiStore } from '../../lib/stores/ui.svelte';
  import { modalStore } from '../../lib/stores/modals.svelte';
  import { t } from '../../lib/i18n/index.svelte';
  import { dragRebaseMessage, dragMergeMessage } from '../../lib/utils/dragDrop';
  import type { FlowConfig } from '../../lib/types';
  import AddWorktreeModal from '../modals/AddWorktreeModal.svelte';
  import AmendModal from '../modals/AmendModal.svelte';
  import CheckoutRemoteModal from '../modals/CheckoutRemoteModal.svelte';
  import CreateBranchModal from '../modals/CreateBranchModal.svelte';
  import CreateTagModal from '../modals/CreateTagModal.svelte';
  import DeleteBranchModal from '../modals/DeleteBranchModal.svelte';
  import DeleteRemoteBranchModal from '../modals/DeleteRemoteBranchModal.svelte';
  import DeleteRemoteTagModal from '../modals/DeleteRemoteTagModal.svelte';
  import DeleteTagModal from '../modals/DeleteTagModal.svelte';
  import DirtyActionModal from '../modals/DirtyActionModal.svelte';
  import FetchModal from '../modals/FetchModal.svelte';
  import FlowFinishModal from '../modals/FlowFinishModal.svelte';
  import FlowInitModal from '../modals/FlowInitModal.svelte';
  import FlowStartModal from '../modals/FlowStartModal.svelte';
  import ManageRemotesModal from '../modals/ManageRemotesModal.svelte';
  import MergeBranchModal from '../modals/MergeBranchModal.svelte';
  import PullModal from '../modals/PullModal.svelte';
  import PushModal from '../modals/PushModal.svelte';
  import PushTagModal from '../modals/PushTagModal.svelte';
  import RemoveWorktreeModal from '../modals/RemoveWorktreeModal.svelte';
  import RenameBranchModal from '../modals/RenameBranchModal.svelte';
  import SetUpstreamModal from '../modals/SetUpstreamModal.svelte';
  import StashApplyModal from '../modals/StashApplyModal.svelte';
  import StashDropModal from '../modals/StashDropModal.svelte';
  import StashRenameModal from '../modals/StashRenameModal.svelte';
  import StashRestoreModal from '../modals/StashRestoreModal.svelte';
  import StashSaveModal from '../modals/StashSaveModal.svelte';
  import TagDetailsModal from '../modals/TagDetailsModal.svelte';
  import UserDetailsModal from '../modals/UserDetailsModal.svelte';

  const vscode = getVsCodeApi();

  let flowConfig = $state<FlowConfig | null>(null);
  // Modals the extension opens directly (sidebar commands) rather than via modalStore.
  let showStashDropModal = $state(false);
  let stashDropIndex = $state(0);
  let stashDropMessage = $state('');
  let showDeleteRemoteTagModal = $state(false);
  let deleteRemoteTagName = $state('');
  let showAddWorktreeModal = $state(false);
  let addWorktreeDefaultPath = $state('');
  let addWorktreeStartPoint = $state<string | undefined>(undefined);
  let tagDetails = $state<{ name: string; hash: string; message?: string; isAnnotated: boolean } | null>(null);

  onMount(() => {
    function handleMessage(event: MessageEvent) {
      const msg = event.data;
      switch (msg?.type) {
        case 'tagDetailsData':
          tagDetails = msg.payload;
          break;
        case 'flowStatus':
          flowConfig = msg.payload.config;
          break;
        case 'showModal':
          if (msg.payload.modal === 'deleteBranch') {
            modalStore.openDeleteBranch(msg.payload.branchName);
          } else if (msg.payload.modal === 'deleteTag') {
            modalStore.openDeleteTag(msg.payload.tagName);
          } else if (msg.payload.modal === 'stashDrop') {
            stashDropIndex = msg.payload.index;
            stashDropMessage = msg.payload.message;
            showStashDropModal = true;
          } else if (msg.payload.modal === 'stashPop') {
            modalStore.openStashApply(msg.payload.index, msg.payload.message, true);
          } else if (msg.payload.modal === 'renameBranch') {
            modalStore.openRenameBranch(msg.payload.branchName);
          } else if (msg.payload.modal === 'mergeBranch') {
            modalStore.openMerge(msg.payload.branchName, branchStore.currentBranch?.name ?? 'HEAD');
          } else if (msg.payload.modal === 'createBranch') {
            modalStore.openCreateBranch('HEAD');
          } else if (msg.payload.modal === 'createTag') {
            modalStore.openCreateTag('HEAD');
          } else if (msg.payload.modal === 'stashSave') {
            modalStore.openStashSave();
          } else if (msg.payload.modal === 'checkoutRemote') {
            modalStore.openCheckoutRemote(msg.payload.remoteName, msg.payload.localName);
          } else if (msg.payload.modal === 'deleteRemoteTag') {
            deleteRemoteTagName = msg.payload.tagName;
            showDeleteRemoteTagModal = true;
          } else if (msg.payload.modal === 'deleteRemoteBranch') {
            modalStore.openDeleteRemoteBranch(msg.payload.remote, msg.payload.name);
          } else if (msg.payload.modal === 'removeWorktree') {
            modalStore.openRemoveWorktree(msg.payload.path, msg.payload.branch);
          } else if (msg.payload.modal === 'addWorktree') {
            addWorktreeDefaultPath = msg.payload.defaultPath;
            addWorktreeStartPoint = msg.payload.startPoint;
            showAddWorktreeModal = true;
          } else if (msg.payload.modal === 'fetch') {
            modalStore.openFetch();
          } else if (msg.payload.modal === 'pull') {
            modalStore.openPull();
          } else if (msg.payload.modal === 'push') {
            modalStore.openPush();
          } else if (msg.payload.modal === 'manageRemotes') {
            modalStore.openManageRemotes();
          }
          break;
      }
    }
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  });
</script>

{#if modalStore.deleteBranch.show}
  <DeleteBranchModal
    branchName={modalStore.deleteBranch.name}
    onClose={() => { modalStore.closeDeleteBranch(); }}
    onDelete={(force, deleteWorktreePath, deleteRemote) => { const name = modalStore.deleteBranch.name; modalStore.closeDeleteBranch(); vscode.postMessage({ type: 'deleteBranch', payload: { name, force, worktreePath: deleteWorktreePath, deleteRemote } }); }}
  />
{/if}

{#if modalStore.deleteTag.show}
  <DeleteTagModal
    tagName={modalStore.deleteTag.name}
    hasRemote={branchStore.remotes.length > 0}
    onClose={() => { modalStore.closeDeleteTag(); }}
    onDelete={(deleteRemote) => { const name = modalStore.deleteTag.name; modalStore.closeDeleteTag(); vscode.postMessage({ type: 'deleteTag', payload: { name } }); if (deleteRemote) vscode.postMessage({ type: 'deleteRemoteTag', payload: { name } }); }}
  />
{/if}

{#if showStashDropModal}
  <StashDropModal
    message={stashDropMessage}
    onClose={() => { showStashDropModal = false; }}
    onDrop={() => { showStashDropModal = false; vscode.postMessage({ type: 'stashDrop', payload: { index: stashDropIndex } }); }}
  />
{/if}

{#if modalStore.stashApply.show}
  <StashApplyModal
    index={modalStore.stashApply.index}
    message={modalStore.stashApply.message}
    drop={modalStore.stashApply.drop}
    targetBranch={branchStore.currentBranch?.name ?? 'current branch'}
    onClose={() => { modalStore.closeStashApply(); }}
    onApply={() => { const { index, drop } = modalStore.stashApply; modalStore.closeStashApply(); vscode.postMessage({ type: 'stashApply', payload: { index, drop } }); }}
  />
{/if}

{#if modalStore.stashRestore.show}
  <StashRestoreModal
    index={modalStore.stashRestore.index}
    message={modalStore.stashRestore.message}
    paths={modalStore.stashRestore.paths}
    onClose={() => { modalStore.closeStashRestore(); }}
    onRestore={() => { const { index, paths } = modalStore.stashRestore; const plainPaths = [...paths]; modalStore.closeStashRestore(); vscode.postMessage({ type: 'restoreStashFiles', payload: { index, paths: plainPaths } }); }}
  />
{/if}

{#if modalStore.renameBranch.show}
  <RenameBranchModal
    oldName={modalStore.renameBranch.oldName}
    onClose={() => { modalStore.closeRenameBranch(); }}
    onRename={(newName) => { const oldName = modalStore.renameBranch.oldName; modalStore.closeRenameBranch(); vscode.postMessage({ type: 'renameBranch', payload: { oldName, newName } }); }}
  />
{/if}

{#if modalStore.stashRename.show}
  <StashRenameModal
    index={modalStore.stashRename.index}
    initialMessage={modalStore.stashRename.message}
    onClose={() => { modalStore.closeStashRename(); }}
    onRename={(message) => { const index = modalStore.stashRename.index; modalStore.closeStashRename(); vscode.postMessage({ type: 'stashRename', payload: { index, message } }); }}
  />
{/if}

{#if modalStore.merge.show}
  <MergeBranchModal
    source={modalStore.merge.source}
    target={modalStore.merge.target}
    canDeleteSource={branchStore.localBranches.some(b => b.name === modalStore.merge.source) && modalStore.merge.source !== branchStore.currentBranch?.name}
    onClose={() => { modalStore.closeMerge(); }}
    onMerge={(options) => { const branch = modalStore.merge.source; modalStore.closeMerge(); vscode.postMessage({ type: 'merge', payload: { branch, ...options } }); }}
  />
{/if}

{#if modalStore.createBranch.show}
  <CreateBranchModal
    startPoint={modalStore.createBranch.startPoint}
    subject={modalStore.createBranch.subject}
    onClose={() => { modalStore.closeCreateBranch(); }}
    onCreate={(name, startPoint, checkout, publish) => { modalStore.closeCreateBranch(); vscode.postMessage({ type: 'createBranch', payload: { name, startPoint, checkout, publish } }); }}
  />
{/if}

{#if modalStore.createTag.show}
  <CreateTagModal
    startPoint={modalStore.createTag.ref}
    subject={modalStore.createTag.subject}
    onClose={() => { modalStore.closeCreateTag(); }}
    onCreate={(name, message, startPoint, push) => { modalStore.closeCreateTag(); vscode.postMessage({ type: 'createTag', payload: { name, ref: startPoint, message: message || undefined } }); if (push) vscode.postMessage({ type: 'pushTag', payload: { name } }); }}
  />
{/if}

{#if modalStore.stashSave.show}
  <StashSaveModal
    onClose={() => { modalStore.closeStashSave(); }}
    onSave={(message, includeUntracked, keepIndex) => { modalStore.closeStashSave(); vscode.postMessage({ type: 'stashSave', payload: { message: message || undefined, includeUntracked, keepIndex } }); }}
  />
{/if}

{#if modalStore.amend.show}
  <AmendModal
    hash={modalStore.amend.hash}
    subject={modalStore.amend.subject}
    message={modalStore.amend.message}
    isPushed={modalStore.amend.isPushed}
    onClose={() => { modalStore.closeAmend(); }}
    onAmend={(opts) => { modalStore.closeAmend(); vscode.postMessage({ type: 'amendCommit', payload: opts }); }}
  />
{/if}

{#if modalStore.checkoutRemote.show}
  <CheckoutRemoteModal
    remoteName={modalStore.checkoutRemote.remoteName}
    defaultLocalName={modalStore.checkoutRemote.localName}
    dirty={modalStore.checkoutRemote.dirty}
    onClose={() => { modalStore.closeCheckoutRemote(); }}
    onCheckout={(localName, dirtyOption) => {
      const remote = modalStore.checkoutRemote.remoteName;
      const existingPayload = modalStore.checkoutRemote.dirtyPayload;
      const wasDirty = modalStore.checkoutRemote.dirty;
      modalStore.closeCheckoutRemote();
      const dp = Object.keys(existingPayload).length > 0 ? existingPayload
        : !wasDirty ? {}
        : dirtyOption === 'keep' ? { merge: true }
        : dirtyOption === 'stash' ? { stash: true, stashUntracked: true }
        : dirtyOption === 'discard' ? { force: true, clean: true }
        : {};
      vscode.postMessage({ type: 'createBranch', payload: { name: localName, startPoint: remote, checkout: true, ...dp } });
    }}
  />
{/if}

{#if modalStore.setUpstream.show}
  <SetUpstreamModal
    branchName={modalStore.setUpstream.branchName}
    currentUpstream={modalStore.setUpstream.currentUpstream}
    onClose={() => { modalStore.closeSetUpstream(); }}
    onSet={(remote, remoteBranch, createRemote) => { const branch = modalStore.setUpstream.branchName; modalStore.closeSetUpstream(); vscode.postMessage({ type: 'setUpstream', payload: { branch, remote, remoteBranch, createRemote } }); }}
  />
{/if}

{#if modalStore.pushTag.show}
  <PushTagModal
    tagName={modalStore.pushTag.tagName}
    remotes={branchStore.remotes}
    initialRemote={modalStore.pushTag.remote}
    onClose={() => { modalStore.closePushTag(); }}
    onPush={(remote) => { const name = modalStore.pushTag.tagName; modalStore.closePushTag(); vscode.postMessage({ type: 'pushTag', payload: { name, remote } }); }}
  />
{/if}

{#if tagDetails}
  <TagDetailsModal
    name={tagDetails.name}
    message={tagDetails.message}
    onClose={() => { tagDetails = null; }}
  />
{/if}

{#if showDeleteRemoteTagModal}
  <DeleteRemoteTagModal
    tagName={deleteRemoteTagName}
    onClose={() => { showDeleteRemoteTagModal = false; }}
    onDelete={() => { showDeleteRemoteTagModal = false; vscode.postMessage({ type: 'deleteRemoteTag', payload: { name: deleteRemoteTagName } }); }}
  />
{/if}

{#if showAddWorktreeModal}
  <AddWorktreeModal
    defaultPath={addWorktreeDefaultPath}
    startPoint={addWorktreeStartPoint}
    onClose={() => { showAddWorktreeModal = false; }}
    onAdd={(path, branch, newBranch) => { showAddWorktreeModal = false; vscode.postMessage({ type: 'worktreeAdd', payload: { path, branch, newBranch } }); }}
  />
{/if}

{#if modalStore.dragAction}
  <DirtyActionModal
    title={t('dirtyAction.title')}
    confirmLabel={t('dirtyAction.continue')}
    onConfirm={(dirty) => {
      const d = modalStore.dragAction!;
      modalStore.closeDragAction();
      vscode.postMessage(d.op === 'rebase'
        ? dragRebaseMessage(d.source, d.target, dirty)
        : dragMergeMessage(d.source, d.target, dirty));
    }}
    onClose={() => { modalStore.closeDragAction(); }}
  />
{/if}

{#if modalStore.deleteRemoteBranch.show}
  <DeleteRemoteBranchModal
    remote={modalStore.deleteRemoteBranch.remote}
    branchName={modalStore.deleteRemoteBranch.name}
    onClose={() => { modalStore.closeDeleteRemoteBranch(); }}
    onDelete={() => { const { remote, name } = modalStore.deleteRemoteBranch; modalStore.closeDeleteRemoteBranch(); vscode.postMessage({ type: 'deleteRemoteBranch', payload: { remote, name } }); }}
  />
{/if}

{#if modalStore.removeWorktree.show}
  <RemoveWorktreeModal
    path={modalStore.removeWorktree.path}
    branch={modalStore.removeWorktree.branch}
    onClose={() => { modalStore.closeRemoveWorktree(); }}
    onRemove={(deleteBranch) => { const { path, branch } = modalStore.removeWorktree; modalStore.closeRemoveWorktree(); vscode.postMessage({ type: 'worktreeRemove', payload: { path, deleteBranch: deleteBranch ? branch : undefined } }); }}
  />
{/if}

{#if modalStore.flowInit.show}
  <FlowInitModal
    onClose={() => { modalStore.closeFlowInit(); }}
    onInit={(options) => {
      modalStore.closeFlowInit();
      vscode.postMessage({ type: 'flowInit', payload: options });
    }}
  />
{/if}

{#if modalStore.flowStart.show && flowConfig}
  {@const flowType = modalStore.flowStart.flowType}
  {@const prefix = flowType === 'feature' ? flowConfig.featurePrefix : flowType === 'release' ? flowConfig.releasePrefix : flowConfig.hotfixPrefix}
  {@const baseBranch = flowType === 'hotfix' ? flowConfig.productionBranch : flowConfig.developBranch}
  <FlowStartModal
    {flowType}
    {prefix}
    {baseBranch}
    onClose={() => { modalStore.closeFlowStart(); }}
    onStart={(name) => {
      const ft = flowType;
      modalStore.closeFlowStart();
      vscode.postMessage({ type: 'flowAction', payload: { flowType: ft, action: 'start', name } });
    }}
  />
{/if}

{#if modalStore.fetch.show}
  <FetchModal
    remotes={branchStore.remotes}
    initialRemote={modalStore.fetch.remote}
    onClose={() => { modalStore.closeFetch(); }}
    onFetch={(remote) => {
      modalStore.closeFetch();
      uiStore.operating = 'fetch';
      vscode.postMessage({ type: 'fetch', payload: { remote, prune: true } });
    }}
  />
{/if}

{#if modalStore.pull.show}
  <PullModal
    upstream={branchStore.currentBranch?.upstream ?? 'origin'}
    currentBranch={branchStore.currentBranch?.name ?? 'current branch'}
    onClose={() => { modalStore.closePull(); }}
    onPull={({ rebase, stash }) => {
      modalStore.closePull();
      uiStore.operating = 'pull';
      vscode.postMessage({ type: 'pull', payload: { rebase, stash } });
    }}
  />
{/if}

{#if modalStore.push.show}
  {@const hasUpstream = !!branchStore.currentBranch?.upstream && !branchStore.currentBranch?.upstreamGone}
  {@const pushBranchName = branchStore.currentBranch?.name ?? 'branch'}
  <PushModal
    branchName={pushBranchName}
    {hasUpstream}
    upstream={branchStore.currentBranch?.upstream ?? ''}
    remotes={branchStore.remotes}
    remoteBranches={branchStore.remoteBranches.map(b => b.name)}
    initialRemote={modalStore.push.remote}
    commit={modalStore.push.commit}
    onClose={() => { modalStore.closePush(); }}
    onPush={({ forceMode, setUpstream, remote, allTags, toUpstream }) => {
      const force = forceMode === 'none' ? undefined : forceMode;
      // Pushing to the tracked upstream stays a bare `git push` (git resolves
      // the target); any other remote gets an explicit remote + refspec (#68).
      const remoteArg = toUpstream ? undefined : remote;
      const branchArg = toUpstream ? undefined : pushBranchName;
      const commitArg = modalStore.push.commit?.hash;
      modalStore.closePush();
      uiStore.operating = 'push';
      vscode.postMessage({ type: 'push', payload: commitArg
        // Push up to here: only the remote matters; the backend targets the current branch.
        ? { commit: commitArg, remote: remoteArg, force }
        : { remote: remoteArg, branch: branchArg, force, setUpstream: !toUpstream && setUpstream } });
      if (allTags) vscode.postMessage({ type: 'pushAllTags', payload: { remote } });
    }}
  />
{/if}

{#if modalStore.manageRemotes.show}
  <ManageRemotesModal
    remotes={branchStore.remotes}
    onClose={() => { modalStore.closeManageRemotes(); }}
    onAdd={(name, url) => { vscode.postMessage({ type: 'addRemote', payload: { name, url } }); }}
    onRemove={(name) => { vscode.postMessage({ type: 'removeRemote', payload: { name } }); }}
    onSetUrl={(name, url) => { vscode.postMessage({ type: 'setRemoteUrl', payload: { name, url } }); }}
    onOpenInBrowser={(name) => { vscode.postMessage({ type: 'openRemoteInBrowser', payload: { remote: name } }); }}
  />
{/if}

{#if modalStore.userDetails.show}
  <UserDetailsModal
    onClose={() => { modalStore.closeUserDetails(); }}
    onSave={(scope, name, email) => { vscode.postMessage({ type: 'setUserDetails', payload: { scope, name, email } }); }}
    onRemove={(scope) => { vscode.postMessage({ type: 'removeUserDetails', payload: { scope } }); }}
  />
{/if}

{#if modalStore.flowFinish.show && flowConfig}
  <FlowFinishModal
    flowType={modalStore.flowFinish.flowType}
    branchName={modalStore.flowFinish.branchName}
    config={flowConfig}
    onClose={() => { modalStore.closeFlowFinish(); }}
    onFinish={() => {
      const ft = modalStore.flowFinish.flowType;
      const bn = modalStore.flowFinish.branchName;
      const prefix = ft === 'feature' ? flowConfig!.featurePrefix : ft === 'release' ? flowConfig!.releasePrefix : flowConfig!.hotfixPrefix;
      const name = bn.replace(prefix, '');
      modalStore.closeFlowFinish();
      vscode.postMessage({ type: 'flowAction', payload: { flowType: ft, action: 'finish', name } });
    }}
  />
{/if}
