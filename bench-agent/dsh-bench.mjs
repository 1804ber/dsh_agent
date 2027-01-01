#!/usr/bin/env node
/**
 * Harness Bench agent wrapper around DeepSeek Harness (`dsh headless`).
 *
 * Contract:
 *   <program> --baseurl <url> --key <credential> prompt "<full prompt>"
 *
 * The wrapper runs one headless dsh task through the bench LLM adapter, turns
 * the durable Session log into a bench trace JSONL, collects deliverables, and
 * prints exactly one <hb_result>...</hb_result> block on stdout.
 */
import { spawn } from 'node:child_process'
import {
  accessSync,
  constants as fsConstants,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { isSea } from 'node:sea'
import { fileURLToPath, pathToFileURL } from 'node:url'
import zlib from 'node:zlib'

const SEA = (() => {
  try { return isSea() } catch { return false }
})()
const SCRIPT_DIR = (() => {
  if (process.env.HB_AGENT_DIR) return resolve(process.env.HB_AGENT_DIR)
  if (!SEA) {
    try { return dirname(fileURLToPath(import.meta.url)) } catch {}
  }
  // Single-executable build lives at <bench-agent>/bin/dsh-bench.exe.
  return dirname(dirname(resolve(process.execPath)))
})()
const AGENT_DIR = SCRIPT_DIR
const REPO_ROOT = process.env.HB_REPO_ROOT || dirname(AGENT_DIR)
const PATCH_FILE = join(AGENT_DIR, 'plugin', 'cordis.patch.yml')

const MAX_ANSWER_BYTES = 1024 * 1024
const MAX_TRACE_BYTES = 3_600_000
const MAX_OUTPUT_FILES = 100
const MAX_OUTPUT_BYTES = 12 * 1024 * 1024
const IGNORED_TOP_DIRS = new Set(['.dsh_trace', '.dsh', '.dsh_home', '.dsh_runtime', '.git', 'node_modules'])
const TRACE_ROLES = new Set(['system', 'user', 'context', 'assistant', 'tool'])

function log(...parts) {
  // Synchronous write: async stderr writes can be dropped when the process exits.
  try {
    writeSync(2, `${parts.map(String).join(' ')}\n`)
  } catch {}
}

function usageError(message) {
  const text = message || '参数错误：需要 6 个参数 --baseurl <地址> --key <凭据> prompt <提示词>'
  process.stderr.write(`${text}\n`)
  process.exit(2)
}

function parseArgs(argv) {
  if (argv.length !== 6) {
    usageError(`参数个数错误：需要 6 个参数 --baseurl <地址> --key <凭据> prompt <提示词>，实际 ${argv.length} 个`)
  }
  const [flagBase, baseURL, flagKey, apiKey, flagPrompt, prompt] = argv
  if (flagBase !== '--baseurl' || flagKey !== '--key' || flagPrompt !== 'prompt') {
    usageError('参数格式错误：应为 --baseurl <地址> --key <凭据> prompt <提示词>')
  }
  if (!baseURL || !/^https?:\/\//i.test(baseURL)) {
    usageError('--baseurl 必须是 http(s) 地址')
  }
  if (!apiKey) usageError('--key 不能为空')
  if (typeof prompt !== 'string') usageError('prompt 缺失')
  return { baseURL, apiKey, prompt }
}

function makeRedactor(...secrets) {
  const list = secrets.filter(secret => typeof secret === 'string' && secret.length > 0)
  return (value) => {
    let text = typeof value === 'string' ? value : String(value ?? '')
    for (const secret of list) text = text.split(secret).join('[REDACTED]')
    return text
  }
}

/** Parse a minimal KEY=VALUE .env file (comments, optional `export`, quotes). */
function parseDotEnv(text) {
  const out = {}
  for (const rawLine of String(text).split(/\r?\n/)) {
    let line = rawLine.trim()
    if (line === '' || line.startsWith('#')) continue
    if (line.startsWith('export ')) line = line.slice(7).trim()
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = line.slice(0, eq).trim()
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue
    let value = line.slice(eq + 1).trim()
    if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
      const quote = value[0]
      value = value.slice(1, -1)
      if (quote === '"') {
        value = value
          .replace(/\\n/g, '\n')
          .replace(/\\r/g, '\r')
          .replace(/\\t/g, '\t')
          .replace(/\\"/g, '"')
          .replace(/\\\\/g, '\\')
      }
    } else {
      const comment = value.search(/\s+#/)
      if (comment !== -1) value = value.slice(0, comment).trim()
    }
    out[key] = value
  }
  return out
}

/** Read bench-agent/.env (override with HB_ENV_FILE); missing/unreadable → {}. */
function loadDotEnv() {
  const file = process.env.HB_ENV_FILE || join(AGENT_DIR, '.env')
  try {
    if (!existsSync(file)) return {}
    return parseDotEnv(readFileSync(file, 'utf8'))
  } catch (error) {
    log(`[dsh-bench] 读取 ${file} 失败：${error instanceof Error ? error.message : String(error)}`)
    return {}
  }
}

/** Effective value: a non-empty process.env value wins over the .env file. */
function envValue(key, dotenv) {
  const fromShell = process.env[key]
  if (typeof fromShell === 'string' && fromShell !== '') return fromShell
  return typeof dotenv[key] === 'string' ? dotenv[key] : ''
}

function applyDotEnv(env, dotenv) {
  for (const [key, value] of Object.entries(dotenv)) {
    if (!(key in env) || env[key] === '') env[key] = value
  }
}

function redactDeep(value, redact) {
  if (typeof value === 'string') return redact(value)
  if (Array.isArray(value)) return value.map(item => redactDeep(item, redact))
  if (value && typeof value === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(value)) out[k] = redactDeep(v, redact)
    return out
  }
  return value
}

function capText(value, limit) {
  let text = typeof value === 'string' ? value : String(value ?? '')
  if (text.length > limit) text = `${text.slice(0, limit)}\n...[truncated ${text.length - limit} chars]`
  return text
}

/** Trace only keeps the attachment number; signed attachment links are dropped. */
function stripAttachmentLinks(text) {
  return String(text).replace(
    /(!?)\[([^\]\n]{0,40}附件\s*\d+[^\]\n]{0,20})\]\((?:https?:\/\/|\/\/)[^)\s]+\)/g,
    '$1[$2]',
  )
}

