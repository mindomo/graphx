import { describe, it, expect } from 'vitest';
import { pickerItems, refName, refSections, showable, type RefSource } from '../ref-picker';

const br = (name: string, over: Record<string, unknown> = {}) => ({ name, hash: 'h', current: false, ahead: 0, behind: 0, ...over });

const source = (over: Partial<RefSource> = {}): RefSource => ({
  branches: [
    br('main', { current: true, ahead: 1 }),
    br('topic'),
    br('origin', { remote: 'origin' }), // origin/HEAD, as git lists it
    br('origin/main', { remote: 'origin' }),
  ],
  tags: ['v2', 'v1'],
  colors: { topic: '#ff7a45' },
  worktreeOf: name => (name === 'topic' ? '/wt' : undefined),
  upstream: 'origin/main',
  ...over,
});

const rows = (filter: string, src = source(), collapsed: Record<string, boolean> = {}) =>
  pickerItems(filter, key => collapsed[key], b => refSections(src, b));
const labels = (items: ReturnType<typeof rows>) => items.map(i => (i.kind === 'group' ? `[${i.label}${i.collapsed ? ` ${i.count}` : ''}]` : i.label));

describe('ref picker rows', () => {
  it('groups Local, each remote and Tags; remotes and tags start folded with their count', () => {
    expect(labels(rows(''))).toEqual(['[Local]', 'main', 'topic', '[origin 1]', '[Tags 2]']);
    expect(labels(rows('', source(), { 'remote:origin': false, local: true }))).toEqual(['[Local 2]', '[origin]', 'origin/main', '[Tags 2]']);
  });

  it('a filter shows every match, folded or not, and leaves out empty groups', () => {
    expect(labels(rows('MAIN'))).toEqual(['[Local]', 'main', '[origin]', 'origin/main']);
    expect(labels(rows('zzz'))).toEqual([]);
  });

  it('marks the current branch, a worktree’s branch, the upstream; full refs as values', () => {
    const items = rows('', source(), { 'remote:origin': false }).filter(showable);
    const [main, topic, upstream] = items;
    expect(main).toMatchObject({ icon: 'check', sub: 'current', ahead: 1, isCurrent: true, value: 'refs/heads/main' });
    expect(topic).toMatchObject({ icon: 'worktree', sub: '/wt', value: 'refs/heads/topic' });
    expect(upstream).toMatchObject({ icon: 'cloud', sub: 'upstream', value: 'refs/remotes/origin/main' });
    expect(items.map(refName)).toEqual(['main', 'topic', 'origin/main']);
  });

  it('leaves out what is being compared', () => {
    expect(labels(rows('', source({ exclude: 'main' }), { tags: false }))).toEqual(['[Local]', 'topic', '[origin 1]', '[Tags]', 'v2', 'v1']);
    expect(labels(rows('v', source({ exclude: 'v2' })))).toEqual(['[Tags]', 'v1']);
  });
});
