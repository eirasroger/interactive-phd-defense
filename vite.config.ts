import { appendFileSync, mkdirSync } from 'node:fs';
import { type Connect, defineConfig, type Plugin } from 'vite';
import { fileURLToPath, URL } from 'node:url';

/** Dev and preview server sink for `DeviceLog.ts`. */
function deviceLog(): Plugin {
  const attach = (server: { middlewares: Connect.Server }): void => {
    mkdirSync('work', { recursive: true });
    server.middlewares.use('/__device-log', (request, response) => {
      let body = '';
      request.on('data', (chunk) => (body += chunk));
      request.on('end', () => {
        appendFileSync('work/device-log.jsonl', `${new Date().toISOString()} ${body}\n`);
        response.statusCode = 204;
        response.end();
      });
    });
  };
  return { name: 'device-log', configureServer: attach, configurePreviewServer: attach };
}

export default defineConfig({
  // Relative base so the build works on a GitHub Pages subpath and when
  // opened from disk offline.
  base: './',

  plugins: [deviceLog()],

  assetsInclude: ['**/*.glb'],

  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },

  build: {
    target: 'es2022',
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 1024,
  },
});