function sanitizeMarker(text) {
  return String(text).replace(/<\/?hb_result>/gi, '[hb_result]')
}

function findNodeExecutable() {
  const names = process.platform === 'win32' ? ['node.exe'] : ['node']
  const candidates = []
  if (process.env.HB_NODE) candidates.push(process.env.HB_NODE)
  if (process.env.DSH_NODE) candidates.push(process.env.DSH_NODE)
  const selfName = basename(process.execPath).toLowerCase()
  if ((!SEA || !process.env.NODE_SEA) && names.includes(selfName)) candidates.push(process.execPath)
  const runtimeRoot = join(homedir(), '.dsh', 'dsh-runtimes')
  try {
    for (const entry of readdirSync(runtimeRoot)) {
      candidates.push(join(runtimeRoot, entry, 'dependencies', 'node', 'bin', names[0]))
    }
  } catch {}
  if (process.platform === 'win32') {
    candidates.push('C:\\Program Files\\nodejs\\node.exe')
  }
  for (const candidate of candidates) {
    try {
      if (candidate && existsSync(candidate)) return candidate
    } catch {}
  }
  return process.platform === 'win32' ? 'node.exe' : 'node'
}

function findTsxLoader() {
  const direct = join(REPO_ROOT, 'node_modules', 'tsx', 'dist', 'esm', 'index.mjs')
  if (existsSync(direct)) return direct
  // Filtered installs may keep tsx only inside the virtual store.
  try {
    const store = join(REPO_ROOT, 'node_modules', '.pnpm')
    for (const entry of readdirSync(store)) {
      if (!entry.startsWith('tsx@')) continue
      const candidate = join(store, entry, 'node_modules', 'tsx', 'dist', 'esm', 'index.mjs')
      if (existsSync(candidate)) return candidate
    }
  } catch {}
  return undefined
}

/**
 * Put the runtime Node directory (v24+, the one running dsh) first on PATH so
 * `node` inside pwsh tool calls resolves to a build that honors
 * NODE_USE_ENV_PROXY / NODE_EXTRA_CA_CERTS for the platform's temporary proxy.
 */
function ensureNodeOnPath(env, nodeExe) {
  const dir = dirname(nodeExe)
  const key = Object.keys(env).find(name => name.toLowerCase() === 'path') || 'PATH'
  const current = env[key] ? String(env[key]) : ''
  const parts = current.split(delimiter).filter(Boolean)
  if (parts.some(part => part.toLowerCase() === dir.toLowerCase())) return
  env[key] = current ? `${dir}${delimiter}${current}` : dir
}

function buildDshCommand(nodeExe) {
  const cliSource = join(REPO_ROOT, 'apps', 'cli', 'src', 'bin.ts')
  const cliBuilt = join(REPO_ROOT, 'apps', 'cli', 'lib', 'bin.js')
  const launchArgs = [
    '--profile', 'headless',
    '--patch', PATCH_FILE,
    '--json',
    '--permission-mode', 'danger-full-access',
    '--approval-policy', 'never',
    '-',
  ]
  // Built CLI starts ~1s faster than tsx on the source tree. Set
  // HB_DSH_ENTRY=src to force the source entry, or HB_DSH_ENTRY=built to force
  // the compiled one.
  const entry = String(process.env.HB_DSH_ENTRY || 'auto').toLowerCase()
  const allowBuilt = entry !== 'src' && entry !== 'source'
  const allowSource = entry !== 'built' && entry !== 'lib'
  const tsxLoader = findTsxLoader()
  if (allowBuilt && existsSync(cliBuilt)) {
    return { command: nodeExe, args: [cliBuilt, ...launchArgs], mode: 'built' }
  }
  if (allowSource && tsxLoader && existsSync(cliSource)) {
    return {
      command: nodeExe,
      args: ['--heapsnapshot-near-heap-limit=1', '--report-on-fatalerror', '--import', pathToFileURL(tsxLoader).href, cliSource, ...launchArgs],
      mode: 'tsx',
    }
  }
  if (allowSource && existsSync(cliSource)) {
    // Node 24 strips erasable TypeScript itself, so the source tree runs without tsx.
    return {
      command: nodeExe,
      args: ['--experimental-strip-types', '--heapsnapshot-near-heap-limit=1', '--report-on-fatalerror', cliSource, ...launchArgs],
      mode: 'source',
    }
  }
  if (existsSync(cliBuilt)) {
    return { command: nodeExe, args: [cliBuilt, ...launchArgs], mode: 'built' }
  }
  throw new Error(`找不到 dsh CLI：缺少 ${cliSource} 与 ${cliBuilt}。请先在仓库根目录执行 pnpm install / pnpm run build。`)
}

// --- environment probe: tells the agent which interpreters/libraries exist so
// it stops spending model rounds discovering a missing `python` command or
// trying to pip install offline. Result is cached in the OS temp dir.

const ENV_HINT_TTL_MS = 6 * 60 * 60 * 1000
const PY_MODULE_LABELS = {
  PIL: 'Pillow(PIL)',
  openpyxl: 'openpyxl',
  xlsxwriter: 'XlsxWriter',
  docx: 'python-docx',
  pptx: 'python-pptx',
  fitz: 'PyMuPDF(fitz)',
  pypdf: 'pypdf',
  PyPDF2: 'PyPDF2',
  pandas: 'pandas',
  numpy: 'numpy',
  matplotlib: 'matplotlib',
  reportlab: 'reportlab',
  requests: 'requests',
  bs4: 'beautifulsoup4(bs4)',
  lxml: 'lxml',
  scipy: 'scipy',
  cv2: 'opencv-python(cv2)',
  pytesseract: 'pytesseract',
}
const PY_PROBE_MODULES = Object.keys(PY_MODULE_LABELS)

