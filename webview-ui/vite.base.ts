import { defineConfig, type Plugin, type UserConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * VS Code's icon font, copied next to the bundles: webviews can't use the
 * editor's own copy, and this way the package needs no node_modules. One copy,
 * linked by the HTML shell of every webview.
 */
function codicons(): Plugin {
  return {
    name: 'graphx:codicons',
    buildStart() {
      for (const fileName of ['codicon.css', 'codicon.ttf']) {
        const source = readFileSync(new URL(`../node_modules/@vscode/codicons/dist/${fileName}`, import.meta.url));
        this.emitFile({ type: 'asset', fileName, source });
      }
    },
  };
}

/**
 * One webview bundle: `dist/<name>.js` + `dist/<name>.css`, its lazy chunks in
 * `dist/assets` (named `<name>-*` except main's). The three bundles (main,
 * sidebar, branches) are separate builds rather than one build with three
 * inputs: each webview loads exactly one of them, so shared chunks would save
 * nothing, and the HTML shell (src/panels/webview-support.ts) can keep linking
 * a fixed `<name>.css`. Only the first build (main) may empty dist/; in watch
 * mode none does, or each rebuild would wipe the others' files.
 */
export function bundleConfig(name: 'main' | 'sidebar' | 'branches'): UserConfig {
  const first = name === 'main';
  return defineConfig({
    plugins: [svelte(), ...(first ? [codicons()] : [])],
    resolve: { alias: { '@shared': fileURLToPath(new URL('../shared', import.meta.url)) } },
    build: {
      outDir: 'dist',
      emptyOutDir: first && !process.argv.includes('--watch'),
      rollupOptions: {
        // main builds from index.html (src/main.ts).
        ...(first ? {} : { input: `src/${name}.ts` }),
        output: {
          entryFileNames: `${name}.js`,
          ...(first ? {} : { chunkFileNames: `assets/${name}-[name]-[hash].js` }),
          assetFileNames: `${name}.css`,
        },
      },
      // No <link rel=modulepreload> helper: the chunks are local files, and the
      // lazy ones are preloaded when idle anyway (src/lib/lazy.ts).
      modulePreload: false,
      assetsInlineLimit: 100000,
      // One CSS file per bundle, lazy chunks' styles included.
      cssCodeSplit: false,
      chunkSizeWarningLimit: 800,
    },
  });
}
