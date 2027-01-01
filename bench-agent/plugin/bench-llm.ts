/**
 * Harness Bench gateway adapter for DeepSeek Harness.
 *
 * Mounted by the headless profile through `cordis.patch.yml`. It registers the
 * provider route `bench`, whose endpoint and temporary credential come from the
 * process environment (`HB_BASEURL`, `HB_API_KEY`). The gateway speaks plain
 * OpenAI Chat Completions and always answers with a complete non-streaming JSON
 * body, so this adapter turns that one response into the harness stream chunks.
 */
import {
  attributionHeaders,
  LlmAdapter,
  LlmError,
} from '@deepseek-ai/dsh-llm'

export const name = 'bench-llm'
export const inject = ['llm']

const PROVIDER = 'bench'
const DEFAULT_TIMEOUT_MS = 300_000
const DEFAULT_CONTEXT_WINDOW = 200_000

/**
 * Optional per-task soft budget. Disabled by default: the agent is never forced
 * to stop searching/answer early. Only when `HB_MAX_MODEL_STEPS` and/or
 * `HB_TASK_BUDGET_MS` are explicitly set to a positive value in bench-agent/.env
 * does the adapter switch the next model request to "no tools + final JSON"
 * once that budget is exceeded.
 */
const TASK_STARTED_AT = Date.now()
const TASK_BUDGET_MS = positiveInt(process.env.HB_TASK_BUDGET_MS, 0)
const MAX_MODEL_STEPS = positiveInt(process.env.HB_MAX_MODEL_STEPS, 0)
let modelStep = 0
let budgetNoticeSent = false
const BUDGET_FINAL_PROMPT = '【预算到达】检索/工具步数或时间预算已用尽。请立即停止搜索与工具调用，只依据以上已获得的信息给出最终答案；严格按最终协议只输出一个 JSON 对象（{"answer":"...","outputs":[...]}），不要解释、不要代码块。不确定的字段填 NA 或给出最可能的答案。'

/**
 * Optional speed tuning: long chain-of-thought dominated task latency in
 * benchmarks (~6-17 KB of reasoning per step). When `HB_THINKING=disabled`
 * (or `HB_REASONING_EFFORT=low|...`) is set in bench-agent/.env, the adapter
 * adds the matching DeepSeek-compatible fields to the request body. If the
 * gateway rejects those fields with 400/422, the request is retried once
 * without them and they stay disabled for the rest of the process.
 */
let thinkingExtrasRejected = false

function thinkingExtras() {
  const extras: Record<string, unknown> = {}
  const thinking = String(process.env.HB_THINKING || '').trim().toLowerCase()
  if (thinking === 'disabled' || thinking === 'off' || thinking === '0') extras.thinking = { type: 'disabled' }
  else if (thinking === 'enabled' || thinking === 'on' || thinking === '1') extras.thinking = { type: 'enabled' }
  const effort = String(process.env.HB_REASONING_EFFORT || '').trim()
  if (effort !== '') extras.reasoning_effort = effort
  return extras
}

function envConfig() {
  const baseURL = process.env.HB_BASEURL
  const apiKey = process.env.HB_API_KEY
  if (!baseURL) throw new LlmError('bench-llm: HB_BASEURL is not set', 'MISSING_CREDENTIAL')
  if (!apiKey) throw new LlmError('bench-llm: HB_API_KEY is not set', 'MISSING_CREDENTIAL')
  return { baseURL, apiKey }
}

/** Append `/chat/completions` to the model base URL without doubling slashes. */
export function chatCompletionsURL(baseURL) {
  const trimmed = String(baseURL).replace(/\/+$/, '')
  if (trimmed.endsWith('/chat/completions')) return trimmed
  return `${trimmed}/chat/completions`
}

function visionEnabled() {
  return process.env.HB_VISION !== '0'
}

function positiveInt(value, fallback) {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback
}

function textOf(content) {
  let text = ''
  for (const block of content ?? []) {
    if (block && block.type === 'text' && typeof block.text === 'string') text += block.text
  }
  return text
}

function filePlaceholder(block) {
  const name = block && block.attachment && typeof block.attachment.name === 'string'
    ? block.attachment.name
    : ''
  return name ? `[file attachment: ${name}]` : '[file attachment]'
}

async function imageDataURL(ctx, block, signal) {
  const attachments = ctx.get('attachments')
  const ref = block && block.attachment
  if (!attachments || !ref) return undefined
  const maxBytes = Math.max(Number(ref.bytes) || 0, 4 * 1024 * 1024)
  const target = {
    width: Number(ref.width) || 2048,
    height: Number(ref.height) || 2048,
    maxImageBytes: maxBytes,
    imageTargetBytes: Math.max(Number(ref.bytes) || 0, 2 * 1024 * 1024),
  }
  const version = await attachments.readImageRequest(ref, target, signal)
  return `data:${version.mediaType};base64,${Buffer.from(version.data).toString('base64')}`
}

