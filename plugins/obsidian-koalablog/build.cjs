const { execFileSync } = require('node:child_process')
const fs = require('node:fs/promises')
const { builtinModules } = require('node:module')
const path = require('node:path')
const process = require('node:process')
const { build } = require('esbuild')
const { zipSync } = require('fflate')

async function main() {
  execFileSync(process.execPath, [require.resolve('typescript/bin/tsc'), '--noEmit', '-p', path.join(__dirname, 'tsconfig.json')], { stdio: 'inherit' })
  const outdir = path.join(__dirname, 'dist', 'koalablog')
  // Bundle the Node timer shim inside the desktop-only module, so mobile startup is Web-only.
  const proxy = await build({
    absWorkingDir: __dirname,
    entryPoints: ['src/desktop-proxy.ts'],
    bundle: true,
    inject: ['./node-timers.mjs'],
    platform: 'node',
    // Keep package-manager-specific module paths out of the embedded proxy bundle.
    minify: true,
    format: 'cjs',
    target: 'node22',
    write: false,
  })
  const app = await build({
    absWorkingDir: __dirname,
    entryPoints: ['src/main.ts'],
    outdir,
    bundle: true,
    // Obsidian loads the constructor directly with require().
    footer: { js: 'module.exports = module.exports.default;' },
    platform: 'browser',
    metafile: true,
    minify: true,
    keepNames: true,
    plugins: [{
      name: 'desktop-proxy',
      setup(builder) {
        builder.onLoad({ filter: /[\\/]desktop-proxy\.ts$/ }, () => ({ contents: proxy.outputFiles[0].text, loader: 'js' }))
      },
    }],
    format: 'cjs',
    target: ['es2022', 'safari16.4'],
    external: ['obsidian', 'node:*', ...builtinModules, '@codemirror/state', '@codemirror/view'],
  })
  for (const output of Object.values(app.metafile.outputs)) {
    if (output.imports.some(({ path }) => /^(?:node:)?fs(?:\/|$)/.test(path)))
      throw new Error('The Obsidian runtime must not import the filesystem.')
  }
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
