import { defineConfig } from 'vite';

export default defineConfig({
  // relative base: works on GitHub Pages project sites and locally
  base: './',
  build: { chunkSizeWarningLimit: 1500 },
  test: { environment: 'node' },
} as never);
