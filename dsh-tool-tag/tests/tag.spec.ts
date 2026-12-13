import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { checkSessionLog } from '@deepseek-ai/dsh-session'
import type { SessionHeader, SessionId } from '@deepseek-ai/dsh-session'
import type { SessionData, SessionDataCreateOptions, SessionDataReadOptions, SessionDataWriteOptions } from '@deepseek-ai/dsh-session-data'
import { ArraySessionData, SessionDataService } from '@deepseek-ai/dsh-session-data'
import SessionProjectionRegistryPlugin from '@deepseek-ai/dsh-session-projection'
import SystemPromptPlugin from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import ToolRuntimePlugin from '@deepseek-ai/dsh-tools'
import * as TagPlugin from '../src/index.ts'
import { parseAnalysis, uniformTimestamps, resolveConfig, TagJobService, TagJobStore, PendingTagWatcher } from '../src/index.ts'
import type { FrameExtractor, SampledFrame, VlmClient } from '../src/index.ts'

const MODEL_REPLY = JSON.stringify({
  segments: [
    { tag_name: 'introduction', start_time: 0, end_time: 10, confidence: 0.9, description: 'Opening' },
    { tag_name: 'introduction', start_time: 10.5, end_time: 20, confidence: 0.8 },
    { tag_name: 'action_sequence', start_time: 20, end_time: 999, confidence: 0.3 },
  ],
  tags: [
    { name: 'drama', confidence: 0.95, category: 'genre' },
    { name: 'indoor', confidence: 0.7, category: 'setting' },
    { name: 'weak', confidence: 0.2, category: 'mood' },
  ],
  summary: 'A short drama scene.',
})

class FakeExtractor implements FrameExtractor {
  constructor(private readonly duration = 100) {}
  async durationSeconds(): Promise<number> { return this.duration }
  async sample(_p: string, ts: readonly number[]): Promise<SampledFrame[]> {
    return ts.map(t => ({ timestamp: t, jpeg: Buffer.from([0xff, 0xd8, 0xff]) }))
  }
}
class FakeVlm implements VlmClient {
  calls = 0
  constructor(private readonly reply: string = MODEL_REPLY) {}
  async analyze(): Promise<string> { this.calls++; return this.reply }
}

async function tempVideo(): Promise<{ dir: string; path: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-tag-'))
  const path = join(dir, 'clip.mp4')
  await writeFile(path, Buffer.from('fake-video-bytes'))
  return { dir, path }
}
function makeService(dir: string, vlm: VlmClient = new FakeVlm(), extractor: FrameExtractor = new FakeExtractor()) {
  return new TagJobService({
    store: new TagJobStore(join(dir, 'store', 'tag-jobs.json')),
    extractor, vlm, model: 'test-vlm',
  })
}
async function waitTerminal(svc: TagJobService, id: string, owner?: string) {
  for (let i = 0; i < 200; i++) {
    const r = await svc.status(id, owner)
    if (['completed', 'failed', 'cancelled', 'missing'].includes(r.state)) return r
    await new Promise(res => setTimeout(res, 10))
  }
  throw new Error('job never terminated')
}

// ── unit: sampling + parsing ───────────────────────────────────────────────

describe('uniformTimestamps', () => {
  it('skips 5% head/tail and centers frames', () => {
    const ts = uniformTimestamps(100, 2)
    expect(ts).toHaveLength(2)
    expect(ts[0]).toBeCloseTo(27.5)
    expect(ts[1]).toBeCloseTo(72.5)
  })
  it('single frame is midpoint; bad duration is empty', () => {
    expect(uniformTimestamps(100, 1)).toEqual([50])
    expect(uniformTimestamps(0, 5)).toEqual([])
  })
})

