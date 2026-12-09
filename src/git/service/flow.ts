// git-flow, implemented with plain git (no git-flow binary needed).
// GitService methods, installed on its prototype by git-service.ts; `this` is the service.
import type { GitService } from '../git-service';
import { GitError } from '../git-error';

type GitFlowConfig = {
  productionBranch: string;
  developBranch: string;
  featurePrefix: string;
  releasePrefix: string;
  hotfixPrefix: string;
  versionTagPrefix: string;
};
export const flowMethods = {
  async pullRebaseBranchesBehindUpstream(this: GitService, branchNames: string[]): Promise<void> {
    const names = Array.from(new Set(branchNames.filter(Boolean)));
    if (names.length === 0) return;
    const nameSet = new Set(names);
    const branches = await this.branches();
    const behindBranches = branches
      .filter(branch => !branch.remote && nameSet.has(branch.name) && !!branch.upstream && !branch.upstreamGone && branch.behind > 0);
    if (behindBranches.length === 0) return;

    const currentBranch = branches.find(branch => branch.current && !branch.remote)?.name;
    const originalRef = currentBranch
      ?? await this.exec(['rev-parse', '--verify', 'HEAD'], { silent: true }).then(s => s.trim()).catch(() => undefined);
    let checkedOutBranch = currentBranch;

    for (const branch of behindBranches) {
      if (checkedOutBranch !== branch.name) {
        await this.checkout(branch.name);
        checkedOutBranch = branch.name;
      }
      await this.pull(undefined, undefined, { rebase: true });
    }

    if (originalRef && checkedOutBranch !== originalRef) {
      await this.checkout(originalRef);
    }
  },

  async requireFlowConfig(this: GitService): Promise<GitFlowConfig> {
    const config = await this.getFlowConfig();
    if (!config) {
      throw new GitError('Git Flow is not initialized for this repository.', 1, ['flow']);
    }
    return config;
  },

  flowConfigMatches(this: GitService, config: GitFlowConfig, options: GitFlowConfig): boolean {
    return config.productionBranch === options.productionBranch
      && config.developBranch === options.developBranch
      && config.featurePrefix === options.featurePrefix
      && config.releasePrefix === options.releasePrefix
      && config.hotfixPrefix === options.hotfixPrefix
      && config.versionTagPrefix === options.versionTagPrefix;
  },

  async clearFlowBranchConfig(this: GitService): Promise<void> {
    await Promise.all([
      this.exec(['config', '--local', '--unset-all', 'gitflow.branch.master'], { silent: true }).catch(() => undefined),
      this.exec(['config', '--local', '--unset-all', 'gitflow.branch.develop'], { silent: true }).catch(() => undefined),
    ]);
  },

  async writeFlowConfig(this: GitService, options: GitFlowConfig): Promise<void> {
    await this.exec(['config', '--local', '--replace-all', 'gitflow.branch.master', options.productionBranch]);
    await this.exec(['config', '--local', '--replace-all', 'gitflow.branch.develop', options.developBranch]);
    await this.exec(['config', '--local', '--replace-all', 'gitflow.prefix.feature', options.featurePrefix]);
    await this.exec(['config', '--local', '--replace-all', 'gitflow.prefix.release', options.releasePrefix]);
    await this.exec(['config', '--local', '--replace-all', 'gitflow.prefix.hotfix', options.hotfixPrefix]);
    await this.exec(['config', '--local', '--replace-all', 'gitflow.prefix.versiontag', options.versionTagPrefix]);
  },

  async flowInit(this: GitService, options: {
    productionBranch: string;
    developBranch: string;
    featurePrefix: string;
    releasePrefix: string;
    hotfixPrefix: string;
    versionTagPrefix: string;
  }): Promise<string> {
    if (options.productionBranch === options.developBranch) {
      throw new GitError('Git Flow production and develop branches must be different.', 1, ['flow', 'init']);
    }

    if (!(await this.localBranchExists(options.productionBranch))) {
      throw new GitError(
        `Branch '${options.productionBranch}' does not exist. Create the production branch first or ensure at least one commit exists.`,
        1,
        ['flow', 'init']
      );
    }
    await this.pullRebaseBranchesBehindUpstream([options.productionBranch]);

    await this.clearFlowBranchConfig();
    await this.exec(['config', '--local', '--replace-all', 'gitflow.branch.master', options.productionBranch]);
    await this.exec(['config', '--local', '--replace-all', 'gitflow.branch.develop', options.developBranch]);
    await this.exec(['flow', 'init', '-f', '-d']);

    if (!(await this.localBranchExists(options.developBranch))) {
      await this.exec(['branch', options.developBranch, options.productionBranch]);
    }
    await this.assertLocalBranchExists(options.developBranch, 'Git Flow initialization');

    await this.writeFlowConfig(options);

    const persistedConfig = await this.getFlowConfig();
    if (!persistedConfig || !this.flowConfigMatches(persistedConfig, options)) {
      throw new GitError('Git Flow initialization did not persist the requested configuration.', 1, ['flow', 'init']);
    }

    return 'Git Flow initialized';
  },

  async flowFeatureStart(this: GitService, name: string): Promise<string> {
    this.assertSafeRef(name, 'flow feature start');
    const config = await this.requireFlowConfig();
    await this.pullRebaseBranchesBehindUpstream([config.developBranch]);
    const result = await this.exec(['flow', 'feature', 'start', name]);
    await this.assertLocalBranchExists(`${config.featurePrefix}${name}`, 'Git Flow feature start');
    return result;
  },

  async flowFeatureFinish(this: GitService, name: string): Promise<string> {
    this.assertSafeRef(name, 'flow feature finish');
    const config = await this.requireFlowConfig();
    await this.pullRebaseBranchesBehindUpstream([
      config.developBranch,
      `${config.featurePrefix}${name}`,
    ]);
    return this.exec(['flow', 'feature', 'finish', name]);
  },

  async flowReleaseStart(this: GitService, version: string): Promise<string> {
    this.assertSafeRef(version, 'flow release start');
    const config = await this.requireFlowConfig();
    await this.pullRebaseBranchesBehindUpstream([config.developBranch]);
    const result = await this.exec(['flow', 'release', 'start', version]);
    await this.assertLocalBranchExists(`${config.releasePrefix}${version}`, 'Git Flow release start');
    return result;
  },

  async flowReleaseFinish(this: GitService, version: string): Promise<string> {
    this.assertSafeRef(version, 'flow release finish');
    const config = await this.requireFlowConfig();
    await this.pullRebaseBranchesBehindUpstream([
      config.productionBranch,
      config.developBranch,
      `${config.releasePrefix}${version}`,
    ]);
    return this.exec(['flow', 'release', 'finish', '-m', version, version]);
  },

  async flowHotfixStart(this: GitService, version: string): Promise<string> {
    this.assertSafeRef(version, 'flow hotfix start');
    const config = await this.requireFlowConfig();
    await this.pullRebaseBranchesBehindUpstream([config.productionBranch]);
    const result = await this.exec(['flow', 'hotfix', 'start', version]);
    await this.assertLocalBranchExists(`${config.hotfixPrefix}${version}`, 'Git Flow hotfix start');
    return result;
  },

  async flowHotfixFinish(this: GitService, version: string): Promise<string> {
    this.assertSafeRef(version, 'flow hotfix finish');
    const config = await this.requireFlowConfig();
    await this.pullRebaseBranchesBehindUpstream([
      config.productionBranch,
      config.developBranch,
      `${config.hotfixPrefix}${version}`,
    ]);
    return this.exec(['flow', 'hotfix', 'finish', '-m', version, version]);
  },

  async getFlowConfig(this: GitService): Promise<GitFlowConfig | null> {
    try {
      const [production, develop, feature, release, hotfix, versionTag] = await Promise.all([
        this.exec(['config', '--local', '--get', 'gitflow.branch.master']).then(s => s.trim()),
        this.exec(['config', '--local', '--get', 'gitflow.branch.develop']).then(s => s.trim()),
        this.exec(['config', '--local', '--get', 'gitflow.prefix.feature']).then(s => s.trim()),
        this.exec(['config', '--local', '--get', 'gitflow.prefix.release']).then(s => s.trim()),
        this.exec(['config', '--local', '--get', 'gitflow.prefix.hotfix']).then(s => s.trim()),
        this.exec(['config', '--local', '--get', 'gitflow.prefix.versiontag']).then(s => s.trim()).catch(() => ''),
      ]);
      return {
        productionBranch: production,
        developBranch: develop,
        featurePrefix: feature,
        releasePrefix: release,
        hotfixPrefix: hotfix,
        versionTagPrefix: versionTag,
      };
    } catch (err) {
      if (err instanceof GitError && err.exitCode === 1) return null;
      console.warn('Git Graph Next: failed to get flow config:', err instanceof Error ? err.message : err);
      return null;
    }
  },

  async getFlowBranches(this: GitService): Promise<{ features: string[]; releases: string[]; hotfixes: string[] }> {
    const config = await this.getFlowConfig();
    if (!config) return { features: [], releases: [], hotfixes: [] };

    const raw = await this.exec(['branch', '--list']).then(s => s.trim());
    const branches = raw.split('\n').map(b => b.replace(/^\*?\s+/, '').trim()).filter(Boolean);

    return {
      features: branches.filter(b => b.startsWith(config.featurePrefix)),
      releases: branches.filter(b => b.startsWith(config.releasePrefix)),
      hotfixes: branches.filter(b => b.startsWith(config.hotfixPrefix)),
    };
  },

  async isFlowInstalled(this: GitService): Promise<boolean> {
    try {
      await this.exec(['flow', 'version']);
      return true;
    } catch (err) { console.warn('Git Graph Next: flow version check failed:', err instanceof Error ? err.message : err); return false; }
  },

  async isFlowInitialized(this: GitService): Promise<boolean> {
    try {
      const config = await this.getFlowConfig();
      if (!config) return false;
      const [productionExists, developExists] = await Promise.all([
        this.localBranchExists(config.productionBranch),
        this.localBranchExists(config.developBranch),
      ]);
      return productionExists && developExists;
    } catch (err) {
      if (err instanceof GitError && err.exitCode === 1) return false;
      console.warn('Git Graph Next: flow init check failed:', err instanceof Error ? err.message : err);
      return false;
    }
  },
};
