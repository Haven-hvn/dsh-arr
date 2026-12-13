/**
 * Persistent job store: JSON file, atomic tmp+rename writes, process-local
 * write mutex. Ported from dsh-tool-download/store.ts.
 *
 * @module dsh-tool-tag/store
 */
import { promises as fs } from 'node:fs'
import { dirname, join } from 'node:path'
import { TagError } from './errors.ts'
import { isTerminalState } from './types.ts'
import type { StoredTagJob } from './types.ts'

const STORE_VERSION = 1
interface StoreFile { version: number; records: Record<string, StoredTagJob> }

export class TagJobStore {
  private mutex: Promise<void> = Promise.resolve()
  constructor(private readonly file: string) {}
  private withLock<T>(work: () => Promise<T>): Promise<T> {
    const run = this.mutex.then(work)
    this.mutex = run.then(() => undefined, () => undefined)
    return run
  }
  private async load(): Promise<StoreFile> {
    try {
      const parsed = JSON.parse(await fs.readFile(this.file, 'utf8')) as Partial<StoreFile>
      if (parsed.version !== STORE_VERSION || typeof parsed.records !== 'object' || parsed.records === null) {
        return { version: STORE_VERSION, records: {} }
      }
      return { version: STORE_VERSION, records: parsed.records as Record<string, StoredTagJob> }
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return { version: STORE_VERSION, records: {} }
      throw new TagError(`cannot read tag job store: ${String(error)}`, 'TAG_BACKEND_ERROR', { cause: error })
    }
  }
  private async save(store: StoreFile): Promise<void> {
    await fs.mkdir(dirname(this.file), { recursive: true })
    const tmp = join(dirname(this.file), `.${Date.now()}.${Math.floor(Math.random() * 1e9)}.tmp`)
    await fs.writeFile(tmp, JSON.stringify(store))
    await fs.rename(tmp, this.file)
  }
  async put(record: StoredTagJob): Promise<void> {
    await this.withLock(async () => { const s = await this.load(); s.records[record.id] = record; await this.save(s) })
  }
  async get(id: string): Promise<StoredTagJob | undefined> { return (await this.load()).records[id] }
  async remove(id: string): Promise<void> {
    await this.withLock(async () => { const s = await this.load(); delete s.records[id]; await this.save(s) })
  }
  async all(): Promise<StoredTagJob[]> { return Object.values((await this.load()).records) }
  /** Non-terminal record for a content key if one exists, else newest completed. Failed/cancelled never match (retryable). */
  async findByContentKey(key: string): Promise<StoredTagJob | undefined> {
    let completed: StoredTagJob | undefined
    for (const r of Object.values((await this.load()).records)) {
      if (r.contentKey !== key) continue
      if (r.state === 'completed') { completed = r; continue }
      if (r.state === 'failed' || r.state === 'cancelled' || r.state === 'missing') continue
      return r
    }
    return completed
  }
  async pending(sessionId?: string): Promise<StoredTagJob[]> {
    const list = (await this.all()).filter(r =>
      !isTerminalState(r.state) && (sessionId === undefined || r.ownerSessionId === undefined || r.ownerSessionId === sessionId))
    return sortNewest(list)
  }
  async recentTerminal(sessionId: string | undefined, windowMs: number, now: number = Date.now()): Promise<StoredTagJob[]> {
    const cutoff = now - Math.max(0, windowMs)
    const list = (await this.all()).filter(r => {
      if (!isTerminalState(r.state)) return false
      if (sessionId !== undefined && r.ownerSessionId !== undefined && r.ownerSessionId !== sessionId) return false
      const u = Date.parse(r.updatedAt)
      return Number.isFinite(u) && u >= cutoff
    })
    return sortNewest(list)
  }
  static ownerPermits(record: StoredTagJob, sessionId?: string): boolean {
    return sessionId === undefined || record.ownerSessionId === undefined || record.ownerSessionId === sessionId
  }
}
function sortNewest(list: StoredTagJob[]): StoredTagJob[] {
  return list.sort((a, b) => {
    const d = Date.parse(b.createdAt) - Date.parse(a.createdAt)
    return d !== 0 && Number.isFinite(d) ? d : b.id.localeCompare(a.id)
  })
}