function probeOnePython(cmd, script) {
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(cmd, ['-c', script], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    } catch {
      resolve(undefined)
      return
    }
    let out = ''
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }
    const timer = setTimeout(() => {
      try { child.kill() } catch {}
      finish(undefined)
    }, 6000)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => { if (out.length < 65536) out += chunk })
    child.on('error', () => finish(undefined))
    child.on('close', (code) => {
      if (code !== 0 || out.trim() === '') { finish(undefined); return }
      try {
        const parsed = JSON.parse(out.trim().split(/\r?\n/).pop())
        finish(parsed && typeof parsed.exe === 'string' && typeof parsed.ver === 'string' ? parsed : undefined)
      } catch {
        finish(undefined)
      }
    })
  })
}

async function probePythons() {
  const script = [
    'import sys, json, importlib.util as u',
    `mods = ${JSON.stringify(PY_PROBE_MODULES)}`,
    'ok = []',
    'for m in mods:',
    '    try:',
    '        if u.find_spec(m): ok.append(m)',
    '    except Exception:',
    '        pass',
    'print(json.dumps({"exe": sys.executable, "ver": sys.version.split()[0], "mods": ok}))',
  ].join('\n')
  // Probe every launcher in parallel: on Windows `python` may be a Store stub
  // while `py` points at the real interpreter (or vice versa), and each can
  // carry a different set of installed packages.
  const commands = process.platform === 'win32' ? ['python', 'py', 'python3'] : ['python3', 'python']
  const results = await Promise.all(commands.map(cmd => probeOnePython(cmd, script)))
  const found = []
  const seenDirs = new Set()
  commands.forEach((cmd, index) => {
    const parsed = results[index]
    if (!parsed) return
    // `python` and `python3` usually alias one install; keep the first alias.
    const dir = dirname(parsed.exe).toLowerCase()
    if (seenDirs.has(dir)) return
    seenDirs.add(dir)
    found.push({ cmd, exe: parsed.exe, ver: parsed.ver, mods: Array.isArray(parsed.mods) ? parsed.mods : [] })
  })
  return found
}

function buildEnvHint(pythons, searchMode) {
  const lines = ['环境探测（本次运行的真实环境，直接采用，不要重新探测或尝试安装依赖）：']
  if (pythons.length > 0) {
    // Recommend the interpreter with the most useful libraries installed.
    const best = [...pythons].sort((a, b) => b.mods.length - a.mods.length || (a.cmd === 'python' ? -1 : 0) - (b.cmd === 'python' ? -1 : 0))[0]
    lines.push(`- Python：用 \`${best.cmd}\` 启动（Python ${best.ver}，${best.exe}）。`)
    const installed = best.mods.map(m => PY_MODULE_LABELS[m] || m)
    const missing = PY_PROBE_MODULES.filter(m => !best.mods.includes(m)).map(m => PY_MODULE_LABELS[m] || m)
    if (installed.length > 0) lines.push(`  - 已安装：${installed.join('、')}。`)
    if (missing.length > 0) lines.push(`  - 未安装：${missing.join('、')}（不要 pip install；改用已装库或 Node.js/手写文件格式完成）。`)
    const others = pythons.filter(p => p !== best)
    if (others.length > 0) {
      lines.push(`  - 另有 ${others.map(p => `\`${p.cmd}\`（Python ${p.ver}）`).join('、')}，请不要使用。`)
    }
    lines.push(`  - 所有 Python 调用都用 \`${best.cmd}\`（如 \`${best.cmd} script.py\`、\`${best.cmd} -c "..."\`）。`)
  } else {
    lines.push('- 本机没有可用的 Python（`python`/`py`/`python3` 都不可用），请用 Node.js（`node`）或 PowerShell 完成任务，不要尝试安装 Python。')
  }
  lines.push(`- Node.js：\`node\` 可用（v${process.versions.node}）；不要 npm install。`)
  if (searchMode === 'tavily') {
    lines.push('- 检索：`web_search` 工具可用（Tavily 驱动，返回里可能带生成式摘要 answer 和来源列表，一次可传多个 queries 合并结果，多组关键词尽量合并到同一次调用；必要时在同一条回复里并行发多个搜索/抓取）；摘要视为线索，关键事实用 web_fetch 打开具体链接读原文核对。')
  } else if (searchMode === 'firecrawl') {
    lines.push('- 检索：`web_search` 工具可用（Firecrawl 驱动，一次可传多个 queries 合并结果，多组关键词尽量合并到同一次调用；必要时在同一条回复里并行发多个搜索/抓取）；搜索结果只有标题和摘要，信息不够时用 web_fetch 打开具体链接读全文。')
  } else {
    lines.push('- 检索：本环境没有可用的 `web_search`，需要搜索时用 web_fetch 打开 `https://www.bing.com/search?q=关键词` 或 `https://html.duckduckgo.com/html/?q=关键词`，中文问题换 2~3 组关键词交叉核对。')
  }
  lines.push('- 下载：不要用 curl.exe / Invoke-WebRequest / wget；网页正文用 web_fetch，文件附件用 `node "$env:HB_FETCH_SCRIPT" "<url>" "<输出文件>"`。')
  return lines.join('\n')
}

const ENV_HINT_VERSION = 5