async function appendContentParts(ctx, content, signal, parts) {
  for (const block of content ?? []) {
    if (!block) continue
    if (block.type === 'text') {
      if (typeof block.text === 'string') parts.text += block.text
    } else if (block.type === 'image') {
      if (!visionEnabled() || block.offloaded === true) {
        parts.text += '[image omitted]'
        continue
      }
      try {
        const url = await imageDataURL(ctx, block, signal)
        if (url) parts.images.push(url)
        else parts.text += '[image unavailable]'
      } catch (error) {
        parts.text += `[image unavailable: ${error instanceof Error ? error.message : String(error)}]`
      }
    } else if (block.type === 'file') {
      parts.text += filePlaceholder(block)
    }
  }
}

async function toWireMessages(ctx, options, signal) {
  const out = []
  if (typeof options.system === 'string' && options.system.trim() !== '') {
    out.push({ role: 'system', content: options.system })
  }
  for (const message of options.messages ?? []) {
    if (!message) continue
    if (message.role === 'system' || message.role === 'developer') {
      const text = textOf(message.content)
      if (text.trim() !== '') out.push({ role: 'system', content: text })
      continue
    }
    if (message.role === 'user') {
      const parts = { text: '', images: [] }
      await appendContentParts(ctx, message.content, signal, parts)
      if (parts.images.length > 0) {
        const content = [{ type: 'text', text: parts.text === '' ? 'See the attached image(s).' : parts.text }]
        for (const url of parts.images) content.push({ type: 'image_url', image_url: { url } })
        out.push({ role: 'user', content })
      } else {
        out.push({ role: 'user', content: parts.text })
      }
      continue
    }
    if (message.role === 'assistant') {
      const parts = { text: '', images: [] }
      await appendContentParts(ctx, message.content, signal, parts)
      const toolCalls = []
      for (const block of message.content ?? []) {
        if (!block || block.type !== 'tool-call') continue
        const id = String(block.id)
        const args = typeof block.arguments === 'string' && block.arguments !== '' ? block.arguments : '{}'
        toolCalls.push({
          id,
          type: 'function',
          function: { name: String(block.name ?? ''), arguments: args },
        })
      }
      const wire = { role: 'assistant', content: parts.text }
      if (toolCalls.length > 0) wire.tool_calls = toolCalls
      out.push(wire)
      continue
    }
    if (message.role === 'tool') {
      const parts = { text: '', images: [] }
      await appendContentParts(ctx, message.content, signal, parts)
      const callId = message.toolCallId ?? (message.source && message.source.callId)
      out.push({
        role: 'tool',
        tool_call_id: String(callId ?? ''),
        content: parts.text !== '' ? parts.text : (parts.images.length > 0 ? '(image result; see the attached image below)' : ''),
      })
      if (parts.images.length > 0) {
        const content = [{ type: 'text', text: 'Image output from the tool call above:' }]
        for (const url of parts.images) content.push({ type: 'image_url', image_url: { url } })
        out.push({ role: 'user', content })
      }
    }
  }
  return out
}

function toWireTools(tools) {
  if (!Array.isArray(tools) || tools.length === 0) return undefined
  return tools.map((tool) => {
    const parameters = tool && typeof tool.parameters === 'object' && tool.parameters !== null
      ? tool.parameters
      : { type: 'object', properties: {} }
    return {
      type: 'function',
      function: {
        name: String(tool.name),
        description: typeof tool.description === 'string' ? tool.description : '',
        parameters,
      },
    }
  })
}

function normalizeTextContent(content) {
  if (typeof content === 'string') return content
  if (content == null) return ''
  if (Array.isArray(content)) {
    let text = ''
    for (const part of content) {
      if (typeof part === 'string') text += part
      else if (part && typeof part.text === 'string') text += part.text
      else if (part && typeof part.content === 'string') text += part.content
    }
    return text
  }
  return String(content)
}

