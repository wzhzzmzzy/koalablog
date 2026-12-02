const { execFileSync } = require('node:child_process')
const fs = require('node:fs/promises')
const path = require('node:path')
const process = require('node:process')
const { build } = require('esbuild')
const { zipSync } = require('fflate')

async function main() {
  execFileSync(process.execPath, [require.resolve('typescript/bin/tsc'), '--noEmit', '-p', path.join(__dirname, 'tsconfig.json')], { stdio: 'inherit' })
  const outdir = path.join(__dirname, 'dist', 'koalablog')
  await build({
    absWorkingDir: __dirname,
    entryPoints: ['src/main.ts'],
    outdir,
    bundle: true,
    // Obsidian loads the constructor directly with require().
    footer: { js: 'module.exports = module.exports.default;' },
    inject: ['./node-timers.mjs'],
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['obsidian', 'electron', '@codemirror/state', '@codemirror/view'],
  })
  for (const name of ['manifest.json', 'styles.css'])
    await fs.copyFile(path.join(__dirname, name), path.join(outdir, name))

  const files = {}
  for (const name of ['manifest.json', 'styles.css', 'main.js'])
    files[`koalablog/${name}`] = await fs.readFile(path.join(outdir, name))
  // Stable bytes give each plugin build a stable download URL in Astro's asset bundle.
  const zip = zipSync(files, { level: 6, mtime: new Date(1980, 0, 1) })
  await fs.writeFile(path.join(outdir, '../koalablog-obsidian.zip'), zip)
}
main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
