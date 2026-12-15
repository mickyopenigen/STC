import { defineConfig } from 'vite';

// Bundles the @vscode/test-electron suite (integration/suite.ts, with core) into one CJS file VS Code can load.
export default defineConfig({
  publicDir: false,
  build: {
    ssr: 'integration/suite.ts',
    outDir: 'dist-integration',
    emptyOutDir: true,
    target: 'node20',
    rollupOptions: {
      external: ['vscode'],
      output: { format: 'cjs', entryFileNames: 'suite.cjs' },
    },
  },
  ssr: { noExternal: true },
});
