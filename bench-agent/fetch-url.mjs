#!/usr/bin/env node
/**
 * HTTPS download helper for the bench agent (run inside the dsh child, or from
 * a pwsh tool call). Node's built-in fetch honors the platform's temporary
 * proxy (HTTP(S)_PROXY + NODE_USE_ENV_PROXY) and temporary CA
 * (NODE_EXTRA_CA_CERTS), unlike Windows' Schannel curl.exe.
 *
 * Usage:
 *   node fetch-url.mjs <url> <output-file>
 */
import { writeFileSync } from 'node:fs'
import { basename } from 'node:path'

const [url, outFile] = process.argv.slice(2)
if (!url || !outFile) {
  console.error('用法：node fetch-url.mjs <url> <输出文件>')
  process.exit(2)
}
if (!/^https?:\/\//i.test(url)) {
  console.error(`无效的 URL：${url}`)
  process.exit(2)
}

const controller = new AbortController()
const timer = setTimeout(() => controller.abort(), 180_000)
try {
  const response = await fetch(url, { signal: controller.signal, redirect: 'follow' })
  if (!response.ok) {
    console.error(`HTTP ${response.status} ${response.statusText}：${url}`)
    process.exit(1)
  }
  const data = Buffer.from(await response.arrayBuffer())
  writeFileSync(outFile, data)
  console.log(`已下载 ${basename(outFile)}：${data.length} 字节（HTTP ${response.status}）`)
} catch (error) {
  const reason = error && error.name === 'AbortError'
    ? '超时'
    : (error && error.cause && error.cause.message) || (error && error.message) || String(error)
  console.error(`下载失败：${reason}`)
  process.exit(1)
} finally {
  clearTimeout(timer)
}
