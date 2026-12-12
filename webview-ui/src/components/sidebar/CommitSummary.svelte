<script lang="ts">
  /**
   * The open commit's details in the sidebar file panel, under its header.
   * Closed: one line (author, age, short hash); the subject is on the commit's
   * row right above the panel. The whole line opens it (only the hash has a
   * click of its own: it copies the full hash). Open: the subject (a click
   * folds it back), the message body, author (and committer when different),
   * date, full hash, parents (each opens its files) and labels. Open or closed
   * is kept for the next commit (uiPrefs.commitDetailsOpen).
   */
  import { uiPrefs } from '../../lib/stores/uiPrefs.svelte';
  import { commitStore } from '../../lib/stores/commits.svelte';
  import { dateFormatStore } from '../../lib/stores/date-format.svelte';
  import { bodyStore } from '../../lib/stores/bodies.svelte';
  import { shortHash } from '../../lib/utils/hash-abbrev.svelte';
  import { displayName } from '../../lib/utils/github-login';
  import { tooltip } from '../../lib/actions/tooltip';
  import { getVsCodeApi } from '../../lib/vscode-api';
  import { t } from '../../lib/i18n/index.svelte';
  import type { Commit, Ref } from '../../lib/types';
  import Avatar from '../common/Avatar.svelte';
  import PanelIcon from './PanelIcon.svelte';

  let { commit, onOpenCommit }: {
    commit: Commit;
    /** A parent was clicked: show its files instead. */
    onOpenCommit: (hash: string) => void;
  } = $props();

  const vscode = getVsCodeApi();
  const open = $derived(uiPrefs.commitDetailsOpen);
  const author = $derived(displayName(commit.author.name, commit.author.email));
  const committedBySomeoneElse = $derived(commit.committer.name !== commit.author.name || commit.committer.email !== commit.author.email);
  const body = $derived((bodyStore.of(commit) ?? '').trim());
  const labels = $derived(commit.refs.filter(r => r.type !== 'working-dir'));

  // The graph's commits come without their body: fetch it once it shows.
  $effect(() => {
    if (open) bodyStore.load([commit]).catch(() => {});
  });

  function copyHash() {
    vscode.postMessage({ type: 'copyToClipboard', payload: { text: commit.hash } });
  }

  const labelText = (r: Ref) => (r.type === 'remote-branch' && r.remote ? `${r.remote}/${r.name}` : r.name);
</script>

