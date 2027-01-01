#!/usr/bin/env node
/**
 * Minimal local OpenAI Chat Completions mock for self-testing the bench wrapper.
 * It never talks to the real Harness Bench platform.
 *
 * Usage: node mock-gateway.mjs [port]
 * Prints "LISTENING <port>" once ready. Set MOCK_PROMPT to assert the exact
 * prompt text; set MOCK_KEY to change the expected bearer credential.
 */
import http from 'node:http'

const port = Number(process.argv[2] || 0)
const expectedKey = process.env.MOCK_KEY || 'test-secret-key'
const expectedPrompt = process.env.MOCK_PROMPT
const requests = []

function send(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(body)
}

function completion(content, extra = {}) {
  return {
    id: 'chatcmpl-mock',
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: 'mock-model',
    choices: [{
      index: 0,
      message: { role: 'assistant', content, ...(extra.message || {}) },
      finish_reason: extra.finish_reason || 'stop',
    }],
    usage: extra.usage || { prompt_tokens: 120, completion_tokens: 18, total_tokens: 138 },
  }
}

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/plain-page') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end('<html><body><h1>Plain Fallback</h1><p>PLAIN-FALLBACK-BODY</p></body></html>')
    return
  }
  let raw = ''
  req.setEncoding('utf8')
  req.on('data', chunk => { raw += chunk })
  req.on('end', () => {
    if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) {
      send(res, 404, { error: { message: `unknown path ${req.method} ${req.url}` } })
      return
    }
    if (req.headers.authorization !== `Bearer ${expectedKey}`) {
      send(res, 401, { error: { message: 'invalid temporary credential' } })
      return
    }
    let body
    try {
      body = JSON.parse(raw)
    } catch {
      send(res, 400, { error: { message: 'invalid JSON body' } })
      return
    }
    requests.push(body)
    if (body.stream !== false) {
      send(res, 400, { error: { message: 'gateway only returns non-streaming complete JSON' } })
      return
    }
    const messages = Array.isArray(body.messages) ? body.messages : []
    const firstUser = messages.find(m => m.role === 'user')
    const userText = typeof firstUser?.content === 'string'
      ? firstUser.content
      : (Array.isArray(firstUser?.content) ? firstUser.content.map(p => p.text || '').join('') : '')
    const hasToolResult = messages.some(m => m.role === 'tool')
    const toolNames = (body.tools || []).map(t => t.function?.name)

    if (expectedPrompt !== undefined && userText !== expectedPrompt) {
      send(res, 200, completion(JSON.stringify({ answer: 'PROMPT_MISMATCH', outputs: [] })))
      return
    }

    if (userText.includes('WRITE_FILE') && !hasToolResult) {
      send(res, 200, completion('', {
        message: {
          reasoning_content: '需要先创建一个答案文件。',
          tool_calls: [{
            id: 'call_write_1',
            type: 'function',
            function: { name: 'write', arguments: JSON.stringify({ file_path: 'answer.txt', content: '42\n' }) },
          }],
        },
        finish_reason: 'tool_calls',
        usage: { prompt_tokens: 200, completion_tokens: 30, total_tokens: 230 },
      }))
      return
    }

    if (userText.includes('WRITE_FILE')) {
      const toolMessage = messages.find(m => m.role === 'tool')
      const toolOk = Boolean(toolMessage && toolMessage.tool_call_id === 'call_write_1' && toolNames.includes('write'))
      send(res, 200, completion(JSON.stringify({
        answer: toolOk ? '42' : 'TOOL_RESULT_MISSING',
        outputs: [{ path: 'answer.txt', content: '答案文件，包含数字 42' }],
      }), {
        usage: {
          prompt_tokens: 320,
          completion_tokens: 24,
          total_tokens: 344,
          prompt_tokens_details: { cached_tokens: 100 },
          completion_tokens_details: { reasoning_tokens: 12 },
        },
      }))
      return
    }

    if (userText.includes('NO_FIRECRAWL_TEST')) {
      const hasSearch = toolNames.includes('web_search')
      const hasFetch = toolNames.includes('web_fetch')
      if (hasSearch || !hasFetch) {
        send(res, 200, completion(JSON.stringify({
          answer: `NO_FIRECRAWL_BAD:search=${hasSearch},fetch=${hasFetch}`,
          outputs: [],
        })))
        return
      }
      const toolMessages = messages.filter(m => m.role === 'tool')
      if (toolMessages.length === 0) {
        send(res, 200, completion('', {
          message: {
            reasoning_content: '没有 Firecrawl 时用 web_fetch 抓本地页面。',
            tool_calls: [{
              id: 'call_plain_fetch_1',
              type: 'function',
              function: { name: 'web_fetch', arguments: JSON.stringify({ url: `http://127.0.0.1:${server.address().port}/plain-page` }) },
            }],
          },
          finish_reason: 'tool_calls',
          usage: { prompt_tokens: 210, completion_tokens: 24, total_tokens: 234 },
        }))
        return
      }
      const text = typeof toolMessages[0]?.content === 'string' ? toolMessages[0].content : JSON.stringify(toolMessages[0]?.content ?? '')
      send(res, 200, completion(JSON.stringify({
        answer: text.includes('PLAIN-FALLBACK-BODY') ? 'NO_FIRECRAWL_OK' : `NO_FIRECRAWL_BAD:${text.slice(0, 200)}`,
        outputs: [],
      })))
      return
    }

    if (userText.includes('FIRECRAWL_TEST')) {
      const missing = ['web_search', 'web_fetch'].filter(name => !toolNames.includes(name))
      if (missing.length > 0) {
        send(res, 200, completion(JSON.stringify({ answer: `FIRECRAWL_TOOLS_MISSING:${missing.join(',')}`, outputs: [] })))
        return
      }
      const toolText = (message) => typeof message?.content === 'string' ? message.content : JSON.stringify(message?.content ?? '')
      const toolMessages = messages.filter(m => m.role === 'tool')
      if (toolMessages.length === 0) {
        send(res, 200, completion('', {
          message: {
            reasoning_content: '先用 web_search 查资料。',
            tool_calls: [{
              id: 'call_fc_search_1',
              type: 'function',
              function: { name: 'web_search', arguments: JSON.stringify({ queries: ['firecrawl test query'] }) },
            }],
          },
          finish_reason: 'tool_calls',
          usage: { prompt_tokens: 220, completion_tokens: 24, total_tokens: 244 },
        }))
        return
      }
      const first = toolText(toolMessages[0])
      if (!first.includes('Firecrawl 搜索结果标题') || !first.includes('https://example.test/result-1') || !first.includes('FIRECRAWL_SNIPPET_MARK')) {
        send(res, 200, completion(JSON.stringify({ answer: `FIRECRAWL_SEARCH_BAD:${first.slice(0, 300)}`, outputs: [] })))
        return
      }
      if (toolMessages.length === 1) {
        send(res, 200, completion('', {
          message: {
            reasoning_content: '再抓取搜索结果页面的全文。',
            tool_calls: [{
              id: 'call_fc_fetch_1',
              type: 'function',
              function: { name: 'web_fetch', arguments: JSON.stringify({ url: 'https://example.test/page' }) },
            }],
          },
          finish_reason: 'tool_calls',
          usage: { prompt_tokens: 280, completion_tokens: 22, total_tokens: 302 },
        }))
        return
      }
      const second = toolText(toolMessages[1])
      const ok = second.includes('SCRAPED_MARKDOWN_BODY_123')
      send(res, 200, completion(JSON.stringify({
        answer: ok ? 'FIRECRAWL_OK' : `FIRECRAWL_FETCH_BAD:${second.slice(0, 300)}`,
        outputs: [],
      })))
      return
    }

    if (userText.includes('TAVILY_TEST') || userText.includes('TAVILY_FETCH_TEST')) {
      const fullFetch = userText.includes('TAVILY_FETCH_TEST')
      const missing = ['web_search', 'web_fetch'].filter(name => !toolNames.includes(name))
      if (missing.length > 0) {
        send(res, 200, completion(JSON.stringify({ answer: `TAVILY_TOOLS_MISSING:${missing.join(',')}`, outputs: [] })))
        return
      }
      const toolText = (message) => typeof message?.content === 'string' ? message.content : JSON.stringify(message?.content ?? '')
      const toolMessages = messages.filter(m => m.role === 'tool')
      if (toolMessages.length === 0) {
        send(res, 200, completion('', {
          message: {
            reasoning_content: '先用 web_search 查资料（应走 Tavily）。',
            tool_calls: [{
              id: 'call_tv_search_1',
              type: 'function',
              function: { name: 'web_search', arguments: JSON.stringify({ queries: ['tavily test query'] }) },
            }],
          },
          finish_reason: 'tool_calls',
          usage: { prompt_tokens: 230, completion_tokens: 24, total_tokens: 254 },
        }))
        return
      }
      const first = toolText(toolMessages[0])
      const searchOk = first.includes('Tavily 搜索结果标题')
        && first.includes('https://example.test/tavily-1')
        && first.includes('TAVILY_ANSWER_SUMMARY_MARK')
        && first.includes('TAVILY_SNIPPET_MARK')
        && !first.includes('Firecrawl 搜索结果标题')
      if (!searchOk) {
        send(res, 200, completion(JSON.stringify({ answer: `TAVILY_SEARCH_BAD:${first.slice(0, 300)}`, outputs: [] })))
        return
      }
      if (toolMessages.length === 1) {
        send(res, 200, completion('', {
          message: {
            reasoning_content: '再抓取页面全文。',
            tool_calls: [{
              id: 'call_tv_fetch_1',
              type: 'function',
              function: { name: 'web_fetch', arguments: JSON.stringify({ url: 'https://example.test/tavily-page' }) },
            }],
          },
          finish_reason: 'tool_calls',
          usage: { prompt_tokens: 290, completion_tokens: 22, total_tokens: 312 },
        }))
        return
      }
      const second = toolText(toolMessages[1])
      if (fullFetch) {
        const ok = second.includes('TAVILY_EXTRACT_BODY_456') && !second.includes('SCRAPED_MARKDOWN_BODY_123')
        send(res, 200, completion(JSON.stringify({
          answer: ok ? 'TAVILY_FULL_OK' : `TAVILY_EXTRACT_BAD:${second.slice(0, 300)}`,
          outputs: [],
        })))
        return
      }
      const ok = second.includes('SCRAPED_MARKDOWN_BODY_123') && !second.includes('TAVILY_EXTRACT_BODY_456')
      send(res, 200, completion(JSON.stringify({
        answer: ok ? 'TAVILY_HYBRID_OK' : `TAVILY_HYBRID_BAD:${second.slice(0, 300)}`,
        outputs: [],
      })))
      return
    }

    if (userText.includes('SHELL_TOOL')) {
      const required = ['write', 'read_image', 'pwsh', 'web_fetch']
      const missing = required.filter(name => !toolNames.includes(name))
      if (missing.length > 0) {
        send(res, 200, completion(JSON.stringify({ answer: `TOOLS_MISSING:${missing.join(',')}`, outputs: [] })))
        return
      }
      if (!hasToolResult) {
        send(res, 200, completion('', {
          message: {
            reasoning_content: '用 shell 计算 40+2。',
            tool_calls: [{
              id: 'call_shell_1',
              type: 'function',
              function: { name: 'pwsh', arguments: JSON.stringify({ command: 'node -e "console.log(40+2)"', description: 'compute 40+2' }) },
            }],
          },
          finish_reason: 'tool_calls',
          usage: { prompt_tokens: 210, completion_tokens: 26, total_tokens: 236 },
        }))
        return
      }
      const toolMessage = messages.find(m => m.role === 'tool')
      const toolText = typeof toolMessage?.content === 'string' ? toolMessage.content : JSON.stringify(toolMessage?.content ?? '')
      const ok = Boolean(toolMessage && toolMessage.tool_call_id === 'call_shell_1' && toolText.includes('42'))
      send(res, 200, completion(JSON.stringify({ answer: ok ? 'SHELL_TOOL_OK' : `SHELL_TOOL_FAILED:${toolText.slice(0, 120)}`, outputs: [] })))
      return
    }

    // CIPHER_SOLVE_TEST: 模拟模型遇到古典密码题时，把题面写入临时文件并调用
    // cipher-data/solve_cipher.py 解密，再从工具输出里读取 answer 交卷。
    if (userText.includes('密文：') && userText.includes('采用')) {
      const toolMessages = messages.filter(m => m.role === 'tool')
      if (toolMessages.length === 0) {
        const cmd = [
          "$f = Join-Path $env:TEMP 'cipher-q.txt'",
          "$q = @'",
          userText,
          "'@",
          'Set-Content -Path $f -Value $q -Encoding UTF8',
          'py "$env:HB_CIPHER_SOLVER" --question-file $f --json',
        ].join('\n')
        send(res, 200, completion('', {
          message: {
            reasoning_content: '这是古典密码题，调用现成解密器解出明文与答案。',
            tool_calls: [{
              id: 'call_cipher_1',
              type: 'function',
              function: { name: 'pwsh', arguments: JSON.stringify({ command: cmd, description: 'decrypt classical cipher question' }) },
            }],
          },
          finish_reason: 'tool_calls',
          usage: { prompt_tokens: 320, completion_tokens: 42, total_tokens: 362 },
        }))
        return
      }
      const last = toolMessages[toolMessages.length - 1]
      const text = typeof last?.content === 'string' ? last.content : JSON.stringify(last?.content ?? '')
      let answer = ''
      const lines = text.split(/\r?\n/).reverse()
      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed.startsWith('{') || !trimmed.includes('"answer"')) continue
        try {
          const parsed = JSON.parse(trimmed)
          if (typeof parsed.answer === 'string' && parsed.answer.trim() !== '') {
            answer = parsed.answer.trim()
            break
          }
        } catch {}
      }
      if (answer === '') answer = `CIPHER_SOLVER_FAILED:${text.slice(0, 200)}`
      send(res, 200, completion(JSON.stringify({ answer, outputs: [] })))
      return
    }

    send(res, 200, completion(JSON.stringify({ answer: 'PROMPT_MATCHED', outputs: [] })))
  })
})

server.listen(port, '127.0.0.1', () => {
  const address = server.address()
  process.stdout.write(`LISTENING ${address.port}\n`)
})
