/**
 * Video-tagging tools for dsh: kick off long-running VLM tagging jobs on
 * local video files — the agent-facing version of haven-cli's pipeline
 * `analyze` step (uniform frame sampling → VLM timestamps + content tags
 * → `<video>.AI.json`).
 *
 * Registers four tools (names prefixed by `toolPrefix`):
 *
 * - `<prefix>_video` — submit a tagging job for a local video path;
 *   returns an opaque id immediately (bounded inline `waitMs` optional).
 * - `<prefix>_status` — poll a job id; terminal results carry the full
 *   tags/segments/confidence/summary payload.
 * - `list_<prefix>_jobs` — rediscover this session's pending jobs
 *   without the exact id (telephone recovery).
 * - `cancel_<prefix>_job` — abort a pending job.
 *
 * Jobs run host-side and wake the owning session on completion when the
 * agents seam is present (push); pull via status/list always works.
 * Handles are session-scoped and persist across restarts.
 *
 * @module dsh-tool-tag
 */
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { launchEnvironmentOf } from '@deepseek-ai/dsh-launch-environment'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { TagError } from './errors.ts'
import { TagJobService } from './service.ts'
import { TagJobStore } from './store.ts'
import type { PendingTagList, TagJobResult, TagMode } from './types.ts'
import { TAG_MODES } from './types.ts'
import { OpenAiVlmClient } from './vlm.ts'

export { TagJobService } from './service.ts'
export type { TagServiceOptions, SubmitTagInput } from './service.ts'
export * from './types.ts'
export { TagError } from './errors.ts'
export { TagJobStore } from './store.ts'
export { FfmpegFrameExtractor, uniformTimestamps } from './frames.ts'
export type { FrameExtractor, SampledFrame } from './frames.ts'
export { OpenAiVlmClient } from './vlm.ts'
export type { VlmClient, VlmClientOptions } from './vlm.ts'
export { buildPrompt, formatTimestamp } from './prompts.ts'
export { parseAnalysis, extractJsonObject, overallConfidence } from './parsing.ts'
export { PendingTagWatcher, wakeText } from './watcher.ts'

export const name = 'tool-tag'
export const inject = ['tools']

export const VLM_BASE_URL_ENV = 'VLM_BASE_URL'
export const VLM_API_KEY_ENV = 'VLM_API_KEY'
export const VLM_MODEL_ENV = 'VLM_MODEL'
export const TAG_STORE_DIR_ENV = 'TAG_STORE_DIR'

export const DEFAULT_TOOL_PREFIX = 'tag'
export const DEFAULT_VLM_BASE_URL = 'http://localhost:1234/v1'
export const DEFAULT_VLM_MODEL = 'zai-org/glm-4.6v-flash'
export const DEFAULT_FRAME_COUNT = 20
export const DEFAULT_THRESHOLD = 0.5

export interface Config {
  /** OpenAI-compatible VLM origin (e.g. `http://localhost:1234/v1`). Falls back to `$VLM_BASE_URL`. */
  vlmBaseUrl?: string
  /** VLM API key (server-side only). Falls back to `$VLM_API_KEY`. */
  vlmApiKey?: string
  /** VLM model id. Falls back to `$VLM_MODEL`, then `zai-org/glm-4.6v-flash` (haven-cli default). */
  vlmModel?: string
  /** Tool-name prefix; registers `<toolPrefix>_video` etc. (default `tag`). */
  toolPrefix?: string
  /** Frames sampled per video (haven default 20). */
  frameCount?: number
  /** Minimum confidence kept (haven default 0.5). */
  threshold?: number
  /** Write `<video>.AI.json` next to the source on completion (haven default true). */
  saveToFile?: boolean
  /** Work dir holding the job store. Falls back to `$TAG_STORE_DIR`, then `./tag-jobs`. */
  storeDir?: string
  /** Max concurrent in-process jobs (default 2). */
  maxConcurrent?: number
  /** VLM request timeout ms (default 300_000). */
  vlmTimeoutMs?: number
  /** Inline wait budget per submit when the call names none (ms, default 0 = return immediately). */
  defaultWaitMs?: number
  /** Hard upper bound on `waitMs` (ms, default 280_000). */
  maxWaitMs?: number
  /** Completion-watcher scan interval ms (default 10_000; 0 disables push). */
  watcherPollMs?: number
  /** ffmpeg binary path (default `ffmpeg`). */
  ffmpegPath?: string
  /** ffprobe binary path (default `ffprobe`). */
  ffprobePath?: string
}

