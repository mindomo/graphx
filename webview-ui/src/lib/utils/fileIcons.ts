// Resolve file/folder icons from a VS Code file icon theme (issue #60), using
// the same precedence VS Code applies: file name, then dotted extensions from
// longest to shortest, then language id, then the default icon. Names are
// matched lowercased; light/high-contrast overrides win for those themes.

export interface IconAssociations {
  file?: string;
  folder?: string;
  folderExpanded?: string;
  fileExtensions?: Record<string, string>;
  fileNames?: Record<string, string>;
  folderNames?: Record<string, string>;
  folderNamesExpanded?: Record<string, string>;
  languageIds?: Record<string, string>;
}

/** A font theme's icon (e.g. Seti): a character of one of the theme's fonts. */
export interface IconGlyph {
  char: string;
  color?: string;
  /** Font id from {@link FileIconTheme.fonts}. */
  font: string;
  /** CSS font-size, e.g. `150%`. */
  size?: string;
}

/** A font a font theme draws its icons with. */
export interface IconFont {
  id: string;
  src: Array<{ uri: string; format?: string }>;
  weight?: string;
  style?: string;
  size?: string;
}

/** A resolved icon: an image, or a glyph of an icon font. */
export type ThemeIcon = { src: string } | { glyph: IconGlyph };

export interface FileIconTheme extends IconAssociations {
  /** Icon definition id -> webview URI of its image. */
  iconUris: Record<string, string>;
  /** Font themes: definition id -> glyph, and the fonts they use. */
  iconGlyphs?: Record<string, IconGlyph>;
  fonts?: IconFont[];
  light?: IconAssociations;
  highContrast?: IconAssociations;
  /** Lowercased file name -> language id (from contributes.languages). */
  languageByFileName: Record<string, string>;
  /** Lowercased extension without the dot -> language id. */
  languageByExtension: Record<string, string>;
}

export type ColorThemeKind = 'light' | 'dark' | 'highContrast' | 'highContrastLight';

function layers(theme: FileIconTheme, kind: ColorThemeKind): IconAssociations[] {
  const override = kind === 'light' ? theme.light
    : kind === 'highContrast' || kind === 'highContrastLight' ? theme.highContrast
    : undefined;
  return override ? [override, theme] : [theme];
}

function lookup(
  all: IconAssociations[],
  key: keyof IconAssociations,
  name: string,
): string | undefined {
  for (const a of all) {
    const map = a[key] as Record<string, string> | undefined;
    const id = map?.[name];
    if (id) return id;
  }
  return undefined;
}

function first(all: IconAssociations[], key: 'file' | 'folder' | 'folderExpanded'): string | undefined {
  for (const a of all) if (a[key]) return a[key];
  return undefined;
}

/** Dotted suffixes of a name, longest first: "a.test.ts" -> ["test.ts", "ts"]. */
function extensionCandidates(name: string): string[] {
  const out: string[] = [];
  for (let i = name.indexOf('.'); i !== -1; i = name.indexOf('.', i + 1)) {
    const ext = name.slice(i + 1);
    if (ext) out.push(ext);
  }
  return out;
}

function languageOf(theme: FileIconTheme, name: string, exts: string[]): string | undefined {
  const byName = theme.languageByFileName[name];
  if (byName) return byName;
  for (const ext of exts) {
    const lang = theme.languageByExtension[ext];
    if (lang) return lang;
  }
  return undefined;
}

/** The image or glyph of an icon definition. */
function iconOf(theme: FileIconTheme, id: string | undefined): ThemeIcon | null {
  if (!id) return null;
  const src = theme.iconUris[id];
  if (src) return { src };
  const glyph = theme.iconGlyphs?.[id];
  return glyph ? { glyph } : null;
}

export function resolveFileIcon(theme: FileIconTheme, path: string, kind: ColorThemeKind): string | null {
  const id = fileIconId(theme, path, kind);
  return (id && theme.iconUris[id]) || null;
}

/** The file's icon, image or glyph. */
export function resolveFileThemeIcon(theme: FileIconTheme, path: string, kind: ColorThemeKind): ThemeIcon | null {
  return iconOf(theme, fileIconId(theme, path, kind));
}

function fileIconId(theme: FileIconTheme, path: string, kind: ColorThemeKind): string | undefined {
  const all = layers(theme, kind);
  const parts = path.toLowerCase().split('/');
  const name = parts[parts.length - 1];
  const exts = extensionCandidates(name);

  let id = lookup(all, 'fileNames', name);
  if (!id && parts.length >= 2) id = lookup(all, 'fileNames', `${parts[parts.length - 2]}/${name}`);
  for (const ext of exts) {
    if (id) break;
    id = lookup(all, 'fileExtensions', ext);
  }
  if (!id) {
    const lang = languageOf(theme, name, exts);
    if (lang) id = lookup(all, 'languageIds', lang);
  }
  id ??= first(all, 'file');
  return id;
}

export function resolveFolderIcon(
  theme: FileIconTheme,
  path: string,
  expanded: boolean,
  kind: ColorThemeKind,
): string | null {
  const all = layers(theme, kind);
  const name = path.toLowerCase().split('/').pop() ?? '';
  const id = lookup(all, expanded ? 'folderNamesExpanded' : 'folderNames', name)
    ?? first(all, expanded ? 'folderExpanded' : 'folder');
  return (id && theme.iconUris[id]) || null;
}

/** The folder's icon, image or glyph; null when the theme has none (Seti). */
export function resolveFolderThemeIcon(
  theme: FileIconTheme,
  path: string,
  expanded: boolean,
  kind: ColorThemeKind,
): ThemeIcon | null {
  const all = layers(theme, kind);
  const name = path.toLowerCase().split('/').pop() ?? '';
  return iconOf(theme, lookup(all, expanded ? 'folderNamesExpanded' : 'folderNames', name)
    ?? first(all, expanded ? 'folderExpanded' : 'folder'));
}

/** CSS font-family name for an icon font. */
export function iconFontFamily(fontId: string): string {
  return `gg-icon-font-${fontId.replace(/[^a-z0-9_-]/gi, '_')}`;
}

/** `@font-face` rules for a font theme's fonts. */
export function iconFontFaces(fonts: IconFont[] | undefined): string {
  return (fonts ?? []).map(f => {
    const src = f.src.map(s => `url("${s.uri.replace(/"/g, '%22')}")${s.format ? ` format("${s.format.replace(/[^a-z0-9-]/gi, '')}")` : ''}`).join(', ');
    return `@font-face { font-family: "${iconFontFamily(f.id)}"; src: ${src}; font-weight: ${f.weight?.replace(/[^a-z0-9 ]/gi, '') || 'normal'}; font-style: ${f.style?.replace(/[^a-z ]/gi, '') || 'normal'}; font-display: block; }`;
  }).join('\n');
}
