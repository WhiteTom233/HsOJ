import { execFileSync, spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
execFileSync(process.execPath, [path.join(root, 'scripts/build-worker.mjs')], {
  cwd: root,
  stdio: 'inherit',
})
const portArg = process.argv.find((arg, i) => process.argv[i - 1] === '--port')
const port = portArg || process.env.PORT || '8787'
const hostArg = process.argv.find((arg, i) => process.argv[i - 1] === '--host')
const host = hostArg || process.env.HOST || '0.0.0.0'
const wrangler = path.join(root, 'node_modules/wrangler/bin/wrangler.js')
const child = spawn(process.execPath, [wrangler, 'dev', '--config', 'wrangler.jsonc', '--port', port, '--ip', host], {
  cwd: root,
  stdio: 'inherit',
  env: process.env,
})
child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal)
  else process.exitCode = code ?? 1
})
