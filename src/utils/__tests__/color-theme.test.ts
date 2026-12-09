import { describe, it, expect } from 'vitest';
import { join } from 'path';
import { findColorTheme, loadColorTheme } from '../color-theme';

const ext = (root: string, themes: unknown[]) => ({ extensionPath: root, packageJSON: { contributes: { themes } } });

describe('findColorTheme', () => {
  const exts = [
    ext('/b', [{ id: 'Dark Modern', label: '%darkModern%', uiTheme: 'vs-dark', path: './themes/dark_modern.json' }]),
    ext('/u', [{ label: 'Dark Charcoal Theme', uiTheme: 'vs-dark', path: './charcoal.json' }]),
    ext('/l', [{ id: 'Quiet', label: 'Quiet Light', uiTheme: 'vs', path: './q.json' }]),
  ];

  it('matches workbench.colorTheme by id, then by label', () => {
    expect(findColorTheme('Dark Modern', exts)).toEqual({ manifest: join('/b/themes/dark_modern.json'), type: 'dark' });
    expect(findColorTheme('Dark Charcoal Theme', exts)).toEqual({ manifest: join('/u/charcoal.json'), type: 'dark' });
  });

  it('accepts legacy "Default ..." setting values for built-in themes', () => {
    expect(findColorTheme('Default Dark Modern', exts)!.manifest).toBe(join('/b/themes/dark_modern.json'));
  });

  it('maps uiTheme to light/dark and returns null when not found', () => {
    expect(findColorTheme('Quiet', exts)!.type).toBe('light');
    expect(findColorTheme('Nope', exts)).toBeNull();
    expect(findColorTheme(undefined, exts)).toBeNull();
  });
});

describe('loadColorTheme', () => {
  const files: Record<string, string> = {
    '/t/child.json': `{
      // comments are allowed in VS Code theme files
      "name": "Child",
      "include": "./base.json",
      "colors": { "editor.foreground": "#ffffff", },
      "tokenColors": [{ "scope": "keyword", "settings": { "foreground": "#ff0000" } }],
    }`,
    '/t/base.json': JSON.stringify({
      colors: { 'editor.foreground': '#000000', 'editor.background': '#111111' },
      tokenColors: [{ scope: 'string', settings: { foreground: '#00ff00' } }],
    }),
    '/t/tm.json': JSON.stringify({ name: 'Tm', tokenColors: './x.tmTheme' }),
    '/t/split.json': JSON.stringify({ name: 'Split', tokenColors: './tokens.json' }),
    '/t/tokens.json': JSON.stringify({ tokenColors: [{ scope: 'comment', settings: { foreground: '#888888' } }] }),
  };
  // The loader resolves paths, which on Windows adds a drive and backslashes.
  const key = (p: string) => p.replace(/^[A-Za-z]:/, '').replace(/\\/g, '/');
  const read = async (p: string) => { const k = key(p); if (!(k in files)) throw new Error('ENOENT'); return files[k]; };

  it('merges included themes, child last, and parses JSONC', async () => {
    const t = (await loadColorTheme('/t/child.json', 'dark', read))!;
    expect(t.type).toBe('dark');
    expect(t.colors).toEqual({ 'editor.foreground': '#ffffff', 'editor.background': '#111111' });
    expect(t.tokenColors.map(c => (c as { scope: string }).scope)).toEqual(['string', 'keyword']);
  });

  it('reads tokenColors from a separate JSON file', async () => {
    const t = (await loadColorTheme('/t/split.json', 'light', read))!;
    expect(t.tokenColors).toHaveLength(1);
  });

  it('returns null for .tmTheme token colors or unreadable files', async () => {
    expect(await loadColorTheme('/t/tm.json', 'dark', read)).toBeNull();
    expect(await loadColorTheme('/t/missing.json', 'dark', read)).toBeNull();
  });
});
