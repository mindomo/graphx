import * as path from 'path';
import { buildFileIconTheme, buildLanguageMaps, isSupportedIconTheme, type FileIconTheme } from '../utils/icon-theme';

// Locate the file icon theme for the webviews' file lists (issue #60): the
// user's active theme when the webview can draw it (images, or a font theme
// such as Seti, VS Code's default). Otherwise there is none, and the webview
// draws its plain file and folder icons. Inputs are injected (webview-support
// passes vscode values) so this has no vscode import and is unit-testable.

export interface IconThemeExtension {
  extensionPath: string;
  packageJSON: {
    contributes?: {
      iconThemes?: Array<{ id: string; path: string }>;
      languages?: Array<{ id: string; extensions?: string[]; filenames?: string[] }>;
    };
  };
}

export interface FileIconThemeDeps {
  /** `workbench.iconTheme`; null when the user turned file icons off. */
  iconThemeId: string | null | undefined;
  extensions: readonly IconThemeExtension[];
  readFile: (absPath: string) => Promise<string>;
  /** Absolute icon file path -> webview URI string. */
  toUri: (absPath: string) => string;
}

export interface LoadedFileIconTheme {
  theme: FileIconTheme;
  /** Folder the webview must be allowed to load icons from. */
  resourceRoot: string;
}

async function readTheme(deps: FileIconThemeDeps, manifest: string): Promise<unknown | null> {
  try {
    const doc: unknown = JSON.parse(await deps.readFile(manifest));
    return isSupportedIconTheme(doc) ? doc : null;
  } catch {
    return null;
  }
}

function userThemeLocation(deps: FileIconThemeDeps): { manifest: string; root: string } | null {
  if (!deps.iconThemeId) return null;
  for (const ext of deps.extensions) {
    const contrib = ext.packageJSON?.contributes?.iconThemes?.find(t => t.id === deps.iconThemeId);
    if (contrib) return { manifest: path.join(ext.extensionPath, contrib.path), root: ext.extensionPath };
  }
  return null;
}

export async function loadFileIconTheme(deps: FileIconThemeDeps): Promise<LoadedFileIconTheme | null> {
  const location = userThemeLocation(deps);
  if (!location) return null;
  const { manifest, root } = location;
  const doc = await readTheme(deps, manifest);
  if (!doc) return null;

  const languages = buildLanguageMaps(
    deps.extensions.flatMap(e => e.packageJSON?.contributes?.languages ?? []),
  );

  const dir = path.dirname(manifest);
  const theme = buildFileIconTheme(doc, p => deps.toUri(path.resolve(dir, p)), languages);
  return { theme, resourceRoot: root };
}
