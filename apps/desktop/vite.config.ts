import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

export default defineConfig({
  root: resolve(__dirname, 'src/renderer'),
  base: './',
  plugins: [react()],
  resolve: {
    alias: {
      '@vitarx/core': resolve(__dirname, '../../packages/core/src/index.ts'),
      '@vitarx/core/license': resolve(__dirname, '../../packages/core/src/license.ts'),
    },
  },
  build: {
    outDir: resolve(__dirname, 'out/renderer'),
    emptyOutDir: true,
    target: 'chrome120',
  },
  server: { port: 5199, strictPort: true },
});
