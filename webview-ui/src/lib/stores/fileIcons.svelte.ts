import {
  iconFontFaces,
  resolveFileThemeIcon,
  resolveFolderThemeIcon,
  type ColorThemeKind,
  type FileIconTheme,
  type ThemeIcon,
} from '../utils/fileIcons';

const FONT_STYLE_ID = 'gg-icon-fonts';

/** Load a font theme's fonts (e.g. Seti's) into the page, replacing the last theme's. */
function installIconFonts(theme: FileIconTheme | null): void {
  if (typeof document === 'undefined') return;
  let style = document.getElementById(FONT_STYLE_ID) as HTMLStyleElement | null;
  const css = iconFontFaces(theme?.fonts);
  if (!css) {
    style?.remove();
    return;
  }
  if (!style) {
    style = document.createElement('style');
    style.id = FONT_STYLE_ID;
    document.head.appendChild(style);
  }
  style.textContent = css;
}

// File icon theme sent by the extension (issue #60). $state.raw: the theme is
// a large, read-only lookup table - deep proxying it would be pure overhead.
class FileIconStore {
  theme = $state.raw<FileIconTheme | null>(null);
  kind = $state<ColorThemeKind>('dark');

  set(theme: FileIconTheme | null, kind: ColorThemeKind): void {
    if (theme !== this.theme) installIconFonts(theme);
    this.theme = theme;
    this.kind = kind;
  }

  fileIcon(path: string): ThemeIcon | null {
    return this.theme ? resolveFileThemeIcon(this.theme, path, this.kind) : null;
  }

  folderIcon(path: string, expanded: boolean): ThemeIcon | null {
    return this.theme ? resolveFolderThemeIcon(this.theme, path, expanded, this.kind) : null;
  }
}

export const fileIconStore = new FileIconStore();
