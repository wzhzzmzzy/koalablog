import type { AstroIntegration } from 'astro'
import { execFileSync } from 'node:child_process'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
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
    // Let the sync middleware answer WebView preflights during local development.
    server: { cors: { preflightContinue: true } },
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
    process.env.CF_PAGES && {
      name: 'portable-worker-paths',
      hooks: {
        'astro:build:done': async ({ dir }) => {
          // Astro writes local component IDs into both SSR modules and its final manifest.
          const worker = fileURLToPath(new URL('_worker.js/', dir))
          const rootURL = new URL('./', import.meta.url)
          const root = fileURLToPath(rootURL)
          for (const file of await readdir(worker, { recursive: true })) {
            if (!/\.m?js$/.test(file))
              continue
            const path = join(worker, file)
            const code = await readFile(path, 'utf8')
            const portable = code.replaceAll(rootURL.href, 'file:///koalablog/')
              .replaceAll(root.replaceAll('\\', '/'), '/koalablog/')
              .replaceAll(JSON.stringify(root).slice(1, -1), '/koalablog/')
            if (portable !== code)
              await writeFile(path, portable)
          }
        },
      },
    } satisfies AstroIntegration,
    svelte(),
    process.env.SONDA_ENABLED === '1' ? Sonda({ server: true }) : null,
    metaTags(),
  ].filter(i => !!i),
})
