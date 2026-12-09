import { describe, it, expect } from 'vitest';
import { trimDiffContent } from '../diff-content';
import type { DiffData } from '../types';

function diff(oldText: string, newText: string, lines: DiffData['hunks'][number]['lines']): DiffData {
  return {
    file: 'a.ts', isBinary: false, isImage: false,
    content: { oldText, newText, oldPath: 'a.ts', newPath: 'a.ts' },
    hunks: [{ header: '@@', oldStart: 1, oldLines: 0, newStart: 1, newLines: 0, lines }],
  };
}

describe('trimDiffContent', () => {
  it('keeps each side up to the last line the hunks show', () => {
    const d = diff('a\nb\nc\nd\n', 'a\nB\nc\nd\ne\n', [
      { type: 'context', content: 'a', oldLineNumber: 1, newLineNumber: 1 },
      { type: 'delete', content: 'b', oldLineNumber: 2 },
      { type: 'add', content: 'B', newLineNumber: 2 },
      { type: 'context', content: 'c', oldLineNumber: 3, newLineNumber: 3 },
    ]);
    expect(trimDiffContent(d).content).toEqual({ oldText: 'a\nb\nc\n', newText: 'a\nB\nc\n', oldPath: 'a.ts', newPath: 'a.ts' });
    // The input is left as it was.
    expect(d.content!.newText).toBe('a\nB\nc\nd\ne\n');
  });

  it('keeps CRLF and lone CR line endings, and empties a side the hunks never show', () => {
    const d = diff('x\r\ny\r\nz', 'p\rq\rr', [{ type: 'add', content: 'q', newLineNumber: 2 }]);
    expect(trimDiffContent(d).content).toMatchObject({ oldText: '', newText: 'p\rq\r' });
  });

  it('returns the same object when nothing is cut, and passes null and contentless diffs through', () => {
    const d = diff('a', 'b', [{ type: 'context', content: 'a', oldLineNumber: 1, newLineNumber: 1 }]);
    expect(trimDiffContent(d)).toBe(d);
    expect(trimDiffContent(null)).toBeNull();
    const plain = { ...d, content: undefined };
    expect(trimDiffContent(plain)).toBe(plain);
  });
});
