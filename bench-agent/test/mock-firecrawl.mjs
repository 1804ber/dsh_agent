#!/usr/bin/env node
/**
 * Minimal local Firecrawl v2 mock for self-testing the Firecrawl web provider.
 * Serves POST /v2/search and POST /v2/scrape on 127.0.0.1. Never calls the real API.
 *
 * Usage: node mock-firecrawl.mjs [port]
 * Prints "LISTENING <port>" once ready. MOCK_FIRECRAWL_KEY overrides the expected bearer token.
 */
import http from 'node:http'

const port = Number(process.argv[2] || 0)
const expectedKey = process.env.MOCK_FIRECRAWL_KEY || 'test-firecrawl-key'

function send(res, status, payload) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(payload))
}

const server = http.createServer((req, res) => {
  let raw = ''
  req.setEncoding('utf8')
  req.on('data', chunk => { raw += chunk })
  req.on('end', () => {
    if (req.method !== 'POST' || (req.url !== '/v2/search' && req.url !== '/v2/scrape')) {
      send(res, 404, { success: false, error: `unknown path ${req.method} ${req.url}` })
      return
    }
    if (req.headers.authorization !== `Bearer ${expectedKey}`) {
      send(res, 401, { success: false, error: 'Unauthorized: invalid API key' })
      return
    }
    let body
    try {
      body = JSON.parse(raw)
    } catch {
      send(res, 400, { success: false, error: 'invalid JSON body' })
      return
    }
    if (req.url === '/v2/search') {
      if (typeof body.query !== 'string' || body.query.trim() === '') {
        send(res, 400, { success: false, error: 'query is required' })
        return
      }
      send(res, 200, {
        success: true,
        data: {
          web: [
            {
              title: 'Firecrawl 搜索结果标题',
              url: 'https://example.test/result-1',
              description: '这是 Firecrawl 搜索摘要 FIRECRAWL_SNIPPET_MARK',
              date: '2026-01-02T03:04:05Z',
            },
            {
              title: 'Second Result',
              url: 'https://example.test/result-2',
              description: 'second snippet',
            },
          ],
        },
        creditsUsed: 1,
      })
      return
    }
    if (typeof body.url !== 'string' || body.url.trim() === '') {
      send(res, 400, { success: false, error: 'url is required' })
      return
    }
    send(res, 200, {
      success: true,
      data: {
        markdown: '# Firecrawl Scrape\n\nSCRAPED_MARKDOWN_BODY_123\n',
        metadata: {
          statusCode: 200,
          sourceURL: body.url,
          url: body.url,
          title: 'Firecrawl Scrape Page',
        },
      },
      creditsUsed: 1,
    })
  })
})

server.listen(port, '127.0.0.1', () => {
  const address = server.address()
  process.stdout.write(`LISTENING ${address.port}\n`)
})
