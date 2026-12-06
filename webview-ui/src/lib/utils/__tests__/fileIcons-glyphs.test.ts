import { describe, it, expect } from 'vitest';
import {
  resolveFileThemeIcon,
  resolveFolderThemeIcon,
  iconFontFaces,
  iconFontFamily,
  type FileIconTheme,
} from '../fileIcons';

// Shaped like the payload the extension builds from VS Code's Seti theme.
const seti: FileIconTheme = {
  iconUris: {},
  iconGlyphs: {
    _default: { char: '', font: 'seti', color: '#d4d7d6' },
    _ts: { char: '', font: 'seti', color: '#519aba' },
    _ts_light: { char: '', font: 'seti', color: '#498ba7' },
  },
  fonts: [{ id: 'seti', src: [{ uri: 'https://file+.vscode-resource/seti.woff', format: 'woff' }], size: '150%' }],
  file: '_default',
  fileExtensions: { ts: '_ts' },
  light: { fileExtensions: { ts: '_ts_light' } },
  languageByFileName: {},
  languageByExtension: {},
};

describe('font theme icons', () => {
  it('resolves a file to its glyph, with light-theme overrides and the default', () => {
    expect(resolveFileThemeIcon(seti, 'src/a.ts', 'dark')).toEqual({ glyph: { char: '', font: 'seti', color: '#519aba' } });
    expect(resolveFileThemeIcon(seti, 'src/a.ts', 'light')).toEqual({ glyph: { char: '', font: 'seti', color: '#498ba7' } });
    expect(resolveFileThemeIcon(seti, 'README', 'dark')).toEqual({ glyph: { char: '', font: 'seti', color: '#d4d7d6' } });
  });

  it('gives folders no icon when the theme has none, as VS Code does', () => {
    expect(resolveFolderThemeIcon(seti, 'src', true, 'dark')).toBeNull();
  });

  it('prefers an image when the definition has one', () => {
    const mixed: FileIconTheme = { ...seti, iconUris: { _ts: 'u/ts.svg' } };
    expect(resolveFileThemeIcon(mixed, 'a.ts', 'dark')).toEqual({ src: 'u/ts.svg' });
  });

  it('writes @font-face rules under a safe family name', () => {
    expect(iconFontFamily('seti')).toBe('gg-icon-font-seti');
    expect(iconFontFamily('my font!')).toBe('gg-icon-font-my_font_');
    const css = iconFontFaces(seti.fonts);
    expect(css).toContain('font-family: "gg-icon-font-seti"');
    expect(css).toContain('src: url("https://file+.vscode-resource/seti.woff") format("woff")');
    expect(iconFontFaces(undefined)).toBe('');
  });
});
