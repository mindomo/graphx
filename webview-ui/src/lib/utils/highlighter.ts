import type { HighlighterCore, ThemedToken, LanguageRegistration, GrammarState } from 'shiki';

/** Mirrors src/utils/color-theme.ts SyntaxTheme. */
export interface SyntaxTheme {
  name: string;
  type: 'light' | 'dark';
  colors: Record<string, string>;
  tokenColors: unknown[];
}

/** VS Code language ids by file name / extension (from contributes.languages). */
export interface LanguageMaps {
  languageByFileName: Record<string, string>;
  languageByExtension: Record<string, string>;
}

export type GrammarRequester = (languageId: string) => Promise<LanguageRegistration[] | null>;

let highlighter: HighlighterCore | null = null;
let loadingPromise: Promise<HighlighterCore> | null = null;

const LANG_MAP: Record<string, string> = {
  js: 'javascript', jsx: 'jsx', ts: 'typescript', tsx: 'tsx',
  json: 'json', html: 'html', css: 'css', scss: 'scss',
  py: 'python', go: 'go', rs: 'rust', java: 'java',
  c: 'c', cpp: 'cpp', h: 'c', hpp: 'cpp',
  sh: 'shellscript', bash: 'shellscript', zsh: 'shellscript',
  yaml: 'yaml', yml: 'yaml', md: 'markdown', mdx: 'mdx',
  sql: 'sql', xml: 'xml', svg: 'xml',
  toml: 'toml', ini: 'ini', dockerfile: 'dockerfile',
  vue: 'vue', svelte: 'svelte', astro: 'astro',
  rb: 'ruby', php: 'php', swift: 'swift', kt: 'kotlin',
  cs: 'csharp', fs: 'fsharp',
  graphql: 'graphql', gql: 'graphql',
  txt: '', '': '',
};

// One dynamic import per Shiki grammar. Languages are pulled in on demand the
// first time a diff needs them (see ensureLanguage) instead of being bundled
// into the highlighter at init — keeps first-open light while still covering
// every language LANG_MAP can resolve to. Every value here must have a matching
// LANG_MAP entry, otherwise the grammar can never be requested.
const LANG_LOADERS: Record<string, () => Promise<unknown>> = {
  javascript: () => import('shiki/langs/javascript.mjs'),
  jsx: () => import('shiki/langs/jsx.mjs'),
  typescript: () => import('shiki/langs/typescript.mjs'),
  tsx: () => import('shiki/langs/tsx.mjs'),
  json: () => import('shiki/langs/json.mjs'),
  html: () => import('shiki/langs/html.mjs'),
  css: () => import('shiki/langs/css.mjs'),
  scss: () => import('shiki/langs/scss.mjs'),
  python: () => import('shiki/langs/python.mjs'),
  go: () => import('shiki/langs/go.mjs'),
  rust: () => import('shiki/langs/rust.mjs'),
  java: () => import('shiki/langs/java.mjs'),
  c: () => import('shiki/langs/c.mjs'),
  cpp: () => import('shiki/langs/cpp.mjs'),
  shellscript: () => import('shiki/langs/shellscript.mjs'),
  yaml: () => import('shiki/langs/yaml.mjs'),
  markdown: () => import('shiki/langs/markdown.mjs'),
  mdx: () => import('shiki/langs/mdx.mjs'),
  sql: () => import('shiki/langs/sql.mjs'),
  xml: () => import('shiki/langs/xml.mjs'),
  toml: () => import('shiki/langs/toml.mjs'),
  ini: () => import('shiki/langs/ini.mjs'),
  dockerfile: () => import('shiki/langs/dockerfile.mjs'),
  vue: () => import('shiki/langs/vue.mjs'),
  svelte: () => import('shiki/langs/svelte.mjs'),
  astro: () => import('shiki/langs/astro.mjs'),
  ruby: () => import('shiki/langs/ruby.mjs'),
  php: () => import('shiki/langs/php.mjs'),
  swift: () => import('shiki/langs/swift.mjs'),
  kotlin: () => import('shiki/langs/kotlin.mjs'),
  csharp: () => import('shiki/langs/csharp.mjs'),
  fsharp: () => import('shiki/langs/fsharp.mjs'),
  graphql: () => import('shiki/langs/graphql.mjs'),
  make: () => import('shiki/langs/make.mjs'),
};

// Single-file component grammars delegate parts of the document to embedded
// languages. Load those eagerly with the container grammar so `<script lang="ts">`
// and `<style lang="scss">` blocks don't depend on a previous standalone TS/CSS
// diff having warmed the Shiki language cache.
const EMBEDDED_LANGS: Record<string, string[]> = {
  vue: ['html', 'css', 'scss', 'javascript', 'typescript', 'json'],
  svelte: ['html', 'css', 'scss', 'javascript', 'typescript'],
  astro: ['html', 'css', 'scss', 'javascript', 'typescript'],
};

