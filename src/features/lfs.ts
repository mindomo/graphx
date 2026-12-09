// Git LFS files and locks, and submodules.
// Handlers for the graph webview's messages (see context.ts).

import type { FeatureContext, HandlerTable } from './context';

export function lfsFeature(ctx: FeatureContext) {
  /**
   * Posts LFS file status (local) and lock status (lock server). Locks are only
   * requested when the repo actually tracks LFS files, so repos without LFS
   * never touch the lock server (issue #70).
   */
  async function postLfsData(): Promise<void> {
    const files = await ctx.git.lfsLsFiles();
    const locks = files.length > 0 ? await ctx.git.lfsLocks() : [];
    ctx.post({ type: 'lfsData', payload: { files, locks } });
  }

  const handlers = {
    getLfsFiles: async (message) => {
      if (message.payload?.recheckLocks) { ctx.git.resetLfsLocksBackoff(); }
      await postLfsData();
    },

    lfsLock: async (message) => {
      await ctx.git.lfsLock(message.payload.file);
      ctx.post({ type: 'operationComplete', payload: { operation: 'lfsLock', success: true } });
      // Refresh LFS data
      await postLfsData();
    },

    lfsUnlock: async (message) => {
      await ctx.git.lfsUnlock(message.payload.file, message.payload.force);
      ctx.post({ type: 'operationComplete', payload: { operation: 'lfsUnlock', success: true } });
      // Refresh LFS data
      await postLfsData();
    },

    getSubmodules: async () => {
      const submodules = await ctx.git.submoduleStatus();
      ctx.post({ type: 'submoduleData', payload: submodules });
    },

    submoduleUpdate: async () => {
      await ctx.git.submoduleUpdate(true);
      ctx.post({ type: 'operationComplete', payload: { operation: 'submoduleUpdate', success: true } });
    },
  } satisfies Partial<HandlerTable>;

  return { handlers };
}
