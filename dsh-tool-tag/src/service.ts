/**
 * TagJobService: long-running video-tagging jobs over the VLM seam.
 *
 * Jobs run detached in-process (`submit` returns immediately unless a
 * `waitMs` budget is given), persist to {@link TagJobStore}, and are
 * session-scoped like dsh-tool-download. A restart mid-job marks the
 * record `failed` (interrupted) rather than silently losing it — the
 * file was never analyzed to completion, and resubmitting is safe
 * (content-key dedup only matches live/completed records).
 *
 * @module dsh-tool-tag/service
 */
import { createHash, randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { basename, resolve } from 'node:path'
import { TagError } from './errors.ts'
import { FfmpegFrameExtractor, uniformTimestamps } from './frames.ts'
import type { FrameExtractor } from './frames.ts'
import { overallConfidence, parseAnalysis } from './parsing.ts'
import { buildPrompt } from './prompts.ts'
import { TagJobStore } from './store.ts'
import { isTerminalState } from './types.ts'
import type { StoredTagJob, TagJobResult, TagMode, TagResult, PendingTagList } from './types.ts'
import type { VlmClient } from './vlm.ts'

export interface TagServiceOptions {
  store: TagJobStore
  extractor?: FrameExtractor
  vlm?: VlmClient
  model: string
  frameCount?: number
  threshold?: number
  saveToFile?: boolean
  /** Concurrency cap for in-process jobs. Default 2. */
  maxConcurrent?: number
  pollIntervalMs?: number
}

export interface SubmitTagInput {
  path: string
  title?: string
  mode?: TagMode
  frameCount?: number
  waitMs?: number
}

const VIDEO_EXTS = new Set(['.mp4', '.mkv', '.mov', '.webm', '.avi', '.m4v', '.ts', '.mpg', '.mpeg', '.wmv'])

export function contentKeyFor(absPath: string, mode: TagMode, frameCount: number, model: string): string {
  return createHash('sha256').update(`${absPath}\n${mode}\n${frameCount}\n${model}`).digest('hex')
}
export function newJobId(): string { return `tag_${randomBytes(6).toString('hex')}` }

export class TagJobService {
  private readonly extractor: FrameExtractor
  private readonly vlm: VlmClient | undefined
  private readonly frameCount: number
  private readonly threshold: number
  private readonly saveToFile: boolean
  private readonly maxConcurrent: number
  private readonly pollIntervalMs: number
  private readonly running = new Map<string, AbortController>()
  private inFlight = 0
  private readonly queue: Array<() => void> = []

  constructor(private readonly opts: TagServiceOptions) {
    this.extractor = opts.extractor ?? new FfmpegFrameExtractor()
    this.vlm = opts.vlm
    this.frameCount = opts.frameCount ?? 20
    this.threshold = opts.threshold ?? 0.5
    this.saveToFile = opts.saveToFile ?? true
    this.maxConcurrent = Math.max(1, opts.maxConcurrent ?? 2)
    this.pollIntervalMs = opts.pollIntervalMs ?? 1000
  }

  /** Fail records left non-terminal by a previous process (called once at boot). */
  async recoverInterrupted(): Promise<number> {
    let n = 0
    for (const r of await this.opts.store.all()) {
      if (isTerminalState(r.state) || this.running.has(r.id)) continue
      await this.persist({ ...r, state: 'failed', error: 'interrupted by host restart before completion; resubmit to retry', updatedAt: new Date().toISOString(), finishedAt: new Date().toISOString() })
      n++
    }
    return n
  }

  async submit(input: SubmitTagInput, signal?: AbortSignal, ownerSessionId?: string): Promise<TagJobResult> {
    if (this.vlm === undefined) {
      throw new TagError('no VLM configured: set vlmBaseUrl/vlmApiKey/vlmModel (or $VLM_BASE_URL/$VLM_API_KEY/$VLM_MODEL)', 'TAG_NOT_CONFIGURED', { permanent: true })
    }
    const abs = resolve(input.path)
    const ext = abs.slice(abs.lastIndexOf('.')).toLowerCase()
    if (!VIDEO_EXTS.has(ext)) {
      throw new TagError(`not a video file (${ext || 'no extension'}): ${basename(abs)}`, 'TAG_INVALID_REQUEST', { permanent: true })
    }
    try { await fs.access(abs) } catch {
      throw new TagError(`video not found: ${abs}`, 'TAG_INVALID_REQUEST', { permanent: true })
    }
    const mode: TagMode = input.mode ?? 'comprehensive'
    const frameCount = input.frameCount ?? this.frameCount
    if (!Number.isInteger(frameCount) || frameCount < 1 || frameCount > 100) {
      throw new TagError('frameCount must be an integer between 1 and 100', 'TAG_INVALID_REQUEST', { permanent: true })
    }
    const key = contentKeyFor(abs, mode, frameCount, this.opts.model)
    const existing = await this.opts.store.findByContentKey(key)
    if (existing && TagJobStore.ownerPermits(existing, ownerSessionId)) {
      if (input.waitMs) await this.waitFor(existing.id, input.waitMs, signal)
      return this.toResult(await this.refresh(existing.id))
    }
    const now = new Date().toISOString()
    const record: StoredTagJob = {
      id: newJobId(), title: input.title?.trim() || basename(abs), videoPath: abs,
      state: 'queued', progress: 0, stage: 'queued', createdAt: now, updatedAt: now,
      contentKey: key, ...(ownerSessionId !== undefined ? { ownerSessionId } : {}),
    }
    await this.persist(record)
    void this.enqueue(record.id, abs, mode, frameCount)
    if (input.waitMs && input.waitMs > 0) await this.waitFor(record.id, input.waitMs, signal)
    return this.toResult(await this.refresh(record.id))
  }

  async status(id: string, ownerSessionId?: string): Promise<TagJobResult> {
    const record = await this.opts.store.get(id)
    if (!record || !TagJobStore.ownerPermits(record, ownerSessionId)) {
      throw new TagError(`unknown tag job: ${id}`, 'TAG_NOT_FOUND', { permanent: true })
    }
    return this.toResult(await this.refresh(id))
  }

  async cancel(id: string, ownerSessionId?: string): Promise<TagJobResult> {
    const record = await this.opts.store.get(id)
    if (!record || !TagJobStore.ownerPermits(record, ownerSessionId)) {
      throw new TagError(`unknown tag job: ${id}`, 'TAG_NOT_FOUND', { permanent: true })
    }
    if (isTerminalState(record.state)) return this.toResult(record)
    this.running.get(id)?.abort()
    const now = new Date().toISOString()
    const updated = await this.persist({ ...record, state: 'cancelled', stage: 'cancelled', error: 'cancelled by request', updatedAt: now, finishedAt: now })
    return this.toResult(updated)
  }

  async pending(ownerSessionId?: string): Promise<PendingTagList> {
    const now = Date.now()
    const pending = (await this.opts.store.pending(ownerSessionId)).map(r => ({
      id: r.id, title: r.title,
      state: r.state as PendingTagList['pending'][number]['state'],
      progress: r.progress, ...(r.stage !== undefined ? { stage: r.stage } : {}),
      createdAt: r.createdAt, updatedAt: r.updatedAt,
      ageMs: Math.max(0, now - Date.parse(r.createdAt)),
      ...(r.error !== undefined ? { error: r.error } : {}),
    }))
    return { pending }
  }

  async listAllPending(): Promise<StoredTagJob[]> { return this.opts.store.pending(undefined) }
  /** Full stored record (host-side; watcher use). */
  async getStored(id: string): Promise<StoredTagJob | undefined> { return this.opts.store.get(id) }
  async recentTerminalAll(windowMs: number, now?: number): Promise<StoredTagJob[]> {
    return this.opts.store.recentTerminal(undefined, windowMs, now)
  }
  async recentTerminalForSession(sessionId: string, windowMs: number, now?: number): Promise<StoredTagJob[]> {
    return this.opts.store.recentTerminal(sessionId, windowMs, now)
  }

  // ── internals ────────────────────────────────────────────────────────────

  private async persist(record: StoredTagJob): Promise<StoredTagJob> {
    await this.opts.store.put(record)
    return record
  }
  private async refresh(id: string): Promise<StoredTagJob> {
    const r = await this.opts.store.get(id)
    if (!r) throw new TagError(`unknown tag job: ${id}`, 'TAG_NOT_FOUND', { permanent: true })
    return r
  }
  private toResult(r: StoredTagJob): TagJobResult {
    return {
      id: r.id, state: r.state, progress: r.progress, ...(r.stage !== undefined ? { stage: r.stage } : {}),
      title: r.title, videoPath: r.videoPath,
      ...(r.result !== undefined ? { result: r.result } : {}),
      ...(r.outputPath !== undefined ? { outputPath: r.outputPath } : {}),
      ...(r.error !== undefined ? { error: r.error } : {}),
      createdAt: r.createdAt, updatedAt: r.updatedAt,
    }
  }
  private async waitFor(id: string, waitMs: number, signal?: AbortSignal): Promise<void> {
    const deadline = Date.now() + waitMs
    while (Date.now() < deadline) {
      if (signal?.aborted) return
      const r = await this.opts.store.get(id)
      if (!r || isTerminalState(r.state)) return
      await new Promise(res => setTimeout(res, Math.min(this.pollIntervalMs, Math.max(1, deadline - Date.now()))))
    }
  }
  private enqueue(id: string, absPath: string, mode: TagMode, frameCount: number): Promise<void> {
    return new Promise(resolveDone => {
      const start = () => {
        this.inFlight++
        void this.run(id, absPath, mode, frameCount).finally(() => {
          this.inFlight--
          this.running.delete(id)
          const next = this.queue.shift()
          if (next) next()
          resolveDone()
        })
      }
      if (this.inFlight < this.maxConcurrent) start()
      else this.queue.push(start)
    })
  }
  private async patch(id: string, patch: Partial<StoredTagJob>): Promise<void> {
    const r = await this.opts.store.get(id)
    if (!r || isTerminalState(r.state)) return
    await this.persist({ ...r, ...patch, updatedAt: new Date().toISOString() })
  }
  private async run(id: string, absPath: string, mode: TagMode, frameCount: number): Promise<void> {
    const ctrl = new AbortController()
    this.running.set(id, ctrl)
    const signal = ctrl.signal
    try {
      await this.patch(id, { state: 'sampling', stage: 'sampling frames', progress: 0.1, startedAt: new Date().toISOString() })
      const duration = await this.extractor.durationSeconds(absPath, signal)
      const frames = await this.extractor.sample(absPath, uniformTimestamps(duration, frameCount), signal)
      if (signal.aborted) return
      if (frames.length === 0) {
        await this.patch(id, { state: 'failed', stage: 'failed', error: 'no frames could be extracted from this video', finishedAt: new Date().toISOString() })
        return
      }
      await this.patch(id, { state: 'analyzing', stage: 'asking VLM', progress: 0.6 })
      const promptFrames = mode === 'tags' && frames.length > 5
        ? [frames[0]!, frames[Math.floor(frames.length / 4)]!, frames[Math.floor(frames.length / 2)]!, frames[Math.floor(3 * frames.length / 4)]!, frames[frames.length - 1]!]
        : frames
      const reply = await this.vlm!.analyze(buildPrompt(promptFrames, duration, mode), promptFrames, signal)
      if (signal.aborted) return
      const parsed = parseAnalysis(reply, duration, this.threshold)
      await this.patch(id, { stage: 'saving results', progress: 0.8 })
      const result: TagResult = {
        video_path: absPath,
        timestamps: parsed.segments,
        tags: Object.fromEntries(parsed.tags.map(t => [t.name, t.confidence])),
        tag_details: parsed.tags,
        confidence: overallConfidence(parsed.segments, parsed.tags),
        summary: parsed.summary || 'Analysis complete',
        video_duration: duration, frame_count: frames.length, model: this.opts.model, mode,
      }
      let outputPath: string | undefined
      if (this.saveToFile) {
        outputPath = `${absPath}.AI.json`
        await fs.writeFile(outputPath, JSON.stringify(result, null, 2) + '\n', 'utf8')
      }
      const now = new Date().toISOString()
      const r = await this.opts.store.get(id)
      if (!r || isTerminalState(r.state)) return
      await this.persist({ ...r, state: 'completed', stage: 'completed', progress: 1, result, ...(outputPath !== undefined ? { outputPath } : {}), updatedAt: now, finishedAt: now })
    } catch (error) {
      if (signal.aborted) return // cancel() already persisted the terminal record
      const now = new Date().toISOString()
      const message = error instanceof Error ? error.message : String(error)
      const r = await this.opts.store.get(id)
      if (r && !isTerminalState(r.state)) {
        await this.persist({ ...r, state: 'failed', stage: 'failed', error: message.slice(0, 500), updatedAt: now, finishedAt: now })
      }
    }
  }
}
