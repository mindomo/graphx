import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => {
  const uri = (p: string) => ({ fsPath: p, path: p, toString: () => p });
  return {
    Uri: { file: uri, joinPath: (base: { path: string }, ...parts: string[]) => uri([base.path, ...parts].join('/')) },
  };
});

import * as vscode from 'vscode';
import { webviewHtml } from '../webview-support';

const webview = {
  cspSource: 'https://abc.vscode-cdn.net',
  asWebviewUri: (u: { path: string }) => `https://abc.vscode-cdn.net${u.path}`,
} as unknown as vscode.Webview;

describe('webviewHtml', () => {
  it.each(['main', 'sidebar', 'branches'] as const)('loads the %s bundle as an ES module with the CSP nonce', (bundle) => {
    const html = webviewHtml(webview, vscode.Uri.file('/ext'), bundle);
    const tags = html.match(/<script\b[^>]*>/g) ?? [];
    expect(tags).toHaveLength(1);
    const script = tags[0] ?? '';
    // Vite 8's lazy-chunk loader uses import.meta: a classic script fails to parse.
    expect(script).toContain('type="module"');
    expect(script).toContain(`src="https://abc.vscode-cdn.net/ext/webview-ui/dist/${bundle}.js"`);
    const nonce = script.match(/nonce="([^"]+)"/)?.[1];
    expect(nonce).toMatch(/^[A-Za-z0-9]{32}$/);
    expect(html).toContain(`'nonce-${nonce}'`);
  });
});
