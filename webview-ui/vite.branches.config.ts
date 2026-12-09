import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { fileURLToPath } from 'node:url';

// Third, independent build: the Branches view in the Source Control panel. Like
// the sidebar graph's build, a single self-contained file sharing nothing with
// the other bundles. Runs after the main build, so it must not empty dist/.
export default defineConfig({
  plugins: [svelte()],
  resolve: { alias: { '@shared': fileURLToPath(new URL('../shared', import.meta.url)) } },
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    rollupOptions: {
      input: 'src/branches.ts',
      output: {
        entryFileNames: 'branches.js',
        assetFileNames: 'branches.css',
        codeSplitting: false,
      },
    },
    assetsInlineLimit: 100000,
    cssCodeSplit: false,
    chunkSizeWarningLimit: 800,
  },
});
