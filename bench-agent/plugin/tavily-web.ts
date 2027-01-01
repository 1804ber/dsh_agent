/**
 * Tavily provider for the DeepSeek Harness web seam (`ctx.web`).
 *
 * Registers two backends under the id `tavily`:
 *  - search: POST <base>/search   -> `web_search` (answer summary + sources)
 *  - fetch : POST <base>/extract  -> `web_fetch` content (markdown)
 *
 * Configuration comes from the environment (bench-agent/.env is loaded into
 * the dsh child by dsh-bench.mjs):
 *   TAVILY_API_KEY               required for this provider; when empty
 *                                web_search stays on the Firecrawl fallback
 *   TAVILY_BASE_URL              optional; defaults to https://api.tavily.com
 *   TAVILY_FETCH                 optional; `1` routes web_fetch to Tavily
 *                                /extract (default keeps web_fetch on Firecrawl)
 *   TAVILY_SEARCH_DEPTH          optional; basic (default) | advanced | fast | ultra-fast
 *   TAVILY_INCLUDE_ANSWER        optional; basic (default) | advanced | off
 *   TAVILY_EXTRACT_DEPTH         optional; basic (default) | advanced
 *   TAVILY_SEARCH_TIMEOUT_MS     optional; request timeout for search
 *   TAVILY_EXTRACT_TIMEOUT_S     optional; timeout field sent to /extract (1-60)
 *
 * The provider speaks Tavily's REST API directly through Node's built-in
 * fetch, so it inherits NODE_USE_ENV_PROXY / NODE_EXTRA_CA_CERTS from the
 * platform Runner exactly like the Firecrawl provider and the model adapter.
 */
export const name = 'tavily-web'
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

const PROVIDER_ID = 'tavily'
const DEFAULT_BASE_URL = 'https://api.tavily.com'
const DEFAULT_SEARCH_TIMEOUT_MS = 12_000
const MAX_SNIPPET_CHARS = 600
const MAX_ANSWER_CHARS = 600
const DEFAULT_PLAIN_FETCH_TIMEOUT_MS = 10_000
const MAX_FALLBACK_BYTES = 5_000_000
const SEARCH_DEPTHS = new Set(['basic', 'advanced', 'fast', 'ultra-fast'])

/** Trimmed API key captured at plugin apply time. */
let apiKey = ''

