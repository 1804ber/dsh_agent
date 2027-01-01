#!/usr/bin/env node
/**
 * Minimal local Tavily mock for self-testing the Tavily web provider.
 * Serves POST /search and POST /extract on 127.0.0.1. Never calls the real API.
 *
 * Usage: node mock-tavily.mjs [port]
 * Prints "LISTENING <port>" once ready. MOCK_TAVILY_KEY overrides the expected bearer token.
 */
import http from 'node:http'

const port = Number(process.argv[2] || 0)
const expectedKey = process.env.MOCK_TAVILY_KEY || 'test-tavily-key'

function send(res, status, payload) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(payload))
}

const server = http.createServer((req, res) => {
  let raw = ''
  req.setEncoding('utf8')
  req.on('data', chunk => { raw += chunk })
  req.on('end', () => {
    if (req.method !== 'POST' || (req.url !== '/search' && req.url !== '/extract')) {
      send(res, 404, { detail: { error: `unknown path ${req.method} ${req.url}` } })
      return
    }
    if (req.headers.authorization !== `Bearer ${expectedKey}`) {
      send(res, 401, { detail: { error: 'Unauthorized: invalid API key' } })
      return
    }
    let body
    try {
      body = JSON.parse(raw)
    } catch {
      send(res, 400, { detail: { error: 'invalid JSON body' } })
      return
    }
    if (req.url === '/search') {
      if (typeof body.query !== 'string' || body.query.trim() === '') {
        send(res, 400, { detail: { error: 'query is required' } })
        return
      }
      send(res, 200, {
        query: body.query,
        answer: 'TAVILY_ANSWER_SUMMARY_MARK 这是 Tavily 生成的答案摘要',
        images: [],
        results: [
          {
            title: 'Tavily 搜索结果标题',
            url: 'https://example.test/tavily-1',
            content: 'TAVILY_SNIPPET_MARK 这是 Tavily 返回的页面摘要内容',
            score: 0.91,
            raw_content: null,
            published_date: 'Mon, 02 Feb 2026 03:04:05 GMT',
          },
          {
            title: 'Tavily Second Result',
            url: 'https://example.test/tavily-2',
            content: 'second tavily snippet',
            score: 0.52,
            raw_content: null,
          },
        ],
        response_time: 0.42,
        usage: { credits: 1 },
        request_id: 'mock-tavily-search',
      })
      return
    }
    const urls = Array.isArray(body.urls) ? body.urls : (typeof body.urls === 'string' ? [body.urls] : [])
    if (urls.length === 0 || urls.some(u => typeof u !== 'string' || u.trim() === '')) {
      send(res, 400, { detail: { error: 'urls is required' } })
      return
    }
    send(res, 200, {
      results: [{
        url: urls[0],
        raw_content: '# Tavily Extract\n\nTAVILY_EXTRACT_BODY_456\n',
      }],
      failed_results: [],
      response_time: 0.11,
      usage: { credits: 1 },
      request_id: 'mock-tavily-extract',
    })
  })
})

server.listen(port, '127.0.0.1', () => {
  const address = server.address()
  process.stdout.write(`LISTENING ${address.port}\n`)
})