export function detectLanguage(filename: string): string {
  const ext = filename.split('.').pop()?.toLowerCase() ?? '';
  const base = filename.split('/').pop()?.toLowerCase() ?? '';

  if (base === 'dockerfile') return 'dockerfile';
  if (base === 'makefile') return 'make';

  return LANG_MAP[ext] ?? '';
}

export async function getHighlighter(): Promise<HighlighterCore> {
  if (highlighter) return highlighter;
  if (loadingPromise) return loadingPromise;

  loadingPromise = (async () => {
    const { createHighlighterCore } = await import('shiki');
    const { createJavaScriptRegexEngine } = await import('shiki/engine/javascript');

    // forgiving: grammars from installed extensions may use Oniguruma features
    // the JS engine can't express; skip those patterns instead of failing.
    const engine = createJavaScriptRegexEngine({ forgiving: true });

    // Both VS Code themes are loaded so we can match the editor's light/dark
    // appearance (see activeShikiTheme). Grammars start empty and load lazily.
    const h = await createHighlighterCore({
      themes: [
        import('shiki/themes/dark-plus.mjs'),
        import('shiki/themes/light-plus.mjs'),
      ],
      langs: [],
      engine,
    });

    highlighter = h;
    return h;
  })();

  return loadingPromise;
}

// Dedupe concurrent loads of the same grammar so a multi-file diff session
// imports each language at most once.
const langLoadPromises = new Map<string, Promise<void>>();

/**
 * Ensure the grammar for `lang` is loaded into the highlighter. Returns true
 * once the language is available, false if it has no loader or the import
 * failed. Safe to call repeatedly — already-loaded languages resolve instantly.
 */
export async function ensureLanguage(h: HighlighterCore, lang: string): Promise<boolean> {
  if (!lang) return false;
  if (h.getLoadedLanguages().includes(lang as never)) return true;
  const loader = LANG_LOADERS[lang];
  if (!loader) return false;

  let p = langLoadPromises.get(lang);
  if (!p) {
    p = Promise.all((EMBEDDED_LANGS[lang] ?? []).map(dep => ensureLanguage(h, dep)))
      .then(() => loader())
      .then(mod => {
        const grammar = (mod as { default: LanguageRegistration[] }).default;
        return h.loadLanguage(grammar);
      })
      .then(() => {});
    langLoadPromises.set(lang, p);
  }
  try {
    await p;
    return h.getLoadedLanguages().includes(lang as never);
  } catch {
    // Let a later call retry rather than caching the failure forever.
    langLoadPromises.delete(lang);
    return false;
  }
}

/** Dotted suffixes of a name, longest first: "a.d.ts" -> ["d.ts", "ts"]. */
function extensionCandidates(name: string): string[] {
  const out: string[] = [];
  for (let i = name.indexOf('.'); i !== -1; i = name.indexOf('.', i + 1)) {
    const ext = name.slice(i + 1);
    if (ext) out.push(ext);
  }
  return out;
}

/** The VS Code language id the editor would assign to `path`. */
export function vscodeLanguageId(path: string, maps: LanguageMaps | null): string | undefined {
  if (!maps) return undefined;
  const name = path.toLowerCase().split('/').pop() ?? '';
  const byName = maps.languageByFileName[name];
  if (byName) return byName;
  for (const ext of extensionCandidates(name)) {
    const id = maps.languageByExtension[ext];
    if (id) return id;
  }
  return undefined;
}

// VS Code language ids whose bundled Shiki grammar has a different name.
const BUILTIN_ALIASES: Record<string, string> = {
  typescriptreact: 'tsx',
  javascriptreact: 'jsx',
  jsonc: 'json',
  makefile: 'make',
};

// languageId -> Shiki name of the loaded extension grammar (null: none usable).
const userLangPromises = new Map<string, Promise<string | null>>();

async function loadUserGrammar(
  h: HighlighterCore,
  languageId: string,
  request: GrammarRequester,
): Promise<string | null> {
  const regs = await request(languageId);
  if (!regs) return null;
  // Prefix names so extension grammars never shadow the bundled ones that are
  // used as fallbacks; includes resolve by scopeName, so this is safe.
  const named = regs.map((r, i) => ({ ...r, name: i === 0 ? `vsc-${languageId}` : `vsc-${r.name}` }));
  try {
    await h.loadLanguage(...named);
  } catch {
    return null;
  }
  return named[0].name;
}

