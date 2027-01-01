/**
 * Firecrawl provider for the DeepSeek Harness web seam (`ctx.web`).
 *
 * Registers two backends under the id `firecrawl`:
 *  - search: POST <base>/v2/search  -> `web_search` tool sources
 *  - fetch : POST <base>/v2/scrape  -> `web_fetch` tool content (clean markdown)
 *
 * Configuration comes from the environment (bench-agent/.env is loaded into
 * the dsh child by dsh-bench.mjs):
 *   FIRECRAWL_API_KEY             required; when empty `web_search` stays hidden
 *   FIRECRAWL_BASE_URL            optional; defaults to https://api.firecrawl.dev
 *   FIRECRAWL_FETCH               optional; `0` keeps web_fetch on local HTTP
 *   FIRECRAWL_SEARCH_TIMEOUT_MS   optional; request timeout for search
 *   FIRECRAWL_SCRAPE_TIMEOUT_MS   optional; request timeout for scrape
 *
 * The provider speaks Firecrawl's REST API directly through Node's built-in
 * fetch, so it inherits NODE_USE_ENV_PROXY / NODE_EXTRA_CA_CERTS from the
 * platform Runner exactly like the attachment helper and the model adapter.
 */
export const name = 'firecrawl-web'
export const inject = ['web']

/** Structured provider error carrying a machine-readable code. */
class WebError extends Error {
  code: string
  constructor(message, code) {
    super(message)
    this.name = 'WebError'
    this.code = code
  }
}

const PROVIDER_ID = 'firecrawl'
const DEFAULT_BASE_URL = 'https://api.firecrawl.dev'
const DEFAULT_SEARCH_TIMEOUT_MS = 12_000
const DEFAULT_SEARCH_BUDGET_MS = 15_000
const DEFAULT_SCRAPE_TIMEOUT_MS = 10_000
const DEFAULT_SCRAPE_BUDGET_MS = 13_000
const DEFAULT_PLAIN_FETCH_TIMEOUT_MS = 7_000
/** Fallback HTTP after a Firecrawl failure: kept short so dead hosts fail fast. */
const DEFAULT_FALLBACK_HTTP_TIMEOUT_MS = 4_000
/** Repeated attempts against an already-failed host get an even shorter leash. */
const FAST_FALLBACK_HTTP_TIMEOUT_MS = 2_500
const DEFAULT_TAVILY_BASE_URL = 'https://api.tavily.com'
const TAVILY_EXTRACT_TIMEOUT_S = 5
/** A host that fails this many times in one task is skipped for the rest of it. */
const MAX_HOST_FAILURES = 2
const MAX_SNIPPET_CHARS = 600
const MAX_FALLBACK_BYTES = 5_000_000

/** Trimmed API keys captured at plugin apply time. */
let apiKey = ''
let tavilyKey = ''
/** Set after a scrape auth failure (401/403) so later fetches skip Firecrawl. */
let scrapeDisabled = false
/** hostname -> { count, last } for hosts that failed to fetch during this task. */
const hostFailures: Map<string, { count: number; last: string }> = new Map()

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return ''
  }
}

function hostFailure(url: string): { count: number; last: string } | undefined {
  const host = hostOf(url)
  return host === '' ? undefined : hostFailures.get(host)
}

function noteHostFailure(url: string, detail: string) {
  const host = hostOf(url)
  if (host === '') return
  const prev = hostFailures.get(host)
  hostFailures.set(host, {
    count: (prev ? prev.count : 0) + 1,
    last: capText(String(detail || '').replace(/\s+/g, ' '), 160),
  })
}

function noteHostSuccess(url: string) {
  const host = hostOf(url)
  if (host !== '') hostFailures.delete(host)
}

/** Base URL without a trailing slash. */
function baseURL() {
  const raw = String(process.env.FIRECRAWL_BASE_URL || '').trim() || DEFAULT_BASE_URL
  return raw.replace(/\/+$/, '')
}

function positiveInt(value, fallback) {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback
}

function capText(value, limit) {
  const text = String(value ?? '')
  if (text.length <= limit) return text
  return `${text.slice(0, limit)}…`
}