<div class="commit-summary" class:open role="group" aria-label={t('inlineFiles.commitDetails')}>
  {#if !open}
    <div class="line">
      <button
        class="toggle"
        aria-expanded="false"
        aria-label={t('inlineFiles.showMessage')}
        use:tooltip={t('inlineFiles.showMessage')}
        onclick={() => uiPrefs.setCommitDetailsOpen(true)}
      ></button>
      <span class="avatar"><Avatar email={commit.author.email} name={commit.author.name} /></span>
      <span class="author">{author}</span>
      <span class="sep">·</span>
      <span class="age">{dateFormatStore.age(commit.author.date)}</span>
      <span class="sep">·</span>
      <button class="hash" onclick={copyHash} use:tooltip={t('inlineFiles.copyHash')} aria-label={`${t('inlineFiles.copyHash')}: ${commit.hash}`}>
        {commit.abbreviatedHash || shortHash(commit.hash)}<PanelIcon name="copy" />
      </button>
      <span class="spacer"></span>
      <span class="chev"><PanelIcon name="chevronDown" /></span>
    </div>
  {:else}
    <div class="line subject-line">
      <button
        class="toggle"
        aria-expanded="true"
        aria-label={t('inlineFiles.hideMessage')}
        use:tooltip={t('inlineFiles.hideMessage')}
        onclick={() => uiPrefs.setCommitDetailsOpen(false)}
      ></button>
      <span class="subject">{commit.subject}</span>
      <span class="chev"><PanelIcon name="chevronUp" /></span>
    </div>
    {#if body}<p class="body">{body}</p>{/if}
    <dl class="facts">
      <dt>{t('inlineFiles.author')}</dt>
      <dd class="person">
        <span class="avatar"><Avatar email={commit.author.email} name={commit.author.name} /></span>
        <span class="ellipsis" use:tooltip={`${commit.author.name} <${commit.author.email}>`}>{author} · {commit.author.email}</span>
      </dd>
      {#if committedBySomeoneElse}
        <dt>{t('inlineFiles.committer')}</dt>
        <dd class="ellipsis">{displayName(commit.committer.name, commit.committer.email)} · {commit.committer.email}</dd>
      {/if}
      <dt>{t('inlineFiles.date')}</dt>
      <dd>{dateFormatStore.long(commit.author.date)} ({dateFormatStore.relative(commit.author.date)})</dd>
      <dt>{t('inlineFiles.commit')}</dt>
      <dd>
        <button class="hash" onclick={copyHash} use:tooltip={t('inlineFiles.copyHash')} aria-label={`${t('inlineFiles.copyHash')}: ${commit.hash}`}>
          {commit.hash}<PanelIcon name="copy" />
        </button>
      </dd>
      {#if commit.parents.length}
        <dt>{t('inlineFiles.parents')}</dt>
        <dd class="parents">
          {#each commit.parents as parent (parent)}
            {@const p = commitStore.getCommit(parent)}
            <button class="link" onclick={() => onOpenCommit(parent)} use:tooltip={t('inlineFiles.openParent', { hash: shortHash(parent) })}>
              <span class="mono">{shortHash(parent)}</span>{#if p}<span class="ellipsis">{p.subject}</span>{/if}
            </button>
          {/each}
        </dd>
      {/if}
      {#if labels.length}
        <dt>{t('inlineFiles.labels')}</dt>
        <dd class="labels">
          {#each labels as r (`${r.type}:${r.remote ?? ''}:${r.name}`)}
            <span class="label" class:head={r.type === 'head'} class:tag={r.type === 'tag'}>{labelText(r)}</span>
          {/each}
        </dd>
      {/if}
    </dl>
  {/if}
</div>

<style>
  .commit-summary {
    font-size: 11px;
    color: var(--vscode-descriptionForeground);
    border-bottom: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.2));
  }

  /* One clickable line: the toggle covers it; only the hash takes its own clicks. */
  .line {
    position: relative;
    display: flex;
    align-items: center;
    gap: 6px;
    height: 24px;
    padding: 0 4px 0 10px;
  }
  .line > :not(.toggle, .hash) { pointer-events: none; }
  .line:hover { background: var(--vscode-list-hoverBackground, rgba(255, 255, 255, 0.04)); }
  .line:hover .chev { background: var(--vscode-toolbar-hoverBackground, rgba(255, 255, 255, 0.1)); }
  .toggle {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    padding: 0;
    border: 0;
    background: transparent;
    cursor: pointer;
  }
  .toggle:focus-visible { outline: 1px solid var(--vscode-focusBorder, #007fd4); outline-offset: -1px; }

  .subject-line { align-items: flex-start; height: auto; min-height: 24px; padding-top: 3px; padding-bottom: 3px; box-sizing: border-box; }
  .subject {
    flex: 1;
    min-width: 0;
    padding-top: 2px;
    font-size: 12px;
    font-weight: 600;
    line-height: 1.4;
    color: var(--vscode-foreground);
    overflow-wrap: anywhere;
  }

  .avatar {
    flex-shrink: 0;
    display: inline-block;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    overflow: hidden;
  }
  .author { color: var(--vscode-foreground); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
  .sep, .age { flex-shrink: 0; white-space: nowrap; }
  .spacer { flex: 1; }
  .chev {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    border-radius: 3px;
    color: var(--vscode-icon-foreground, var(--vscode-foreground));
  }

  .hash {
    position: relative;
    z-index: 1;
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 0 2px;
    border: 0;
    border-radius: 3px;
    background: transparent;
    color: var(--vscode-foreground);
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: 11px;
    cursor: pointer;
  }
  .hash:hover { background: var(--vscode-toolbar-hoverBackground, rgba(255, 255, 255, 0.1)); }
  .hash :global(.panel-icon) { width: 12px; height: 12px; }

  .body {
    margin: 0;
    padding: 0 10px 6px;
    max-height: 160px;
    overflow-y: auto;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    font-size: 12px;
    line-height: 1.45;
    color: var(--vscode-foreground);
  }

  .facts {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    gap: 3px 8px;
    margin: 0;
    padding: 0 10px 8px;
    line-height: 16px;
  }
  dt { color: var(--vscode-descriptionForeground); }
  dd { margin: 0; min-width: 0; color: var(--vscode-foreground); }
  .facts .hash { padding: 0; }
  .person { display: flex; align-items: center; gap: 6px; }
  .ellipsis { display: block; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .parents { display: flex; flex-direction: column; gap: 2px; }
  .link {
    display: flex;
    gap: 6px;
    min-width: 0;
    max-width: 100%;
    padding: 0;
    border: 0;
    background: transparent;
    font: inherit;
    color: var(--vscode-textLink-foreground, #4daafc);
    text-align: left;
    cursor: pointer;
  }
  .link:hover { text-decoration: underline; }
  .mono { flex-shrink: 0; font-family: var(--vscode-editor-font-family, monospace); }
  .labels { display: flex; flex-wrap: wrap; gap: 4px; }
  .label {
    padding: 0 5px;
    border-radius: 3px;
    background: var(--vscode-badge-background, #4d4d4d);
    color: var(--vscode-badge-foreground, #fff);
    line-height: 16px;
  }
  .label.head { background: var(--vscode-button-background, #0e639c); color: var(--vscode-button-foreground, #fff); }
</style>