describe('parseAnalysis', () => {
  it('filters by threshold, clamps times, merges adjacent same-tag segments', () => {
    const p = parseAnalysis(MODEL_REPLY, 100, 0.5)
    expect(p.segments).toHaveLength(1)
    expect(p.segments[0]!.tag_name).toBe('introduction')
    expect(p.segments[0]!.end_time).toBe(20)
    expect(p.tags.map(t => t.name)).toEqual(['drama', 'indoor'])
    expect(p.summary).toContain('drama')
  })
  it('tolerates fenced JSON and dict-shaped tags', () => {
    const p = parseAnalysis('```json\n{"segments":[],"tags":{"comedy":0.9},"summary":"x"}\n```', 10, 0.5)
    expect(p.tags).toEqual([{ name: 'comedy', confidence: 0.9 }])
  })
})

// ── service ────────────────────────────────────────────────────────────────

describe('TagJobService', () => {
  let dir: string, video: string
  afterEach(async () => { if (dir) await rm(dir, { recursive: true, force: true }) })

  it('runs to completion and writes .AI.json', async () => {
    ({ dir, path: video } = await tempVideo())
    const svc = makeService(dir)
    const submitted = await svc.submit({ path: video }, undefined, 's1')
    expect(submitted.state).toBe('queued')
    const done = await waitTerminal(svc, submitted.id, 's1')
    expect(done.state).toBe('completed')
    expect(done.progress).toBe(1)
    expect(done.result!.tags).toEqual({ drama: 0.95, indoor: 0.7 })
    expect(done.result!.timestamps).toHaveLength(1)
    expect(done.result!.confidence).toBeGreaterThan(0)
    expect(done.outputPath).toBe(`${video}.AI.json`)
    const onDisk = JSON.parse(await readFile(`${video}.AI.json`, 'utf8'))
    expect(onDisk.model).toBe('test-vlm')
  })

  it('dedups resubmits of the same job (no second VLM call)', async () => {
    ({ dir, path: video } = await tempVideo())
    const vlm = new FakeVlm()
    const svc = makeService(dir, vlm)
    const a = await svc.submit({ path: video }, undefined, 's1')
    await waitTerminal(svc, a.id, 's1')
    const b = await svc.submit({ path: video }, undefined, 's1')
    expect(b.id).toBe(a.id)
    expect(b.state).toBe('completed')
    expect(vlm.calls).toBe(1)
  })

  it('is session-scoped: other sessions cannot poll, cancel, or list it', async () => {
    ({ dir, path: video } = await tempVideo())
    const svc = makeService(dir)
    const a = await svc.submit({ path: video }, undefined, 'owner')
    await expect(svc.status(a.id, 'intruder')).rejects.toMatchObject({ code: 'TAG_NOT_FOUND' })
    await expect(svc.cancel(a.id, 'intruder')).rejects.toMatchObject({ code: 'TAG_NOT_FOUND' })
    expect((await svc.pending('intruder')).pending).toEqual([])
    await waitTerminal(svc, a.id, 'owner')
  })

  it('cancels a running job and keeps it terminal', async () => {
    ({ dir, path: video } = await tempVideo())
    const slow: VlmClient = { analyze: (_p, _f, signal) => new Promise((res, rej) => {
      const t = setTimeout(() => res(MODEL_REPLY), 5000)
      signal?.addEventListener('abort', () => { clearTimeout(t); rej(new Error('aborted')) }, { once: true })
    }) }
    const svc = makeService(dir, slow)
    const a = await svc.submit({ path: video }, undefined, 's1')
    const cancelled = await svc.cancel(a.id, 's1')
    expect(cancelled.state).toBe('cancelled')
    const later = await waitTerminal(svc, a.id, 's1')
    expect(later.state).toBe('cancelled')
  })

  it('rejects missing and non-video paths', async () => {
    ({ dir, path: video } = await tempVideo())
    const svc = makeService(dir)
    await expect(svc.submit({ path: join(dir, 'nope.mp4') })).rejects.toMatchObject({ code: 'TAG_INVALID_REQUEST' })
    const txt = join(dir, 'notes.txt'); await writeFile(txt, 'hi')
    await expect(svc.submit({ path: txt })).rejects.toMatchObject({ code: 'TAG_INVALID_REQUEST' })
    void video
  })

  it('records VLM failures as failed (visible, not retried)', async () => {
    ({ dir, path: video } = await tempVideo())
    const boom: VlmClient = { analyze: async () => { throw new Error('endpoint down') } }
    const svc = makeService(dir, boom)
    const a = await svc.submit({ path: video }, undefined, 's1')
    const done = await waitTerminal(svc, a.id, 's1')
    expect(done.state).toBe('failed')
    expect(done.error).toContain('endpoint down')
  })

  it('marks interrupted jobs failed on recoverInterrupted', async () => {
    ({ dir, path: video } = await tempVideo())
    const store = new TagJobStore(join(dir, 'store', 'tag-jobs.json'))
    const now = new Date().toISOString()
    await store.put({
      id: 'tag_interrupted1', title: 'clip.mp4', videoPath: video, state: 'analyzing',
      progress: 0.6, createdAt: now, updatedAt: now, ownerSessionId: 's1',
    })
    const svc = makeService(dir)
    expect(await svc.recoverInterrupted()).toBe(1)
    const after = await svc.status('tag_interrupted1', 's1')
    expect(after.state).toBe('failed')
    expect(after.error).toContain('interrupted')
  })
})