/** Best-effort human message from a Firecrawl error body (never echoes credentials). */
function errorDetail(raw) {
  const text = typeof raw === 'string' ? raw : ''
  try {
    const parsed = JSON.parse(text)
    if (parsed && typeof parsed === 'object') {
      if (typeof parsed.error === 'string' && parsed.error !== '') return parsed.error
      if (parsed.error && typeof parsed.error.message === 'string') return parsed.error.message
      if (typeof parsed.message === 'string' && parsed.message !== '') return parsed.message
    }
  } catch {}
  return capText(text.trim(), 300) || '(empty body)'
}

async function postJSON(path, body, signal, budgetMs) {
  const url = `${baseURL()}${path}`
  const timeout = AbortSignal.timeout(budgetMs)
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
  let response
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      signal: combined,
    })
  } catch (error) {
    if (timeout.aborted) throw new WebError(`Firecrawl ${path} timed out after ${budgetMs}ms`, 'FIRECRAWL_TIMEOUT')
    if (signal && signal.aborted) throw new WebError('Firecrawl request aborted', 'ABORTED')
    throw new WebError(
      `Firecrawl ${path} transport failed: ${error instanceof Error ? error.message : String(error)}`,
      'FIRECRAWL_TRANSPORT',
    )
  }
  let raw
  try {
    raw = await response.text()
  } catch (error) {
    if (timeout.aborted) throw new WebError(`Firecrawl ${path} response timed out after ${budgetMs}ms`, 'FIRECRAWL_TIMEOUT')
    throw new WebError(
      `Firecrawl ${path} response read failed: ${error instanceof Error ? error.message : String(error)}`,
      'FIRECRAWL_TRANSPORT',
    )
  }
  if (!response.ok) {
    throw new WebError(
      `Firecrawl ${path} HTTP ${response.status}: ${errorDetail(raw)}`,
      `FIRECRAWL_HTTP_${response.status}`,
    )
  }
  try {
    return JSON.parse(raw)
  } catch {
    throw new WebError(`Firecrawl ${path} returned non-JSON response`, 'FIRECRAWL_INVALID_RESPONSE')
  }
}

function publishedAtOf(item) {
  const candidates = [item.date, item.publishedAt, item.metadata && item.metadata.publishedTime, item.metadata && item.metadata.publishedDate]
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue
    const value = candidate.trim()
    if (value === '') continue
    return value
  }
  return undefined
}

/** Firecrawl `/v2/search` (accepts the legacy flat `data[]` shape too). */
const searchProvider = {
  id: PROVIDER_ID,
  title: 'Firecrawl',
  description: {
    en: 'Firecrawl web search (/v2/search). Requires FIRECRAWL_API_KEY; costs Firecrawl credits per query.',
    zh: 'Firecrawl 网页搜索（/v2/search）。需要 FIRECRAWL_API_KEY，每次查询消耗 Firecrawl 额度。',
  },
  // Always selectable: readiness (the API key) is reported through ready(), so
  // tool-web hides web_search when no key is configured instead of offering a
  // tool that fails on every call. Pinning it here keeps selection explicit.
  available() {
    return true
  },
  async ready() {
    return apiKey !== ''
  },
  async search(request, signal) {
    if (apiKey === '') {
      throw new WebError('FIRECRAWL_API_KEY 未配置：请在 bench-agent/.env 中写入 Firecrawl API Key', 'FIRECRAWL_NO_API_KEY')
    }
    const query = typeof request.query === 'string' ? request.query.trim() : ''
    if (query === '') throw new WebError('Firecrawl search query is empty', 'FIRECRAWL_INVALID_REQUEST')
    const limit = Math.min(Math.max(positiveInt(request.maxResults, 8), 1), 10)
    const payload = await postJSON('/v2/search', {
      query,
      limit,
      sources: [{ type: 'web' }],
      timeout: positiveInt(process.env.FIRECRAWL_SEARCH_TIMEOUT_MS, DEFAULT_SEARCH_TIMEOUT_MS),
    }, signal, positiveInt(process.env.FIRECRAWL_SEARCH_TIMEOUT_MS, DEFAULT_SEARCH_BUDGET_MS) + 5000)
    if (payload && payload.success === false) {
      throw new WebError(`Firecrawl search failed: ${errorDetail(JSON.stringify(payload))}`, 'FIRECRAWL_SEARCH_FAILED')
    }
    const data = payload && payload.data
    const items = Array.isArray(data) ? data : (data && Array.isArray(data.web) ? data.web : [])
    const sources = []
    for (const item of items) {
      if (!item || typeof item !== 'object' || typeof item.url !== 'string' || item.url.trim() === '') continue
      const source = { url: item.url.trim() }
      if (typeof item.title === 'string' && item.title.trim() !== '') source.title = item.title.trim()
      const snippet = typeof item.description === 'string'
        ? item.description.trim()
        : (typeof item.snippet === 'string' ? item.snippet.trim() : '')
      if (snippet !== '') source.snippet = capText(snippet.replace(/\s+/g, ' '), MAX_SNIPPET_CHARS)
      const publishedAt = publishedAtOf(item)
      if (publishedAt !== undefined) source.publishedAt = publishedAt
      sources.push(source)
    }
    return { sources, truncated: false }
  },
}

