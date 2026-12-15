import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// `vite` serves the standalone harness (index.html). `vite build` emits only the webview bundle with
// fixed names, which the VS Code host loads under its own CSP'd HTML.
export default defineConfig({
  plugins: [react()],
  server: { fs: { allow: ['../..'] } },
  build: {
    outDir: 'dist/webview',
    emptyOutDir: true,
    cssCodeSplit: false,
    rollupOptions: {
      input: 'src/main.tsx',
      output: { entryFileNames: 'webview.js', assetFileNames: 'webview[extname]' },
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['test/setup.ts'],
  },
});
