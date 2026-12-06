import { describe, it, expect, vi } from 'vitest';
import type { LanguageRegistration } from 'shiki';
import {
  getHighlighter, vscodeLanguageId, ensureFileLanguage, ensureSyntaxTheme, highlightLineSync,
  ensureLanguage, highlightCodeLinesSync, highlightCodeLinesChunked, clearTokenCache,
} from '../highlighter';

const maps = {
  languageByFileName: { 'makefile': 'makefile', '.luarc': 'jsonc' },
  languageByExtension: { lua: 'lua', ts: 'typescript', 'd.ts': 'typescript', tsx: 'typescriptreact', zig: 'zig' },
};

// A tiny grammar standing in for one an installed extension contributes.
const zigGrammar = {
  name: 'zig',
  scopeName: 'source.zig',
  patterns: [{ match: '\\bconst\\b', name: 'keyword.zig' }, { include: 'source.zigdoc' }],
  repository: {},
} as LanguageRegistration;
const zigDoc = {
  name: 'source.zigdoc', scopeName: 'source.zigdoc', patterns: [{ match: '//.*', name: 'comment.zig' }], repository: {},
} as LanguageRegistration;

describe('vscodeLanguageId', () => {
  it('matches file names first, then the longest extension', () => {
    expect(vscodeLanguageId('src/Makefile', maps)).toBe('makefile');
    expect(vscodeLanguageId('a/.luarc', maps)).toBe('jsonc');
    expect(vscodeLanguageId('types/x.d.ts', maps)).toBe('typescript');
    expect(vscodeLanguageId('App.TSX', maps)).toBe('typescriptreact');
    expect(vscodeLanguageId('README', maps)).toBeUndefined();
    expect(vscodeLanguageId('x.lua', null)).toBeUndefined();
  });
});

describe('ensureFileLanguage', () => {
  it('loads an extension grammar (with its includes) for languages Shiki lacks', async () => {
    const h = await getHighlighter();
    const request = vi.fn(async () => [zigGrammar, zigDoc]);
    const lang = await ensureFileLanguage(h, 'main.zig', maps, request);
    expect(lang).toBe('vsc-zig');
    expect(request).toHaveBeenCalledWith('zig');
    const html = highlightLineSync(h, 'const x // hi', lang!, 'dark-plus');
    expect(html).toContain('const');
    expect(html.match(/<span style/g)!.length).toBeGreaterThan(1);

    // Cached: a second file of the same language doesn't ask again.
    expect(await ensureFileLanguage(h, 'other.zig', maps, request)).toBe('vsc-zig');
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('falls back to the bundled grammar when the extension has none', async () => {
    const h = await getHighlighter();
    const request = vi.fn(async () => null);
    expect(await ensureFileLanguage(h, 'App.tsx', maps, request)).toBe('tsx');
    expect(request).toHaveBeenCalledWith('typescriptreact');
    // No user language maps yet: extension-based detection still works.
    expect(await ensureFileLanguage(h, 'x.py', null, request)).toBe('python');
  });

  it('returns null when nothing can highlight the file', async () => {
    const h = await getHighlighter();
    expect(await ensureFileLanguage(h, 'notes.unknownext', maps, async () => null)).toBeNull();
  });
});

describe('ensureSyntaxTheme', () => {
  it('uses Dark+/Light+ without a user theme', async () => {
    const h = await getHighlighter();
    expect(await ensureSyntaxTheme(h, null)).toBe('dark-plus');
  });

  it('loads the user theme once and highlights with its token colors', async () => {
    const h = await getHighlighter();
    const theme = {
      name: 'Charcoal', type: 'dark' as const, colors: { 'editor.foreground': '#cccccc' },
      tokenColors: [{ scope: 'keyword', settings: { foreground: '#ff0000' } }],
    };
    const name = await ensureSyntaxTheme(h, theme);
    expect(name).not.toBe('dark-plus');
    expect(await ensureSyntaxTheme(h, theme)).toBe(name);
    const lang = await ensureFileLanguage(h, 'main.zig', maps, async () => [zigGrammar, zigDoc]);
    expect(highlightLineSync(h, 'const', lang!, name).toLowerCase()).toContain('color:#ff0000');
  });
});

describe('highlightCodeLinesChunked', () => {
  // A block comment that spans several chunk boundaries (chunkLines: 2).
  const code = [
    'const a = 1;',
    '/* start of a',
    '   long comment',
    '   still comment */',
    'const b = `template',
    'still template`;',
    'function f() { return a + b; }',
    '',
  ].join('\n');

  async function ts() {
    const h = await getHighlighter();
    await ensureLanguage(h, 'typescript');
    return h;
  }

  it('matches a single whole-text pass across chunk boundaries', async () => {
    clearTokenCache();
    const h = await ts();
    const whole = highlightCodeLinesSync(h, code, 'typescript', 'dark-plus');
    const chunked = await highlightCodeLinesChunked(h, code, 'typescript', 'dark-plus', { chunkLines: 2 });
    expect(chunked).toEqual(whole);
  });

  it('stops at maxLine', async () => {
    clearTokenCache();
    const h = await ts();
    const whole = highlightCodeLinesSync(h, code, 'typescript', 'dark-plus');
    const head = await highlightCodeLinesChunked(h, code, 'typescript', 'dark-plus', { chunkLines: 2, maxLine: 3 });
    expect(head).toEqual(whole.slice(0, 3));
  });

  it('resumes from a cached prefix and serves repeats from cache', async () => {
    clearTokenCache();
    const h = await ts();
    await highlightCodeLinesChunked(h, code, 'typescript', 'dark-plus', { chunkLines: 2, maxLine: 3 });
    const spy = vi.spyOn(h, 'codeToTokens');
    const full = await highlightCodeLinesChunked(h, code, 'typescript', 'dark-plus', { chunkLines: 2 });
    expect(full).toEqual(highlightCodeLinesSync(h, code, 'typescript', 'dark-plus'));
    const resumedCalls = spy.mock.calls.length - 1; // minus the comparison pass above
    expect(resumedCalls).toBe(2); // lines 4-5 and 6-7, not from line 1
    spy.mockClear();
    await highlightCodeLinesChunked(h, code, 'typescript', 'dark-plus', { chunkLines: 2 });
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('returns null when cancelled between chunks and reports progress', async () => {
    clearTokenCache();
    const h = await ts();
    const progress: number[] = [];
    let polls = 0;
    const result = await highlightCodeLinesChunked(h, code, 'typescript', 'dark-plus', {
      chunkLines: 2,
      isCancelled: () => ++polls > 2,
      onProgress: lines => progress.push(lines.length),
    });
    expect(result).toBeNull();
    expect(progress).toEqual([2, 4]);
  });

  it('escapes without highlighting when the language is not loaded', async () => {
    const h = await getHighlighter();
    expect(await highlightCodeLinesChunked(h, '<a>\n', 'nope', 'dark-plus')).toEqual(['&lt;a&gt;']);
  });
});
