// Pure helpers for turning a VS Code file icon theme document into the payload
// the webview resolves file/folder icons from (issue #60). No vscode import so
// it stays unit-testable; finding and reading the theme lives in
// services/file-icon-theme.ts.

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

/** A font a font theme draws its icons with, its files as webview URIs. */
export interface IconFont {
  id: string;
  src: Array<{ uri: string; format?: string }>;
  weight?: string;
  style?: string;
  size?: string;
}

/** Mirrors webview-ui/src/lib/utils/fileIcons.ts FileIconTheme. */
export interface FileIconTheme extends IconAssociations {
  iconUris: Record<string, string>;
  /** Font themes: definition id -> glyph (and the fonts they use). */
  iconGlyphs?: Record<string, IconGlyph>;
  fonts?: IconFont[];
  light?: IconAssociations;
  highContrast?: IconAssociations;
  languageByFileName: Record<string, string>;
  languageByExtension: Record<string, string>;
}

export interface LanguageMaps {
  languageByFileName: Record<string, string>;
  languageByExtension: Record<string, string>;
}

type IconThemeDocument = IconAssociations & {
  iconDefinitions?: Record<string, { iconPath?: string; fontCharacter?: string; fontColor?: string; fontId?: string; fontSize?: string }>;
  fonts?: Array<{ id?: string; src?: Array<{ path?: string; format?: string }>; weight?: string; style?: string; size?: string }>;
  light?: IconAssociations;
  highContrast?: IconAssociations;
};

/** True for image-based themes. Font themes (e.g. Seti) can't be rendered as
 *  <img> in the webview, so callers fall back to the bundled theme. */
export function isSvgIconTheme(doc: unknown): boolean {
  const defs = (doc as IconThemeDocument | null)?.iconDefinitions;
  if (!defs || typeof defs !== 'object') return false;
  const entries = Object.values(defs);
  return entries.length > 0 && entries.every(d => typeof d?.iconPath === 'string' && d.iconPath.length > 0);
}

/**
 * True for themes the webview can draw: every icon an image, or a character of
 * a font the theme ships (font themes such as Seti, VS Code's default).
 */
export function isSupportedIconTheme(doc: unknown): boolean {
  const d = doc as IconThemeDocument | null;
  const defs = d?.iconDefinitions;
  if (!defs || typeof defs !== 'object') return false;
  const entries = Object.values(defs);
  const hasFonts = Array.isArray(d.fonts) && d.fonts.some(f => f?.id && f.src?.some(s => s?.path));
  return entries.length > 0 && entries.every(def =>
    (typeof def?.iconPath === 'string' && def.iconPath.length > 0)
    || (hasFonts && typeof def?.fontCharacter === 'string' && def.fontCharacter.length > 0));
}

/** A theme's `fontCharacter` (`\E001`, CSS escape style, or the character itself). */
export function glyphChar(fontCharacter: string): string {
  const hex = /^\\([0-9a-f]{1,6})$/i.exec(fontCharacter);
  return hex ? String.fromCodePoint(parseInt(hex[1], 16)) : fontCharacter;
}

export function buildLanguageMaps(
  languages: ReadonlyArray<{ id: string; extensions?: string[]; filenames?: string[] }>,
): LanguageMaps {
  const languageByFileName: Record<string, string> = {};
  const languageByExtension: Record<string, string> = {};
  for (const lang of languages) {
    for (const name of lang.filenames ?? []) {
      const key = name.toLowerCase();
      languageByFileName[key] ??= lang.id;
    }
    for (const ext of lang.extensions ?? []) {
      const key = ext.replace(/^\./, '').toLowerCase();
      if (key) languageByExtension[key] ??= lang.id;
    }
  }
  return { languageByFileName, languageByExtension };
}

function lowerKeys(map: Record<string, string> | undefined): Record<string, string> | undefined {
  if (!map) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(map)) out[k.toLowerCase()] ??= v;
  return out;
}

function associations(src: IconAssociations | undefined): IconAssociations | undefined {
  if (!src) return undefined;
  return {
    file: src.file,
    folder: src.folder,
    folderExpanded: src.folderExpanded,
    fileExtensions: lowerKeys(src.fileExtensions),
    fileNames: lowerKeys(src.fileNames),
    folderNames: lowerKeys(src.folderNames),
    folderNamesExpanded: lowerKeys(src.folderNamesExpanded),
    languageIds: src.languageIds,
  };
}

/**
 * @param toUri maps a definition's `iconPath` (relative to the theme JSON) to a
 *   webview URI string.
 */
export function buildFileIconTheme(
  doc: unknown,
  toUri: (iconPath: string) => string,
  languages: LanguageMaps,
): FileIconTheme {
  const d = doc as IconThemeDocument;
  const iconUris: Record<string, string> = {};
  const iconGlyphs: Record<string, IconGlyph> = {};
  const fonts: IconFont[] = (d.fonts ?? [])
    .filter(f => f?.id && f.src?.some(s => s?.path))
    .map(f => ({
      id: f.id!,
      src: f.src!.filter(s => s?.path).map(s => ({ uri: toUri(s.path!), ...(s.format ? { format: s.format } : {}) })),
      ...(f.weight ? { weight: f.weight } : {}),
      ...(f.style ? { style: f.style } : {}),
      ...(f.size ? { size: f.size } : {}),
    }));
  const defaultFont = fonts[0]?.id;
  for (const [id, def] of Object.entries(d.iconDefinitions ?? {})) {
    if (def?.iconPath) {
      iconUris[id] = toUri(def.iconPath);
    } else if (def?.fontCharacter && (def.fontId ?? defaultFont)) {
      iconGlyphs[id] = {
        char: glyphChar(def.fontCharacter),
        font: def.fontId ?? defaultFont!,
        ...(def.fontColor ? { color: def.fontColor } : {}),
        ...(def.fontSize ? { size: def.fontSize } : {}),
      };
    }
  }
  return {
    ...associations(d),
    iconUris,
    ...(fonts.length ? { iconGlyphs, fonts } : {}),
    light: associations(d.light),
    highContrast: associations(d.highContrast),
    ...languages,
  };
}
