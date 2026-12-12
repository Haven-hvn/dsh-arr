# dsh-tool-simkl

Public [Simkl](https://simkl.com) catalog discovery plugin for DeepSeek Harness (`dsh`).

Registers **one progressive-disclosure tool** (`simkl_catalog`) for movies, TV shows, and anime — mirroring the single-tool ontology design of [`dsh-tool-gazelle`](../dsh-tool-gazelle) while replicating the public discovery capabilities of `simkl-mcp` (`search`, `get_title`, `get_episodes`, `trending`, `calendar`, plus `random`).

## Authentication: Do you need an account?

**No user login or OAuth token (`access_token`) is ever needed.** Simkl splits public catalog access into two tiers:

1. **Zero-auth CDN feeds (`data.simkl.in`):** `trending` (including by genre) and `calendar` (rolling 34-day and monthly archives) work out of the box with **no configuration at all**.
2. **App-ID catalog endpoints (`api.simkl.com`):** `search`, `title` details & recommendations, `/redirect` external-ID resolution, `episodes`, and `random` require a free public Simkl App `client_id` (`SIMKL_CLIENT_ID`), created once at [simkl.com/settings/developer](https://simkl.com/settings/developer/). It is sent via the `simkl-api-key` header and never exposed in model-facing URLs or error text.

## Tool: `simkl_catalog`

Progressive disclosure over one compact tool schema (`view` is auto-inferred when omitted):

- **Trending (default):** `simkl_catalog({ kind: "movie", period: "week" })` or `simkl_catalog({ kind: "anime", genre: "sci-fi" })`
  - Top watched movies, TV shows, or anime (`today`, `week`, or `month`, optional genre slug) from `data.simkl.in`, carrying Simkl's required `"Trending on Simkl"` attribution and `simkl.com` links.
- **Release & airing calendar:** `simkl_catalog({ from: "2026-12-11", days: 7, kind: "show" })`
  - Upcoming episode airings and theatrical movie releases across rolling or monthly calendar archives, with optional `query` title filtering.
- **Search:** `simkl_catalog({ query: "Breaking Bad" })` (optional `kind: "movie" | "show" | "anime"`)
  - Searches across all three media kinds (or one chosen kind) and returns Simkl IDs, external IDs (`imdb`, `tmdb`, `tvdb`, `mal`, `anidb`, `anilist`, `kitsu`), ratings, and canonical `simkl.com` URLs.
- **Title details & recommendations:** `simkl_catalog({ id: "tt0903747" })` or `simkl_catalog({ id: "17465" })`
  - Accepts numeric Simkl IDs (`"17465"` or `"simkl:17465"`), IMDb IDs (`"tt0903747"`), Simkl URLs, or prefixed external IDs (`"tmdb:1396"` + `kind`, `"tvdb:81189"`, `"mal:5114"`, `"anidb:6107"`, `"anilist:5114"`, `"kitsu:3936"`). Returns synopsis, genres, runtime, status, network/studios/director, ratings, and up to 12 deduplicated similar & viewer-recommended titles.
- **Episode guide:** `simkl_catalog({ id: "17465", season: 1 })` or `simkl_catalog({ id: "40398", kind: "anime", view: "episodes" })`
  - Paginated episode list (`S01E01` / `E01`), air dates, aired status, and specials.
- **Random discovery:** `simkl_catalog({ view: "random", kind: "movie", genre: "thriller", yearFrom: 2010, minRating: 7 })`
  - Draws random titles matching optional genre, year range, and IMDb/MAL rating filters, hydrated with full title cards.

Pair discovered titles with `prowlarr_search` (`type: "movie"` or `"tvsearch"`) when ready to locate downloadable releases.

## Installation

```sh
dsh plugin --profile <name> add /path/to/dsh-arrr/dsh-tool-simkl
export SIMKL_CLIENT_ID=...   # Optional for trending/calendar; required for search/title/episodes/random
```

## Configuration

Every field is optional and falls back to environment variables:

| Config field | Environment variable | Default | Notes |
| --- | --- | --- | --- |
| `clientId` | `SIMKL_CLIENT_ID` | `""` | Sent via `simkl-api-key` header; redacted from errors |
| `apiUrl` | `SIMKL_API_URL` | `https://api.simkl.com` | Simkl main catalog API origin |
| `dataUrl` | `SIMKL_DATA_URL` | `https://data.simkl.in` | Simkl static edge-cached CDN origin |
| `toolPrefix` | — | `simkl` | Registers `<toolPrefix>_catalog` |
| `appName` | — | `dsh-tool-simkl` | Sent in `app-name` query param & `User-Agent` |
| `appVersion` | — | `0.1.0` | Sent in `app-version` query param & `User-Agent` |
| `timeoutMs` | — | `30000` | Per-request HTTP timeout in milliseconds |
