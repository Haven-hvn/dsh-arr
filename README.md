# dsh-arrr

Media-discovery plugins for DeepSeek Harness, extracted from
`deepseek-harness-web3-agent-stack` (now living in the sibling `../dsh-arrr`).

| Package | Purpose | Tools |
|---|---|---|
| [`dsh-tool-gazelle`](./dsh-tool-gazelle) | Tracker-agnostic Gazelle music ontology & growing SQLite graph | `gazelle_music` (rate-limited, optional read-only Prowlarr DB key fallback) |
| [`dsh-tool-prowlarr`](./dsh-tool-prowlarr) | Prowlarr indexer search bridge (use-case agnostic) | `prowlarr_indexers` / `prowlarr_search`; also exports `./links` (`storeReleaseLinks`/`takeReleaseLinks`) consumed by `dsh-tool-acquisition` in the web3 stack via a `file:` dependency |
| [`dsh-tool-simkl`](./dsh-tool-simkl) | Public Simkl movies, TV & anime catalog discovery (zero user OAuth) | `simkl_catalog` (progressive disclosure: `trending`, `calendar`, `search`, `title` & recommendations, `episodes`, `random`) |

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