async function loadEnvHint(probeMs, searchMode) {
  if (process.env.HB_ENV_PROBE === '0') return ''
  const cacheFile = process.env.HB_ENV_CACHE || join(tmpdir(), 'dsh-bench-env-hint.json')
  try {
    const cached = JSON.parse(readFileSync(cacheFile, 'utf8'))
    if (cached && cached.v === ENV_HINT_VERSION && cached.search === searchMode && typeof cached.hint === 'string' && cached.hint !== '' && Date.now() - Number(cached.at || 0) < ENV_HINT_TTL_MS) {
      probeMs.cached = true
      return cached.hint
    }
  } catch {}
  const t0 = Date.now()
  const hint = buildEnvHint(await probePythons(), searchMode)
  probeMs.ms = Date.now() - t0
  try {
    writeFileSync(cacheFile, JSON.stringify({ v: ENV_HINT_VERSION, at: Date.now(), search: searchMode, hint }), 'utf8')
  } catch {}
  return hint
}

function listWorkspaceFiles(root) {
  const out = new Map()
  let visited = 0
  const walk = (dir, rel, depth) => {
    if (depth > 10 || visited > 5000) return
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (visited > 5000) return
      const childRel = rel ? `${rel}/${entry.name}` : entry.name
      if (!rel && IGNORED_TOP_DIRS.has(entry.name)) continue
      if (entry.name === '__pycache__' || entry.name === '.pytest_cache') continue
      const full = join(dir, entry.name)
      let st
      try {
        st = lstatSync(full)
      } catch {
        continue
      }
      if (st.isSymbolicLink()) continue
      if (st.isDirectory()) {
        if (IGNORED_TOP_DIRS.has(entry.name) && (entry.name === '.git' || entry.name === 'node_modules')) continue
        walk(full, childRel, depth + 1)
      } else if (st.isFile()) {
        visited += 1
        out.set(childRel, { size: st.size, mtimeMs: st.mtimeMs })
      }
    }
  }
  walk(root, '', 0)
  return out
}

function toPosix(p) {
  return p.split(sep).join('/')
}

function normalizeDeclaredPath(cwd, rawPath) {
  if (typeof rawPath !== 'string' || rawPath.trim() === '') return undefined
  const trimmed = rawPath.trim().replace(/^["']|["']$/g, '')
  if (trimmed.includes('\0')) return undefined
  const absolute = isAbsolute(trimmed) ? resolve(trimmed) : resolve(cwd, trimmed)
  const rel = relative(cwd, absolute)
  const inside = rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
  const submitted = inside ? toPosix(rel) : trimmed
  if (submitted.split('/').includes('..')) return undefined
  return { absolute, submitted }
}

function isReadableFile(path) {
  try {
    const st = statSync(path)
    if (!st.isFile()) return undefined
    accessSync(path, fsConstants.R_OK)
    return st
  } catch {
    return undefined
  }
}

function collectOutputs(cwd, parsedOutputs, allowAutoDetect, beforeSnapshot) {
  const outputs = []
  const seen = new Set()
  let totalBytes = 0
  const add = (submitted, absolute, description) => {
    if (seen.has(submitted)) return
    if (outputs.length >= MAX_OUTPUT_FILES) return
    const st = isReadableFile(absolute)
    if (!st) {
      log(`[dsh-bench] 忽略不存在的产物：${submitted}`)
      return
    }
    if (totalBytes + st.size > MAX_OUTPUT_BYTES) {
      log(`[dsh-bench] 忽略超出大小限制的产物：${submitted}`)
      return
    }
    let content = typeof description === 'string' ? description.trim() : ''
    if (content === '') content = `Agent 生成的文件：${basename(absolute)}（${st.size} 字节）`
    seen.add(submitted)
    totalBytes += st.size
    outputs.push({ path: submitted, content: capText(content, 2000) })
  }

  if (Array.isArray(parsedOutputs)) {
    for (const item of parsedOutputs) {
      if (!item || typeof item !== 'object') continue
      const norm = normalizeDeclaredPath(cwd, item.path)
      if (!norm) {
        log(`[dsh-bench] 忽略非法产物路径：${String(item.path)}`)
        continue
      }
      add(norm.submitted, norm.absolute, item.content ?? item.description ?? item.summary)
    }
  }

  if (allowAutoDetect) {
    const after = listWorkspaceFiles(cwd)
    for (const [rel, meta] of after) {
      const prev = beforeSnapshot.get(rel)
      if (prev && prev.size === meta.size && prev.mtimeMs === meta.mtimeMs) continue
      if (IGNORED_TOP_DIRS.has(rel.split('/')[0])) continue
      add(rel, join(cwd, ...rel.split('/')), `Agent 生成或修改的文件：${rel}（${meta.size} 字节）`)
    }
  }
  return outputs
}

function extractFinalAnswer(finalText, prompt) {
  const raw = typeof finalText === 'string' ? finalText.trim() : ''
  const tryParse = (candidate) => {
    try {
      const value = JSON.parse(candidate)
      if (value && typeof value === 'object' && !Array.isArray(value) && typeof value.answer === 'string') {
        return value
      }
    } catch {}
    return undefined
  }
  const candidates = []
  if (raw !== '') {
    candidates.push(raw)
    const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)
    if (fence) candidates.push(fence[1].trim())
    const first = raw.indexOf('{')
    const last = raw.lastIndexOf('}')
    if (first !== -1 && last > first) candidates.push(raw.slice(first, last + 1))
  }
  for (const candidate of candidates) {
    const parsed = tryParse(candidate)
    if (parsed) {
      return {
        answer: parsed.answer,
        outputs: Array.isArray(parsed.outputs) ? parsed.outputs : (Array.isArray(parsed.files) ? parsed.files : undefined),
        structured: true,
      }
    }
  }
  if (raw !== '') return { answer: raw, outputs: undefined, structured: false }
  if (prompt && prompt.trim() !== '') return { answer: '无法确定', outputs: undefined, structured: false }
  return { answer: '', outputs: undefined, structured: false }
}

function findSessionFile(sessionRoot, sessionId) {
  if (!sessionId || !existsSync(sessionRoot)) return undefined
  const preferred = ['session.v4.jsonl.zstd', 'session.v4.jsonl', 'session.jsonl.zstd', 'session.jsonl']
  const stack = [sessionRoot]
  while (stack.length > 0) {
    const dir = stack.pop()
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === sessionId) {
          for (const name of preferred) {
            if (existsSync(join(full, name))) return join(full, name)
          }
          const files = readdirSync(full).filter(n => n.endsWith('.jsonl') || n.endsWith('.jsonl.zstd'))
          if (files.length > 0) return join(full, files[0])
        }
        stack.push(full)
      }
    }
  }
  return undefined
}

