import { describe, it, expect, beforeEach } from 'vitest';
import { applySettingsMessage } from '../settings-messages';
import { uiStore } from '../stores/ui.svelte';
import { branchStore } from '../stores/branches.svelte';
import { avatarStore } from '../stores/avatars.svelte';

beforeEach(() => {
  uiStore.graphStyle = 'rounded';
  uiStore.loadMoreCount = 50;
});

describe('applySettingsMessage', () => {
  it('mirrors settings into the stores and reports the message as handled', () => {
    expect(applySettingsMessage({ type: 'setGraphStyle', payload: { style: 'angular' } })).toBe(true);
    expect(uiStore.graphStyle).toBe('angular');
    expect(applySettingsMessage({ type: 'setLoadMoreCount', payload: { count: 7 } })).toBe(true);
    expect(uiStore.loadMoreCount).toBe(7);
    expect(applySettingsMessage({ type: 'setHomeDir', payload: { homeDir: '/home/u' } })).toBe(true);
    expect(uiStore.homeDir).toBe('/home/u');
  });

  it('stores branch data', () => {
    const data = { head: { detached: false, hash: 'h' }, branches: [{ name: 'main', current: true, ahead: 0, behind: 0, hash: 'h' }], tags: [], remotes: [], stashes: [], worktrees: [] };
    expect(applySettingsMessage({ type: 'branchData', payload: data })).toBe(true);
    expect(branchStore.branches.map(b => b.name)).toEqual(['main']);
  });

  it('avatarsChanged re-requests every avatar already shown, keeping the old image meanwhile', () => {
    avatarStore.setMode('online');
    avatarStore.receive('ann@x.com', 'data:image/png;base64,OLD');
    globalThis.__postedMessages = [];
    expect(applySettingsMessage({ type: 'avatarsChanged' })).toBe(true);
    const asked = globalThis.__postedMessages.map(m => m.data as { type: string; payload?: { email?: string } });
    expect(asked).toContainEqual({ type: 'getAvatars', payload: { emails: ['ann@x.com'] } });
    expect(avatarStore.url('ann@x.com')).toBe('data:image/png;base64,OLD');
  });

  it('leaves unknown messages to the caller', () => {
    expect(applySettingsMessage({ type: 'logData', payload: {} })).toBe(false);
  });
});
