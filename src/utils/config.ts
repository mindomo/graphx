import * as vscode from 'vscode';
import { normalizeInteractiveRebaseMode, type InteractiveRebaseMode } from '../git/classic-rebase';
import { resolveGraphColors } from '../git/graph-colors';
import { DEFAULT_GRAPH_COLORS, DEFAULT_GRAPH_COLORS_LIGHT } from '@shared/graph/colors';

/**
 * Reads the `graphx.timeout` setting (in seconds) and returns the
 * equivalent in milliseconds for `GitService.setDefaultTimeout`. Falls back to
 * the 60s default when the value is missing or non-positive.
 */
export function readTimeoutMs(): number {
  const seconds = vscode.workspace.getConfiguration('graphx').get<number>('timeout', 60);
  return typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 60000;
}

/** Default number of commits loaded on the first graph render / refresh. */
export const DEFAULT_INITIAL_COMMIT_COUNT = 200;
/** Default number of extra commits fetched each time "Load more" is clicked. */
export const DEFAULT_LOAD_MORE_COMMIT_COUNT = 50;
/** Default for `graphx.autoLoadHistory`: on, so scrolling loads history. */
export const DEFAULT_AUTO_LOAD_HISTORY = true;

function readPositiveIntSetting(key: string, fallback: number): number {
  const raw = vscode.workspace.getConfiguration('graphx').get<number>(key, fallback);
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : fallback;
}

/**
 * Reads `graphx.initialCommitCount` — how many commits to load when the
 * graph first renders (and on refresh). Falls back to 200 when unset/invalid.
 */
export function readInitialCommitCount(): number {
  return readPositiveIntSetting('initialCommitCount', DEFAULT_INITIAL_COMMIT_COUNT);
}

/**
 * Reads `graphx.loadMoreCommitCount` — how many additional commits each
 * "Load more" click fetches. Falls back to 50 when unset/invalid.
 */
export function readLoadMoreCommitCount(): number {
  return readPositiveIntSetting('loadMoreCommitCount', DEFAULT_LOAD_MORE_COMMIT_COUNT);
}

/**
 * Reads `graphx.autoLoadHistory` — whether scrolling near the bottom of
 * the graph automatically fetches the next chunk (issue #61). Falls back to
 * the default (on) when unset or not a boolean.
 */
export function readAutoLoadHistory(): boolean {
  const raw = vscode.workspace
    .getConfiguration('graphx')
    .get<boolean>('autoLoadHistory', DEFAULT_AUTO_LOAD_HISTORY);
  return typeof raw === 'boolean' ? raw : DEFAULT_AUTO_LOAD_HISTORY;
}

/** `graphx.bundleParallelLines` — squeeze idle parallel graph lines (lane-bundling.ts). Default on. */
export function readBundleParallelLines(): boolean {
  const raw = vscode.workspace.getConfiguration('graphx').get<boolean>('bundleParallelLines', true);
  return typeof raw === 'boolean' ? raw : true;
}

export type CommitDetailsTab = 'commit' | 'changes';

/**
 * Reads `graphx.commitDetails.defaultTab` — the tab the details panel
 * opens on when a commit is selected (issue #72). Anything but `'changes'`
 * falls back to the default, `'commit'`.
 */
export function readCommitDetailsDefaultTab(): CommitDetailsTab {
  const raw = vscode.workspace.getConfiguration('graphx').get<string>('commitDetails.defaultTab', 'commit');
  return raw === 'changes' ? 'changes' : 'commit';
}

/**
 * Reads `graphx.showReflogCommits` — whether the graph also shows
 * commits only the HEAD/local-branch reflogs remember (issue #64). Off by
 * default; anything but a boolean `true` counts as off.
 */
/** graphx.showSignatureStatus: show signature icons in the graph (default on). */
export function readShowSignatureStatus(): boolean {
  return vscode.workspace.getConfiguration('graphx').get<boolean>('showSignatureStatus', true) !== false;
}

export function readShowReflogCommits(): boolean {
  return vscode.workspace.getConfiguration('graphx').get<boolean>('showReflogCommits', false) === true;
}

/**
 * Reads `graphx.interactiveRebase.mode` — whether interactive rebase
 * opens the GUI editor (`ui`, default) or runs classic `git rebase -i` in the
 * integrated terminal (`classic`).
 */
export function readInteractiveRebaseMode(): InteractiveRebaseMode {
  return normalizeInteractiveRebaseMode(
    vscode.workspace.getConfiguration('graphx').get<string>('interactiveRebase.mode', 'ui'),
  );
}

/** Line style used when drawing the commit graph. */
export type GraphStyle = 'rounded' | 'angular';

/** Default value of `graphx.graphStyle`. */
export const DEFAULT_GRAPH_STYLE: GraphStyle = 'rounded';

/** Maps any raw setting value to a supported graph style (`rounded` fallback). */
export function normalizeGraphStyle(value: unknown): GraphStyle {
  return value === 'angular' ? 'angular' : 'rounded';
}

