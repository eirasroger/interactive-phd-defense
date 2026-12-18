import { defineConfig, mergeConfig } from 'vite';
import base from '../../vite.config.ts';
import { recorder } from './server.ts';

/** Builds the recorder page into `work/record-dist` and serves its frame sink. */
export default mergeConfig(
  base,
  defineConfig({
    plugins: [recorder()],
    build: {
      outDir: 'work/record-dist',
      emptyOutDir: true,
      rollupOptions: { input: 'tools/record/index.html' },
    },
  }),
);
