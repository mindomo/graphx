import type * as vscode from 'vscode';
import type { GitService } from '../git/git-service';
import type { ExtensionMessage, WebviewMessage } from '@shared/protocol/messages';

// The graph webview's messages are handled per feature: each src/features/<x>.ts
// exports `<x>Feature(ctx)`, returning handlers for its message types (and,
// if it keeps per-repo state, `onRepoSwap`). MainPanel merges them into one
// HandlerTable, so a message type without a handler is a type error.

export type WebviewMessageType = WebviewMessage['type'];
export type MessageOf<T extends WebviewMessageType> = Extract<WebviewMessage, { type: T }>;
export type Handler<T extends WebviewMessageType> = (message: MessageOf<T>) => Promise<void> | void;
/** One handler per message type the graph webview sends. */
export type HandlerTable = { [T in WebviewMessageType]: Handler<T> };

export interface Feature {
  handlers: Partial<HandlerTable>;
  /** The panel switched repositories: drop requests still in flight. */
  onRepoSwap?(): void;
}

/** What a feature needs from the panel it runs in. Reads are live (a repo switch changes `git`/`repoPath`). */
export interface FeatureContext {
  readonly git: GitService;
  readonly repoPath: string;
  readonly extensionUri: vscode.Uri;
  post(msg: ExtensionMessage): void;
  /** Re-reads the log and branches ('full') or only the working-tree row ('status'). */
  refreshAll(scope?: 'full' | 'status'): Promise<void>;
  /** A full hash shortened for titles; other refs unchanged. */
  abbrev(ref: string): Promise<string>;
  /** A webview-supplied repo-relative path, resolved and checked to stay inside the repo. */
  resolveRepoRelativePath(rel: unknown, op: string): string;
  /** A webview-supplied path checked to be safe as a git argument. */
  assertSafeArgPath(p: unknown, op: string): string;
  /** The conflicted files of a paused operation, as last shown. */
  allConflictFiles: string[];
  maybeWriteCommitGraph(): void;
}
