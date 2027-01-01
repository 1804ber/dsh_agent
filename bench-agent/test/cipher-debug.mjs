#!/usr/bin/env node
/**
 * 古典密码题本地调试器：用 Runner 契约命令
 *   <dsh-bench> --baseurl <url> --key <key> prompt "<完整题面>"
 * 逐条跑 cipher-data 数据集里的题面，校验最终 answer 是否等于标准答案（含别名）。
 *
 * 两种模式：
 *   1) 离线 mock（默认/--mock）：启动 test/mock-gateway.mjs 模拟模型，验证
 *      “题面原样传入 → Agent 调 pwsh 用 py 跑 solve_cipher.py → 交卷”整条链路。
 *   2) 真实网关（--baseurl ... --key ...）：把同样题面交给真实模型，测真实解题能力。
 *
 * 示例：
 *   node bench-agent/test/cipher-debug.mjs --mock --count 4
 *   node bench-agent/test/cipher-debug.mjs --mock --ids CP-0010,CP-0001
 *   node bench-agent/test/cipher-debug.mjs --baseurl https://... --key ... --ids CP-0025
 *   node bench-agent/test/cipher-debug.mjs --baseurl ... --key ... --all
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const AGENT_DIR = dirname(HERE)
const REPO_ROOT = dirname(AGENT_DIR)
const MOCK = join(HERE, 'mock-gateway.mjs')
const DATA = join(REPO_ROOT, 'cipher-data', 'data', 'classical_cipher_dataset.jsonl')
const MOCK_KEY = 'test-secret-key'
const MOCK_CIPHERS = ['caesar', 'atbash', 'vigenere', 'affine', 'substitution', 'railfence', 'columnar', 'playfair', 'polybius', 'bacon', 'morse']

function usage(code = 0) {
  console.log(`用法: node cipher-debug.mjs [--mock | --baseurl URL --key KEY] [选项]
  --mock                 用本地 mock 网关模拟模型（离线验证链路）
  --baseurl URL         真实模型网关地址（与 --key 一起给出时用真实模型）
  --key KEY             临时凭据
  --ids CP-0001,...     指定题目编号
  --count N             按密码种类各取前 N 条（覆盖不同密码类型），默认 4
  --all                 跑全部 160 条
  --wrapper PATH        指定 dsh-bench 程序（默认优先使用 bin/dsh-bench.exe）
  --cwd DIR             运行工作目录（真实模式默认仓库根；mock 默认临时目录）
  --timeout MS          单题超时，默认 300000
  --out DIR             输出目录（保存每题 stdout/stderr）`)
  process.exit(code)
}

function parseArgs(argv) {
  const args = { mock: false, ids: '', count: 4, all: false, timeout: 300000 }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const next = () => {
      if (i + 1 >= argv.length) usage(2)
      return argv[++i]
    }
    if (a === '--mock') args.mock = true
    else if (a === '--baseurl') args.baseurl = next()
    else if (a === '--key') args.key = next()
    else if (a === '--ids') args.ids = next()
    else if (a === '--count') args.count = Number(next())
    else if (a === '--all') args.all = true
    else if (a === '--wrapper') args.wrapper = next()
    else if (a === '--cwd') args.cwd = next()
    else if (a === '--timeout') args.timeout = Number(next())
    else if (a === '--out') args.out = next()
    else if (a === '--help' || a === '-h') usage(0)
    else usage(2)
  }
  if (!args.mock && !(args.baseurl && args.key)) {
    const b = process.env.HB_DEBUG_BASEURL
    const k = process.env.HB_DEBUG_KEY
    if (b && k) {
      args.baseurl = b
      args.key = k
    } else {
      args.mock = true
    }
  }
  return args
}

function loadRecords(ids) {
  const records = readFileSync(DATA, 'utf8').split(/\r?\n/).filter(Boolean).map(l => JSON.parse(l))
  if (ids) {
    const want = new Set(ids.split(',').map(s => s.trim().toUpperCase()).filter(Boolean))
    const picked = records.filter(r => want.has(r.id.toUpperCase()))
    const missing = [...want].filter(id => !picked.some(r => r.id.toUpperCase() === id))
    if (missing.length) throw new Error(`数据集中找不到编号：${missing.join(', ')}`)
    return picked
  }
  return records
}

function pickRecords(records, args) {
  if (args.ids) return loadRecords(args.ids)
  if (args.all) return records
  const picked = []
  for (const cipher of MOCK_CIPHERS) {
    const list = records.filter(r => r.cipher === cipher).slice(0, Math.max(1, args.count))
    picked.push(...list)
  }
  return picked
}

function startMock() {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [MOCK], {
      env: { ...process.env, MOCK_KEY },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    let err = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', chunk => {
      out += chunk
      const m = out.match(/LISTENING (\d+)/)
      if (m) resolvePromise({ port: Number(m[1]), kill: () => { try { child.kill() } catch {} } })
    })
    child.stderr.on('data', chunk => { err += chunk })
    child.on('exit', code => reject(new Error(`mock gateway exited ${code}: ${err}`)))
    setTimeout(() => reject(new Error('mock gateway did not start')), 15000)
  })
}

function parseResult(stdout) {
  const start = stdout.indexOf('<hb_result>')
  const end = stdout.lastIndexOf('</hb_result>')
  if (start === -1 || end === -1 || end < start) throw new Error('stdout 缺少 <hb_result> 标记')
  const raw = stdout.slice(start + '<hb_result>'.length, end)
  return JSON.parse(raw)
}

function runOne({ wrapper, baseurl, key, prompt, cwd, timeout }) {
  return new Promise((resolvePromise) => {
    const isExe = !wrapper.endsWith('.mjs')
    const cmd = isExe ? wrapper : process.execPath
    const args = isExe ? [] : [wrapper]
    args.push('--baseurl', baseurl, '--key', key, 'prompt', prompt)
    const child = spawn(cmd, args, { cwd, env: { ...process.env }, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    const timer = setTimeout(() => {
      timedOut = true
      try { child.kill() } catch {}
    }, timeout)
    child.on('close', code => {
      clearTimeout(timer)
      resolvePromise({ code, stdout, stderr, timedOut })
    })
  })
}

function norm(s) {
  return String(s || '').toLowerCase().replace(/[\s"'`.,;:!?，。；：]/g, '')
}

function answerMatches(got, record) {
  const g = norm(got)
  if (g === '') return false
  const aliases = [record.answer, ...(record.answer_aliases || [])].map(norm)
  if (aliases.some(a => a === g)) return true
  const compact = norm(record.answer)
  return g.includes(compact) && g.length <= compact.length + 12
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const records = pickRecords(loadRecords(args.ids), args)
  if (records.length === 0) throw new Error('没有选中任何题目')
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const outDir = args.out || join(tmpdir(), `dsh-cipher-debug-${stamp}`)
  mkdirSync(outDir, { recursive: true })

  const defaultWrapper = existsSync(join(AGENT_DIR, 'bin', 'dsh-bench.exe'))
    ? join(AGENT_DIR, 'bin', 'dsh-bench.exe')
    : join(AGENT_DIR, 'dsh-bench.mjs')
  const wrapper = resolve(args.wrapper || process.env.HB_WRAPPER || defaultWrapper)
  if (!existsSync(wrapper)) throw new Error(`找不到包装器：${wrapper}`)

  let mock = null
  let baseurl = args.baseurl
  let key = args.key
  if (args.mock) {
    mock = await startMock()
    baseurl = `http://127.0.0.1:${mock.port}/v1`
    key = MOCK_KEY
  }

  const workRoot = args.cwd
    ? resolve(args.cwd)
    : (args.mock ? mkdtempSync(join(tmpdir(), 'dsh-cipher-work-')) : REPO_ROOT)

  const results = []
  try {
    console.log(`[cipher-debug] 模式=${args.mock ? 'mock' : '真实网关'} wrapper=${wrapper}`)
    console.log(`[cipher-debug] cwd=${workRoot} 题目=${records.length} 输出=${outDir}`)
    for (const rec of records) {
      const started = Date.now()
      let run
      try {
        run = await runOne({ wrapper, baseurl, key, prompt: rec.question, cwd: workRoot, timeout: args.timeout })
      } catch (e) {
        run = { code: -1, stdout: '', stderr: String(e), timedOut: false }
      }
      const elapsed = Date.now() - started
      writeFileSync(join(outDir, `${rec.id}.stdout.txt`), run.stdout || '')
      writeFileSync(join(outDir, `${rec.id}.stderr.txt`), run.stderr || '')
      let got = ''
      let error = ''
      if (run.timedOut) error = `超时 ${args.timeout}ms`
      else if (run.code !== 0) error = `退出码 ${run.code}`
      else {
        try {
          const parsed = parseResult(run.stdout)
          got = typeof parsed.answer === 'string' ? parsed.answer.trim() : ''
          if (got === '') error = 'answer 为空'
        } catch (e) {
          error = `解析 hb_result 失败: ${e.message}`
        }
      }
      const pass = error === '' && answerMatches(got, rec)
      results.push({ id: rec.id, cipher: rec.cipher, category: rec.category, expected: rec.answer, got, elapsed, pass, error })
      console.log(`[${pass ? 'PASS' : 'FAIL'}] ${rec.id} ${rec.cipher}/${rec.category} ${(elapsed / 1000).toFixed(1)}s 期望=${rec.answer} 实得=${got || '<空>'}${error ? ` 错误=${error}` : ''}`)
    }
  } finally {
    if (mock) mock.kill()
  }

  const passed = results.filter(r => r.pass).length
  const summary = {
    mode: args.mock ? 'mock' : 'real',
    wrapper,
    cwd: workRoot,
    total: results.length,
    passed,
    failed: results.length - passed,
    avg_seconds: Number((results.reduce((s, r) => s + r.elapsed, 0) / results.length / 1000).toFixed(2)),
    outDir,
    results,
  }
  writeFileSync(join(outDir, 'summary.json'), JSON.stringify(summary, null, 2))
  console.log(`[cipher-debug] 通过 ${passed}/${results.length}，平均耗时 ${summary.avg_seconds}s，汇总：${join(outDir, 'summary.json')}`)
  if (passed !== results.length) process.exitCode = 1
}

main().catch(err => {
  console.error(`[cipher-debug] 失败：${err && err.message ? err.message : err}`)
  process.exit(1)
})
