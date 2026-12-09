import { describe, it, expect, vi } from 'vitest';

// The factories only build closures; nothing touches vscode until a handler runs.
vi.mock('vscode', () => ({}));

import type { FeatureContext } from '../context';
import { branchesFeature } from '../branches';
import { rebaseFeature } from '../rebase';
import { commitsFeature } from '../commits';
import { syncFeature } from '../sync';
import { remotesFeature } from '../remotes';
import { tagsFeature } from '../tags';
import { stashFeature } from '../stash';
import { worktreesFeature } from '../worktrees';
import { diffFeature } from '../diff';
import { conflictsFeature } from '../conflicts';
import { bisectFeature } from '../bisect';
import { flowFeature } from '../flow';
import { lfsFeature } from '../lfs';
import { miscFeature } from '../misc';

const factories = {
  branchesFeature, rebaseFeature, commitsFeature, syncFeature, remotesFeature, tagsFeature, stashFeature,
  worktreesFeature, diffFeature, conflictsFeature, bisectFeature, flowFeature, lfsFeature, miscFeature,
};

describe('features', () => {
  it('handle disjoint message types (MainPanel spreads them into one table, so a duplicate would be silently overridden)', () => {
    const ctx = {} as FeatureContext;
    const owner = new Map<string, string>();
    const duplicates: string[] = [];
    for (const [name, make] of Object.entries(factories)) {
      for (const type of Object.keys(make(ctx).handlers)) {
        if (owner.has(type)) duplicates.push(`${type}: ${owner.get(type)} and ${name}`);
        owner.set(type, name);
      }
    }
    expect(duplicates).toEqual([]);
    expect(owner.size).toBeGreaterThan(80);
  });
});
