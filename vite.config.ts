import { defineConfig } from 'vite';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sveltekit } from '@sveltejs/kit/vite';
import adapter from '@sveltejs/adapter-cloudflare';

export default defineConfig({
  plugins: [
    {
      // Kit builds the worker after writing the final client files. Only
      // this installed worker, never a directory, can authorize their bytes.
      name: 'pixiviz-shell-integrity',
      applyToEnvironment: (env) => env.name === 'serviceWorker',
      resolveId(id) {
        if (id === 'virtual:pixiviz-integrity') return '\0' + id;
      },
      load(id) {
        if (id !== '\0virtual:pixiviz-integrity') return;
        const root = join(this.environment.config.build.outDir, '_app/immutable');
        const entries = readdirSync(root, { recursive: true, encoding: 'utf8' })
          .filter((path) => /\.(js|css)$/.test(path))
          .map((path) => {
            const bytes = readFileSync(join(root, path));
            return [
              '/_app/immutable/' + path.replaceAll('\\', '/'),
              [bytes.length, createHash('sha256').update(bytes).digest('base64')],
            ];
          });
        if (!entries.length) throw new Error('Missing client bundle');
        return 'export default ' + JSON.stringify(Object.fromEntries(entries));
      },
    },
    sveltekit({
      adapter: adapter({ remoteBindings: false, inspectorPort: false }),
      // The same CSR shell can start at /, /rank or a nested artwork URL.
      paths: { relative: false },
      serviceWorker: { register: false },
      // Only Kit and the app.html boot script receive per-response nonces.
      // Compiling the local moderation module does not need JavaScript eval.
      csp: {
        mode: 'nonce',
        directives: {
          'script-src': ['self', 'wasm-unsafe-eval'],
          'script-src-attr': ['none'],
          'worker-src': ['self'],
          'base-uri': ['none'],
          'frame-ancestors': ['none'],
          'frame-src': ['none'],
          'object-src': ['none'],
          'form-action': ['self'],
        },
      },
    }),
  ],
  server: {
    // Miniflare creates an HTML file on every email. A Vite full reload at
    // that moment would discard the pending verification challenge.
    watch: {
      ignored: [
        '**/.cloudflare/**',
        '**/.wrangler/**',
        '**/.local/**',
        '**/.secrets/**',
        '**/moderation/target/**',
      ],
    },
    fs: {
      deny: [
        '.env',
        '.env.*',
        '.dev.vars*',
        '**/*.pem',
        '**/*.key',
        '**/.local/**',
        '**/.git/**',
        '**/.secrets/**',
        '**/.cloudflare/state/**',
        '**/.cloudflare/tmp/**',
        '**/.wrangler/**',
        '**/*.sqlite*',
      ],
    },
  },
});
