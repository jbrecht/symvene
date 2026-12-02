/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { contentSecurityPolicy } from './src/lib/csp'

// Prepended to <head>, because a <meta> policy binds only what is parsed after it. The dev
// server gets the narrower policy (see src/lib/csp.ts); `ctx.server` is set only there.
function cspMeta(): Plugin {
  return {
    name: 'symvene:content-security-policy',
    transformIndexHtml: (_html, ctx) => [
      {
        tag: 'meta',
        attrs: {
          'http-equiv': 'Content-Security-Policy',
          content: contentSecurityPolicy(ctx.server ? 'dev' : 'build'),
        },
        injectTo: 'head-prepend',
      },
    ],
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss(), cspMeta()],
  test: {
    environment: 'node',
    setupFiles: ['./src/test/setup.ts'],
  },
})
