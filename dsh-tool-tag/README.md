# dsh-tool-tag

Video-tagging tools for DeepSeek Harness: kick off long-running VLM
tagging jobs on local video files and get back content tags, timestamped
segments, confidence, and a summary — the agent-facing version of
haven-cli's pipeline `analyze` step.

Haven parity: uniform frame sampling (5% head/tail skip, default 20
frames), an OpenAI-compatible VLM endpoint, confidence threshold
filtering (default 0.5), segment merging, and `<video>.AI.json` output
next to the source file.

## Tools

| Tool | Kind | Purpose |
|---|---|---|
| `<prefix>_video` | execute | Submit a tagging job for a local video path; returns an opaque id + first state (optional inline `waitMs`) |
| `<prefix>_status` | read | Poll a job id; completed jobs carry the full tags/segments/confidence/summary result |
| `list_<prefix>_jobs` | read | Rediscover this session's pending jobs without the exact id |
| `cancel_<prefix>_job` | execute | Abort a pending job |

Example flow: `download_file` → `tag_video({path})` → (host wakes the
session on completion, or poll `tag_status`) → consume the tags for
cataloging/pinning.

Jobs run host-side in the background (concurrency-capped), are
session-scoped (only the owning session may poll/list/cancel), and
persist in `<storeDir>/tag-jobs.json`, so ids survive restarts. A host
restart mid-job marks the record `failed` (interrupted) — resubmitting
is safe: resubmits with the same path+mode+frameCount+model dedup to a
pending or completed job instead of tagging twice. Failed/cancelled
jobs never dedup.

Completion is host-driven where the agents seam is present: a watcher
scans every 10s (`watcherPollMs`) and wakes the owning session on
terminal transitions, plus re-injects results completed while the
session was away. Without the seam, pull (`tag_status` /
`list_tag_jobs`) carries all work.

## Configuration

```yaml
- id: tool-tag
  name: 'dsh-tool-tag'
  config:
    vlmBaseUrl: http://localhost:1234/v1  # $VLM_BASE_URL fallback
    # vlmApiKey: ...                      # or $VLM_API_KEY (server-side only)
    vlmModel: zai-org/glm-4.6v-flash      # or $VLM_MODEL (haven-cli default)
    frameCount: 20
    threshold: 0.5
    saveToFile: true                      # write <video>.AI.json
    storeDir: ./tag-jobs                  # or $TAG_STORE_DIR
    watcherPollMs: 10000                  # 0 disables push
```

`inject = ['tools']` only; the agents/llm seams are optional
(`ctx.reflect.get`). Requires `ffmpeg`/`ffprobe` on PATH. The VLM
endpoint may be any OpenAI-compatible server (OpenAI vision models,
vLLM, llama.cpp, multiplexer-llm).

## Tests

```sh
pnpm vitest run   # or: pnpm --filter dsh-tool-tag test
```

The frame extractor and VLM client are injectable seams; tests use
fakes plus a fake OpenAI-compatible HTTP server, and exercise the tools
through a real Cordis tool-registry mount. A real-ffmpeg smoke test
runs when `ffmpeg` is on PATH.