function tavilyBaseURL() {
  const raw = String(process.env.TAVILY_BASE_URL || '').trim() || DEFAULT_TAVILY_BASE_URL
  return raw.replace(/\/+$/, '')
}

/**
 * Second fallback for pages that local HTTP cannot reach (e.g. Wikipedia from
 * mainland China or Cloudflare-protected journals) when Firecrawl scrape is
 * rejected mid-task. Returns undefined on any failure.
 */
async function tavilyExtract(url, signal): Promise<{
  url: string
  statusCode: number
  body: { kind: 'text'; content: string }
  truncated: boolean
} | undefined> {
  if (tavilyKey === '') return undefined
  const timeout = AbortSignal.timeout((TAVILY_EXTRACT_TIMEOUT_S + 2) * 1000)
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
  try {
    const response = await fetch(`${tavilyBaseURL()}/extract`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        authorization: `Bearer ${tavilyKey}`,
      },
      body: JSON.stringify({
        urls: [url],
        extract_depth: 'basic',
        format: 'markdown',
        timeout: TAVILY_EXTRACT_TIMEOUT_S,
      }),
      signal: combined,
    })
    if (!response.ok) return undefined
    const payload = await response.json()
    const results = payload && Array.isArray(payload.results) ? payload.results : []
    const item = results.find(entry => entry && typeof entry.raw_content === 'string' && entry.raw_content.trim() !== '')
    if (!item) return undefined
    return {
      url: typeof item.url === 'string' && item.url !== '' ? item.url : url,
      statusCode: 200,
      body: { kind: 'text', content: item.raw_content },
      truncated: false,
    }
  } catch {
    return undefined
  }
}

/** Plain Node HTTP fetch used as the fallback when Firecrawl scrape is off or fails. */
async function plainFetch(url, signal, timeoutMs?: number) {
  let parsed
  try {
    parsed = new URL(url)
  } catch {
    throw new WebError(`invalid URL: ${url}`, 'WEB_INVALID_URL')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new WebError(`unsupported URL scheme: ${parsed.protocol}`, 'WEB_BLOCKED_URL')
  }
  const boundMs = positiveInt(timeoutMs, positiveInt(process.env.FIRECRAWL_FETCH_TIMEOUT_MS, DEFAULT_PLAIN_FETCH_TIMEOUT_MS))
  const timeout = AbortSignal.timeout(boundMs)
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
  let response
  try {
    response = await fetch(url, {
      signal: combined,
      redirect: 'follow',
      headers: {
        accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8',
        'user-agent': 'deepseek-harness/0.0.1 (+https://github.com/deepseek-ai)',
      },
    })
  } catch (error) {
    if (timeout.aborted) throw new WebError(`HTTP fetch timed out after ${boundMs}ms`, 'WEB_FETCH_TIMEOUT')
    if (signal && signal.aborted) throw new WebError('HTTP fetch aborted', 'ABORTED')
    throw new WebError(`HTTP fetch failed: ${error instanceof Error ? error.message : String(error)}`, 'WEB_FETCH_FAILED')
  }
  let raw
  try {
    raw = await response.text()
  } catch (error) {
    throw new WebError(`HTTP fetch body read failed: ${error instanceof Error ? error.message : String(error)}`, 'WEB_FETCH_FAILED')
  }
  const truncated = raw.length > MAX_FALLBACK_BYTES
  const content = truncated ? raw.slice(0, MAX_FALLBACK_BYTES) : raw
  const contentType = String(response.headers.get('content-type') || '').toLowerCase()
  const looksLikeHtml = /^\s*</.test(content.slice(0, 200))
  const isHtml = contentType.includes('html') || (contentType === '' && looksLikeHtml)
  return {
    url: response.url || url,
    statusCode: response.status,
    body: { kind: isHtml ? 'html' : 'text', content },
    truncated,
  }
}

