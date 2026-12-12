/**
 * Normalized and wire types for Simkl's public catalog API (`api.simkl.com`)
 * and static edge-cached discovery feeds (`data.simkl.in`).
 *
 * Pure type definitions only — runtime constants and functions live in
 * `client.ts` and `index.ts`.
 *
 * @module dsh-tool-simkl/types
 */

/** Media category supported by Simkl. */
export type SimklKind = 'movie' | 'show' | 'anime'

/** Trending time window on `data.simkl.in`. */
export type SimklPeriod = 'today' | 'week' | 'month'

/** Progressive-disclosure views exposed by the single `simkl_catalog` tool. */
export type SimklView = 'search' | 'title' | 'episodes' | 'trending' | 'calendar' | 'random'

/** Supported external ID namespaces accepted by Simkl `/redirect` and title outputs. */
export type SimklExternalIdSource =
  | 'imdb'
  | 'tmdb'
  | 'tvdb'
  | 'mal'
  | 'anidb'
  | 'anilist'
  | 'kitsu'

/** Classified error codes returned by `SimklError`. */
export type SimklErrorCode =
  | 'SIMKL_NOT_CONFIGURED'
  | 'SIMKL_INVALID_REQUEST'
  | 'SIMKL_UNAUTHORIZED'
  | 'SIMKL_RATE_LIMITED'
  | 'SIMKL_NOT_FOUND'
  | 'SIMKL_HTTP_ERROR'
  | 'SIMKL_API_FAILURE'
  | 'SIMKL_NETWORK_ERROR'
  | 'SIMKL_TIMEOUT'
  | 'SIMKL_ABORTED'
  | 'SIMKL_BAD_RESPONSE'

// ── Normalized domain shapes ───────────────────────────────────────────────

/** Parsed title selector from model input (e.g. `17465`, `simkl:17465`, `imdb:tt0903747`, `tmdb:1396`). */
export type SimklTitleSelector =
  | { readonly type: 'simkl'; readonly simklId: number; readonly kindHint?: SimklKind }
  | { readonly type: 'external'; readonly source: SimklExternalIdSource; readonly id: string; readonly kindHint?: SimklKind }

/** Normalized external and Simkl identifiers for a title. */
export interface SimklIds {
  simklId: number
  slug?: string
  imdb?: string
  tmdb?: string
  tvdb?: string
  mal?: string
  anidb?: string
  anilist?: string
  kitsu?: string
}

/** Rating from Simkl or a third-party source (`simkl`, `imdb`, `mal`). */
export interface SimklRating {
  rating?: number
  votes?: number
}

/** Compact title card returned in search, trending, related, and calendar results. */
export interface SimklTitleCard {
  kind: SimklKind
  title: string
  enTitle?: string
  year?: number
  simklId: number
  url: string
  animeType?: string
  poster?: string
  rank?: number
  rating?: number
  imdbRating?: number
  malRating?: number
  ids: SimklIds
}

/** Full title details returned by `view="title"`. */
export interface SimklTitleDetails {
  card: SimklTitleCard
  overview?: string
  genres: string[]
  /** Minutes (for shows/anime, typical episode runtime). */
  runtime?: number
  /** Preformatted runtime string when returned by CDN feeds (e.g. `"1h 49m"`). */
  runtimeText?: string
  certification?: string
  country?: string
  network?: string
  director?: string
  studios: string[]
  status?: string
  released?: string
  firstAired?: string
  lastAired?: string
  totalEpisodes?: number
  ratings: Record<string, SimklRating>
  related: SimklTitleCard[]
}

/** Normalized episode item returned by `view="episodes"`. */
export interface SimklEpisodeItem {
  season?: number
  episode?: number
  title?: string
  description?: string
  special: boolean
  aired: boolean
  date?: string
  simklId?: number
}

/** Paginated episodes result. */
export interface SimklEpisodesResult {
  title: SimklTitleCard
  season?: number
  episodes: SimklEpisodeItem[]
  page: number
  pageCount: number
  total: number
}

/** Trending genre metadata from `data.simkl.in`. */
export interface SimklGenreInfo {
  name: string
  slug: string
  count: number
}

/** Ranked trending item. */
export interface SimklTrendingItem {
  rank: number
  title: SimklTitleCard
  watched?: number
  watching?: number
  planToWatch?: number
  overview?: string
  genres: string[]
}

/** Trending list result. */
export interface SimklTrendingResult {
  attribution: string
  kind: SimklKind
  period: SimklPeriod
  genre?: string
  items: SimklTrendingItem[]
}

/** Calendar airing / theatrical release item. */
export interface SimklCalendarItem {
  /** ISO-8601 timestamp in UTC or with offset. */
  date: string
  /** `YYYY-MM-DD` UTC calendar day. */
  day: string
  title: SimklTitleCard
  season?: number
  episode?: number
  episodeTitle?: string
  finaleType?: number
}

/** Calendar result over `[from, until)`. */
export interface SimklCalendarResult {
  from: string
  days: number
  kind?: SimklKind
  total: number
  truncated: boolean
  items: SimklCalendarItem[]
}

