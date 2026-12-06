import { describe, it, expect } from 'vitest';
import { isSupportedIconTheme, glyphChar, buildFileIconTheme } from '../icon-theme';

const noLanguages = { languageByFileName: {}, languageByExtension: {} };

// Shaped like VS Code's Seti theme (vs-seti-icon-theme.json).
const seti = {
  fonts: [{ id: 'seti', src: [{ path: './seti.woff', format: 'woff' }], weight: 'normal', style: 'normal', size: '150%' }],
  iconDefinitions: {
    _default: { fontCharacter: '\\E023', fontColor: '#d4d7d6' },
    _ts: { fontCharacter: '\\E0A9', fontColor: '#519aba' },
    _ts_light: { fontCharacter: '\\E0A9', fontColor: '#498ba7', fontSize: '120%' },
  },
  file: '_default',
  fileExtensions: { ts: '_ts' },
  light: { fileExtensions: { ts: '_ts_light' } },
};

describe('font icon themes (Seti)', () => {
  it('accepts image themes and font themes that ship their font, nothing else', () => {
    expect(isSupportedIconTheme(seti)).toBe(true);
    expect(isSupportedIconTheme({ iconDefinitions: { a: { iconPath: './a.svg' } } })).toBe(true);
    expect(isSupportedIconTheme({ iconDefinitions: { a: { iconPath: './a.svg' }, b: { fontCharacter: 'x' } }, fonts: [{ id: 'f', src: [{ path: 'f.woff' }] }] })).toBe(true);
    // A glyph without any font to draw it with.
    expect(isSupportedIconTheme({ iconDefinitions: { a: { fontCharacter: '\\E001' } } })).toBe(false);
    expect(isSupportedIconTheme({ iconDefinitions: {} })).toBe(false);
    expect(isSupportedIconTheme(null)).toBe(false);
  });

  it('reads a CSS-escaped font character, or takes a literal one as is', () => {
    expect(glyphChar('\\E023')).toBe('\uE023');
    expect(glyphChar('\\f101')).toBe('\uF101');
    expect(glyphChar('★')).toBe('★');
  });

  it('builds glyphs (character, colour, font, size) and the fonts as webview URIs', () => {
    const theme = buildFileIconTheme(seti, p => `uri:${p}`, noLanguages);
    expect(theme.iconUris).toEqual({});
    expect(theme.iconGlyphs).toEqual({
      _default: { char: '\uE023', font: 'seti', color: '#d4d7d6' },
      _ts: { char: '\uE0A9', font: 'seti', color: '#519aba' },
      _ts_light: { char: '\uE0A9', font: 'seti', color: '#498ba7', size: '120%' },
    });
    expect(theme.fonts).toEqual([{ id: 'seti', src: [{ uri: 'uri:./seti.woff', format: 'woff' }], weight: 'normal', style: 'normal', size: '150%' }]);
  });

  it('adds no glyph fields to an image theme', () => {
    const theme = buildFileIconTheme({ iconDefinitions: { a: { iconPath: './a.svg' } }, file: 'a' }, p => `uri:${p}`, noLanguages);
    expect(theme.iconUris).toEqual({ a: 'uri:./a.svg' });
    expect(theme.iconGlyphs).toBeUndefined();
    expect(theme.fonts).toBeUndefined();
  });
});
