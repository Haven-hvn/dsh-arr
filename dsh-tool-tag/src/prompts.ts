/**
 * VLM prompts ported from haven-cli `haven_cli/vlm/prompts.py`
 * (comprehensive / timestamps / tags), trimmed to the wire format the
 * OpenAI-compatible client sends.
 *
 * @module dsh-tool-tag/prompts
 */
import type { TagMode } from './types.ts'

export interface FrameRef { timestamp: number }

export function formatTimestamp(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00'
  const s = Math.floor(seconds)
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60
  const p = (n: number) => String(n).padStart(2, '0')
  return h > 0 ? `${p(h)}:${p(m)}:${p(sec)}` : `${p(m)}:${p(sec)}`
}

const SEGMENT_GUIDE = `For each segment provide: "tag_name" (descriptive, lowercase_with_underscores), "start_time" and "end_time" in seconds (floats; end_time may be null), "confidence" (0.0-1.0), and a brief "description" of what happens.
Consider: action, dialogue, transition, montage, introduction, climax, ending, credits. Segments may overlap.`

const TAG_GUIDE = `For each tag provide: "name" (lowercase_with_underscores), "confidence" (0.0-1.0), and "category" (one of genre|setting|mood|content|subject|activity).
Provide 5-15 tags, at least one per applicable category. Be specific (e.g. "basketball" not just "sports").`

export function buildPrompt(frames: readonly FrameRef[], duration: number, mode: TagMode): string {
  const stamps = frames.map((f, i) => `Frame ${i + 1}: ${formatTimestamp(f.timestamp)}`).join('\n')
  const head = `Analyze this video from ${frames.length} sampled frames.\n\nVideo information:\n- Total duration: ${duration > 0 ? formatTimestamp(duration) : 'Unknown'}\n\nFrame timestamps:\n${stamps}\n`
  if (mode === 'timestamps') {
    return `${head}\nIdentify meaningful time segments.\n\n${SEGMENT_GUIDE}\n\nIMPORTANT: Respond ONLY with a valid JSON object: {"segments":[{"tag_name":"example_tag","start_time":0.0,"end_time":15.5,"confidence":0.95,"description":"..."}],"tags":[],"summary":""}\n`
  }
  if (mode === 'tags') {
    return `${head}\nProvide overall content classification tags (not timestamp-specific).\n\n${TAG_GUIDE}\n\nIMPORTANT: Respond ONLY with a valid JSON object: {"segments":[],"tags":[{"name":"tag_name","confidence":0.95,"category":"genre|setting|mood|content|subject|activity"}],"summary":"Brief summary of the video (1-2 sentences)"}\n`
  }
  return `${head}\nExtract both temporal segments AND content classification in a single response.\n\nSegments:\n${SEGMENT_GUIDE}\n\nTags:\n${TAG_GUIDE}\n\nIMPORTANT: Respond ONLY with a valid JSON object: {"segments":[{"tag_name":"segment_tag","start_time":0.0,"end_time":30.0,"confidence":0.95,"description":"..."}],"tags":[{"name":"content_tag","confidence":0.9,"category":"genre|setting|mood|subject"}],"summary":"Brief overall summary of the video"}\n`
}
