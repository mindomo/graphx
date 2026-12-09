import * as vscode from 'vscode';
import * as path from 'path';
import { readFile } from 'fs/promises';
import { loadFileIconTheme } from '../services/file-icon-theme';
import type { FileIconTheme } from '../utils/icon-theme';
import { webviewCsp } from '../utils/webview-csp';

// What every webview of the extension needs: its HTML shell, the folders it
// may load from, the tree settings and the file icon theme. Shared by the
// graph (MainPanel, editor tab and Source Control view) and the Branches view.

export type WebviewBundle = 'main' | 'sidebar' | 'branches';

export function baseResourceRoots(extensionUri: vscode.Uri): vscode.Uri[] {
  return [
    vscode.Uri.joinPath(extensionUri, 'webview-ui', 'dist'),
    vscode.Uri.joinPath(extensionUri, 'node_modules', '@vscode', 'codicons', 'dist'),
  ];
}

export function getNonce(): string {
  let text = '';
  const possible = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  for (let i = 0; i < 32; i++) {
    text += possible.charAt(Math.floor(Math.random() * possible.length));
  }
  return text;
}

/**
 * The page that loads one of the webview bundles (`<bundle>.js` / `.css`).
 * The bundles are ES modules: Vite 8's lazy-chunk loader (Shiki languages in
 * main.js) uses `import.meta`, a syntax error in a classic script, so without
 * `type="module"` the whole bundle fails to parse and the page stays blank.
 */
export function webviewHtml(webview: vscode.Webview, extensionUri: vscode.Uri, bundle: WebviewBundle): string {
  const distUri = vscode.Uri.joinPath(extensionUri, 'webview-ui', 'dist');
  const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(distUri, `${bundle}.js`));
  const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(distUri, `${bundle}.css`));
  const codiconUri = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, 'node_modules', '@vscode', 'codicons', 'dist', 'codicon.css'),
  );
  const nonce = getNonce();

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="${webviewCsp(webview.cspSource, nonce)}">
  <link rel="stylesheet" href="${codiconUri}">
  <link rel="stylesheet" href="${styleUri}">
  <title>Git Graph Next</title>
</head>
<body>
  <div id="app"></div>
  <script type="module" nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
}

/** `workbench.tree.indent` / `renderIndentGuides`, as the webview file lists use them. */
export function readTreeSettings(): { indent: number; renderIndentGuides: 'none' | 'onHover' | 'always' } {
  const cfg = vscode.workspace.getConfiguration('workbench.tree');
  const indent = cfg.get<number>('indent', 8);
  const guides = cfg.get<string>('renderIndentGuides', 'onHover');
  return {
    // VS Code clamps the setting to 4..40.
    indent: Math.min(40, Math.max(4, Number.isFinite(indent) ? indent : 8)),
    renderIndentGuides: guides === 'none' || guides === 'always' ? guides : 'onHover',
  };
}

export function colorThemeKind(): 'light' | 'dark' | 'highContrast' | 'highContrastLight' {
  switch (vscode.window.activeColorTheme?.kind) {
    case 1: return 'light';
    case 3: return 'highContrast';
    case 4: return 'highContrastLight';
    default: return 'dark';
  }
}

/**
 * The file icon theme for a webview's file lists (issue #60): the user's theme
 * when the webview can draw it (images, or a font theme such as Seti), else the
 * bundled Material Icon Theme. The theme's folder is added to the webview's
 * localResourceRoots so it can load the images or font.
 */
export async function loadWebviewIconTheme(webview: vscode.Webview, extensionUri: vscode.Uri): Promise<FileIconTheme | null> {
  const bundledRoot = path.join(extensionUri.fsPath, 'node_modules', 'material-icon-theme');
  const loaded = await loadFileIconTheme({
    iconThemeId: vscode.workspace.getConfiguration('workbench').get<string | null>('iconTheme'),
    extensions: (vscode.extensions?.all ?? []) as never,
    bundledRoot,
    bundledManifest: path.join(bundledRoot, 'dist', 'material-icons.json'),
    readFile: p => readFile(p, 'utf8'),
    toUri: p => webview.asWebviewUri(vscode.Uri.file(p)).toString(),
  });
  if (loaded) {
    webview.options = {
      ...webview.options,
      localResourceRoots: [...baseResourceRoots(extensionUri), vscode.Uri.file(loaded.resourceRoot)],
    };
  }
  return loaded?.theme ?? null;
}
