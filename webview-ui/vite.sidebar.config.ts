import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { fileURLToPath } from 'node:url';

// Second, independent build for the sidebar graph view. A separate build (not
// a second rollup input) keeps it a single self-contained file with nothing
// shared with main.js, and lets the main build keep its fixed file names.
// Runs after the main build, so it must not empty dist/.
export default defineConfig({
  plugins: [svelte()],
  resolve: { alias: { '@shared': fileURLToPath(new URL('../shared', import.meta.url)) } },
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    rollupOptions: {
      input: 'src/sidebar.ts',
      output: {
        entryFileNames: 'sidebar.js',
        assetFileNames: 'sidebar.css',
        codeSplitting: false,
      },
    },
    assetsInlineLimit: 100000,
    cssCodeSplit: false,
    chunkSizeWarningLimit: 800,
  },
});