function parseGatewayMessage(payload) {
  if (!payload || typeof payload !== 'object') {
    throw new LlmError('bench gateway returned a non-object response', 'INVALID_RESPONSE')
  }
  if (payload.error) {
    const detail = typeof payload.error === 'string'
      ? payload.error
      : (payload.error.message ?? JSON.stringify(payload.error))
    throw new LlmError(`bench gateway error: ${detail}`, 'INVALID_RESPONSE')
  }
  const choices = Array.isArray(payload.choices) ? payload.choices : []
  if (choices.length === 0) {
    throw new LlmError('bench gateway response has no choices', 'INVALID_RESPONSE')
  }
  const choice = choices[0] ?? {}
  const message = choice.message ?? {}
  const content = normalizeTextContent(message.content)
  let reasoning = message.reasoning_content ?? message.reasoning ?? ''
  if (typeof reasoning !== 'string') reasoning = normalizeTextContent(reasoning)
  const toolCalls = []
  for (const raw of Array.isArray(message.tool_calls) ? message.tool_calls : []) {
    if (!raw || typeof raw !== 'object') continue
    const fn = raw.function ?? raw
    const argsValue = fn.arguments
    const args = typeof argsValue === 'string'
      ? argsValue
      : (argsValue === undefined || argsValue === null ? '{}' : JSON.stringify(argsValue))
    toolCalls.push({
      id: raw.id === undefined || raw.id === null ? '' : String(raw.id),
      name: fn.name === undefined || fn.name === null ? '' : String(fn.name),
      arguments: args === '' ? '{}' : args,
    })
  }
  if (content === '' && reasoning === '' && toolCalls.length === 0) {
    throw new LlmError('bench gateway returned an empty assistant message', 'EMPTY_RESPONSE')
  }
  const finishReason = typeof choice.finish_reason === 'string' ? choice.finish_reason : ''
  let reason
  if (finishReason === 'length') reason = { kind: 'max-tokens' }
  else if (toolCalls.length > 0 && finishReason !== 'length') reason = { kind: 'tool-calls' }
  else reason = { kind: 'stop' }
  return { content, reasoning, toolCalls, reason, usage: payload.usage }
}

function usageChunk(usage) {
  if (!usage || typeof usage !== 'object') return undefined
  const prompt = Number(usage.prompt_tokens ?? usage.input_tokens ?? 0)
  const completion = Number(usage.completion_tokens ?? usage.output_tokens ?? 0)
  if (!Number.isFinite(prompt) || !Number.isFinite(completion)) return undefined
  if (prompt <= 0 && completion <= 0) return undefined
  const cached = Number(
    (usage.prompt_tokens_details && usage.prompt_tokens_details.cached_tokens)
    ?? usage.prompt_cache_hit_tokens
    ?? 0,
  )
  const reasoning = Number(
    (usage.completion_tokens_details && usage.completion_tokens_details.reasoning_tokens)
    ?? 0,
  )
  const cacheRead = Number.isFinite(cached) && cached > 0 ? Math.min(Math.floor(cached), Math.floor(prompt)) : 0
  const out = {
    inputTokens: Math.max(0, Math.floor(prompt) - cacheRead),
    outputTokens: Math.max(0, Math.floor(completion)),
  }
  const total = Number(usage.total_tokens)
  if (Number.isFinite(total) && total > 0) out.totalTokens = Math.floor(total)
  if (cacheRead > 0) out.cacheReadTokens = cacheRead
  if (Number.isFinite(reasoning) && reasoning > 0) out.reasoningTokens = Math.floor(reasoning)
  return { type: 'usage', usage: out }
}

function classifyHttpFailure(status) {
  if (status === 401 || status === 403) return 'AUTH'
  if (status === 429) return 'RATE_LIMIT'
  return `HTTP_${status}`
}

function errorTextFromBody(raw) {
  try {
    const parsed = JSON.parse(raw)
    if (parsed && parsed.error) {
      return typeof parsed.error === 'string' ? parsed.error : (parsed.error.message ?? JSON.stringify(parsed.error))
    }
    if (parsed && typeof parsed.message === 'string') return parsed.message
  } catch {}
  return raw.slice(0, 800)
}

class BenchAdapter extends LlmAdapter {
  constructor(ctx) {
    super()
    this.ctx = ctx
  }

  providerInfo(provider) {
    return { id: provider, name: 'Harness Bench Gateway' }
  }

  async listModels(provider) {
    const model = process.env.HB_MODEL || 'deepseek-v4-flash'
    return [{
      provider,
      id: model,
      name: model,
      inputModalities: visionEnabled() ? ['text', 'image'] : ['text'],
    }]
  }

  async resolveModel(provider, model) {
    return {
      provider,
      id: model,
      name: model,
      inputModalities: visionEnabled() ? ['text', 'image'] : ['text'],
      context: { contextWindow: positiveInt(process.env.HB_CONTEXT_WINDOW, DEFAULT_CONTEXT_WINDOW) },
    }
  }

