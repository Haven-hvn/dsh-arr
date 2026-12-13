/**
 * Tolerant parsing/filtering of VLM JSON responses, mirroring haven-cli
 * `haven_cli/vlm/parsing.py`: clamp times to duration, drop tags below
 * threshold, cap tag count, merge adjacent same-tag segments.
 *
 * @module dsh-tool-tag/parsing
 */
import type { ContentTag, TaggedSegment } from './types.ts'

export interface ParsedAnalysis { segments: TaggedSegment[]; tags: ContentTag[]; summary: string }

function obj(v: unknown): Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : {}
}
function num(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback
}
const clamp01 = (v: number) => Math.min(1, Math.max(0, v))

/** Extract the first JSON object from a model reply (fences/prose tolerated). */
export function extractJsonObject(text: string): Record<string, unknown> {
  const cleaned = text.replace(/```(?:json)?/gi, '').trim()
  try { return obj(JSON.parse(cleaned)) } catch { /* fall through to brace scan */ }
  const start = cleaned.indexOf('{'), end = cleaned.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('VLM response contained no JSON object')
  return obj(JSON.parse(cleaned.slice(start, end + 1)))
}

export function parseAnalysis(text: string, duration: number, threshold: number, maxTags = 20): ParsedAnalysis {
  const root = extractJsonObject(text)
  const rawSegments = Array.isArray(root.segments) ? root.segments : []
  const segments: TaggedSegment[] = []
  for (const raw of rawSegments) {
    const r = obj(raw)
    const confidence = clamp01(num(r.confidence, 0.5))
    if (confidence < threshold) continue
    let start = Math.max(0, num(r.start_time, 0))
    let end: number | undefined = r.end_time === null || r.end_time === undefined ? undefined : num(r.end_time, NaN)
    if (duration > 0) {
      start = Math.min(start, duration)
      if (end !== undefined) end = Math.min(Math.max(end, start), duration)
    }
    if (end !== undefined && end < start) end = start
    const tagName = typeof r.tag_name === 'string' && r.tag_name.trim() !== '' ? r.tag_name.trim() : 'unknown'
    segments.push({
      tag_name: tagName, start_time: start, ...(end !== undefined ? { end_time: end } : {}), confidence,
      ...(typeof r.description === 'string' && r.description !== '' ? { description: r.description } : {}),
    })
  }
  segments.sort((a, b) => a.start_time - b.start_time)
  // Merge adjacent same-tag segments within 1s (haven merge_overlapping_segments).
  const merged: TaggedSegment[] = []
  for (const seg of segments) {
    const prev = merged[merged.length - 1]
    if (prev && prev.tag_name === seg.tag_name && prev.end_time !== undefined && seg.end_time !== undefined && seg.start_time - prev.end_time <= 1.0) {
      prev.end_time = seg.end_time
      prev.confidence = Math.max(prev.confidence, seg.confidence)
    } else merged.push({ ...seg })
  }

  const rawTags = Array.isArray(root.tags) ? root.tags : []
  const tags: ContentTag[] = []
  for (const raw of rawTags) {
    // Accept both [{"name":..}] and the haven {"tag":confidence} dict shape.
    if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
      const r = raw as Record<string, unknown>
      const name = typeof r.name === 'string' ? r.name.trim() : ''
      const confidence = clamp01(num(r.confidence, 0.5))
      if (name === '' || confidence < threshold) continue
      tags.push({ name, confidence, ...(typeof r.category === 'string' ? { category: r.category } : {}) })
    }
  }
  if (Array.isArray(root.tags) === false && typeof root.tags === 'object' && root.tags !== null) {
    for (const [name, conf] of Object.entries(root.tags as Record<string, unknown>)) {
      const confidence = clamp01(num(conf, 0.5))
      if (confidence >= threshold) tags.push({ name, confidence })
    }
  }
  tags.sort((a, b) => b.confidence - a.confidence)
  return {
    segments: merged,
    tags: tags.slice(0, maxTags),
    summary: typeof root.summary === 'string' ? root.summary : '',
  }
}

/** Mean of segment+tag confidences, haven `_calculate_confidence` (0 when none). */
export function overallConfidence(segments: readonly TaggedSegment[], tags: readonly ContentTag[]): number {
  const all = [...segments.map(s => s.confidence), ...tags.map(t => t.confidence)]
  return all.length === 0 ? 0 : all.reduce((a, b) => a + b, 0) / all.length
}
