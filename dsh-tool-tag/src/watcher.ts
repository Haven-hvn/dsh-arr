/**
 * Host-driven completion watcher (push path), ported from
 * dsh-tool-download/watcher.ts: scans pending tag jobs, wakes the owning
 * session on terminal transitions, and re-injects results completed
 * while a session was away (`agent/created`). Pull works without it.
 *
 * @module dsh-tool-tag/watcher
 */
import type { TagJobService } from './service.ts'
import { isTerminalState } from './types.ts'
import type { StoredTagJob } from './types.ts'

export type WakeAgent = (sessionId: string, text: string) => void | Promise<void>
export const RECENT_TERMINAL_WINDOW_MS = 6 * 60 * 60 * 1000

export interface PendingTagWatcherOptions {
  pollMs?: number
  recentWindowMs?: number
  dedupMs?: number
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (handle: unknown) => void
}

export function wakeText(record: StoredTagJob): string {
  if (record.state === 'completed') {
    const tags = record.result ? Object.entries(record.result.tags).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k]) => k).join(', ') : ''
    return [
      `Your background video tagging "${record.title}" (id ${record.id}) completed.`,
      record.result?.summary ? `Summary: ${record.result.summary}` : '',
      tags ? `Top tags: ${tags}` : '',
      record.outputPath ? `Results written to ${record.outputPath} (also via tag_status id "${record.id}").` : `Poll tag_status with id "${record.id}" for the full result.`,
    ].filter(Boolean).join('\n')
  }
  return `Your background video tagging "${record.title}" (id ${record.id}) ${record.state}: ${record.error ?? 'failed'}. Poll tag_status with id "${record.id}" for details, or re-submit.`
}

export class PendingTagWatcher {
  private timer: unknown
  private ticking = false
  private stopped = false
  private readonly pollMs: number
  private readonly recentWindowMs: number
  private readonly dedupMs: number
  private readonly nowFn: () => number
  private readonly setTimerFn: (fn: () => void, ms: number) => unknown
  private readonly clearTimerFn: (h: unknown) => void
  private readonly woken = new Map<string, number>()

  constructor(private readonly service: TagJobService, private readonly wake: WakeAgent, options: PendingTagWatcherOptions = {}) {
    this.pollMs = options.pollMs ?? 10_000
    this.recentWindowMs = options.recentWindowMs ?? RECENT_TERMINAL_WINDOW_MS
    this.dedupMs = options.dedupMs ?? 24 * 60 * 60 * 1000
    this.nowFn = options.now ?? Date.now
    this.setTimerFn = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
    this.clearTimerFn = options.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>))
  }
  start(): void {
    if (this.timer !== undefined) return
    this.stopped = false
    const schedule = (): void => {
      this.timer = this.setTimerFn(() => {
        this.timer = undefined
        void this.tick().finally(() => { if (this.timer === undefined && !this.stopped) schedule() })
      }, this.pollMs)
    }
    schedule()
  }
  stop(): void {
    this.stopped = true
    if (this.timer !== undefined) { this.clearTimerFn(this.timer); this.timer = undefined }
  }
  async tick(): Promise<string[]> {
    if (this.ticking) return []
    this.ticking = true
    const wokenNow: string[] = []
    try {
      // Jobs persist their own terminal state (no backend to poll), so a
      // completed job leaves the pending set between scans; union pending
      // with recently-terminal records so transitions are never missed.
      const candidates = await this.service.listAllPending().catch(() => [] as StoredTagJob[])
      const recent = await this.service.recentTerminalAll(this.pollMs * 4, this.nowFn()).catch(() => [] as StoredTagJob[])
      const seen = new Set<string>()
      for (const record of [...recent, ...candidates]) {
        if (seen.has(record.id)) continue
        seen.add(record.id)
        if (record.ownerSessionId === undefined || this.woken.has(record.id)) continue
        const fresh = await this.service.getStored(record.id).catch(() => undefined)
        if (!fresh || !isTerminalState(fresh.state)) continue
        this.woken.set(record.id, this.nowFn())
        await this.wake(record.ownerSessionId, wakeText(fresh))
        wokenNow.push(record.id)
      }
      const cutoff = this.nowFn() - this.dedupMs
      for (const [id, at] of this.woken) if (at < cutoff) this.woken.delete(id)
      return wokenNow
    } finally { this.ticking = false }
  }
  async wakeRecentTerminals(sessionId: string): Promise<string[]> {
    const wokenNow: string[] = []
    for (const record of await this.service.recentTerminalForSession(sessionId, this.recentWindowMs, this.nowFn()).catch(() => [] as StoredTagJob[])) {
      if (this.woken.has(record.id) || !isTerminalState(record.state)) continue
      this.woken.set(record.id, this.nowFn())
      await this.wake(sessionId, wakeText(record))
      wokenNow.push(record.id)
    }
    return wokenNow
  }
  wokenIds(): string[] { return [...this.woken.keys()] }
}
