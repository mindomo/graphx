import { describe, it, expect } from 'vitest';
import { branchLabel, refLaneColors } from '../lane-colors';
import type { Commit, GraphDotData } from '../../types';

const commit = (refs: Commit['refs']) => ({ refs }) as Commit;
const dot = (color: number, colorOverride?: string) => ({ color, colorOverride }) as GraphDotData;

describe('lane colours', () => {
  it('labels remote branches remote/name, whichever form the name comes in', () => {
    expect(branchLabel({ name: 'main' })).toBe('main');
    expect(branchLabel({ name: 'origin/main', remote: 'origin' })).toBe('origin/main');
    expect(branchLabel({ name: 'main', remote: 'origin' })).toBe('origin/main');
  });

  it('gives each ref the colour of the first row it is on, an override winning over the palette', () => {
    const commits = [
      commit([]),
      commit([{ type: 'branch', name: 'main' }, { type: 'remote-branch', name: 'main', remote: 'origin' }] as Commit['refs']),
      commit([{ type: 'branch', name: 'topic' }] as Commit['refs']),
      commit([{ type: 'branch', name: 'main' }] as Commit['refs']),
      commit([{ type: 'tag', name: 'v1' }] as Commit['refs']),
    ];
    const dots = [dot(0), dot(1), dot(2, '#abcdef'), dot(3), undefined];
    expect(refLaneColors(commits, dots, ['#a', '#b', '#c'])).toEqual({ main: '#b', 'origin/main': '#b', topic: '#abcdef' });
  });
});