/**
 * Plain machine-readable endpoints (JSON APIs, Wikipedia's action API) are
 * much faster fetched directly than scraped: a Firecrawl scrape of a
 * `w/api.php?action=query` URL took 14-22s in practice, versus ~1-2s locally.
 * They are tried with plainFetch first; Firecrawl remains the fallback.
 */
function preferPlainFetch(url) {
  try {
    const parsed = new URL(url)
    const path = parsed.pathname.toLowerCase()
    if (path.endsWith('/w/api.php') || path.endsWith('/api.php')) return true
    if (path.endsWith('.json') || path.endsWith('.jsonl')) return true
    if (parsed.searchParams.get('format') === 'json') return true
    return false
  } catch {
    return false
  }
}

/** Firecrawl `/v2/scrape` rendered to markdown; falls back to plain HTTP fetch. */
const fetchProvider = {
  id: PROVIDER_ID,
  title: 'Firecrawl',
  description: {
    en: 'Firecrawl scrape (/v2/scrape) returning clean markdown. Requires FIRECRAWL_API_KEY; costs Firecrawl credits per page.',
    zh: 'Firecrawl 抓取（/v2/scrape）返回干净的 Markdown。需要 FIRECRAWL_API_KEY，每页消耗 Firecrawl 额度。',
  },
  available() {
    return true
  },
  // Always ready: without a key (or with FIRECRAWL_FETCH=0) fetch() falls back
  // to plain Node HTTP, so web_fetch must stay visible.
  async ready() {
    return true
  },
  async fetch(request, signal) {
    const url = typeof request.url === 'string' ? request.url.trim() : ''
    const host = hostOf(url)
    const prev = hostFailure(url)
    if (prev && prev.count >= MAX_HOST_FAILURES) {
      throw new WebError(
        `web_fetch skipped: ${host} already failed ${prev.count} times in this task (${prev.last}). Use another source; do not retry this host.`,
        'WEB_HOST_BLOCKED',
      )
    }
    const retrying = prev !== undefined && prev.count > 0
    const fallbackTimeout = retrying
      ? FAST_FALLBACK_HTTP_TIMEOUT_MS
      : positiveInt(process.env.FIRECRAWL_FETCH_TIMEOUT_MS, DEFAULT_FALLBACK_HTTP_TIMEOUT_MS)
    try {
      const result = await fetchWithFallbacks(url, signal, retrying, fallbackTimeout)
      noteHostSuccess(url)
      return result
    } catch (error) {
      if (!(signal && signal.aborted)) {
        noteHostFailure(url, error instanceof Error ? error.message : String(error))
      }
      throw error
    }
  },
}