function decompressZstdFrames(buffer) {
  // Session logs are a concatenation of small zstd frames. Newer Node versions
  // decode all frames at once; older ones stop after the first, so split on the
  // zstd magic number and decode frame by frame.
  const starts = []
  for (let i = 0; i + 3 < buffer.length; i += 1) {
    if (buffer[i] === 0x28 && buffer[i + 1] === 0xb5 && buffer[i + 2] === 0x2f && buffer[i + 3] === 0xfd) starts.push(i)
  }
  if (starts.length <= 1) return zlib.zstdDecompressSync(buffer).toString('utf8')
  let out = ''
  let index = 0
  while (index < starts.length) {
    let decoded = false
    for (let next = index + 1; next <= starts.length; next += 1) {
      const end = next < starts.length ? starts[next] : buffer.length
      try {
        out += zlib.zstdDecompressSync(buffer.subarray(starts[index], end)).toString('utf8')
        index = next
        decoded = true
        break
      } catch {}
    }
    if (!decoded) break
  }
  return out
}

function readSessionEvents(sessionFile) {
  const bytes = readFileSync(sessionFile)
  const text = sessionFile.endsWith('.zstd') ? decompressZstdFrames(bytes) : bytes.toString('utf8')
  return text.split(/\r?\n/).filter(line => line.trim() !== '').map(line => JSON.parse(line))
}

function blocksToText(content) {
  if (!Array.isArray(content)) return typeof content === 'string' ? content : ''
  let text = ''
  for (const block of content) {
    if (block && block.type === 'text' && typeof block.text === 'string') text += block.text
  }
  return text
}

function parseArgumentsObject(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw
  if (typeof raw === 'string') {
    if (raw.trim() === '') return {}
    try {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
      return { raw: raw }
    } catch {
      return { raw: raw }
    }
  }
  return {}
}

function traceFromSessionEvents(events, prompt, redact) {
  const records = []
  let currentTurn = 1
  const toolResults = new Map()
  for (const event of events) {
    if (event.type === 'tool/result') {
      const data = event.data ?? {}
      const message = data.message ?? {}
      const callId = message.toolCallId ?? (message.source && message.source.callId)
      if (callId) {
        let result = blocksToText(message.content)
        if (message.isError === true && !result.startsWith('Error:')) result = `Error: ${result}`
        toolResults.set(String(callId), { result, time: event.time })
      }
    }
  }
  const push = (record) => records.push(record)

  for (const event of events) {
    const type = event.type
    const data = event.data ?? {}
    if (type === 'turn/start') {
      currentTurn = Number(data.turn) >= 1 ? Number(data.turn) : currentTurn
      continue
    }
    if (type === 'system/message') {
      const message = data.message ?? {}
      const text = blocksToText(message.content)
      if (text.trim() !== '') push({ turn: 0, time: event.time, role: 'system', content: text })
      continue
    }
    if (type === 'user/message') {
      if (event.surfaceOp !== undefined && event.surfaceOp !== 'append') continue
      const message = data.message && typeof data.message === 'object' && data.message.role ? data.message : data
      const text = blocksToText(message.content)
      if (text.trim() === '') continue
      const sourceKind = message.source && typeof message.source.kind === 'string' ? message.source.kind : 'user'
      if (sourceKind === 'user') {
        push({ turn: Math.max(1, currentTurn), time: event.time, role: 'user', content: text })
      } else {
        push({ turn: Math.max(1, currentTurn), time: event.time, role: 'context', source: sourceKind, content: text })
      }
      continue
    }
    if (type === 'assistant/message') {
      const message = data.message ?? {}
      const content = Array.isArray(message.content) ? message.content : []
      const text = blocksToText(content)
      const toolCalls = content.filter(block => block && block.type === 'tool-call')
      push({ turn: Math.max(1, currentTurn), time: event.time, role: 'assistant', content: text })
      for (const call of toolCalls) {
        const callId = String(call.id ?? '')
        const resultInfo = toolResults.get(callId)
        const record = {
          turn: Math.max(1, currentTurn),
          time: event.time,
          role: 'tool',
          name: String(call.name ?? ''),
          arguments: parseArgumentsObject(call.arguments),
          result: resultInfo ? resultInfo.result : '',
        }
        if (resultInfo) record.end_time = resultInfo.time
        push(record)
      }
    }
  }

  if (records.length === 0) {
    const now = Date.now()
    if (prompt && prompt.trim() !== '') {
      push({ turn: 1, time: now, role: 'user', content: prompt })
    }
  }

  let cap = 4000
  let finalRecords = shapeTrace(records, cap, redact)
  for (let attempt = 0; attempt < 4 && Buffer.byteLength(serializeTrace(finalRecords), 'utf8') > MAX_TRACE_BYTES; attempt += 1) {
    cap = Math.max(300, Math.floor(cap / 2))
    finalRecords = shapeTrace(records, cap, redact)
  }
  if (Buffer.byteLength(serializeTrace(finalRecords), 'utf8') > MAX_TRACE_BYTES) {
    // Keep the opening user prompt and the tail of the run, renumbering cleanly.
    const head = finalRecords.slice(0, 1)
    const tail = []
    let room = Math.ceil(MAX_TRACE_BYTES / 2)
    for (let i = finalRecords.length - 1; i >= 1; i -= 1) {
      const line = JSON.stringify(finalRecords[i])
      if (Buffer.byteLength(line, 'utf8') > room) break
      tail.unshift(finalRecords[i])
      room -= Buffer.byteLength(line, 'utf8')
    }
    finalRecords = [...head, ...tail]
  }
  return finalRecords.map((record, seq) => ({ seq, ...record }))
}

