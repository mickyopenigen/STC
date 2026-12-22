import { readdirSync, readFileSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

const SCHEMAS = '../schema/src';
const SAMPLE = '../../examples/retail-lending/models';

// Bundles the extension host code (with @stc/core) into one CJS file VS Code can load; `vscode` is provided at
// runtime. publicDir copies the canvas webview bundle (webview.js/.css) next to it for the webview HTML, and the
// JSON Schemas go to dist/schemas for the JSON text editor (package.json jsonValidation, #185).
// The retail-lending example goes to dist/sample for `STC: Open the Sample` (#218).
export default defineConfig({
  publicDir: '../canvas/dist/webview',
  plugins: [
    {
      name: 'stc-schemas-and-sample',
      generateBundle() {
        for (const f of readdirSync(SCHEMAS).filter((f) => f.endsWith('.schema.v1.json')))
          this.emitFile({ type: 'asset', fileName: `schemas/${f}`, source: readFileSync(`${SCHEMAS}/${f}`, 'utf8') });
        for (const f of readdirSync(SAMPLE, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.json')))
          this.emitFile({ type: 'asset', fileName: `sample/${f.replaceAll('\\', '/')}`, source: readFileSync(`${SAMPLE}/${f}`, 'utf8') });
      },
    },
  ],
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