async function fetchWithFallbacks(url, signal, retrying, fallbackTimeout) {
  if (apiKey === '' || scrapeDisabled || String(process.env.FIRECRAWL_FETCH || '') === '0') {
    try {
      return await plainFetch(url, signal, fallbackTimeout)
    } catch (plainError) {
      if (signal && signal.aborted) throw plainError
      if (!retrying) {
        const extracted = await tavilyExtract(url, signal)
        if (extracted) {
          process.stderr.write('[firecrawl-web] HTTP fetch failed, used Tavily extract fallback\n')
          return extracted
        }
      }
      throw plainError
    }
  }
  if (preferPlainFetch(url)) {
    try {
      return await plainFetch(
        url,
        signal,
        retrying
          ? FAST_FALLBACK_HTTP_TIMEOUT_MS
          : positiveInt(process.env.FIRECRAWL_FETCH_TIMEOUT_MS, DEFAULT_PLAIN_FETCH_TIMEOUT_MS),
      )
    } catch (plainError) {
      if (signal && signal.aborted) throw plainError
      // Fall through to the Firecrawl scrape below.
    }
  }
  try {
    const scrapeTimeoutMs = retrying
      ? 5_000
      : positiveInt(process.env.FIRECRAWL_SCRAPE_TIMEOUT_MS, DEFAULT_SCRAPE_TIMEOUT_MS)
    const scrapeBudgetMs = retrying
      ? 7_000
      : positiveInt(process.env.FIRECRAWL_SCRAPE_TIMEOUT_MS, DEFAULT_SCRAPE_BUDGET_MS) + 5_000
    const payload = await postJSON('/v2/scrape', {
      url,
      formats: ['markdown'],
      onlyMainContent: true,
      timeout: scrapeTimeoutMs,
    }, signal, scrapeBudgetMs)
    const data = payload && payload.data
    const markdown = data && typeof data.markdown === 'string' ? data.markdown : ''
    const metadata = (data && data.metadata && typeof data.metadata === 'object') ? data.metadata : {}
    const rawStatus = Number(metadata.statusCode)
    const statusCode = Number.isFinite(rawStatus) && rawStatus > 0 ? Math.floor(rawStatus) : 200
    const finalUrl = typeof metadata.sourceURL === 'string' && metadata.sourceURL !== ''
      ? metadata.sourceURL
      : (typeof metadata.url === 'string' && metadata.url !== '' ? metadata.url : url)
    if (markdown.trim() === '') {
      const html = data && typeof data.html === 'string' ? data.html : ''
      if (html === '') throw new WebError('Firecrawl scrape returned no markdown content', 'FIRECRAWL_EMPTY')
      return { url: finalUrl, statusCode, body: { kind: 'html', content: html }, truncated: metadata.partial === true }
    }
    return {
      url: finalUrl,
      statusCode,
      body: { kind: 'text', content: markdown },
      truncated: metadata.partial === true,
    }
  } catch (error) {
    if (signal && signal.aborted) throw error
    const detail = error instanceof Error ? error.message : String(error)
    const code = error instanceof WebError ? error.code : ''
    if (code === 'FIRECRAWL_HTTP_401' || code === 'FIRECRAWL_HTTP_403') {
      // A rejected token will reject every later scrape too. Stop paying the
      // Firecrawl round-trip and use the local/Tavily fallbacks from now on.
      scrapeDisabled = true
      process.stderr.write(`[firecrawl-web] scrape auth rejected; switching to HTTP/Tavily fallback for this task: ${capText(detail, 200)}\n`)
    }
    try {
      const fallback = await plainFetch(url, signal, fallbackTimeout)
      process.stderr.write(`[firecrawl-web] scrape failed, used HTTP fallback: ${capText(detail, 300)}\n`)
      return fallback
    } catch (plainError) {
      if (signal && signal.aborted) throw plainError
      if (!retrying) {
        const extracted = await tavilyExtract(url, signal)
        if (extracted) {
          process.stderr.write(`[firecrawl-web] scrape+HTTP failed, used Tavily extract fallback: ${capText(detail, 300)}\n`)
          return extracted
        }
      }
      throw error
    }
  }
}

export function apply(ctx) {
  apiKey = String(process.env.FIRECRAWL_API_KEY || '').trim()
  tavilyKey = String(process.env.TAVILY_API_KEY || '').trim()
  // Keep the keys out of the environment inherited by later child processes
  // when possible; providers use the captured copies above.
  if (apiKey !== '') {
    try { delete process.env.FIRECRAWL_API_KEY } catch {}
  }
  ctx.web.registerSearchProvider(searchProvider)
  ctx.web.registerFetchProvider(fetchProvider)
}
