import { execFileSync } from 'node:child_process'
import { mkdir, rm, copyFile, readFile, readdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { gzipSync } from 'node:zlib'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const run = (bin, args, env = process.env, cwd = root) => execFileSync(bin, args, { cwd, stdio: 'inherit', env })
const esbuild = path.join(root, 'node_modules/esbuild/bin/esbuild')

await rm(path.join(root, 'dist'), { recursive: true, force: true })
await mkdir(path.join(root, 'dist/server'), { recursive: true })

run(process.execPath, [
  path.join(root, 'node_modules/vite/bin/vite.js'),
  'build',
  '--config', path.join(root, 'vite.sites.config.ts'),
  '--outDir', path.join(root, 'dist/client'),
  '--emptyOutDir',
])

async function collectFiles(dir, prefix = '') {
  const entries = await readdir(dir, { withFileTypes: true })
  const out = []
  for (const entry of entries) {
    const relative = path.posix.join(prefix, entry.name)
    const absolute = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...await collectFiles(absolute, relative))
    else out.push([relative, absolute])
  }
  return out
}

// Embed compressed assets in the Worker bundle; the response handler restores
// the original MIME type and serves these bytes with Content-Encoding: gzip.
const assetMap = {}
for (const [relative, absolute] of await collectFiles(path.join(root, 'dist/client'))) {
  const body = await readFile(absolute)
  assetMap[`/${relative}`] = { body: gzipSync(body, { level: 9 }).toString('base64') }
}
await writeFile(path.join(root, 'dist/server/asset-map.js'), `export default ${JSON.stringify(assetMap)};\n`)

// Bundle the TypeScript Worker entrypoint. The asset map is generated first,
// so this script works from a clean checkout without checked-in build output.
run(esbuild, [
  'server/index.ts', '--bundle', '--format=esm', '--platform=browser', '--target=es2022',
  '--outfile=dist/server/index.js',
])

await mkdir(path.join(root, 'dist/drizzle'), { recursive: true })
for (const [relative, absolute] of await collectFiles(path.join(root, 'drizzle'))) {
  const destination = path.join(root, 'dist/drizzle', relative)
  await mkdir(path.dirname(destination), { recursive: true })
  await copyFile(absolute, destination)
}

await mkdir(path.join(root, 'dist/.openai'), { recursive: true })
await copyFile(path.join(root, '.openai/hosting.json'), path.join(root, 'dist/.openai/hosting.json'))
await rm(path.join(root, 'dist/server/asset-map.js'))
await rm(path.join(root, 'dist/client'), { recursive: true, force: true })
