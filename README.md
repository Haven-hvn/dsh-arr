# dsh-arrr

Media-discovery plugins for DeepSeek Harness, extracted from
`deepseek-harness-web3-agent-stack` (now living in the sibling `../dsh-arrr`).

| Package | Purpose | Tools |
|---|---|---|
| [`dsh-tool-gazelle`](./dsh-tool-gazelle) | Tracker-agnostic Gazelle music ontology & growing SQLite graph | `gazelle_music` (rate-limited, optional read-only Prowlarr DB key fallback) |
| [`dsh-tool-prowlarr`](./dsh-tool-prowlarr) | Prowlarr indexer search bridge (use-case agnostic) | `prowlarr_indexers` / `prowlarr_search`; also exports `./links` (`storeReleaseLinks`/`takeReleaseLinks`) consumed by `dsh-tool-download` (below) via a `file:` dependency |
| [`dsh-tool-simkl`](./dsh-tool-simkl) | Public Simkl movies, TV & anime catalog discovery (zero user OAuth) | `simkl_catalog` (progressive disclosure: `trending`, `calendar`, `search`, `title` & recommendations, `episodes`, `random`) |
| [`dsh-tool-download`](./dsh-tool-download) | Download arm: magnet, direct URL, or Prowlarr release ref to local files (qBittorrent → Transmission failover, guarded HTTP fetch); session-scoped ids with host-wake on completion | `download_file` / `download_status` / `list_downloads` |
| [`dsh-tool-tag`](./dsh-tool-tag) | Long-running VLM video tagging on local files (haven-cli analyze-step parity: uniform ffmpeg frame sampling → tags + timestamped segments + `.AI.json`); session-scoped ids with host-wake on completion | `tag_video` / `tag_status` / `list_tag_jobs` / `cancel_tag_job` |

Each package is an independently installable dsh bundle:

```sh
dsh plugin --profile <name> add /path/to/dsh-arrr/dsh-tool-prowlarr
dsh plugin --profile <name> add /path/to/dsh-arrr/dsh-tool-gazelle
dsh plugin --profile <name> add /path/to/dsh-arrr/dsh-tool-simkl
```

## Development

```sh
pnpm install
pnpm run build
pnpm run typecheck
pnpm test
```
