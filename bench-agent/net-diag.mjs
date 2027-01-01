/**
 * Network diagnostics preload for bench-agent child processes.
 *
 * Loaded through NODE_OPTIONS=--import=... when HB_NET_DIAG is set by
 * dsh-bench.mjs. Every fetch() start/end/error is appended synchronously to
 * HB_NET_DIAG (default: <repo>/.dsh_trace/net-diag.log) so that when the
 * Runner's anticheat proxy aborts a run ("无法验证 HTTPS 连接"), the last
 * in-flight host can be identified after the fact.
 *
 * Must stay silent on stdout/stderr and never throw: it runs in front of every
 * Node process the agent spawns.
 */
import { appendFileSync } from 'node:fs'

const logFile = process.env.HB_NET_DIAG || ''

if (logFile) {
  const write = (line) => {
    try {
      appendFileSync(logFile, line + '\n', 'utf8')
    } catch {
      // best effort only
    }
  }
  const now = () => new Date().toISOString()
  try {
    write(`# proc-start ${now()} pid=${process.pid} argv=${process.argv.slice(1, 4).join(' ').slice(0, 200)}`)
    const originalFetch = globalThis.fetch
    if (typeof originalFetch === 'function') {
      globalThis.fetch = async function patchedFetch(input, init) {
        let url = ''
        try {
          if (typeof input === 'string') url = input
          else if (input && typeof input.url === 'string') url = input.url
          else if (input && typeof input.href === 'string') url = input.href
          else url = String(input)
        } catch {
          url = '<unknown>'
        }
        let host = ''
        try {
          host = new URL(url).host
        } catch {
          host = '<invalid>'
        }
        const startedAt = Date.now()
        write(`>> ${now()} pid=${process.pid} host=${host} ${url.slice(0, 300)}`)
        try {
          const response = await originalFetch.call(this, input, init)
          write(`<< ${now()} pid=${process.pid} host=${host} status=${response && response.status} ms=${Date.now() - startedAt}`)
          return response
        } catch (error) {
          const cause = error && error.cause
          const detail = (cause && (cause.code || cause.message)) || (error && error.message) || String(error)
          write(`!! ${now()} pid=${process.pid} host=${host} ms=${Date.now() - startedAt} err=${String(detail).slice(0, 220).replace(/\s+/g, ' ')}`)
          throw error
        }
      }
    }
  } catch {
    // never break the host process because of diagnostics
  }
}
