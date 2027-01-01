#!/usr/bin/env node
/**
 * Build bench-agent/bin/dsh-bench.exe as a Node single-executable application.
 * Requires Node 24 (the repo's runtime) and installed repo dependencies
 * (esbuild and postject are already in pnpm's store).
 */
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = dirname(HERE)
const BUILD_DIR = join(HERE, 'build')
const OUT_DIR = join(HERE, 'bin')
const OUT_EXE = join(OUT_DIR, process.platform === 'win32' ? 'dsh-bench.exe' : 'dsh-bench')
const FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2'

function findNode() {
  const names = process.platform === 'win32' ? ['node.exe'] : ['node']
  if (process.env.HB_NODE && existsSync(process.env.HB_NODE)) return process.env.HB_NODE
  if (names.includes(basename(process.execPath).toLowerCase())) return process.execPath
  const runtimeRoot = join(homedir(), '.dsh', 'dsh-runtimes')
  try {
    for (const entry of readdirSync(runtimeRoot)) {
      const candidate = join(runtimeRoot, entry, 'dependencies', 'node', 'bin', names[0])
      if (existsSync(candidate)) return candidate
    }
  } catch {}
  return process.execPath
}

function findPnpmPackage(prefix) {
  const store = join(REPO_ROOT, 'node_modules', '.pnpm')
  const entries = readdirSync(store).filter(name => name.startsWith(prefix)).sort().reverse()
  if (entries.length === 0) throw new Error(`未在 ${store} 找到 ${prefix} 依赖，请先执行 pnpm install`)
  return join(store, entries[0], 'node_modules')
}

const nodeExe = findNode()
const esbuildDir = findPnpmPackage('esbuild@')
const postjectDir = join(findPnpmPackage('postject@'), 'postject')

rmSync(BUILD_DIR, { recursive: true, force: true })
mkdirSync(BUILD_DIR, { recursive: true })
mkdirSync(OUT_DIR, { recursive: true })

const esbuild = await import(pathToFileURL(join(esbuildDir, 'esbuild', 'lib', 'main.js')).href)
const bundlePath = join(BUILD_DIR, 'dsh-bench.cjs')
await esbuild.build({
  entryPoints: [join(HERE, 'dsh-bench.mjs')],
  outfile: bundlePath,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node24',
  logLevel: 'info',
})

const seaConfigPath = join(BUILD_DIR, 'sea-config.json')
const blobPath = join(BUILD_DIR, 'sea-prep.blob')
writeFileSync(seaConfigPath, JSON.stringify({
  main: bundlePath,
  output: blobPath,
  disableExperimentalSEAWarning: true,
  useSnapshot: false,
  useCodeCache: false,
}, null, 2))

let child = spawnSync(nodeExe, ['--experimental-sea-config', seaConfigPath], { stdio: 'inherit' })
if (child.status !== 0) throw new Error('生成 SEA blob 失败')

copyFileSync(nodeExe, OUT_EXE)
child = spawnSync(nodeExe, [
  join(postjectDir, 'dist', 'cli.js'),
  OUT_EXE,
  'NODE_SEA_BLOB',
  blobPath,
  '--sentinel-fuse',
  FUSE,
  '--overwrite',
], { stdio: 'inherit' })
if (child.status !== 0) throw new Error('注入 SEA blob 失败')

const check = spawnSync(OUT_EXE, [], { encoding: 'utf8' })
if (check.status !== 2 || !String(check.stderr).includes('参数个数错误')) {
  throw new Error(`SEA 可执行文件自检失败：status=${check.status} stderr=${check.stderr}`)
}
console.log(`Built ${OUT_EXE} (${Math.round(statSync(OUT_EXE).size / 1024 / 1024)} MiB)`)