/**
 * Load a grammar for `path` and return the Shiki language name to highlight it
 * with: the grammar an installed extension contributes for the file's VS Code
 * language when there is one (what the editor uses), otherwise a bundled Shiki
 * grammar. Null when nothing can highlight the file.
 */
export async function ensureFileLanguage(
  h: HighlighterCore,
  path: string,
  maps: LanguageMaps | null,
  request: GrammarRequester,
): Promise<string | null> {
  const languageId = vscodeLanguageId(path, maps);
  if (languageId) {
    let p = userLangPromises.get(languageId);
    if (!p) {
      p = loadUserGrammar(h, languageId, request).catch(() => null);
      userLangPromises.set(languageId, p);
    }
    const name = await p;
    if (name) return name;
    const builtin = BUILTIN_ALIASES[languageId] ?? languageId;
    if (LANG_LOADERS[builtin] && await ensureLanguage(h, builtin)) return builtin;
  }
  const fallback = detectLanguage(path);
  return fallback && await ensureLanguage(h, fallback) ? fallback : null;
}

const loadedUserThemes = new WeakMap<SyntaxTheme, Promise<string | null>>();
let userThemeCounter = 0;

/**
 * Load the user's color theme into Shiki and return its name; Dark+/Light+
 * (matching the editor's light/dark kind) without one or if it fails to load.
 */
export async function ensureSyntaxTheme(h: HighlighterCore, theme: SyntaxTheme | null): Promise<string> {
  if (!theme) return activeShikiTheme();
  let p = loadedUserThemes.get(theme);
  if (!p) {
    const name = `vsc-theme-${++userThemeCounter}`;
    p = h.loadTheme({ name, type: theme.type, colors: theme.colors, tokenColors: theme.tokenColors } as never)
      .then(() => name)
      .catch(() => null);
    loadedUserThemes.set(theme, p);
  }
  return (await p) ?? activeShikiTheme();
}

export function warmHighlighterLanguages(langs: string[] = ['vue', 'svelte', 'astro']): void {
  void getHighlighter()
    .then(h => Promise.all(langs.map(lang => ensureLanguage(h, lang))))
    .catch(() => {});
}

/** Theme that matches the current VS Code color theme, so highlighted tokens
 *  sit correctly on the diff background (dark-plus on dark, light-plus on light). */
