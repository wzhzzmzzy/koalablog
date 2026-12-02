import type { AstroIntegration } from 'astro'
import { execFileSync } from 'node:child_process'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import cloudflare from '@astrojs/cloudflare'
import svelte from '@astrojs/svelte'
import tailwindcss from '@tailwindcss/vite'

import metaTags from 'astro-meta-tags'
import { defineConfig } from 'astro/config'
import Sonda from 'sonda/astro'
import PreprocessorDirectives from 'unplugin-preprocessor-directives/vite'

const cfConfig = {
  adapter: cloudflare(),
}

// https://astro.build/config
export default defineConfig({
  ...(process.env.CF_PAGES ? cfConfig : {}),
  output: 'server',
  security: {
    checkOrigin: false,
    // One 20 MiB image plus multipart boundaries and the source/name fields.
    actionBodySizeLimit: 21 * 1024 * 1024,
  },
  build: {
    inlineStylesheets: 'auto',
  },
  vite: {
    plugins: [tailwindcss(), PreprocessorDirectives()],
    worker: {
      format: 'es',
    },
    optimizeDeps: {
      exclude: ['@rollup/browser'],
      include: ['@unocss/core', '@unocss/preset-uno', 'svelte/compiler'],
    },
    build: {
      assetsInlineLimit: 10240,
      sourcemap: true,
    },
  },
  integrations: [
    {
      name: 'obsidian-plugin-download',
      hooks: {
        'astro:config:setup': ({ command }) => {
          if (command === 'build' || command === 'dev') {
            const script = fileURLToPath(new URL('./plugins/obsidian-koalablog/build.cjs', import.meta.url))
            execFileSync(process.execPath, [script], { stdio: 'inherit' })
          }
        },
      },
    } satisfies AstroIntegration,
    svelte(),
    process.env.SONDA_ENABLED === '1' ? Sonda({ server: true }) : null,
    metaTags(),
  ].filter(i => !!i),
})