function shapeTrace(records, cap, redact) {
  return records.map((record) => {
    const out = {
      turn: Math.max(record.role === 'system' ? 0 : 1, Number.isFinite(record.turn) ? Math.floor(record.turn) : 1),
      time: Number.isFinite(record.time) ? Math.floor(record.time) : Date.now(),
      role: record.role,
    }
    if (record.role === 'system') out.turn = 0
    if (record.source !== undefined) out.source = redact(String(record.source))
    if (record.role === 'tool') {
      out.name = redact(String(record.name ?? ''))
      out.arguments = redactDeep(record.arguments && typeof record.arguments === 'object' ? record.arguments : {}, redact)
      const argText = JSON.stringify(out.arguments)
      if (argText.length > cap) {
        out.arguments = { truncated: true, raw: capText(argText, cap) }
      }
      out.result = capText(redact(String(record.result ?? '')), cap)
      if (Number.isFinite(record.end_time)) out.end_time = Math.floor(record.end_time)
    } else {
      out.content = capText(redact(String(record.content ?? '')), record.role === 'system' ? Math.max(cap, 4000) : cap * 2)
    }
    return out
  })
}

function serializeTrace(records) {
  return records.map(record => JSON.stringify(record)).join('\n') + (records.length > 0 ? '\n' : '')
}

function validateTraceFile(path) {
  const text = readFileSync(path, 'utf8')
  if (text.trim() === '') throw new Error('trace 为空')
  const lines = text.split(/\r?\n/)
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  lines.forEach((line, index) => {
    if (line.trim() === '') throw new Error(`trace 第 ${index + 1} 行是空行`)
    const record = JSON.parse(line)
    if (record.seq !== index) throw new Error(`trace 第 ${index + 1} 行 seq 应为 ${index}`)
    if (!Number.isInteger(record.turn) || record.turn < 0) throw new Error(`trace 第 ${index + 1} 行 turn 非法`)
    if (record.role !== 'system' && record.turn < 1) throw new Error(`trace 第 ${index + 1} 行 turn 应为正整数`)
    if (!TRACE_ROLES.has(record.role)) throw new Error(`trace 第 ${index + 1} 行 role 非法`)
    if (!Number.isFinite(record.time)) throw new Error(`trace 第 ${index + 1} 行 time 非法`)
    if (record.role === 'tool') {
      if (typeof record.name !== 'string') throw new Error(`trace 第 ${index + 1} 行缺少 name`)
      if (!record.arguments || typeof record.arguments !== 'object' || Array.isArray(record.arguments)) {
        throw new Error(`trace 第 ${index + 1} 行 arguments 必须是对象`)
      }
      if (typeof record.result !== 'string') throw new Error(`trace 第 ${index + 1} 行缺少 result`)
    } else if (typeof record.content !== 'string') {
      throw new Error(`trace 第 ${index + 1} 行缺少 content`)
    }
  })
  return lines.length
}

function traceFromJsonEvents(events, prompt, redact) {
  const records = []
  let turn = 1
  const startTime = Date.now()
  if (prompt && prompt.trim() !== '') {
    records.push({ turn: 1, time: startTime, role: 'user', content: prompt })
  }
  const pending = []
  for (const event of events) {
    if (!event || typeof event !== 'object') continue
    if (event.type === 'status' && event.phase === 'turn_start' && Number(event.turn) >= 1) turn = Number(event.turn)
    else if (event.type === 'status' && event.phase === 'turn_end') turn = Math.max(turn, Number(event.turn) || turn)
    else if (event.type === 'thinking') {
      if (pending.length === 0) pending.push({ time: startTime, thinking: '', text: '', calls: [] })
      pending[pending.length - 1].thinking += String(event.text ?? '')
    } else if (event.type === 'text') {
      if (pending.length === 0) pending.push({ time: startTime, thinking: '', text: '', calls: [] })
      pending[pending.length - 1].text += String(event.text ?? '')
    } else if (event.type === 'tool_call') {
      pending.push({ time: startTime, thinking: '', text: '', calls: [{ id: event.callId, name: event.tool, args: event.input }], isToolCarrier: true })
    } else if (event.type === 'tool_result') {
      const carrier = pending.find(item => item.isToolCarrier && item.calls.some(c => c.id === event.callId))
      if (carrier) {
        const call = carrier.calls.find(c => c.id === event.callId)
        call.result = String(event.result ?? '')
        call.end = Date.now()
      }
    }
  }
  for (const item of pending) {
    const content = item.text || (item.thinking && item.calls.length === 0 ? item.thinking : '')
    if (item.isToolCarrier) {
      records.push({ turn, time: item.time, role: 'assistant', content: '' })
      for (const call of item.calls) {
        records.push({
          turn, time: item.time, role: 'tool', name: String(call.name ?? ''),
          arguments: parseArgumentsObject(call.args), result: String(call.result ?? ''),
          ...(call.end ? { end_time: call.end } : {}),
        })
      }
    } else if (content.trim() !== '') {
      records.push({ turn, time: item.time, role: 'assistant', content })
    }
  }
  return shapeTrace(records, 4000, redact).map((record, seq) => ({ seq, ...record }))
}

