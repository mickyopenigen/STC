import { defineConfig } from 'vitest/config';

// Bundles the extension host code (with @stc/core) into one CJS file VS Code can load; `vscode` is provided at
// runtime. publicDir copies the canvas webview bundle (webview.js/.css) next to it for the webview HTML.
export default defineConfig({
  publicDir: '../canvas/dist/webview',
  build: {
    ssr: 'src/extension.ts',
    outDir: 'dist',
    emptyOutDir: true,
    target: 'node20',
    rollupOptions: {
      external: ['vscode'],
      output: { format: 'cjs', entryFileNames: 'extension.cjs' },
    },
  },
  ssr: { noExternal: true },
  test: { environment: 'node' },
});
