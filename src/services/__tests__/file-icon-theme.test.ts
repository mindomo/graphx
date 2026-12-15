import { describe, it, expect } from 'vitest';
import * as path from 'path';
import { loadFileIconTheme, type IconThemeExtension } from '../file-icon-theme';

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
    [path.join('/u/vsicons', './dist/theme.json')]: svgDoc('user'),
    [path.join('/u/seti', './seti.json')]: fontDoc,
  };
  return {
    iconThemeId: 'vscode-icons',
    extensions: [
      ext('vscode-icons', '/u/vsicons', './dist/theme.json', [{ id: 'markdown', extensions: ['.md'] }]),
      ext('vs-seti', '/u/seti', './seti.json'),
    ],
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

  it('returns null for a font theme that ships no font file', async () => {
    expect(await loadFileIconTheme(deps({ iconThemeId: 'vs-seti' }))).toBeNull();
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

  it('returns null when icons are turned off or the theme is unknown', async () => {
    expect(await loadFileIconTheme(deps({ iconThemeId: null }))).toBeNull();
    expect(await loadFileIconTheme(deps({ iconThemeId: 'missing' }))).toBeNull();
  });

  it('returns null when the theme file cannot be read or parsed', async () => {
    expect(await loadFileIconTheme(deps({ readFile: async () => '{not json' }))).toBeNull();
    expect(await loadFileIconTheme(deps({ readFile: async () => { throw new Error('ENOENT'); } }))).toBeNull();
  });
});