const TOOL_PREFIX_PATTERN = /^[a-z][a-z0-9_]{0,31}$/

export const Config: z<Config> = z.object({
  vlmBaseUrl: z.string(),
  vlmApiKey: z.string(),
  vlmModel: z.string(),
  toolPrefix: z.string().pattern(TOOL_PREFIX_PATTERN),
  frameCount: z.number().step(1).min(1),
  threshold: z.number().min(0).max(1),
  saveToFile: z.boolean(),
  storeDir: z.string(),
  maxConcurrent: z.number().step(1).min(1),
  vlmTimeoutMs: z.number().step(1).min(1),
  defaultWaitMs: z.number().step(1).min(0),
  maxWaitMs: z.number().step(1).min(0),
  watcherPollMs: z.number().step(1).min(0),
  ffmpegPath: z.string(),
  ffprobePath: z.string(),
})

export interface ResolvedConfig {
  vlmBaseUrl: string
  vlmApiKey: string
  vlmModel: string
  toolPrefix: string
  frameCount: number
  threshold: number
  saveToFile: boolean
  storeDir: string
  maxConcurrent: number
  vlmTimeoutMs: number
  defaultWaitMs: number
  maxWaitMs: number
  watcherPollMs: number
  ffmpegPath: string
  ffprobePath: string
}

export function resolveConfig(config: Config, env: (name: string) => string | undefined): ResolvedConfig {
  if (config.frameCount !== undefined && (config.frameCount < 1 || config.frameCount > 100)) {
    throw new Error(`frameCount: want 1..100; got ${config.frameCount}`)
  }
  return {
    vlmBaseUrl: config.vlmBaseUrl ?? env(VLM_BASE_URL_ENV) ?? DEFAULT_VLM_BASE_URL,
    vlmApiKey: config.vlmApiKey ?? env(VLM_API_KEY_ENV) ?? '',
    vlmModel: config.vlmModel ?? env(VLM_MODEL_ENV) ?? DEFAULT_VLM_MODEL,
    toolPrefix: config.toolPrefix ?? DEFAULT_TOOL_PREFIX,
    frameCount: config.frameCount ?? DEFAULT_FRAME_COUNT,
    threshold: config.threshold ?? DEFAULT_THRESHOLD,
    saveToFile: config.saveToFile ?? true,
    storeDir: config.storeDir ?? env(TAG_STORE_DIR_ENV) ?? './tag-jobs',
    maxConcurrent: config.maxConcurrent ?? 2,
    vlmTimeoutMs: config.vlmTimeoutMs ?? 300_000,
    defaultWaitMs: config.defaultWaitMs ?? 0,
    maxWaitMs: config.maxWaitMs ?? 280_000,
    watcherPollMs: config.watcherPollMs ?? 10_000,
    ffmpegPath: config.ffmpegPath ?? 'ffmpeg',
    ffprobePath: config.ffprobePath ?? 'ffprobe',
  }
}

export function createService(config: ResolvedConfig): TagJobService {
  const store = new TagJobStore(join(config.storeDir, 'tag-jobs.json'))
  return new TagJobService({
    store,
    model: config.vlmModel,
    frameCount: config.frameCount,
    threshold: config.threshold,
    saveToFile: config.saveToFile,
    maxConcurrent: config.maxConcurrent,
    vlm: new OpenAiVlmClient({ baseUrl: config.vlmBaseUrl, apiKey: config.vlmApiKey, model: config.vlmModel, timeoutMs: config.vlmTimeoutMs }),
  })
}

// ── Output schemas ─────────────────────────────────────────────────────────

const segmentSchema = {
  type: 'object', additionalProperties: false,
  properties: {
    tag_name: { type: 'string', required: true },
    start_time: { type: 'number', required: true },
    end_time: { type: 'number' },
    confidence: { type: 'number', required: true },
    description: { type: 'string' },
  },
} as const