/**
 * Reads `graphx.graphStyle` — `rounded` (default) draws smooth curves,
 * `angular` draws straight lines with right-angled elbows. Falls back to
 * `rounded` when unset or invalid.
 */
export function readGraphStyle(): GraphStyle {
  return normalizeGraphStyle(
    vscode.workspace.getConfiguration('graphx').get<string>('graphStyle', DEFAULT_GRAPH_STYLE),
  );
}

/**
 * Reads `graphx.diffEncoding` for a repository — the encoding used to
 * decode diff/file content that is not valid UTF-8 (issue #101). `auto` (the
 * default) follows VS Code's `files.encoding` for that folder. The raw name is
 * returned; `GitService.setFallbackEncoding` maps it and ignores UTF-8 or
 * unsupported values.
 */
export function readDiffEncoding(repoPath: string): string {
  const scope = vscode.Uri.file(repoPath);
  const raw = vscode.workspace.getConfiguration('graphx', scope).get<string>('diffEncoding', 'auto');
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (value && value.toLowerCase() !== 'auto') return value;
  return vscode.workspace.getConfiguration('files', scope).get<string>('encoding', 'utf8') ?? 'utf8';
}

/** Whether the user set a key at any level (not its default). */
function isSet(cfg: vscode.WorkspaceConfiguration, key: string): boolean {
  const scope = cfg.inspect(key);
  return scope?.globalValue !== undefined
    || scope?.workspaceValue !== undefined
    || scope?.workspaceFolderValue !== undefined;
}

/**
 * The lane colours for the active kind of theme: `graphx.graphColors`, or
 * `graphx.graphColorsLight` on a light one. Someone who set only the first
 * (it was once the only list) keeps those colours on every theme.
 */
export function readGraphColors(light: boolean): string[] {
  const cfg = vscode.workspace.getConfiguration('graphx');
  if (!light) return resolveGraphColors(cfg.get('graphColors'), DEFAULT_GRAPH_COLORS);
  const key = !isSet(cfg, 'graphColorsLight') && isSet(cfg, 'graphColors') ? 'graphColors' : 'graphColorsLight';
  return resolveGraphColors(cfg.get(key), DEFAULT_GRAPH_COLORS_LIGHT);
}

/** Where author/committer avatars come from: fetched from Gravatar/GitHub,
 *  generated locally with no network access, or not shown at all. */
export type AvatarMode = 'online' | 'local' | 'off';
const AVATAR_MODES: readonly AvatarMode[] = ['online', 'local', 'off'];

/**
 * Reads `graphx.avatars`. Until the user sets it, the deprecated
 * `graphx.showAvatars: false` it replaced still maps to `off`, so
 * people who had turned avatars off don't get them back on upgrade. An
 * unknown value falls back to the `online` default.
 */
export function readAvatarMode(): AvatarMode {
  const cfg = vscode.workspace.getConfiguration('graphx');
  if (!isSet(cfg, 'avatars') && cfg.get<boolean>('showAvatars', true) === false) return 'off';
  const raw = cfg.get<string>('avatars', 'online');
  return AVATAR_MODES.includes(raw as AvatarMode) ? (raw as AvatarMode) : 'online';
}

/** Commit dates shown as absolute date/time or relative time (issue #125). */
export type DateType = 'absolute' | 'relative';
/** For absolute dates: the locale's own format, or a custom pattern. */
export type DateFormat = 'default' | 'custom';

export interface DateFormatSettings {
  type: DateType;
  format: DateFormat;
  pattern: string;
  locale: string;
}

/**
 * Reads `graphx.dateType` (`absolute` | `relative`),
 * `graphx.dateFormat` (`default` | `custom`, for absolute dates),
 * `graphx.dateFormatPattern` (used when `custom`) and
 * `graphx.dateLocale` (BCP 47 tag; empty = VS Code's default).
 * Unknown values fall back to `absolute` / `default`.
 */
export function readDateFormat(): DateFormatSettings {
  const config = vscode.workspace.getConfiguration('graphx');
  const pattern = config.get<string>('dateFormatPattern', '');
  const locale = config.get<string>('dateLocale', '');
  return {
    type: config.get<string>('dateType', 'absolute') === 'relative' ? 'relative' : 'absolute',
    format: config.get<string>('dateFormat', 'default') === 'custom' ? 'custom' : 'default',
    pattern: typeof pattern === 'string' ? pattern.trim() : '',
    locale: typeof locale === 'string' ? locale.trim() : '',
  };
}

/**
 * Reads `graphx.autoWriteCommitGraph` — whether the graph may write the
 * repository's commit-graph file in the background so large histories load
 * fast. On unless explicitly turned off.
 */
export function readAutoWriteCommitGraph(): boolean {
  return vscode.workspace.getConfiguration('graphx').get<boolean>('autoWriteCommitGraph', true) !== false;
}
