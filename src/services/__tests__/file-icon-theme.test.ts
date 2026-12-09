import { describe, it, expect } from 'vitest';
import * as path from 'path';
import { loadFileIconTheme, type IconThemeExtension } from '../file-icon-theme';

const BUNDLED_ROOT = '/ext/node_modules/material-icon-theme';
const BUNDLED_MANIFEST = path.join(BUNDLED_ROOT, 'dist', 'material-icons.json');

const svgDoc = (name: string) => JSON.stringify({ iconDefinitions: { file: { iconPath: `./${name}.svg` } }, file: 'file' });
const fontDoc = JSON.stringify({ fonts: [{ id: 'seti' }], iconDefinitions: { file: { fontCharacter: '\\E001' } }, file: 'file' });

function ext(
  id: string, root: string, themePath: string,
  languages: Array<{ id: string; extensions?: string[]; filenames?: string[] }> = [],
): IconThemeExtension {
  return { extensionPath: root, packageJSON: { contributes: { iconThemes: [{ id, path: themePath }], languages } } };
}

function deps(over: Partial<Parameters<typeof loadFileIconTheme>[0]> = {}) {
  const files: Record<string, string> = {
    [BUNDLED_MANIFEST]: svgDoc('bundled'),
    [path.join('/u/vsicons', './dist/theme.json')]: svgDoc('user'),
    [path.join('/u/seti', './seti.json')]: fontDoc,
  };
  return {
    iconThemeId: 'vscode-icons',
    extensions: [
      ext('vscode-icons', '/u/vsicons', './dist/theme.json', [{ id: 'markdown', extensions: ['.md'] }]),
      ext('vs-seti', '/u/seti', './seti.json'),
    ],
    bundledRoot: BUNDLED_ROOT,
    bundledManifest: BUNDLED_MANIFEST,
    readFile: async (p: string) => {
      if (!(p in files)) throw new Error(`ENOENT ${p}`);
      return files[p];
    },
    toUri: (abs: string) => `uri:${abs}`,
    ...over,
  };
}

describe('loadFileIconTheme', () => {
  it('uses the active SVG icon theme from the extension that contributes it', async () => {
    const r = (await loadFileIconTheme(deps()))!;
    expect(r.resourceRoot).toBe('/u/vsicons');
    expect(r.theme.iconUris.file).toBe(`uri:${path.resolve('/u/vsicons/dist', './user.svg')}`);
    expect(r.theme.languageByExtension.md).toBe('markdown');
  });

  it('falls back to the bundled theme for a font theme that ships no font file', async () => {
    const r = (await loadFileIconTheme(deps({ iconThemeId: 'vs-seti' })))!;
    expect(r.resourceRoot).toBe(BUNDLED_ROOT);
    expect(r.theme.iconUris.file).toContain('bundled.svg');
  });

  it('uses a font theme (Seti) that ships its font: glyphs plus the font as a webview URI', async () => {
    // Keys built with path.join, as the loader builds them, so this holds on Windows too.
    const manifest = path.join('/u/seti2', './icons/seti.json');
    const doc = JSON.stringify({
      fonts: [{ id: 'seti', src: [{ path: './seti.woff', format: 'woff' }], size: '150%' }],
      iconDefinitions: { file: { fontCharacter: '\\E001', fontColor: '#abc' } },
      file: 'file',
    });
    const base = deps();
    const r = (await loadFileIconTheme({
      ...base,
      iconThemeId: 'vs-seti2',
      extensions: [...base.extensions, ext('vs-seti2', '/u/seti2', './icons/seti.json')],
      readFile: async (p: string) => (p === manifest ? doc : base.readFile(p)),
    }))!;
    expect(r.resourceRoot).toBe('/u/seti2');
    expect(r.theme.iconGlyphs?.file).toEqual({ char: '', font: 'seti', color: '#abc' });
    expect(r.theme.fonts?.[0].src[0].uri).toBe(`uri:${path.resolve(path.dirname(manifest), './seti.woff')}`);
  });

  it('falls back to the bundled theme when icons are turned off or the theme is unknown', async () => {
    expect((await loadFileIconTheme(deps({ iconThemeId: null })))!.resourceRoot).toBe(BUNDLED_ROOT);
    expect((await loadFileIconTheme(deps({ iconThemeId: 'missing' })))!.resourceRoot).toBe(BUNDLED_ROOT);
  });

  it('falls back to the bundled theme when the user theme file cannot be read or parsed', async () => {
    const base = deps();
    const r = (await loadFileIconTheme({
      ...base,
      readFile: async (p: string) => (p === path.join('/u/vsicons', './dist/theme.json') ? '{not json' : base.readFile(p)),
    }))!;
    expect(r.resourceRoot).toBe(BUNDLED_ROOT);
  });

  it('returns null when even the bundled theme is unavailable', async () => {
    const r = await loadFileIconTheme(deps({ iconThemeId: null, readFile: async () => { throw new Error('ENOENT'); } }));
    expect(r).toBeNull();
  });
});
