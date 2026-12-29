import { defineConfig } from 'vite';
import { sveltekit } from '@sveltejs/kit/vite';
import adapter from '@sveltejs/adapter-cloudflare';

export default defineConfig({
  plugins: [
    sveltekit({
      adapter: adapter({ remoteBindings: false, inspectorPort: false }),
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
