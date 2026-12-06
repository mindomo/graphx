import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

// Third, independent build: the Branches view in the Source Control panel. Like
// the sidebar graph's build, a single self-contained file sharing nothing with
// the other bundles. Runs after the main build, so it must not empty dist/.
export default defineConfig({
  plugins: [svelte()],
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    rollupOptions: {
      input: 'src/branches.ts',
      output: {
        entryFileNames: 'branches.js',
        assetFileNames: 'branches.css',
        inlineDynamicImports: true,
      },
    },
    assetsInlineLimit: 100000,
    cssCodeSplit: false,
    chunkSizeWarningLimit: 800,
  },
});
