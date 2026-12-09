import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  plugins: [svelte()],
  resolve: { alias: { '@shared': fileURLToPath(new URL('../shared', import.meta.url)) } },
  build: {
    outDir: 'dist',
    // The sidebar bundle (vite.sidebar.config.ts) shares dist/. A one-shot build
    // runs first and may clear it, but in watch mode every rebuild would wipe
    // the sidebar's files, so only clear on a one-shot build.
    emptyOutDir: !process.argv.includes('--watch'),
    rollupOptions: {
      output: {
        entryFileNames: 'main.js',
        assetFileNames: 'main.css',
        manualChunks: undefined,
      },
    },
    assetsInlineLimit: 100000,
    cssCodeSplit: false,
    chunkSizeWarningLimit: 800,
  },
});
