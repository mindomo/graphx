// git-flow.
// Handlers for the graph webview's messages (see context.ts).

import type { FeatureContext, HandlerTable } from './context';

export function flowFeature(ctx: FeatureContext) {
  const handlers = {
    checkFlowStatus: async () => {
      const installed = await ctx.git.isFlowInstalled();
      let initialized = false;
      let config = null;
      if (installed) {
        initialized = await ctx.git.isFlowInitialized();
        if (initialized) {
          config = await ctx.git.getFlowConfig();
        }
      }
      ctx.post({ type: 'flowStatus', payload: { installed, initialized, config } });
    },

    flowInit: async (message) => {
      await ctx.git.flowInit(message.payload);
      ctx.post({ type: 'operationComplete', payload: { operation: 'flowInit', success: true } });
      await ctx.refreshAll();
    },

    flowAction: async (message) => {
      const { flowType, action, name } = message.payload;
      if (action === 'start') {
        if (flowType === 'feature') await ctx.git.flowFeatureStart(name);
        else if (flowType === 'release') await ctx.git.flowReleaseStart(name);
        else if (flowType === 'hotfix') await ctx.git.flowHotfixStart(name);
        else throw new Error(`Unknown flow type: ${flowType}`);
      } else if (action === 'finish') {
        if (flowType === 'feature') await ctx.git.flowFeatureFinish(name);
        else if (flowType === 'release') await ctx.git.flowReleaseFinish(name);
        else if (flowType === 'hotfix') await ctx.git.flowHotfixFinish(name);
        else throw new Error(`Unknown flow type: ${flowType}`);
      } else {
        throw new Error(`Unknown flow action: ${action}`);
      }
      ctx.post({ type: 'operationComplete', payload: { operation: `flow-${action}`, success: true } });
      await ctx.refreshAll();
    },

    getFlowBranches: async () => {
      const branches = await ctx.git.getFlowBranches();
      ctx.post({ type: 'flowBranches', payload: branches });
    },
  } satisfies Partial<HandlerTable>;

  return { handlers };
}