/** Base URL without a trailing slash. */
function baseURL() {
  const raw = String(process.env.TAVILY_BASE_URL || '').trim() || DEFAULT_BASE_URL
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

/** Best-effort human message from a Tavily error body (never echoes credentials). */
function errorDetail(raw) {
  const text = typeof raw === 'string' ? raw : ''
  try {
    const parsed = JSON.parse(text)
    if (parsed && typeof parsed === 'object') {
      if (parsed.detail && typeof parsed.detail.error === 'string' && parsed.detail.error !== '') return parsed.detail.error
      if (typeof parsed.detail === 'string' && parsed.detail !== '') return parsed.detail
      if (typeof parsed.error === 'string' && parsed.error !== '') return parsed.error
      if (parsed.error && typeof parsed.error.message === 'string' && parsed.error.message !== '') return parsed.error.message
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
    if (timeout.aborted) throw new WebError(`Tavily ${path} timed out after ${budgetMs}ms`, 'TAVILY_TIMEOUT')
    if (signal && signal.aborted) throw new WebError('Tavily request aborted', 'ABORTED')
    throw new WebError(
      `Tavily ${path} transport failed: ${error instanceof Error ? error.message : String(error)}`,
      'TAVILY_TRANSPORT',
    )
  }
  let raw
  try {
    raw = await response.text()
  } catch (error) {
    if (timeout.aborted) throw new WebError(`Tavily ${path} response timed out after ${budgetMs}ms`, 'TAVILY_TIMEOUT')
    throw new WebError(
      `Tavily ${path} response read failed: ${error instanceof Error ? error.message : String(error)}`,
      'TAVILY_TRANSPORT',
    )
  }
  if (!response.ok) {
    throw new WebError(
      `Tavily ${path} HTTP ${response.status}: ${errorDetail(raw)}`,
      `TAVILY_HTTP_${response.status}`,
    )
  }
  try {
    return JSON.parse(raw)
  } catch {
    throw new WebError(`Tavily ${path} returned non-JSON response`, 'TAVILY_INVALID_RESPONSE')
  }
}

function publishedAtOf(item) {
  if (typeof item.published_date !== 'string') return undefined
  const value = item.published_date.trim()
  return value === '' ? undefined : value
}

/** Tavily `/search` with optional generated answer summary. */
const searchProvider = {
  id: PROVIDER_ID,
  title: 'Tavily',
  description: {
    en: 'Tavily web search (/search) with an optional generated answer summary. Requires TAVILY_API_KEY.',
    zh: 'Tavily 网页搜索（/search），可附带生成式答案摘要。需要 TAVILY_API_KEY。',
  },
  available() {
    return true
  },
  async ready() {
    return apiKey !== ''
  },
  async search(request, signal) {
    if (apiKey === '') {
      throw new WebError('TAVILY_API_KEY 未配置：请在 bench-agent/.env 中写入 Tavily API Key', 'TAVILY_NO_API_KEY')
    }
    const query = typeof request.query === 'string' ? request.query.trim() : ''
    if (query === '') throw new WebError('Tavily search query is empty', 'TAVILY_INVALID_REQUEST')
    const limit = Math.min(Math.max(positiveInt(request.maxResults, 8), 1), 20)
    const depthRaw = String(process.env.TAVILY_SEARCH_DEPTH || '').trim().toLowerCase()
    const searchDepth = SEARCH_DEPTHS.has(depthRaw) ? depthRaw : 'basic'
    const answerRaw = String(process.env.TAVILY_INCLUDE_ANSWER ?? 'basic').trim().toLowerCase()
    const includeAnswer = answerRaw === 'off' || answerRaw === '0' || answerRaw === 'false'
      ? false
      : (answerRaw === 'advanced' ? 'advanced' : 'basic')
    const topicRaw = String(process.env.TAVILY_TOPIC || '').trim().toLowerCase()
    const topic = topicRaw === 'news' || topicRaw === 'finance' ? topicRaw : 'general'
    const timeoutMs = positiveInt(process.env.TAVILY_SEARCH_TIMEOUT_MS, DEFAULT_SEARCH_TIMEOUT_MS)
    const body = {
      query,
      max_results: limit,
      search_depth: searchDepth,
      topic,
      include_answer: includeAnswer,
      include_published_date: true,
    }
    const payload = await postJSON('/search', body, signal, timeoutMs + 5000)
    if (!payload || typeof payload !== 'object') {
      throw new WebError('Tavily search returned an unexpected payload', 'TAVILY_INVALID_RESPONSE')
    }
    const items = Array.isArray(payload.results) ? payload.results : []
    interface TavilySource { url: string; title?: string; snippet?: string; publishedAt?: string }
    const sources: TavilySource[] = []
    for (const item of items) {
      if (!item || typeof item !== 'object' || typeof item.url !== 'string' || item.url.trim() === '') continue
      const source: TavilySource = { url: item.url.trim() }
      if (typeof item.title === 'string' && item.title.trim() !== '') source.title = item.title.trim()
      const snippetRaw = typeof item.content === 'string' ? item.content.replace(/\s+/g, ' ').trim() : ''
      if (snippetRaw !== '') source.snippet = capText(snippetRaw, MAX_SNIPPET_CHARS)
      const publishedAt = publishedAtOf(item)
      if (publishedAt !== undefined) source.publishedAt = publishedAt
      sources.push(source)
    }
    const answerText = typeof payload.answer === 'string' ? payload.answer.trim() : ''
    const answer = capText(answerText, MAX_ANSWER_CHARS)
    const result: { content?: string; sources: TavilySource[]; truncated: boolean } = { sources, truncated: false }
    if (answer !== '') result.content = answer
    return result
  },
}

/** Plain Node HTTP fetch used as the fallback when Tavily extract is off or fails. */
async function plainFetch(url, signal) {
  let parsed
  try {
    parsed = new URL(url)
  } catch {
    throw new WebError(`invalid URL: ${url}`, 'WEB_INVALID_URL')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new WebError(`unsupported URL scheme: ${parsed.protocol}`, 'WEB_BLOCKED_URL')
  }
  const timeout = AbortSignal.timeout(positiveInt(process.env.TAVILY_FETCH_TIMEOUT_MS, DEFAULT_PLAIN_FETCH_TIMEOUT_MS))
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
    if (timeout.aborted) throw new WebError(`HTTP fetch timed out after ${positiveInt(process.env.TAVILY_FETCH_TIMEOUT_MS, DEFAULT_PLAIN_FETCH_TIMEOUT_MS)}ms`, 'WEB_FETCH_TIMEOUT')
    if (signal && signal.aborted) throw new WebError('HTTP fetch aborted', 'ABORTED')
    throw new WebError(`HTTP fetch failed: ${error instanceof Error ? error.message : String(error)}`, 'WEB_FETCH_FAILED')
  }
  let raw
  try {
    raw = await response.text()
  } catch {
    throw new WebError('HTTP fetch body read failed', 'WEB_FETCH_FAILED')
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

/** Tavily `/extract` rendered to markdown; falls back to plain HTTP. */
const fetchProvider = {
  id: PROVIDER_ID,
  title: 'Tavily',
  description: {
    en: 'Tavily content extraction (/extract) returning markdown. Requires TAVILY_API_KEY.',
    zh: 'Tavily 内容抽取（/extract）返回 Markdown。需要 TAVILY_API_KEY。',
  },
  available() {
    return true
  },
  // Always ready: without a key (or TAVILY_FETCH!=1) the web seam selects
  // Firecrawl, so this provider only runs when explicitly routed here.
  async ready() {
    return true
  },
  async fetch(request, signal) {
    const url = typeof request.url === 'string' ? request.url.trim() : ''
    if (apiKey === '') return await plainFetch(url, signal)
    const extractDepth = String(process.env.TAVILY_EXTRACT_DEPTH || '').trim().toLowerCase() === 'advanced' ? 'advanced' : 'basic'
    const timeoutSec = Math.min(Math.max(positiveInt(process.env.TAVILY_EXTRACT_TIMEOUT_S, 15), 1), 60)
    try {
      const payload = await postJSON('/extract', {
        urls: [url],
        extract_depth: extractDepth,
        format: 'markdown',
        timeout: timeoutSec,
      }, signal, (timeoutSec + 5) * 1000)
      const results = payload && Array.isArray(payload.results) ? payload.results : []
      const exact = results.find(item => item && typeof item.url === 'string' && item.url.trim() === url)
      const item = exact || results.find(entry => entry && typeof entry.raw_content === 'string' && entry.raw_content.trim() !== '')
      const rawContent = item && typeof item.raw_content === 'string' ? item.raw_content : ''
      if (rawContent.trim() === '') {
        const failed = payload && Array.isArray(payload.failed_results) ? payload.failed_results[0] : undefined
        const reason = failed && typeof failed.error === 'string' ? failed.error : 'empty raw_content'
        throw new WebError(`Tavily extract returned no content: ${reason}`, 'TAVILY_EMPTY')
      }
      const truncated = rawContent.length > MAX_FALLBACK_BYTES
      return {
        url: item && typeof item.url === 'string' && item.url !== '' ? item.url : url,
        statusCode: 200,
        body: { kind: 'text', content: truncated ? rawContent.slice(0, MAX_FALLBACK_BYTES) : rawContent },
        truncated,
      }
    } catch (error) {
      if (signal && signal.aborted) throw error
      const detail = error instanceof Error ? error.message : String(error)
      try {
        const fallback = await plainFetch(url, signal)
        process.stderr.write(`[tavily-web] extract failed, used HTTP fallback: ${capText(detail, 300)}\n`)
        return fallback
      } catch {
        throw error
      }
    }
  },
}

export function apply(ctx) {
  apiKey = String(process.env.TAVILY_API_KEY || '').trim()
  // Keep the key out of the environment inherited by later child processes
  // when possible; the provider itself uses the captured copy above.
  if (apiKey !== '') {
    try { delete process.env.TAVILY_API_KEY } catch {}
  }
  ctx.web.registerSearchProvider(searchProvider)
  ctx.web.registerFetchProvider(fetchProvider)
}