export function activeShikiTheme(): 'dark-plus' | 'light-plus' {
  return typeof document !== 'undefined' && document.body.classList.contains('vscode-light')
    ? 'light-plus'
    : 'dark-plus';
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function tokensToHtml(tokens: ThemedToken[] | undefined, fallback: string): string {
  if (!tokens) return escapeHtml(fallback);
  return tokens
    .map((token: ThemedToken) => {
      const color = token.color;
      const escaped = escapeHtml(token.content);
      return color ? `<span style="color:${color}">${escaped}</span>` : escaped;
    })
    .join('');
}

function sourceLines(text: string): string[] {
  if (!text) return [];
  const lines = text.split(/\r\n|\r|\n/);
  return /(?:\r\n|\r|\n)$/.test(text) ? lines.slice(0, -1) : lines;
}

export function highlightLineSync(
  h: HighlighterCore,
  content: string,
  lang: string,
  theme: string = activeShikiTheme(),
): string {
  if (!lang) return escapeHtml(content);
  try {
    const loadedLangs = h.getLoadedLanguages();
    if (!loadedLangs.includes(lang as never)) return escapeHtml(content);

    const tokens = h.codeToTokens(content, { lang: lang as never, theme });
    if (!tokens.tokens[0]) return escapeHtml(content);

    return tokensToHtml(tokens.tokens[0], content);
  } catch {
    return escapeHtml(content);
  }
}

export function highlightCodeLinesSync(
  h: HighlighterCore,
  content: string,
  lang: string,
  theme: string = activeShikiTheme(),
): string[] {
  const lines = sourceLines(content);
  if (!lang || lines.length === 0) return lines.map(escapeHtml);
  try {
    const loadedLangs = h.getLoadedLanguages();
    if (!loadedLangs.includes(lang as never)) return lines.map(escapeHtml);

    const tokens = h.codeToTokens(content, { lang: lang as never, theme }).tokens;
    return lines.map((line, index) => tokensToHtml(tokens[index], line));
  } catch {
    return lines.map(escapeHtml);
  }
}

/**
 * Hand control back to the browser so it can paint and handle input. Waits for
 * a frame first when one is available, so DOM changed just before is on screen
 * before more synchronous work starts. Falls back to a plain timer where frames
 * don't fire (hidden webview, test DOMs), so work never stalls on them.
 */
export function yieldToBrowser(afterFrame = false): Promise<void> {
  return new Promise(resolve => {
    if (afterFrame && typeof requestAnimationFrame === 'function') {
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      requestAnimationFrame(() => setTimeout(finish, 0));
      setTimeout(finish, 50);
    } else {
      setTimeout(resolve, 0);
    }
  });
}

interface TokenizedPrefix {
  /** Highlighted HTML for the first `lines.length` source lines. */
  lines: string[];
  /** Grammar state after the last of those lines, to resume from. */
  state: GrammarState | undefined;
  /** True once every line of the text has been tokenized. */
  complete: boolean;
}

// Recently tokenized texts, so re-opening a file or toggling inline /
// side-by-side doesn't pay for tokenization again. Keyed by the text itself
// (plus grammar and theme); small, since entries hold whole files.
const TOKEN_CACHE_SIZE = 24;
const tokenCache = new Map<string, TokenizedPrefix>();

function tokenCacheGet(key: string): TokenizedPrefix | undefined {
  const hit = tokenCache.get(key);
  if (hit) { tokenCache.delete(key); tokenCache.set(key, hit); }
  return hit;
}

function tokenCacheSet(key: string, value: TokenizedPrefix): void {
  tokenCache.delete(key);
  tokenCache.set(key, value);
  while (tokenCache.size > TOKEN_CACHE_SIZE) {
    tokenCache.delete(tokenCache.keys().next().value as string);
  }
}

/** Test hook: forget cached tokenizations. */
export function clearTokenCache(): void {
  tokenCache.clear();
}

export interface ChunkedHighlightOptions {
  /** Only lines 1..maxLine are needed. Tokenizer state flows strictly
   *  forward, so later lines can't change these, and are skipped. */
  maxLine?: number;
  /** Lines per synchronous tokenization step. */
  chunkLines?: number;
  /** Polled between chunks; returning true abandons the pass. */
  isCancelled?: () => boolean;
  /** Called after each chunk with every line highlighted so far. */
  onProgress?: (lines: string[]) => void;
}

/**
 * Full-context syntax highlighting for the first `maxLine` lines of `content`,
 * tokenized in chunks with the browser given a turn between them. The grammar
 * state is carried across chunks, so the output matches a single whole-text
 * pass (multi-line comments and strings stay coloured) without blocking the
 * panel for seconds on a large file. Resolves null if cancelled.
 */
export async function highlightCodeLinesChunked(
  h: HighlighterCore,
  content: string,
  lang: string,
  theme: string,
  options: ChunkedHighlightOptions = {},
): Promise<string[] | null> {
  const { chunkLines = 200, isCancelled, onProgress } = options;
  const all = sourceLines(content);
  const wanted = Math.min(all.length, options.maxLine ?? all.length);
  if (!lang || wanted <= 0 || !h.getLoadedLanguages().includes(lang as never)) {
    return all.slice(0, Math.max(0, wanted)).map(escapeHtml);
  }

  const key = `${lang}\0${theme}\0${content}`;
  const cached = tokenCacheGet(key);
  if (cached && (cached.complete || cached.lines.length >= wanted)) {
    return cached.lines.slice(0, wanted);
  }

  // Resume from whatever prefix an earlier pass already produced.
  const out = cached ? cached.lines.slice() : [];
  let state = cached?.state;
  while (out.length < wanted) {
    if (isCancelled?.()) {
      if (out.length > 0) tokenCacheSet(key, { lines: out, state, complete: false });
      return null;
    }
    const slice = all.slice(out.length, Math.min(out.length + chunkLines, wanted));
    try {
      const result = h.codeToTokens(slice.join('\n'), { lang: lang as never, theme, grammarState: state });
      slice.forEach((line, i) => out.push(tokensToHtml(result.tokens[i], line)));
      state = result.grammarState ?? h.getLastGrammarState(result.tokens);
    } catch {
      // Highlighting is cosmetic: show the rest unstyled rather than nothing.
      for (let i = out.length; i < wanted; i++) out.push(escapeHtml(all[i]));
      return out;
    }
    if (out.length < wanted) {
      onProgress?.(out);
      await yieldToBrowser();
    }
  }
  tokenCacheSet(key, { lines: out, state, complete: out.length >= all.length });
  return out;
}

export async function highlightLine(content: string, lang: string): Promise<string> {
  if (!lang) return escapeHtml(content);
  try {
    const h = await getHighlighter();
    await ensureLanguage(h, lang);
    return highlightLineSync(h, content, lang);
  } catch {
    return escapeHtml(content);
  }
}

export { escapeHtml };
