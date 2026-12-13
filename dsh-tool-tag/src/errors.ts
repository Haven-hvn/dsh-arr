/** Classified tagging failures. Messages never contain secrets. @module dsh-tool-tag/errors */
import type { TagErrorCode } from './types.ts'

export class TagError extends Error {
  readonly code: TagErrorCode
  readonly permanent: boolean
  readonly retryAfterMs: number | undefined
  constructor(message: string, code: TagErrorCode, options?: { cause?: unknown; permanent?: boolean; retryAfterMs?: number }) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined)
    this.name = 'TagError'
    this.code = code
    this.permanent = options?.permanent ?? false
    this.retryAfterMs = options?.retryAfterMs
  }
}