// ── watcher ────────────────────────────────────────────────────────────────

describe('PendingTagWatcher', () => {
  it('wakes the owner once on completion', async () => {
    const { dir, path } = await tempVideo()
    try {
      const svc = makeService(dir)
      const a = await svc.submit({ path }, undefined, 'sess-1')
      const wakes: string[] = []
      const watcher = new PendingTagWatcher(svc, async (sid, text) => { wakes.push(`${sid}:${text}`) })
      await waitTerminal(svc, a.id, 'sess-1')
      await watcher.tick()
      await watcher.tick()
      expect(wakes).toHaveLength(1)
      expect(wakes[0]).toContain('sess-1')
      expect(wakes[0]).toContain('completed')
      expect(wakes[0]).toContain('drama')
    } finally { await rm(dir, { recursive: true, force: true }) }
  })
})

// ── config ─────────────────────────────────────────────────────────────────

describe('resolveConfig', () => {
  it('applies haven defaults and env fallbacks', () => {
    const c = resolveConfig({}, (n) => n === 'VLM_MODEL' ? 'env-model' : undefined)
    expect(c.vlmModel).toBe('env-model')
    expect(c.frameCount).toBe(20)
    expect(c.threshold).toBe(0.5)
    expect(c.toolPrefix).toBe('tag')
  })
})

// ── HTTP VLM client (real fake server) ─────────────────────────────────────

