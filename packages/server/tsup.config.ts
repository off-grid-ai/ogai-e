import { defineConfig } from 'tsup';

// The router is bundled in, so `npx ogai-e` needs nothing but this package and tar.
export default defineConfig({
  entry: ['src/index.ts', 'src/cli.ts'],
  format: ['esm'],
  target: 'node22',
  platform: 'node',
  dts: { entry: 'src/index.ts' },
  clean: true,
  noExternal: ['@ogai/router'],
});
