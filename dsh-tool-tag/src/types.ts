/**
 * Shared shapes for the video-tagging arm, mirroring haven-cli's VLM
 * analyze step (`processing.frame_count=20`, `threshold=0.5`, uniform
 * frame sampling with 5% head/tail skip, `<video>.AI.json` output).
 *
 * Lifecycle mirrors dsh-tool-download: submit → opaque id → poll /
 * host-wake, with a persistent JSON store so ids survive restarts.
 *
 * @module dsh-tool-tag/types
 */

/** Job states. `completed`/`failed`/`cancelled`/`missing` are terminal. */
export type TagJobState = 'queued' | 'sampling' | 'analyzing' | 'completed' | 'failed' | 'cancelled' | 'missing'

/** Which analysis passes to run (haven: return_timestamps / return_confidence). */
export type TagMode = 'comprehensive' | 'timestamps' | 'tags'

export const TAG_MODES: readonly TagMode[] = ['comprehensive', 'timestamps', 'tags']
export const TERMINAL_STATES: readonly TagJobState[] = ['completed', 'failed', 'cancelled', 'missing']

export type TagErrorCode =
  | 'TAG_NOT_CONFIGURED'
  | 'TAG_INVALID_REQUEST'
  | 'TAG_NOT_FOUND'
  | 'TAG_BACKEND_ERROR'
  | 'TAG_BACKEND_AUTH'
  | 'TAG_UNPROCESSABLE'

/** One tagged segment (haven `timestamps[]` entry). */
export interface TaggedSegment {
  tag_name: string
  start_time: number
  end_time?: number
  confidence: number
  description?: string
}

/** A content tag with confidence (haven `tags{}` entry). */
export interface ContentTag {
  name: string
  confidence: number
  category?: string
}

/** Analysis result — the haven-cli `<video>.AI.json` shape, plus provenance. */
export interface TagResult {
  video_path: string
  timestamps: TaggedSegment[]
  tags: Record<string, number>
  tag_details: ContentTag[]
  confidence: number
  summary: string
  video_duration: number
  frame_count: number
  model: string
  mode: TagMode
}

/** Persisted job record. */
export interface StoredTagJob {
  id: string
  title: string
  videoPath: string
  state: TagJobState
  progress: number
  stage?: string
  createdAt: string
  updatedAt: string
  startedAt?: string
  finishedAt?: string
  error?: string
  result?: TagResult
  outputPath?: string
  /** Owning session id; only that session may poll/list. Absent = agentless (any caller). */
  ownerSessionId?: string
  /** Dedup key: sha256 of canonical path + mode + frameCount + model. */
  contentKey?: string
}

/** Submit/poll result returned to tools. */
export interface TagJobResult {
  id: string
  state: TagJobState
  progress: number
  stage?: string
  title: string
  videoPath: string
  result?: TagResult
  outputPath?: string
  error?: string
  createdAt: string
  updatedAt: string
}

/** One pending job for `list_tag_jobs`. */
export interface PendingTagJob {
  id: string
  title: string
  state: Exclude<TagJobState, 'completed' | 'failed' | 'cancelled' | 'missing'>
  progress: number
  stage?: string
  createdAt: string
  updatedAt: string
  ageMs: number
  error?: string
}

export interface PendingTagList { pending: PendingTagJob[] }

export function isTerminalState(state: TagJobState): boolean {
  return (TERMINAL_STATES as readonly string[]).includes(state)
}
