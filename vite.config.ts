import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    target: 'es2022',
    sourcemap: false,
    reportCompressedSize: true,
  },
  worker: {
    format: 'es',
  },
});
