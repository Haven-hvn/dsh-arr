/**
 * Frame sampling via ffmpeg/ffprobe — haven-cli's uniform strategy
 * (`_calculate_uniform_timestamps`: 5% head/tail skip, midpoint frames),
 * JPEG-encoded and width-capped so VLM payloads stay bounded.
 *
 * @module dsh-tool-tag/frames
 */
import { spawn } from 'node:child_process'
import { TagError } from './errors.ts'

export interface SampledFrame { timestamp: number; jpeg: Buffer }
export interface FrameExtractor {
  durationSeconds(path: string, signal?: AbortSignal): Promise<number>
  sample(path: string, timestamps: readonly number[], signal?: AbortSignal): Promise<SampledFrame[]>
}

export function uniformTimestamps(duration: number, count: number): number[] {
  if (!Number.isFinite(duration) || duration <= 0) return []
  if (count <= 1) return [duration / 2]
  const skip = duration * 0.05
  const usable = duration - skip * 2
  if (usable <= 0) return [duration / 2]
  const step = usable / count
  return Array.from({ length: count }, (_, i) => skip + i * step + step / 2)
}

function run(cmd: string, args: string[], signal?: AbortSignal): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    const out: Buffer[] = [], err: Buffer[] = []
    const onAbort = () => { child.kill('SIGKILL') }
    if (signal) {
      if (signal.aborted) { child.kill('SIGKILL'); reject(new TagError('frame extraction aborted', 'TAG_UNPROCESSABLE', { permanent: true })); return }
      signal.addEventListener('abort', onAbort, { once: true })
    }
    child.stdout.on('data', (d: Buffer) => out.push(d))
    child.stderr.on('data', (d: Buffer) => err.push(d))
    child.on('error', (e) => {
      signal?.removeEventListener('abort', onAbort)
      reject(new TagError(`cannot run ${cmd} (is ffmpeg installed?): ${e.message}`, 'TAG_UNPROCESSABLE', { cause: e, permanent: true }))
    })
    child.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort)
      if (signal?.aborted) { reject(new TagError('frame extraction aborted', 'TAG_UNPROCESSABLE', { permanent: true })); return }
      if (code === 0) resolve(Buffer.concat(out))
      else reject(new TagError(`${cmd} exited ${code}: ${Buffer.concat(err).toString('utf8').slice(-400).trim()}`, 'TAG_UNPROCESSABLE'))
    })
  })
}

/** Real ffmpeg-backed extractor. `maxWidth` bounds VLM payload size. */
export class FfmpegFrameExtractor implements FrameExtractor {
  constructor(private readonly opts: { ffprobe?: string; ffmpeg?: string; maxWidth?: number; jpegQuality?: number } = {}) {}
  async durationSeconds(path: string, signal?: AbortSignal): Promise<number> {
    const out = await run(this.opts.ffprobe ?? 'ffprobe',
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path], signal)
    const d = Number.parseFloat(out.toString('utf8').trim())
    if (!Number.isFinite(d) || d <= 0) throw new TagError(`ffprobe found no duration for ${path}`, 'TAG_UNPROCESSABLE', { permanent: true })
    return d
  }
  async sample(path: string, timestamps: readonly number[], signal?: AbortSignal): Promise<SampledFrame[]> {
    const width = this.opts.maxWidth ?? 768
    const q = this.opts.jpegQuality ?? 4
    const frames: SampledFrame[] = []
    for (const t of timestamps) {
      const jpeg = await run(this.opts.ffmpeg ?? 'ffmpeg',
        ['-v', 'error', '-ss', t.toFixed(3), '-i', path, '-frames:v', '1', '-vf', `scale='min(${width},iw)':-2`, '-q:v', String(q), '-f', 'image2pipe', '-vcodec', 'mjpeg', '-'], signal).catch(() => undefined)
      if (jpeg && jpeg.length > 0) frames.push({ timestamp: t, jpeg })
    }
    return frames
  }
}