const tagDetailSchema = {
  type: 'object', additionalProperties: false,
  properties: {
    name: { type: 'string', required: true },
    confidence: { type: 'number', required: true },
    category: { type: 'string' },
  },
} as const

const tagResultSchema = {
  type: 'object', additionalProperties: false,
  properties: {
    video_path: { type: 'string', required: true },
    timestamps: { type: 'array', items: segmentSchema, required: true },
    tags: { type: 'object', additionalProperties: true, required: true },
    tag_details: { type: 'array', items: tagDetailSchema, required: true },
    confidence: { type: 'number', required: true },
    summary: { type: 'string', required: true },
    video_duration: { type: 'number', required: true },
    frame_count: { type: 'integer', required: true },
    model: { type: 'string', required: true },
    mode: { type: 'string', required: true },
  },
} as const

const tagJobResultSchema = {
  type: 'object', additionalProperties: false,
  properties: {
    id: { type: 'string', required: true, description: 'Tag job id for tag_status (recoverable via list_tag_jobs if lost)' },
    state: { type: 'string', enum: ['queued', 'sampling', 'analyzing', 'completed', 'failed', 'cancelled', 'missing'], required: true },
    progress: { type: 'number', required: true, description: '0..1' },
    stage: { type: 'string' },
    title: { type: 'string', required: true },
    videoPath: { type: 'string', required: true },
    result: tagResultSchema,
    outputPath: { type: 'string' },
    error: { type: 'string' },
    createdAt: { type: 'string', required: true },
    updatedAt: { type: 'string', required: true },
  },
} as const

const pendingTagSchema = {
  type: 'object', additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    title: { type: 'string', required: true },
    state: { type: 'string', enum: ['queued', 'sampling', 'analyzing'], required: true },
    progress: { type: 'number', required: true },
    stage: { type: 'string' },
    createdAt: { type: 'string', required: true },
    updatedAt: { type: 'string', required: true },
    ageMs: { type: 'integer', required: true },
    error: { type: 'string' },
  },
} as const

const pendingListSchema = {
  type: 'object', additionalProperties: false,
  properties: { pending: { type: 'array', items: pendingTagSchema, required: true } },
} as const

// ── Rendering ──────────────────────────────────────────────────────────────

export function formatSeconds(sec: number): string {
  const s = Math.max(0, Math.floor(sec))
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60
  const p = (n: number) => String(n).padStart(2, '0')
  return h > 0 ? `${h}:${p(m)}:${p(r)}` : `${m}:${p(r)}`
}

export function formatTagJob(value: TagJobResult, statusTool: string, listTool: string): string {
  const lines = [`${value.id}: ${value.state} (${Math.round(value.progress * 100)}%)${value.stage ? ` — ${value.stage}` : ''} "${value.title}"`]
  if (value.result) {
    const r = value.result
    lines.push(`Duration ${formatSeconds(r.video_duration)} · ${r.frame_count} frames · model ${r.model} · confidence ${r.confidence.toFixed(2)}`)
    if (r.summary) lines.push(`Summary: ${r.summary}`)
    const tags = Object.entries(r.tags).sort((a, b) => b[1] - a[1])
    if (tags.length > 0) lines.push(`Tags: ${tags.map(([k, v]) => `${k} (${v.toFixed(2)})`).join(', ')}`)
    if (r.timestamps.length > 0) {
      lines.push(`Segments (${r.timestamps.length}):`)
      for (const seg of r.timestamps.slice(0, 20)) {
        lines.push(`- [${formatSeconds(seg.start_time)}${seg.end_time !== undefined ? `–${formatSeconds(seg.end_time)}` : '+'}] ${seg.tag_name} (${seg.confidence.toFixed(2)})${seg.description ? ` — ${seg.description}` : ''}`)
      }
      if (r.timestamps.length > 20) lines.push(`…and ${r.timestamps.length - 20} more (full list in the result payload / .AI.json)`)
    }
    if (value.outputPath) lines.push(`Saved: ${value.outputPath}`)
  }
  if (value.error !== undefined) lines.push(`error: ${value.error}`)
  if (value.state === 'queued' || value.state === 'sampling' || value.state === 'analyzing') {
    lines.push(`Tagging runs in the background. Do not call ${statusTool} in a loop; the host will wake this session when the job completes. Use ${statusTool} only for an on-demand check.`)
    lines.push(`If this id is lost (compaction or long context), call ${listTool} to rediscover this session's pending tag jobs without the exact id.`)
  }
  return lines.join('\n')
}