/** Search result across one or all media kinds. */
export interface SimklSearchResult {
  query: string
  kind?: SimklKind
  results: SimklTitleCard[]
}

// ── Client request shapes ──────────────────────────────────────────────────

export interface SimklSearchRequest {
  query: string
  kind?: SimklKind
  limit?: number
  page?: number
}

export interface SimklGetTitleRequest {
  selector: SimklTitleSelector
  kind?: SimklKind
}

export interface SimklGetEpisodesRequest {
  selector: SimklTitleSelector
  kind?: SimklKind
  season?: number
  page?: number
  perPage?: number
}

export interface SimklTrendingRequest {
  kind?: SimklKind
  period?: SimklPeriod
  genre?: string
  limit?: number
}

export interface SimklCalendarRequest {
  kind?: SimklKind
  /** `YYYY-MM-DD` in UTC (default: today). */
  from?: string
  /** Number of days from `from` (1..31, default 7). */
  days?: number
  /** Optional case-insensitive title substring filter. */
  query?: string
  limit?: number
}

export interface SimklRandomRequest {
  kind?: SimklKind
  genre?: string
  yearFrom?: number
  yearTo?: number
  minRating?: number
  limit?: number
}

// ── Raw wire shapes (Simkl JSON responses) ─────────────────────────────────

export interface SimklWireIds {
  simkl?: number | string
  simkl_id?: number | string
  slug?: string | null
  imdb?: string | number | null
  tmdb?: string | number | null
  tvdb?: string | number | null
  mal?: string | number | null
  anidb?: string | number | null
  anilist?: string | number | null
  kitsu?: string | number | null
}

export interface SimklWireRating {
  rating?: number | null
  votes?: number | null
}

export interface SimklWireStudio {
  id?: number
  name?: string
}

export interface SimklWireRelatedTitle {
  title?: string
  en_title?: string | null
  year?: number | string | null
  type?: string | null
  anime_type?: string | null
  poster?: string | null
  ids?: SimklWireIds | null
  ratings?: Record<string, SimklWireRating | null | undefined> | null
  rank?: number | null
}

export interface SimklWireSearchItem {
  title?: string
  title_en?: string | null
  title_romaji?: string | null
  year?: number | string | null
  endpoint_type?: string | null
  type?: string | null
  poster?: string | null
  url?: string | null
  ep_count?: number | null
  rank?: number | null
  status?: string | null
  ids?: SimklWireIds | null
  ratings?: Record<string, SimklWireRating | null | undefined> | null
}

export interface SimklWireTitle {
  title?: string
  en_title?: string | null
  year?: number | string | null
  type?: string | null
  anime_type?: string | null
  ids?: SimklWireIds | null
  overview?: string | null
  poster?: string | null
  fanart?: string | null
  genres?: string[] | null
  runtime?: number | string | null
  certification?: string | null
  country?: string | null
  network?: string | null
  director?: string | null
  studios?: SimklWireStudio[] | null
  status?: string | null
  released?: string | null
  first_aired?: string | null
  last_aired?: string | null
  total_episodes?: number | null
  rank?: number | null
  ratings?: Record<string, SimklWireRating | null | undefined> | null
  similar?: SimklWireRelatedTitle[] | null
  users_recommendations?: SimklWireRelatedTitle[] | null
}

export interface SimklWireEpisode {
  title?: string | null
  description?: string | null
  season?: number | null
  episode?: number | null
  type?: string | null
  aired?: boolean | null
  date?: string | null
  img?: string | null
  ids?: SimklWireIds | null
}

export interface SimklWireDataTitle {
  title?: string
  title_romaji?: string | null
  url?: string | null
  ids?: SimklWireIds | null
  poster?: string | null
  fanart?: string | null
  overview?: string | null
  genres?: string[] | null
  release_date?: string | null
  rank?: number | null
  ratings?: Record<string, SimklWireRating | null | undefined> | null
  runtime?: string | number | null
  status?: string | null
  network?: string | null
  total_episodes?: number | null
  anime_type?: string | null
  watched?: number | null
  watching?: number | null
  completed?: number | null
  plan_to_watch?: number | null
}

export interface SimklWireGenre {
  name?: string
  slug?: string
  count?: number
}

export interface SimklWireCalendarEpisode {
  season?: number | null
  episode?: number | null
  title?: string | null
  runtime?: number | null
  url?: string | null
}

export interface SimklWireCalendarV2Entry {
  simkl_id?: number | string
  date?: string
  finale_type?: number | null
  episode?: SimklWireCalendarEpisode | null
}

export interface SimklWireCalendarV2File {
  calendar?: SimklWireCalendarV2Entry[]
  metadata?: Record<string, SimklWireDataTitle | undefined>
}

export interface SimklWireCalendarV1Entry extends SimklWireDataTitle {
  date?: string
  finale_type?: number | null
  episode?: SimklWireCalendarEpisode | null
}

export interface SimklWireErrorBody {
  error?: string
  message?: string
  error_description?: string
  code?: number
}
