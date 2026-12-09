import type { DiffData } from './types';

/**
 * The diff as the webview needs it: each side's text only up to the last line
 * its hunks show. That is all the highlighter reads (FileDiffView: later lines
 * can't change the colours of earlier ones), so a change near the top of a
 * large file doesn't post the whole file twice.
 */
export function trimDiffContent(diff: DiffData): DiffData;
export function trimDiffContent(diff: DiffData | null): DiffData | null;
export function trimDiffContent(diff: DiffData | null): DiffData | null {
  if (!diff?.content) return diff;
  let oldMax = 0;
  let newMax = 0;
  for (const hunk of diff.hunks) {
    for (const line of hunk.lines) {
      if (line.oldLineNumber !== undefined && line.oldLineNumber > oldMax) oldMax = line.oldLineNumber;
      if (line.newLineNumber !== undefined && line.newLineNumber > newMax) newMax = line.newLineNumber;
    }
  }
  const oldText = firstLines(diff.content.oldText, oldMax);
  const newText = firstLines(diff.content.newText, newMax);
  if (oldText === diff.content.oldText && newText === diff.content.newText) return diff;
  return { ...diff, content: { ...diff.content, oldText, newText } };
}

/** The first `n` lines of `text`, with their line endings. */
function firstLines(text: string, n: number): string {
  if (n <= 0) return '';
  let end = -1;
  for (let k = 0; k < n; k++) {
    end = nextLineEnd(text, end + 1);
    if (end < 0) return text;
  }
  return text.slice(0, end + 1);
}

/** Index of the last character of the line ending that starts at or after `from` (\n, \r\n or a lone \r). */
function nextLineEnd(text: string, from: number): number {
  for (let i = from; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 10) return i;
    if (c === 13) return text.charCodeAt(i + 1) === 10 ? i + 1 : i;
  }
  return -1;
}