export function formatPendingTags(value: PendingTagList, statusTool: string): string {
  if (value.pending.length === 0) return 'No pending tag jobs. If a job was started but is not listed, it is already terminal (completed/failed/cancelled) — poll its id directly to replay the result.'
  const lines = [`${value.pending.length} pending tag job(s) for this session (newest first):`]
  for (const item of value.pending) {
    const age = item.ageMs > 60_000 ? `${Math.round(item.ageMs / 60_000)}m ago` : `${Math.round(item.ageMs / 1000)}s ago`
    lines.push(`- ${item.id}: "${item.title}" ${item.state} (${Math.round(item.progress * 100)}%)${item.stage ? ` — ${item.stage}` : ''} — started ${age}`)
  }
  lines.push(`Poll the one you mean with ${statusTool} (id "<id>" above). When several are pending, pick by title — never guess.`)
  return lines.join('\n')
}

// ── Tools ──────────────────────────────────────────────────────────────────

function invalid(message: string): never {
  throw new TagError(message, 'TAG_INVALID_REQUEST', { permanent: true })
}

export function sessionIdOf(exec: { agent?: { id?: unknown } }): string | undefined {
  const id = exec.agent?.id
  if (id === undefined || id === null) return undefined
  const text = String(id)
  return text !== '' ? text : undefined
}

