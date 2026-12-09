import { describe, it, expect, afterEach } from 'vitest';
import { render } from '@testing-library/svelte';
import { tick } from 'svelte';
import Avatar from '../Avatar.svelte';
import { avatarStore } from '../../../lib/stores/avatars.svelte';

describe('Avatar', () => {
  afterEach(() => {
    // Forget what was resolved, so each test starts clean.
    avatarStore.setMode('off');
    avatarStore.setMode('online');
  });

  it('shows the initials while the picture loads, and asks for it', async () => {
    globalThis.__postedMessages = [];
    const { container } = render(Avatar, { email: 'ada@example.com', name: 'Ada Lovelace' });
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('text')?.textContent).toBe('AL');
    await Promise.resolve(); // the requests go out together, after rendering
    expect(globalThis.__postedMessages.some(m => (m.data as { type?: string }).type === 'getAvatars')).toBe(true);
  });

  it('shows the picture once it arrives', async () => {
    const { container } = render(Avatar, { email: 'pic@example.com', name: 'Pic' });
    avatarStore.receive('pic@example.com', 'data:image/png;base64,AAAA');
    await tick();
    expect(container.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,AAAA');
    expect(container.querySelector('text')).toBeNull();
  });

  it('keeps the initials when the person has no picture', async () => {
    const { container } = render(Avatar, { email: 'none@example.com', name: '' });
    avatarStore.receive('none@example.com', null);
    await tick();
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('text')?.textContent).toBe('NO');
  });
});
