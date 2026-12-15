import { lazy } from './lazy';

// One chunk for all of them, not one each: they are preloaded together when
// idle anyway (see lazy.ts), and vsce warns above 100 .js files in the package.
const load = () => import('./modal-components');
type ModalComponents = Awaited<ReturnType<typeof load>>;

const modal = <K extends keyof ModalComponents>(name: K) =>
  lazy<ModalComponents[K]>(() => load().then(m => ({ default: m[name] })));

/**
 * The modal dialogs, loaded on first use:
 * `{#await modals.X() then X}<X ... />{/await}`.
 */
export const modals = {
  AddRemoteModal: modal('AddRemoteModal'),
  AddWorktreeModal: modal('AddWorktreeModal'),
  AmendModal: modal('AmendModal'),
  AutosquashCommitModal: modal('AutosquashCommitModal'),
  CheckoutCommitModal: modal('CheckoutCommitModal'),
  CheckoutRemoteModal: modal('CheckoutRemoteModal'),
  CherryPickModal: modal('CherryPickModal'),
  CreateBranchModal: modal('CreateBranchModal'),
  CreateTagModal: modal('CreateTagModal'),
  DeleteBranchModal: modal('DeleteBranchModal'),
  DeleteRemoteBranchModal: modal('DeleteRemoteBranchModal'),
  DeleteRemoteTagModal: modal('DeleteRemoteTagModal'),
  DeleteTagModal: modal('DeleteTagModal'),
  DirtyActionModal: modal('DirtyActionModal'),
  FastForwardModal: modal('FastForwardModal'),
  FetchModal: modal('FetchModal'),
  FlowFinishModal: modal('FlowFinishModal'),
  FlowInitModal: modal('FlowInitModal'),
  FlowStartModal: modal('FlowStartModal'),
  InteractiveRebase: modal('InteractiveRebase'),
  ManageRemotesModal: modal('ManageRemotesModal'),
  MergeBranchModal: modal('MergeBranchModal'),
  NoRemotesErrorModal: modal('NoRemotesErrorModal'),
  PullAfterCheckoutModal: modal('PullAfterCheckoutModal'),
  PullModal: modal('PullModal'),
  PushModal: modal('PushModal'),
  PushTagModal: modal('PushTagModal'),
  RebaseBranchModal: modal('RebaseBranchModal'),
  RebaseTargetModal: modal('RebaseTargetModal'),
  RemoveWorktreeModal: modal('RemoveWorktreeModal'),
  RenameBranchModal: modal('RenameBranchModal'),
  ResetModal: modal('ResetModal'),
  RevertModal: modal('RevertModal'),
  SetUpstreamModal: modal('SetUpstreamModal'),
  SquashModal: modal('SquashModal'),
  StashApplyModal: modal('StashApplyModal'),
  StashDropModal: modal('StashDropModal'),
  StashRenameModal: modal('StashRenameModal'),
  StashRestoreModal: modal('StashRestoreModal'),
  StashSaveModal: modal('StashSaveModal'),
  TagDetailsModal: modal('TagDetailsModal'),
  UserDetailsModal: modal('UserDetailsModal'),
  WorktreeBlockedModal: modal('WorktreeBlockedModal'),
};
