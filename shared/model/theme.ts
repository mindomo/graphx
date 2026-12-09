// The editor's look as the webview needs it: file icon theme, syntax colours
// and grammars (issue #60). Built by src/utils/{icon-theme,color-theme,grammars}.ts,
// used by webview-ui/src/lib/utils/{fileIcons,highlighter}.ts. Types only.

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

/** VS Code language ids by file name / extension (from contributes.languages). */
export interface LanguageMaps {
  /** Lowercased file name -> language id. */
  languageByFileName: Record<string, string>;
  /** Lowercased extension without the dot -> language id. */
  languageByExtension: Record<string, string>;
}

export interface FileIconTheme extends IconAssociations, LanguageMaps {
  /** Icon definition id -> webview URI of its image. */
  iconUris: Record<string, string>;
  /** Font themes: definition id -> glyph, and the fonts they use. */
  iconGlyphs?: Record<string, IconGlyph>;
  fonts?: IconFont[];
  light?: IconAssociations;
  highContrast?: IconAssociations;
}

/** The active color theme's token colours, for Shiki. */
export interface SyntaxTheme {
  name: string;
  type: 'light' | 'dark';
  colors: Record<string, string>;
  tokenColors: unknown[];
}

/** A grammar ready for Shiki's `loadLanguage`: the grammar JSON plus a name. */
export type GrammarRegistration = { name: string; scopeName: string } & Record<string, unknown>;

/** The workbench theme kind, which picks a file icon theme's light/high-contrast variant. */
export type ThemeKind = 'light' | 'dark' | 'highContrast' | 'highContrastLight';
