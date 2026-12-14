<script lang="ts">
  import { onMount } from 'svelte';
  import Modal from '../common/Modal.svelte';
  import RemoteMergeStatus from './RemoteMergeStatus.svelte';
  import { t } from '../../lib/i18n/index.svelte';
  import { isSafeToDelete, loadRemoteMergeState } from '../../lib/utils/remote-merge-state';
  import type { RemoteBranchMergeState } from '@shared/model/git';

  interface Props {
    remote: string;
    branchName: string;
    onClose: () => void;
    /** `force`: delete even though it isn't (known to be) merged. */
    onDelete: (force: boolean) => void;
  }

  let { remote, branchName, onClose, onDelete }: Props = $props();
  let mergeState = $state<RemoteBranchMergeState | null>(null);
  let force = $state(false);
  const safe = $derived(isSafeToDelete(mergeState));

  onMount(() => loadRemoteMergeState(remote, branchName, s => { mergeState = s; }));
</script>

<Modal title={t('deleteRemoteBranch.title')} {onClose}>
  <p class="modal-desc">{@html t('deleteRemoteBranch.confirm', { name: `${remote}/${branchName}` })}</p>
  <RemoteMergeStatus name={`${remote}/${branchName}`} {remote} state={mergeState} />
  {#if mergeState && !safe}
    <div class="modal-form-group">
      <label class="modal-checkbox modal-checkbox--danger">
        <input type="checkbox" bind:checked={force} />
        <span>{t('deleteRemoteBranch.force')}</span>
      </label>
    </div>
  {/if}
  <div class="form-actions">
    <button onclick={onClose}>{t('common.cancel')}</button>
    <button class="danger-btn" disabled={!mergeState || (!safe && !force)} onclick={() => onDelete(!safe)}>{t('sidebar.delete')}</button>
  </div>
</Modal>