describe('OpenAiVlmClient over HTTP', () => {
  let server: Server, baseUrl: string, seenAuth: string | undefined, seenBody: any
  beforeAll(async () => {
    server = createServer((req, res) => {
      seenAuth = req.headers.authorization
      let data = ''
      req.on('data', d => { data += d })
      req.on('end', () => {
        seenBody = JSON.parse(data)
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ choices: [{ message: { content: MODEL_REPLY } }] }))
      })
    })
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`
  })
  afterAll(async () => { await new Promise<void>(r => server.close(() => r())) })

  it('posts chat/completions with image parts and bearer key', async () => {
    const { OpenAiVlmClient } = await import('../src/index.ts')
    const client = new OpenAiVlmClient({ baseUrl, apiKey: 'secret-key', model: 'm1' })
    const out = await client.analyze('prompt', [{ timestamp: 1, jpeg: Buffer.from([1, 2]) }])
    expect(out).toContain('drama')
    expect(seenAuth).toBe('Bearer secret-key')
    expect(seenBody.model).toBe('m1')
    expect(seenBody.messages[0].content[1].image_url.url).toContain('data:image/jpeg;base64,')
  })
})

// ── real ffmpeg smoke test ─────────────────────────────────────────────────

const hasFfmpeg = spawnSync('ffprobe', ['-version']).status === 0
describe.skipIf(!hasFfmpeg)('real ffmpeg pipeline', () => {
  it('tags a generated test video end-to-end (fake VLM)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-tag-ff-'))
    const path = join(dir, 'gen.mp4')
    try {
      const gen = spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=2:size=320x240:rate=10', path])
      expect(gen.status).toBe(0)
      const { FfmpegFrameExtractor } = await import('../src/index.ts')
      const svc = new TagJobService({
        store: new TagJobStore(join(dir, 'tag-jobs.json')),
        extractor: new FfmpegFrameExtractor(), vlm: new FakeVlm(), model: 'test-vlm',
      })
      const a = await svc.submit({ path, frameCount: 3 }, undefined, 's1')
      const done = await waitTerminal(svc, a.id, 's1')
      expect(done.state).toBe('completed')
      expect(done.result!.frame_count).toBeGreaterThan(0)
      expect(done.result!.video_duration).toBeGreaterThan(0)
    } finally { await rm(dir, { recursive: true, force: true }) }
  })
})

// ── cordis mount ───────────────────────────────────────────────────────────

class MemorySessionData extends SessionDataService {
  protected async createData(header: SessionHeader, options: SessionDataCreateOptions): Promise<SessionData> {
    return new ArraySessionData(checkSessionLog(header.id, header, options.seed, options.inheritedEventCount, 'snapshot'), this)
  }
  async open(_id: SessionId, _options: SessionDataWriteOptions | SessionDataReadOptions): Promise<never> {
    throw new Error('memory session data: open unsupported')
  }
}

describe.skipIf(!hasFfmpeg)('cordis mount', () => {
  let server: Server, baseUrl: string
  beforeAll(async () => {
    server = createServer((req, res) => {
      req.on('data', () => undefined)
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ choices: [{ message: { content: MODEL_REPLY } }] }))
      })
    })
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`
  })
  afterAll(async () => { await new Promise<void>(r => server.close(() => r())) })

  it('registers the four tools and runs a job to completion', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-tag-mount-'))
    const path = join(dir, 'gen.mp4')
    const ctx = new Context()
    try {
      const gen = spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=2:size=320x240:rate=10', path])
      expect(gen.status).toBe(0)
      await ctx.plugin(MemorySessionData)
      await ctx.plugin(SessionProjectionRegistryPlugin)
      await ctx.plugin(SystemPromptPlugin)
      await ctx.plugin(ToolRuntimePlugin)
      await ctx.plugin(NativeToolRegistry)
      await ctx.plugin(TagPlugin, { storeDir: dir, watcherPollMs: 0, vlmBaseUrl: baseUrl, vlmModel: 'test-vlm' } as TagPlugin.Config)
      let n = 0
      const call = async (toolName: string, args: unknown) => {
        const batch = await ctx.tools.execute({
          signal: new AbortController().signal,
          calls: [{ type: 'tool-call', id: ToolCallId(`c${String(++n)}`), name: toolName, arguments: JSON.stringify(args) }],
        })
        return batch.results[0]!.result
      }
      const textOf = (r: { content: readonly { type: string; text?: string }[] }) => r.content.map(b => b.text ?? '').join('')
      const submitted = textOf(await call('tag_video', { path, waitMs: 0 }))
      const id = /tag_[0-9a-f]+/.exec(submitted)?.[0]
      expect(id).toBeDefined()
      expect(submitted).toContain('tag_status')
      // Poll to completion through the tool surface.
      let statusText = ''
      for (let i = 0; i < 100; i++) {
        statusText = textOf(await call('tag_status', { id }))
        if (statusText.startsWith(`${id}: completed`)) break
        await new Promise(res => setTimeout(res, 100))
      }
      expect(statusText).toContain('completed')
      expect(statusText).toContain('drama')
      const listed = textOf(await call('list_tag_jobs', {}))
      expect(listed).toContain('No pending tag jobs')
      const unknown = await call('tag_status', { id: 'tag_deadbeefdead' })
      expect(unknown.isError).toBe(true)
      expect(textOf(unknown)).toContain('unknown tag job')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