export function createTools(service: TagJobService, config: ResolvedConfig): [ToolDefinition, ToolDefinition, ToolDefinition, ToolDefinition] {
  const submitName = `${config.toolPrefix}_video`
  const statusName = `${config.toolPrefix}_status`
  const listName = `list_${config.toolPrefix}_jobs`
  const cancelName = `cancel_${config.toolPrefix}_job`

  const submit = defineTool({
    name: submitName,
    description: [
      'Tag a local video file with a vision-language model: sample frames uniformly, then extract content tags (with per-tag confidence), timestamped segments, an overall confidence score, and a summary — the same analysis haven-cli runs in its pipeline. Long-running: returns a job id immediately; wire the result into cataloging/pinning when it completes.',
      'Pass a local `path` to an existing video file (e.g. one returned by download_file). Optional `mode`: "comprehensive" (tags + segments, default), "timestamps" only, or "tags" only. Optional `frameCount` (1-100, default configured, haven uses 20) and `waitMs` inline-wait budget (default configured, max configured; 0 returns right after submit).',
      `Background jobs wake this session on completion when the host supports it; otherwise poll ${statusName}.`,
      `If you ever lose the handle (compaction, long context), call ${listName} to rediscover this session's pending tag jobs without the exact id — never guess or respell it.`,
      'Resubmitting the same path+mode+frameCount+model while a job is pending (or after it completed) returns the existing job instead of tagging twice.',
    ].join(' '),
    parameters: {
      path: { type: 'string', required: true, description: 'Local path to the video file to tag' },
      title: { type: 'string', description: 'Display title for the job (defaults to the file name)' },
      mode: { type: 'string', enum: TAG_MODES, description: '"comprehensive" (tags+segments, default), "timestamps", or "tags"' },
      frameCount: { type: 'integer', description: `Frames to sample (1-100, default ${config.frameCount})` },
      waitMs: { type: 'integer', description: `Inline wait budget in ms (default ${config.defaultWaitMs}, max ${config.maxWaitMs}; 0 returns after submit)` },
    },
    output: {
      schema: tagJobResultSchema,
      render: (_args, value) => [{ type: 'text', text: formatTagJob(value as TagJobResult, statusName, listName) }],
      presentationMeta: (_args, value) => { const r = value as TagJobResult; return { state: r.state, tags: r.result ? Object.keys(r.result.tags).length : 0 } },
    },
    timeoutMs: config.maxWaitMs + 60_000,
    presentCall: args => ({ card: 'generic', title: `Tag video ${(args as { path?: string }).path ?? ''}`, kind: 'execute' }),
    async execute(args, exec) {
      const input = args as { path?: string; title?: string; mode?: TagMode; frameCount?: number; waitMs?: number }
      if (!input.path || input.path.trim() === '') invalid('path must not be empty (local path to an existing video file)')
      if (input.mode !== undefined && !(TAG_MODES as readonly string[]).includes(input.mode)) invalid(`mode must be one of ${TAG_MODES.join(', ')}`)
      if (input.frameCount !== undefined && (!Number.isInteger(input.frameCount) || input.frameCount < 1 || input.frameCount > 100)) invalid('frameCount must be an integer between 1 and 100')
      if (input.waitMs !== undefined && (!Number.isInteger(input.waitMs) || input.waitMs < 0)) invalid('waitMs must be a non-negative integer')
      console.log(`[${submitName}] called path=${input.path} mode=${input.mode ?? 'comprehensive'}`)
      const result = await service.submit(
        {
          path: input.path,
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.mode !== undefined ? { mode: input.mode } : {}),
          ...(input.frameCount !== undefined ? { frameCount: input.frameCount } : {}),
          waitMs: Math.min(input.waitMs ?? config.defaultWaitMs, config.maxWaitMs),
        },
        exec.signal,
        sessionIdOf(exec),
      )
      console.log(`[${submitName}] done id=${result.id} state=${result.state}`)
      return result
    },
  })

  const status = defineTool({
    name: statusName,
    description: `Check on a tagging job started by ${submitName}. Completed jobs return the full result: tags with confidence, timestamped segments, overall confidence, summary, and the .AI.json path. Handles persist across restarts; terminal states replay their stored result. Job ids are session-scoped: another session's id reports as unknown. If you lost your id, call ${listName} instead of guessing it.`,
    parameters: {
      id: { type: 'string', required: true, description: `Tag job id returned by ${submitName} (or ${listName})` },
    },
    output: {
      schema: tagJobResultSchema,
      render: (_args, value) => [{ type: 'text', text: formatTagJob(value as TagJobResult, statusName, listName) }],
    },
    timeoutMs: 60_000,
    isConcurrencySafe: () => true,
    presentCall: args => ({ card: 'generic', title: `Tag job status ${(args as { id?: string }).id ?? ''}`, kind: 'read' }),
    async execute(args, exec) {
      const handle = (args as { id?: string }).id ?? ''
      if (handle === '') invalid('id must not be empty (use the id returned by tag_video, or list_tag_jobs to find it)')
      const result = await service.status(handle, sessionIdOf(exec))
      console.log(`[${statusName}] id=${handle} state=${result.state} progress=${result.progress}`)
      return result
    },
  })

  const pending = defineTool({
    name: listName,
    description: `Rediscover pending tag jobs owned by THIS session without the exact id. Call this when you lost a job id (compaction, long context, restart), when a turn was cancelled, or when you are unsure what is still tagging. Returns every non-terminal (queued/sampling/analyzing) job for this session, newest first. Terminal jobs are never listed. Poll the matching job with ${statusName}. When several are pending, pick by title — never guess. Another session's jobs are never listed.`,
    parameters: {},
    output: {
      schema: pendingListSchema,
      render: (_args, value) => [{ type: 'text', text: formatPendingTags(value as PendingTagList, statusName) }],
      presentationMeta: (_args, value) => ({ pending: (value as PendingTagList).pending.length }),
    },
    timeoutMs: 60_000,
    isConcurrencySafe: () => true,
    presentCall: () => ({ card: 'generic', title: 'Pending tag jobs', kind: 'read' }),
    async execute(_args, exec) {
      const list = await service.pending(sessionIdOf(exec))
      console.log(`[${listName}] pending=${list.pending.length}`)
      return list
    },
  })

  const cancel = defineTool({
    name: cancelName,
    description: `Cancel a pending tagging job started by ${submitName}. Aborts frame sampling / the VLM request and marks the job cancelled (terminal, replayable via ${statusName}). Completed/failed jobs are returned unchanged.`,
    parameters: {
      id: { type: 'string', required: true, description: `Tag job id returned by ${submitName} (or ${listName})` },
    },
    output: {
      schema: tagJobResultSchema,
      render: (_args, value) => [{ type: 'text', text: formatTagJob(value as TagJobResult, statusName, listName) }],
    },
    timeoutMs: 60_000,
    presentCall: args => ({ card: 'generic', title: `Cancel tag job ${(args as { id?: string }).id ?? ''}`, kind: 'execute' }),
    async execute(args, exec) {
      const handle = (args as { id?: string }).id ?? ''
      if (handle === '') invalid('id must not be empty')
      const result = await service.cancel(handle, sessionIdOf(exec))
      console.log(`[${cancelName}] id=${handle} state=${result.state}`)
      return result
    },
  })

  return [submit, status, pending, cancel]
}

