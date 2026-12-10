import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import mainEntry from '../main.ts?raw';
import sidebarEntry from '../sidebar.ts?raw';
import branchesEntry from '../branches.ts?raw';

// The `use:tooltip` bubble is appended to <body>, so only a global stylesheet reaches it. It was
// styled by App.svelte alone, and the sidebar graph and the Branches view showed no tooltips.
// Read from disk: vitest empties CSS imports, even `?raw` ones.
const globalCss = readFileSync(resolve(__dirname, '../styles/global.css'), 'utf8');

describe('tooltip styles', () => {
  it('live in the global stylesheet', () => {
    expect(globalCss).toMatch(/\.vsg-tooltip\s*\{[^}]*position:\s*fixed/);
  });

  it('every webview bundle loads that stylesheet', () => {
    for (const entry of [mainEntry, sidebarEntry, branchesEntry]) {
      expect(entry).toContain("import './styles/global.css';");
    }
  });
});