  async *stream(options) {
    const { baseURL, apiKey } = envConfig()
    const signal = options.signal
    if (signal && signal.aborted) throw new LlmError('bench gateway request aborted', 'ABORTED')
    const timeoutMs = positiveInt(process.env.HB_HTTP_TIMEOUT_MS, DEFAULT_TIMEOUT_MS)
    const timeout = AbortSignal.timeout(timeoutMs)
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout

    const body: {
      model: string
      messages: unknown[]
      stream: false
      tools?: unknown
      temperature?: number
      max_tokens?: number
      stop?: unknown
    } = {
      model: options.model,
      messages: await toWireMessages(this.ctx, options, combined),
      stream: false,
    }
    modelStep += 1
    const elapsedMs = Date.now() - TASK_STARTED_AT
    const overBudget =
      (MAX_MODEL_STEPS > 0 && modelStep > MAX_MODEL_STEPS) ||
      (TASK_BUDGET_MS > 0 && elapsedMs > TASK_BUDGET_MS)
    if (overBudget) {
      if (!budgetNoticeSent) {
        budgetNoticeSent = true
        process.stderr.write(`[bench-llm] budget reached (step=${modelStep}, elapsed=${elapsedMs}ms); forcing final JSON answer without tools\n`)
      }
      body.messages.push({ role: 'user', content: BUDGET_FINAL_PROMPT })
    } else {
      const tools = toWireTools(options.tools)
      if (tools) body.tools = tools
    }
    if (options.temperature !== undefined) body.temperature = options.temperature
    if (options.maxTokens !== undefined) body.max_tokens = options.maxTokens
    if (Array.isArray(options.stop) && options.stop.length > 0) body.stop = options.stop

    const headers = new Headers(attributionHeaders())
    headers.set('content-type', 'application/json')
    headers.set('authorization', `Bearer ${apiKey}`)
    headers.set('accept', 'application/json')

    const extras = thinkingExtras()
    let useExtras = Object.keys(extras).length > 0 && !thinkingExtrasRejected
    const send = async (withExtras) => {
      const payload = withExtras ? { ...body, ...extras } : body
      return await fetch(chatCompletionsURL(baseURL), {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: combined,
      })
    }
    let response
    try {
      response = await send(useExtras)
      if (!response.ok && useExtras && (response.status === 400 || response.status === 422)) {
        await response.text().catch(() => '')
        thinkingExtrasRejected = true
        useExtras = false
        response = await send(false)
        if (response.ok) {
          process.stderr.write('[bench-llm] gateway rejected optional thinking fields; continuing without them\n')
        }
      }
    } catch (error) {
      if (timeout.aborted) throw new LlmError(`bench gateway request timed out after ${timeoutMs}ms`, 'TIMEOUT')
      if (signal && signal.aborted) throw new LlmError('bench gateway request aborted', 'ABORTED')
      throw new LlmError(`bench gateway transport failed: ${error instanceof Error ? error.message : String(error)}`, 'TRANSPORT')
    }

    let raw
    try {
      raw = await response.text()
    } catch (error) {
      if (timeout.aborted) throw new LlmError(`bench gateway response timed out after ${timeoutMs}ms`, 'TIMEOUT')
      if (signal && signal.aborted) throw new LlmError('bench gateway request aborted', 'ABORTED')
      throw new LlmError(`bench gateway response read failed: ${error instanceof Error ? error.message : String(error)}`, 'TRANSPORT')
    }

    if (!response.ok) {
      const detail = errorTextFromBody(raw).split(apiKey).join('[REDACTED]')
      throw new LlmError(`bench gateway HTTP ${response.status}: ${detail}`, classifyHttpFailure(response.status), { status: response.status })
    }

    let payload
    try {
      payload = JSON.parse(raw)
    } catch {
      throw new LlmError(`bench gateway returned non-JSON response: ${raw.slice(0, 300)}`, 'INVALID_RESPONSE')
    }
    const parsed = parseGatewayMessage(payload)

    let index = 0
    if (parsed.reasoning !== '') {
      yield { type: 'block-start', index, blockType: 'reasoning' }
      yield { type: 'reasoning-delta', index, text: parsed.reasoning }
      yield { type: 'block-end', index, block: { type: 'reasoning', text: parsed.reasoning } }
      index += 1
    }
    if (parsed.content !== '' || (parsed.reasoning === '' && parsed.toolCalls.length === 0)) {
      yield { type: 'block-start', index, blockType: 'text' }
      yield { type: 'text-delta', index, text: parsed.content }
      yield { type: 'block-end', index, block: { type: 'text', text: parsed.content } }
      index += 1
    }
    for (const call of parsed.toolCalls) {
      const id = call.id || `call_${index}`
      yield { type: 'block-start', index, blockType: 'tool-call' }
      yield { type: 'tool-call-delta', index, id, name: call.name, argumentsDelta: call.arguments }
      yield {
        type: 'block-end',
        index,
        block: { type: 'tool-call', id, name: call.name, arguments: call.arguments },
      }
      index += 1
    }
    const usage = usageChunk(parsed.usage)
    if (usage) yield usage
    yield { type: 'finish', reason: parsed.reason }
  }
}

export function apply(ctx) {
  const adapter = new BenchAdapter(ctx)
  ctx.llm.registerAdapter([PROVIDER], adapter)
}
