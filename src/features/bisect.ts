// git bisect.
// Handlers for the graph webview's messages (see context.ts).

import type { FeatureContext, HandlerTable } from './context';

export function bisectFeature(ctx: FeatureContext) {
  const handlers = {
    bisectStart: async (message) => {
      const result = await ctx.git.bisectStart(message.payload.bad, message.payload.good);
      ctx.post({ type: 'operationComplete', payload: { operation: 'bisectStart', success: true } });
      ctx.post({ type: 'bisectResult', payload: { message: result } });
      await ctx.refreshAll();
    },

    bisectGood: async (message) => {
      const result = await ctx.git.bisectGood(message.payload.ref);
      ctx.post({ type: 'bisectResult', payload: { message: result } });
      await ctx.refreshAll();
    },

    bisectBad: async (message) => {
      const result = await ctx.git.bisectBad(message.payload.ref);
      ctx.post({ type: 'bisectResult', payload: { message: result } });
      await ctx.refreshAll();
    },

    bisectSkip: async () => {
      const result = await ctx.git.bisectSkip();
      ctx.post({ type: 'bisectResult', payload: { message: result } });
      await ctx.refreshAll();
    },

    bisectReset: async () => {
      await ctx.git.bisectReset();
      ctx.post({ type: 'operationComplete', payload: { operation: 'bisectReset', success: true } });
      await ctx.refreshAll();
    },
  } satisfies Partial<HandlerTable>;

  return { handlers };
}