function runDsh({ nodeExe, cwd, env, prompt, redact }) {
  return new Promise((resolvePromise, rejectPromise) => {
    let command
    let args
    let mode
    try {
      ({ command, args, mode } = buildDshCommand(nodeExe))
    } catch (error) {
      rejectPromise(error)
      return
    }
    const child = spawn(command, args, {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    let stdout = ''
    let stderr = ''
    const events = []
    let lineBuffer = ''
    let finalEvent
    const consumeLine = (line) => {
      if (line.trim() === '') return
      try {
        const event = JSON.parse(line)
        events.push(event)
        if (event && event.type === 'final') { finalEvent = event }
      } catch {
        // Non-JSON stdout from a plugin is diagnostic noise; keep it on stderr.
        log(`[dsh-bench] dsh stdout: ${capText(redact(line), 800)}`)
      }
    }
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      lineBuffer += chunk
      let idx
      while ((idx = lineBuffer.indexOf('\n')) !== -1) {
        const line = lineBuffer.slice(0, idx)
        lineBuffer = lineBuffer.slice(idx + 1)
        if (stdout.length < 32 * 1024 * 1024) consumeLine(line)
      }
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk) => {
      if (stderr.length < 2 * 1024 * 1024) stderr += chunk
    })
    let spawnFailed = false
    child.on('error', (error) => {
      spawnFailed = true
      rejectPromise(new Error(`无法启动 dsh：${error.message}`))
    })
    child.on('close', (code, signal) => {
      if (spawnFailed) return
      if (lineBuffer.trim() !== '') consumeLine(lineBuffer)
      resolvePromise({ code, signal, events, finalEvent, stderr, mode })
    })
    child.stdin.on('error', () => {})
    try {
      child.stdin.end(prompt, 'utf8')
    } catch {}
  })
}