// ── Watcher (push) ─────────────────────────────────────────────────────────

export function startWatcher(ctx: Context, service: TagJobService, resolved: ResolvedConfig): { stop(): void } | undefined {
  if (resolved.watcherPollMs <= 0) {
    console.log('[tool-tag] completion watcher disabled (watcherPollMs=0); pull (status/list) carries all work')
    return undefined
  }
  const get = (name: string): unknown => {
    try {
      const reflected = (ctx as unknown as { reflect?: { get?: (n: string) => unknown } }).reflect?.get?.(name)
      if (reflected !== undefined && reflected !== null) return reflected
      return (ctx as unknown as { get?: (n: string) => unknown }).get?.(name)
    } catch { return undefined }
  }
  const agents = get('agents') as { get: (id: string) => { followup?: (msg: unknown) => unknown } | undefined } | undefined
  if (agents === undefined || agents === null || typeof agents.get !== 'function') {
    console.log('[tool-tag] completion watcher off (no agents seam); pull (status/list) carries all work')
    return undefined
  }
  const wake = async (sessionId: string, text: string): Promise<void> => {
    const agent = agents.get(sessionId) as { followup?: (msg: unknown) => unknown } | undefined
    if (agent === undefined || typeof agent.followup !== 'function') return
    let message: unknown
    const llm = get('llm') as { createUserMessage?: (input: { content: unknown; source: unknown }) => unknown } | undefined
    if (llm !== undefined && typeof llm.createUserMessage === 'function') {
      message = llm.createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
    } else {
      try {
        const mod = (await import('@deepseek-ai/dsh-llm')) as { createUserMessage?: (input: { content: unknown; source: unknown }) => unknown }
        if (typeof mod.createUserMessage !== 'function') throw new Error('dsh-llm has no createUserMessage')
        message = mod.createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
      } catch (error) {
        console.error(`[tool-tag] cannot wake session ${sessionId} (no llm seam): ${error instanceof Error ? error.message : String(error)}`)
        return
      }
    }
    await agent.followup(message)
  }
  void import('./watcher.ts').then(({ PendingTagWatcher }) => {
    const watcher = new PendingTagWatcher(service, wake, { pollMs: resolved.watcherPollMs })
    watcher.start()
    try {
      const on = (ctx as unknown as { on?: (name: string, fn: (...args: never[]) => unknown) => void }).on?.bind(ctx)
      if (typeof on === 'function') {
        on('agent/created', (payload: unknown) => {
          const id = (payload as { agent?: { id?: unknown } } | undefined)?.agent?.id
          if (id === undefined || id === null) return undefined
          return watcher.wakeRecentTerminals(String(id))
        })
      }
    } catch (error) {
      console.warn(`[tool-tag] no agent/created seam; resume re-injection off: ${error instanceof Error ? error.message : String(error)}`)
    }
  }).catch((error: unknown) => {
    console.error(`[tool-tag] completion watcher failed to start: ${error instanceof Error ? error.message : String(error)}`)
  })
  return undefined
}

// ── apply ──────────────────────────────────────────────────────────────────

export function apply(ctx: Context, config: Config): void {
  const environment = launchEnvironmentOf(ctx)
  const resolved = resolveConfig(config, (varName) => {
    const value = environment.get(varName)?.value
    return value !== undefined && value !== '' ? value : undefined
  })
  const service = createService(resolved)
  void service.recoverInterrupted().then(n => {
    if (n > 0) console.warn(`[tool-tag] marked ${n} interrupted tag job(s) failed on boot (resubmit to retry)`)
  }).catch(error => console.error(`[tool-tag] boot recovery failed: ${error instanceof Error ? error.message : String(error)}`))
  for (const tool of createTools(service, resolved)) ctx.tools.register(tool)
  void startWatcher(ctx, service, resolved)
}
