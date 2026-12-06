import { describe, it, expect } from 'vitest';
import { buildFileTree, statusColor } from '../fileTree';

describe('buildFileTree', () => {
  it('puts folders first, compacts single-folder chains and keeps rename sources', () => {
    const tree = buildFileTree([
      { path: 'z.txt', status: 'A' },
      { path: 'src/lib/util/a.ts', status: 'R', oldPath: 'src/lib/a.ts' },
      { path: 'src/lib/util/b.ts', status: 'M' },
    ]);
    expect(tree.map(n => n.name)).toEqual(['src/lib/util', 'z.txt']);
    expect(tree[0].path).toBe('src/lib/util');
    expect(tree[0].children.map(n => [n.name, n.status, n.oldPath])).toEqual([
      ['a.ts', 'R', 'src/lib/a.ts'],
      ['b.ts', 'M', undefined],
    ]);
  });
});

describe('statusColor', () => {
  it('maps statuses to the git decoration colours', () => {
    expect(statusColor('A')).toContain('addedResourceForeground');
    expect(statusColor('?')).toBe('var(--text-secondary)');
  });
});
