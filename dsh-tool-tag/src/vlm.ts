/**
 * OpenAI-compatible VLM client (haven-cli `OpenAIVLMEngine` parity):
 * POST {baseUrl}/chat/completions with base64-JPEG image parts.
 * Works with OpenAI vision models, vLLM, llama.cpp, multiplexer-llm.
 *
 * @module dsh-tool-tag/vlm
 */
import { TagError } from './errors.ts'
import type { SampledFrame } from './frames.ts'

export interface VlmClient {
  analyze(prompt: string, frames: readonly SampledFrame[], signal?: AbortSignal): Promise<string>
}

export interface VlmClientOptions {
  baseUrl: string
  apiKey?: string
  model: string
  timeoutMs?: number
  fetchFn?: typeof fetch
}

export class OpenAiVlmClient implements VlmClient {
  private readonly fetchFn: typeof fetch
  private readonly timeoutMs: number
  constructor(private readonly opts: VlmClientOptions) {
    this.fetchFn = opts.fetchFn ?? fetch
    this.timeoutMs = opts.timeoutMs ?? 300_000
  }
  async analyze(prompt: string, frames: readonly SampledFrame[], signal?: AbortSignal): Promise<string> {
    const url = `${this.opts.baseUrl.replace(/\/+$/, '')}/chat/completions`
    const content: unknown[] = [{ type: 'text', text: prompt }]
    for (const f of frames) {
      content.push({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${f.jpeg.toString('base64')}` } })
    }
    const headers: Record<string, string> = { 'content-type': 'application/json' }
    if (this.opts.apiKey) headers.authorization = `Bearer ${this.opts.apiKey}`
    let res: Response
    try {
      res = await this.fetchFn(url, {
        method: 'POST', headers, signal: signal ?? AbortSignal.timeout(this.timeoutMs),
        body: JSON.stringify({ model: this.opts.model, messages: [{ role: 'user', content }], max_tokens: 4096, temperature: 0.2 }),
      })
    } catch (e) {
      if (signal?.aborted) throw new TagError('VLM request aborted', 'TAG_UNPROCESSABLE', { cause: e, permanent: true })
      throw new TagError(`VLM request failed: ${e instanceof Error ? e.message : String(e)}`, 'TAG_BACKEND_ERROR', { cause: e })
    }
    if (res.status === 401 || res.status === 403) {
      throw new TagError(`VLM endpoint rejected credentials (HTTP ${res.status})`, 'TAG_BACKEND_AUTH', { permanent: true })
    }
    if (!res.ok) {
      const body = (await res.text().catch(() => '')).slice(0, 300)
      const retryAfter = Number(res.headers?.get?.('retry-after') ?? NaN)
      throw new TagError(`VLM endpoint HTTP ${res.status}${body ? `: ${body}` : ''}`, 'TAG_BACKEND_ERROR',
        Number.isFinite(retryAfter) ? { retryAfterMs: retryAfter * 1000 } : undefined)
    }
    const data = await res.json().catch(() => undefined) as { choices?: Array<{ message?: { content?: unknown } }> } | undefined
    const text = data?.choices?.[0]?.message?.content
    if (typeof text !== 'string' || text.trim() === '') throw new TagError('VLM response had no text content', 'TAG_BACKEND_ERROR')
    return text
  }
}
