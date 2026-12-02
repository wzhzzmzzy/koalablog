const fs = require('node:fs/promises')
const path = require('node:path')
const process = require('node:process')
const { build } = require('esbuild')

async function main() {
  const outdir = path.join(__dirname, 'dist', 'koalablog')
  await build({
    absWorkingDir: __dirname,
    entryPoints: ['main.js'],
    outdir,
    bundle: true,
    inject: ['./node-timers.mjs'],
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['obsidian', 'electron', '@codemirror/state', '@codemirror/view'],
  })
  for (const name of ['manifest.json', 'styles.css'])
    await fs.copyFile(path.join(__dirname, name), path.join(outdir, name))
}
main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
