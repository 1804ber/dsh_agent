#!/usr/bin/env node
/**
 * Local self-test for bench-agent/dsh-bench.mjs. It starts mock-gateway.mjs,
 * runs the wrapper in disposable workspaces, and validates the stdout contract,
 * prompt preservation, outputs, trace schema, and credential redaction.
 * No real Harness Bench platform call is made.
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const AGENT_DIR = dirname(HERE)
const WRAPPER = process.env.HB_WRAPPER || join(AGENT_DIR, 'dsh-bench.mjs')
const IS_EXE = !WRAPPER.endsWith('.mjs')

function spawnWrapper(args, options) {
  return IS_EXE ? spawn(WRAPPER, args, options) : spawn(process.execPath, [WRAPPER, ...args], options)
}
const MOCK = join(HERE, 'mock-gateway.mjs')
const MOCK_FIRECRAWL = join(HERE, 'mock-firecrawl.mjs')
const MOCK_TAVILY = join(HERE, 'mock-tavily.mjs')
const KEY = 'test-secret-key'
const FIRECRAWL_KEY = 'test-firecrawl-key'
const TAVILY_KEY = 'test-tavily-key'
const WEB_ENV_KEYS = [
  'FIRECRAWL_API_KEY', 'FIRECRAWL_BASE_URL', 'FIRECRAWL_FETCH',
  'FIRECRAWL_SEARCH_TIMEOUT_MS', 'FIRECRAWL_SCRAPE_TIMEOUT_MS',
  'TAVILY_API_KEY', 'TAVILY_BASE_URL', 'TAVILY_FETCH',
  'TAVILY_SEARCH_DEPTH', 'TAVILY_INCLUDE_ANSWER', 'TAVILY_TOPIC', 'TAVILY_EXTRACT_DEPTH',
  'TAVILY_SEARCH_TIMEOUT_MS', 'TAVILY_EXTRACT_TIMEOUT_S', 'TAVILY_FETCH_TIMEOUT_MS',
]

function fail(message, detail) {
  console.error(`FAIL: ${message}`)
  if (detail) console.error(detail)
  process.exitCode = 1
}

function parseResult(stdout) {
  const start = stdout.indexOf('<hb_result>')
  const end = stdout.lastIndexOf('</hb_result>')
  if (start === -1 || end === -1 || end < start) throw new Error('missing <hb_result> markers')
  const before = stdout.slice(0, start).trim()
  const after = stdout.slice(end + '</hb_result>'.length).trim()
  if (before !== '' || after !== '') throw new Error(`unexpected text outside markers: before=${JSON.stringify(before)} after=${JSON.stringify(after)}`)
  if (stdout.indexOf('<hb_result>', start + 1) !== -1) throw new Error('duplicate result block')
  return JSON.parse(stdout.slice(start + '<hb_result>'.length, end))
}

function validateTrace(tracePath) {
  const text = readFileSync(tracePath, 'utf8')
  if (text.includes(KEY)) throw new Error('credential leaked into trace')
  const lines = text.split(/\r?\n/)
  if (lines[lines.length - 1] === '') lines.pop()
  if (lines.length === 0) throw new Error('empty trace')
  const roles = new Set(['system', 'user', 'context', 'assistant', 'tool'])
  lines.forEach((line, index) => {
    const record = JSON.parse(line)
    if (record.seq !== index) throw new Error(`seq mismatch at line ${index + 1}`)
    if (!Number.isInteger(record.turn) || record.turn < 0) throw new Error(`bad turn at line ${index + 1}`)
    if (!roles.has(record.role)) throw new Error(`bad role at line ${index + 1}`)
    if (!Number.isFinite(record.time)) throw new Error(`bad time at line ${index + 1}`)
    if (record.role === 'tool') {
      if (typeof record.name !== 'string' || !record.arguments || typeof record.arguments !== 'object' || Array.isArray(record.arguments) || typeof record.result !== 'string') {
        throw new Error(`bad tool record at line ${index + 1}`)
      }
    } else if (typeof record.content !== 'string') {
      throw new Error(`bad content at line ${index + 1}`)
    }
  })
  return lines.map(line => JSON.parse(line))
}

function runWrapper({ baseURL, prompt, cwd, env = {}, unset = [] }) {
  return new Promise((resolve) => {
    const childEnv = { ...process.env, ...env }
    for (const key of unset) delete childEnv[key]
    const child = spawnWrapper(['--baseurl', baseURL, '--key', KEY, 'prompt', prompt], {
      cwd,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.on('close', code => resolve({ code, stdout, stderr }))
  })
}

function startMock(extraEnv = {}, script = MOCK) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script], {
      env: { ...process.env, ...extraEnv },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let output = ''
    let errors = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      output += chunk
      const match = output.match(/LISTENING (\d+)/)
      if (match) resolve({ port: Number(match[1]), kill: () => { try { child.kill() } catch {} } })
    })
    child.stderr.on('data', chunk => { errors += chunk })
    child.on('exit', code => reject(new Error(`mock gateway exited ${code}: ${errors}`)))
    setTimeout(() => reject(new Error('mock gateway did not start')), 10_000)
  })
}

async function main() {
  const workspace = mkdtempSync(join(tmpdir(), 'dsh-bench-selftest-'))
  const mocks = []
  try {
    console.log('TEST 1: prompt preservation, attachment link stripping and stdout contract')
    const prompt = '请回答：\n"引号" 与 \'单引号\' 和 空格  保留\n![附件 1](https://example.org/invoice.png?sign=abc)\n[附件 2](https://example.org/items.csv?sign=def)\nCOMPLEX_PROMPT_MARK'
    const expectedTracePrompt = '请回答：\n"引号" 与 \'单引号\' 和 空格  保留\n![附件 1]\n[附件 2]\nCOMPLEX_PROMPT_MARK'
    const mock1 = await startMock({ MOCK_PROMPT: prompt })
    mocks.push(mock1)
    const test1Dir = join(workspace, 'prompt-preservation')
    mkdirSync(test1Dir)
    const result1 = await runWrapper({ baseURL: `http://127.0.0.1:${mock1.port}/v1`, prompt, cwd: test1Dir })
    if (result1.code !== 0) throw new Error(`wrapper exit ${result1.code}\n${result1.stderr}`)
    const payload1 = parseResult(result1.stdout)
    if (payload1.answer !== 'PROMPT_MATCHED') throw new Error(`prompt not preserved: ${payload1.answer}`)
    if (!Array.isArray(payload1.outputs) || payload1.outputs.length !== 0) throw new Error('expected empty outputs')
    if (!existsSync(payload1.trace)) throw new Error('trace file missing')
    const trace1 = validateTrace(payload1.trace)
    if (!trace1.some(r => r.role === 'user' && r.content === expectedTracePrompt)) throw new Error('trace user prompt differs from expected (links stripped)')
    if (trace1.some(r => /sign=(abc|def)/.test(JSON.stringify(r)))) throw new Error('signed attachment link leaked into trace')
    if (!trace1.some(r => r.role === 'system')) throw new Error('trace missing system prompt')
    if (!trace1.some(r => r.role === 'assistant')) throw new Error('trace missing assistant message')
    console.log(`  OK (${trace1.length} trace records)`)

    console.log('TEST 2: tool call loop, outputs, trace tool record, usage/redaction')
    const mock2 = await startMock()
    mocks.push(mock2)
    const test2Dir = join(workspace, 'tool-loop')
    mkdirSync(test2Dir)
    const result2 = await runWrapper({ baseURL: `http://127.0.0.1:${mock2.port}/v1`, prompt: 'WRITE_FILE 请创建 answer.txt 并返回 42', cwd: test2Dir })
    if (result2.code !== 0) throw new Error(`wrapper exit ${result2.code}\n${result2.stderr}`)
    const payload2 = parseResult(result2.stdout)
    if (payload2.answer !== '42') throw new Error(`unexpected answer: ${payload2.answer}`)
    if (payload2.outputs.length !== 1 || payload2.outputs[0].path !== 'answer.txt' || !payload2.outputs[0].content.trim()) {
      throw new Error(`unexpected outputs: ${JSON.stringify(payload2.outputs)}`)
    }
    if (readFileSync(join(test2Dir, 'answer.txt'), 'utf8') !== '42\n') throw new Error('answer.txt content mismatch')
    const trace2 = validateTrace(payload2.trace)
    const toolRecord = trace2.find(r => r.role === 'tool')
    if (!toolRecord || toolRecord.name !== 'write' || toolRecord.arguments.file_path !== 'answer.txt') {
      throw new Error(`unexpected tool trace record: ${JSON.stringify(toolRecord)}`)
    }
    if (toolRecord.result === '' || typeof toolRecord.end_time !== 'number') throw new Error('tool result/end_time missing')
    if (!trace2.some(r => r.role === 'assistant' && r.content === '')) throw new Error('assistant tool-call turn should have empty content')
    if (!trace2.some(r => r.role === 'assistant' && r.content.includes('"answer"'))) throw new Error('final assistant message missing')
    if (result2.stderr.includes(KEY)) throw new Error('credential leaked into stderr')
    console.log(`  OK (${trace2.length} trace records, outputs: ${JSON.stringify(payload2.outputs)})`)

    console.log('TEST 3: shell tool and core tool set stay available under the lean patch')
    const mock4 = await startMock()
    mocks.push(mock4)
    const test4Dir = join(workspace, 'shell-tool')
    mkdirSync(test4Dir)
    const result4 = await runWrapper({ baseURL: `http://127.0.0.1:${mock4.port}/v1`, prompt: 'SHELL_TOOL 请用 shell 计算 40+2', cwd: test4Dir })
    if (result4.code !== 0) throw new Error(`wrapper exit ${result4.code}\n${result4.stderr}`)
    const payload4 = parseResult(result4.stdout)
    if (payload4.answer !== 'SHELL_TOOL_OK') throw new Error(`unexpected answer: ${payload4.answer}`)
    const trace4 = validateTrace(payload4.trace)
    const shellRecord = trace4.find(r => r.role === 'tool' && r.name === 'pwsh')
    if (!shellRecord || !String(shellRecord.result).includes('42')) {
      throw new Error(`shell tool record missing or wrong: ${JSON.stringify(shellRecord)}`)
    }
    console.log(`  OK (${trace4.length} trace records)`)

    console.log('TEST 4: invalid argument contract exits nonzero without result block')
    const bad = spawnWrapper(['--baseurl', 'http://127.0.0.1:9/v1'], { stdio: ['ignore', 'pipe', 'pipe'] })
    let badOut = ''
    bad.stdout.setEncoding('utf8')
    bad.stdout.on('data', chunk => { badOut += chunk })
    const badCode = await new Promise(resolve => bad.on('close', resolve))
    if (badCode === 0 || badOut.includes('<hb_result>')) throw new Error(`bad args should fail cleanly, code=${badCode}`)
    console.log('  OK')

    console.log('TEST 5: Firecrawl provider via .env (web_search sources + web_fetch scrape markdown)')
    const mock5 = await startMock()
    mocks.push(mock5)
    const mockFc = await startMock({ MOCK_FIRECRAWL_KEY: FIRECRAWL_KEY }, MOCK_FIRECRAWL)
    mocks.push(mockFc)
    const test5Dir = join(workspace, 'firecrawl')
    mkdirSync(test5Dir)
    const envFile = join(workspace, 'firecrawl.env')
    writeFileSync(envFile, [
      '# test env file loaded by the wrapper',
      `FIRECRAWL_API_KEY=${FIRECRAWL_KEY}`,
      `FIRECRAWL_BASE_URL=http://127.0.0.1:${mockFc.port}`,
      'FIRECRAWL_FETCH=1',
      '',
    ].join('\n'), 'utf8')
    const result5 = await runWrapper({
      baseURL: `http://127.0.0.1:${mock5.port}/v1`,
      prompt: 'FIRECRAWL_TEST 请先搜索再抓取页面',
      cwd: test5Dir,
      env: { HB_ENV_FILE: envFile },
      unset: WEB_ENV_KEYS,
    })
    if (result5.code !== 0) throw new Error(`wrapper exit ${result5.code}\n${result5.stderr}`)
    const payload5 = parseResult(result5.stdout)
    if (payload5.answer !== 'FIRECRAWL_OK') throw new Error(`unexpected answer: ${payload5.answer}\n${result5.stderr}`)
    const trace5 = validateTrace(payload5.trace)
    const trace5Text = JSON.stringify(trace5)
    if (trace5Text.includes(FIRECRAWL_KEY)) throw new Error('Firecrawl key leaked into trace')
    if (result5.stderr.includes(FIRECRAWL_KEY)) throw new Error('Firecrawl key leaked into stderr')
    const searchRecord = trace5.find(r => r.role === 'tool' && r.name === 'web_search')
    const fetchRecord5 = trace5.find(r => r.role === 'tool' && r.name === 'web_fetch')
    if (!searchRecord || !JSON.stringify(searchRecord.arguments).includes('firecrawl test query')) {
      throw new Error(`web_search trace record missing or wrong: ${JSON.stringify(searchRecord)}`)
    }
    if (!String(searchRecord.result).includes('Firecrawl 搜索结果标题')) throw new Error('web_search result missing Firecrawl source')
    if (!fetchRecord5 || !String(fetchRecord5.result).includes('SCRAPED_MARKDOWN_BODY_123')) {
      throw new Error(`web_fetch trace record missing Firecrawl scrape body: ${JSON.stringify(fetchRecord5)}`)
    }
    if (!result5.stderr.includes('Firecrawl：搜索 + 抓取启用')) throw new Error('stderr missing Firecrawl startup status')
    console.log(`  OK (${trace5.length} trace records)`)

    console.log('TEST 6: without a Firecrawl key, web_search stays hidden and web_fetch falls back to HTTP')
    const mock6 = await startMock()
    mocks.push(mock6)
    const test6Dir = join(workspace, 'no-firecrawl')
    mkdirSync(test6Dir)
    const emptyEnvFile = join(workspace, 'empty.env')
    writeFileSync(emptyEnvFile, 'FIRECRAWL_API_KEY=\n', 'utf8')
    const result6 = await runWrapper({
      baseURL: `http://127.0.0.1:${mock6.port}/v1`,
      prompt: 'NO_FIRECRAWL_TEST 检查工具列表',
      cwd: test6Dir,
      env: { HB_ENV_FILE: emptyEnvFile },
      unset: WEB_ENV_KEYS,
    })
    if (result6.code !== 0) throw new Error(`wrapper exit ${result6.code}\n${result6.stderr}`)
    const payload6 = parseResult(result6.stdout)
    if (payload6.answer !== 'NO_FIRECRAWL_OK') throw new Error(`unexpected answer: ${payload6.answer}\n${result6.stderr}`)
    const trace6 = validateTrace(payload6.trace)
    const plainFetchRecord = trace6.find(r => r.role === 'tool' && r.name === 'web_fetch')
    if (!plainFetchRecord || !String(plainFetchRecord.result).includes('PLAIN-FALLBACK-BODY')) {
      throw new Error(`web_fetch HTTP fallback record missing: ${JSON.stringify(plainFetchRecord)}`)
    }
    if (!result6.stderr.includes('Firecrawl：未配置')) throw new Error('stderr missing Firecrawl disabled status')
    console.log('  OK')

    console.log('TEST 7: Tavily key routes web_search to Tavily while web_fetch stays on Firecrawl')
    const mock7 = await startMock()
    mocks.push(mock7)
    const mockFc7 = await startMock({ MOCK_FIRECRAWL_KEY: FIRECRAWL_KEY }, MOCK_FIRECRAWL)
    mocks.push(mockFc7)
    const mockTv7 = await startMock({ MOCK_TAVILY_KEY: TAVILY_KEY }, MOCK_TAVILY)
    mocks.push(mockTv7)
    const test7Dir = join(workspace, 'tavily-hybrid')
    mkdirSync(test7Dir)
    const hybridEnvFile = join(workspace, 'tavily-hybrid.env')
    writeFileSync(hybridEnvFile, [
      `FIRECRAWL_API_KEY=${FIRECRAWL_KEY}`,
      `FIRECRAWL_BASE_URL=http://127.0.0.1:${mockFc7.port}`,
      `TAVILY_API_KEY=${TAVILY_KEY}`,
      `TAVILY_BASE_URL=http://127.0.0.1:${mockTv7.port}`,
      '',
    ].join('\n'), 'utf8')
    const result7 = await runWrapper({
      baseURL: `http://127.0.0.1:${mock7.port}/v1`,
      prompt: 'TAVILY_TEST 请先搜索再抓取页面',
      cwd: test7Dir,
      env: { HB_ENV_FILE: hybridEnvFile },
      unset: WEB_ENV_KEYS,
    })
    if (result7.code !== 0) throw new Error(`wrapper exit ${result7.code}\n${result7.stderr}`)
    const payload7 = parseResult(result7.stdout)
    if (payload7.answer !== 'TAVILY_HYBRID_OK') throw new Error(`unexpected answer: ${payload7.answer}\n${result7.stderr}`)
    const trace7 = validateTrace(payload7.trace)
    const trace7Text = JSON.stringify(trace7)
    if (trace7Text.includes(TAVILY_KEY)) throw new Error('Tavily key leaked into trace')
    if (result7.stderr.includes(TAVILY_KEY)) throw new Error('Tavily key leaked into stderr')
    const search7 = trace7.find(r => r.role === 'tool' && r.name === 'web_search')
    const fetch7 = trace7.find(r => r.role === 'tool' && r.name === 'web_fetch')
    if (!search7 || !String(search7.result).includes('TAVILY_ANSWER_SUMMARY_MARK') || !String(search7.result).includes('Tavily 搜索结果标题')) {
      throw new Error(`web_search did not use Tavily: ${JSON.stringify(search7)}`)
    }
    if (String(search7.result).includes('Firecrawl 搜索结果标题')) throw new Error('web_search unexpectedly hit Firecrawl')
    if (!fetch7 || !String(fetch7.result).includes('SCRAPED_MARKDOWN_BODY_123')) {
      throw new Error(`web_fetch did not stay on Firecrawl: ${JSON.stringify(fetch7)}`)
    }
    if (!result7.stderr.includes('Tavily：搜索启用') || !result7.stderr.includes('检索=tavily，抓取=firecrawl')) {
      throw new Error('stderr missing Tavily hybrid status')
    }
    console.log(`  OK (${trace7.length} trace records)`)

    console.log('TEST 8: TAVILY_FETCH=1 routes web_fetch to Tavily extract')
    const mock8 = await startMock()
    mocks.push(mock8)
    const mockFc8 = await startMock({ MOCK_FIRECRAWL_KEY: FIRECRAWL_KEY }, MOCK_FIRECRAWL)
    mocks.push(mockFc8)
    const mockTv8 = await startMock({ MOCK_TAVILY_KEY: TAVILY_KEY }, MOCK_TAVILY)
    mocks.push(mockTv8)
    const test8Dir = join(workspace, 'tavily-full')
    mkdirSync(test8Dir)
    const fullEnvFile = join(workspace, 'tavily-full.env')
    writeFileSync(fullEnvFile, [
      `FIRECRAWL_API_KEY=${FIRECRAWL_KEY}`,
      `FIRECRAWL_BASE_URL=http://127.0.0.1:${mockFc8.port}`,
      `TAVILY_API_KEY=${TAVILY_KEY}`,
      `TAVILY_BASE_URL=http://127.0.0.1:${mockTv8.port}`,
      'TAVILY_FETCH=1',
      '',
    ].join('\n'), 'utf8')
    const result8 = await runWrapper({
      baseURL: `http://127.0.0.1:${mock8.port}/v1`,
      prompt: 'TAVILY_FETCH_TEST 请先搜索再抓取页面',
      cwd: test8Dir,
      env: { HB_ENV_FILE: fullEnvFile },
      unset: WEB_ENV_KEYS,
    })
    if (result8.code !== 0) throw new Error(`wrapper exit ${result8.code}\n${result8.stderr}`)
    const payload8 = parseResult(result8.stdout)
    if (payload8.answer !== 'TAVILY_FULL_OK') throw new Error(`unexpected answer: ${payload8.answer}\n${result8.stderr}`)
    const trace8 = validateTrace(payload8.trace)
    const fetch8 = trace8.find(r => r.role === 'tool' && r.name === 'web_fetch')
    if (!fetch8 || !String(fetch8.result).includes('TAVILY_EXTRACT_BODY_456')) {
      throw new Error(`web_fetch did not use Tavily extract: ${JSON.stringify(fetch8)}`)
    }
    if (!result8.stderr.includes('Tavily：搜索 + 抓取启用') || !result8.stderr.includes('检索=tavily，抓取=tavily')) {
      throw new Error('stderr missing Tavily full status')
    }
    console.log(`  OK (${trace8.length} trace records)`)
    console.log('ALL SELF-TESTS PASSED')
  } finally {
    for (const mock of mocks) mock.kill()
    try { rmSync(workspace, { recursive: true, force: true }) } catch {}
  }
}

main().catch((error) => {
  fail(error instanceof Error ? error.message : String(error), error instanceof Error ? error.stack : undefined)
  process.exit(1)
})