async function main() {
  // Node SEA prepends extra executable entries before the user arguments, so
  // anchor on the fixed first flag instead of a hard-coded argv index.
  const rawArgs = process.argv.slice(1)
  const flagIndex = rawArgs.indexOf('--baseurl')
  const userArgs = flagIndex > 0 ? rawArgs.slice(flagIndex) : (SEA ? rawArgs : process.argv.slice(2))
  const { baseURL, apiKey, prompt } = parseArgs(userArgs)
  const dotenv = loadDotEnv()
  const firecrawlKey = envValue('FIRECRAWL_API_KEY', dotenv).trim()
  const firecrawlFetchOff = envValue('FIRECRAWL_FETCH', dotenv) === '0'
  const tavilyKey = envValue('TAVILY_API_KEY', dotenv).trim()
  const tavilyFetchOn = envValue('TAVILY_FETCH', dotenv) === '1'
  // Effective web provider routing (must mirror plugin/cordis.patch.yml).
  const searchMode = tavilyKey !== '' ? 'tavily' : (firecrawlKey !== '' ? 'firecrawl' : '')
  const fetchMode = tavilyKey !== '' && tavilyFetchOn ? 'tavily' : 'firecrawl'
  // Never let any temporary or local API credential reach stdout/trace/stderr.
  const redact = makeRedactor(apiKey, firecrawlKey, tavilyKey)
  // Traces drop signed attachment links in addition to the temporary credential.
  const traceRedact = (value) => stripAttachmentLinks(redact(value))
  const cwd = process.cwd()
  const nodeExe = findNodeExecutable()
  const startMs = Date.now()
  const probeMs = {}
  const envHint = await loadEnvHint(probeMs, searchMode)
  const probeEndMs = Date.now()

  mkdirSync(join(cwd, '.dsh_trace'), { recursive: true })
  const traceFile = join(cwd, '.dsh_trace', `trace-${startMs}.jsonl`)
  const tmpBase = process.env.HB_TMP_DIR || tmpdir()
  const runRoot = mkdtempSync(join(tmpBase, 'dsh-bench-'))
  const dshHome = join(runRoot, 'home')
  mkdirSync(dshHome, { recursive: true })

  const beforeSnapshot = listWorkspaceFiles(cwd)
  const env = { ...process.env }
  for (const key of ['DEEPSEEK_API_KEY', 'DEEPSEEK_BASE_URL', 'DEEPSEEK_SEARCH_BASE_URL', 'DSH_SESSION_LOG_ALLOW_CUSTOM_ENDPOINTS']) {
    delete env[key]
  }
  // Values from bench-agent/.env fill in whatever the shell did not set.
  applyDotEnv(env, dotenv)
  env.DSH_HOME = dshHome
  env.HB_BASEURL = baseURL
  env.HB_API_KEY = apiKey
  env.HB_MODEL = process.env.HB_MODEL || 'deepseek-v4-flash'
  env.DSH_PERMISSION_MODE = 'danger-full-access'
  env.DSH_TELEMETRY_DISABLED = '1'
  env.NO_COLOR = '1'
  env.FORCE_COLOR = '0'
  // The dsh child runs in the task directory, so tsx needs the repo tsconfig
  // to resolve workspace packages (their exports point at unbuilt lib/ files).
  if (!env.TSX_TSCONFIG_PATH) env.TSX_TSCONFIG_PATH = join(REPO_ROOT, 'tsconfig.json')
  // Node's fetch ignores proxy environment variables unless this flag is on.
  // The Runner inspects traffic through its own proxy, so keep it enabled
  // whenever a proxy was handed to us.
  const hasProxy = Boolean(env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy || env.ALL_PROXY || env.all_proxy)
  if (hasProxy && !env.NODE_USE_ENV_PROXY) env.NODE_USE_ENV_PROXY = '1'
  // Attachment downloads inside the agent must trust the Runner's temporary CA
  // and go through its proxy. Windows' Schannel curl.exe ignores the CA bundle
  // variables and fails the preflight TLS check, so expose a Node fetch helper
  // and make sure `node` in pwsh resolves to the same v24 runtime as dsh.
  env.HB_FETCH_SCRIPT = join(AGENT_DIR, 'fetch-url.mjs')
  // Classical cipher solver shipped in the workspace (cipher-data/solve_cipher.py):
  // lets the agent decrypt cipher prompts by running a script instead of guessing.
  const cipherSolver = join(REPO_ROOT, 'cipher-data', 'solve_cipher.py')
  if (existsSync(cipherSolver)) env.HB_CIPHER_SOLVER = cipherSolver
  env.HB_WEB_SEARCH_PROVIDER = searchMode === 'tavily' ? 'tavily' : 'firecrawl'
  env.HB_WEB_FETCH_PROVIDER = fetchMode
  if (envHint) env.HB_ENV_HINT = envHint
  // Network diagnostics: preload net-diag.mjs into every Node child (the dsh
  // process and the node scripts the agent runs via pwsh) so that if the
  // Runner's anticheat proxy aborts the run with "无法验证 HTTPS 连接" we can
  // still tell which host was in flight. The log rotates once per task.
  try {
    const diagScript = join(AGENT_DIR, 'net-diag.mjs')
    if (existsSync(diagScript)) {
      const traceDir = join(REPO_ROOT, '.dsh_trace')
      mkdirSync(traceDir, { recursive: true })
      const diagLog = join(traceDir, 'net-diag.log')
      try {
        if (existsSync(diagLog)) renameSync(diagLog, join(traceDir, 'net-diag.prev.log'))
      } catch {}
      env.HB_NET_DIAG = diagLog
      const importFlag = `--import=${pathToFileURL(diagScript).href}`
      if (!String(env.NODE_OPTIONS || '').includes('net-diag.mjs')) {
        env.NODE_OPTIONS = env.NODE_OPTIONS ? `${env.NODE_OPTIONS} ${importFlag}` : importFlag
      }
    }
  } catch {}
  ensureNodeOnPath(env, nodeExe)

  let result
  let exitCode = 0
  try {
    const firecrawlMode = firecrawlKey === ''
      ? '未配置（不提供搜索，抓取用本地 HTTP）'
      : (firecrawlFetchOff ? '搜索启用；web_fetch 走本地 HTTP（FIRECRAWL_FETCH=0）' : '搜索 + 抓取启用')
    const tavilyMode = tavilyKey === ''
      ? '未配置'
      : (tavilyFetchOn ? '搜索 + 抓取启用' : '搜索启用（web_fetch 由 Firecrawl/本地 HTTP 提供）')
    log(`[dsh-bench] 启动 dsh headless，工作目录 ${cwd}；Firecrawl：${firecrawlMode}；Tavily：${tavilyMode}；检索=${searchMode || '无'}，抓取=${fetchMode}；模型思考=${env.HB_THINKING || '平台默认'}`)
    result = await runDsh({ nodeExe, cwd, env, prompt, redact })
    const dshMs = Date.now() - probeEndMs
    if (result.stderr.trim() !== '') {
      log(`[dsh-bench] dsh stderr:\n${capText(redact(result.stderr.trim()), 4000)}`)
    }
    if (result.code !== 0) {
      throw new Error(`dsh 退出码 ${result.code}${result.signal ? ` (${result.signal})` : ''}，未生成结果`)
    }
    if (!result.finalEvent) {
      throw new Error('dsh 没有输出 final 事件，未生成结果')
    }
    const reasonKind = result.finalEvent.reason && result.finalEvent.reason.kind
    if (reasonKind && reasonKind !== 'completed') {
      const reasonText = result.finalEvent.reason && result.finalEvent.reason.error
        ? result.finalEvent.reason.error.message
        : reasonKind
      throw new Error(`Agent 运行未正常完成：${redact(String(reasonText))}`)
    }

    const final = extractFinalAnswer(result.finalEvent.text, prompt)
    let answer = typeof final.answer === 'string' ? final.answer.trim() : ''
    if (answer === '') answer = '无法确定'
    answer = sanitizeMarker(redact(answer))
    if (Buffer.byteLength(answer, 'utf8') > MAX_ANSWER_BYTES) {
      throw new Error('answer 超过 1 MiB 限制')
    }

    // Build the trace from the durable Session log; fall back to the JSON projection.
    let traceRecords
    let sessionId = result.finalEvent.sessionId
    if (!sessionId) {
      const sessionEvent = result.events.find(event => event && event.type === 'session')
      if (sessionEvent) sessionId = sessionEvent.sessionId
    }
    try {
      const sessionFile = findSessionFile(join(dshHome, 'sessions'), sessionId)
      if (sessionFile) {
        const sessionEvents = readSessionEvents(sessionFile)
        log(`[dsh-bench] 从会话日志生成轨迹：${basename(sessionFile)}（${sessionEvents.length} 条事件）`)
        traceRecords = traceFromSessionEvents(sessionEvents, prompt, traceRedact)
      }
    } catch (error) {
      log(`[dsh-bench] 读取会话日志失败，改用事件流生成轨迹：${error instanceof Error ? error.message : String(error)}`)
    }
    if (!traceRecords || traceRecords.length === 0) {
      traceRecords = traceFromJsonEvents(result.events, prompt, traceRedact)
    }
    if (traceRecords.length === 0) throw new Error('无法生成有效轨迹')
    writeFileSync(traceFile, serializeTrace(traceRecords), 'utf8')
    const traceLineCount = validateTraceFile(traceFile)
    log(`[dsh-bench] 轨迹已写入 ${traceFile}（${traceLineCount} 条记录）`)

    const outputs = collectOutputs(cwd, final.outputs, !final.structured, beforeSnapshot)
    const hbResult = {
      answer,
      outputs,
      trace: resolve(traceFile),
    }
    const hbText = JSON.stringify(hbResult, null, 2)
    process.stdout.write(`<hb_result>\n${hbText}\n</hb_result>\n`)
    const probeLabel = probeMs.cached ? '缓存' : `${probeMs.ms ?? 0}ms`
    log(`[dsh-bench] 完成：耗时 ${Date.now() - startMs}ms（环境探测 ${probeLabel}，dsh[${result.mode}] ${dshMs}ms，轨迹 ${Math.max(0, Date.now() - probeEndMs - dshMs)}ms），答案 ${answer.length} 字符，产物 ${outputs.length} 个`)
  } catch (error) {
    exitCode = 1
    const message = redact(error instanceof Error ? error.message : String(error))
    log(`[dsh-bench] 失败：${message}`)
  } finally {
    try {
      rmSync(runRoot, { recursive: true, force: true })
    } catch {}
  }
  process.exit(exitCode)
}

main().catch((error) => {
  log(`[dsh-bench] 未捕获错误：${error instanceof Error ? error.stack || error.message : String(error)}`)
  process.exit(1)
})
