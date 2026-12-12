/**
 * `SimklClient`: a public-catalog client for Simkl (`api.simkl.com`) and
 * Simkl's edge-cached static discovery feeds (`data.simkl.in`).
 *
 * - Requires NO user OAuth token (`access_token`).
 * - Trending (`data.simkl.in/discover/trending/...`) and calendar
 *   (`data.simkl.in/calendar/...`) work with zero configuration.
 * - Search, title details, external-ID resolution (`/redirect`), episodes, and
 *   random picks use a public app `clientId` (`SIMKL_CLIENT_ID`), passed via
 *   the `simkl-api-key` header (never leaked into model-visible URLs or error
 *   strings) alongside standard `app-name`, `app-version`, and `User-Agent`.
 * - Enforces Simkl's attribution & link-back rules (`https://simkl.com/...` on
 *   every title, `"Trending on Simkl"` on trending lists).
 *
 * @module dsh-tool-simkl/client
 */

import type {
  SimklCalendarItem,
  SimklCalendarRequest,
  SimklCalendarResult,
  SimklEpisodeItem,
  SimklEpisodesResult,
  SimklErrorCode,
  SimklExternalIdSource,
  SimklGenreInfo,
  SimklGetEpisodesRequest,
  SimklGetTitleRequest,
  SimklIds,
  SimklKind,
  SimklPeriod,
  SimklRandomRequest,
  SimklRating,
  SimklSearchRequest,
  SimklSearchResult,
  SimklTitleCard,
  SimklTitleDetails,
  SimklTitleSelector,
  SimklTrendingItem,
  SimklTrendingRequest,
  SimklTrendingResult,
  SimklView,
  SimklWireCalendarV1Entry,
  SimklWireCalendarV2File,
  SimklWireDataTitle,
  SimklWireEpisode,
  SimklWireErrorBody,
  SimklWireGenre,
  SimklWireIds,
  SimklWireRating,
  SimklWireRelatedTitle,
  SimklWireSearchItem,
  SimklWireTitle,
} from './types.ts'

export const SIMKL_KINDS = ['movie', 'show', 'anime'] as const satisfies readonly SimklKind[]
export const SIMKL_PERIODS = ['today', 'week', 'month'] as const satisfies readonly SimklPeriod[]
export const SIMKL_VIEWS = ['search', 'title', 'episodes', 'trending', 'calendar', 'random'] as const satisfies readonly SimklView[]
export const SIMKL_EXTERNAL_ID_SOURCES = [
  'imdb',
  'tmdb',
  'tvdb',
  'mal',
  'anidb',
  'anilist',
  'kitsu',
] as const satisfies readonly SimklExternalIdSource[]

export const DEFAULT_API_URL = 'https://api.simkl.com'
export const DEFAULT_DATA_URL = 'https://data.simkl.in'
export const DEFAULT_APP_NAME = 'dsh-tool-simkl'
export const DEFAULT_APP_VERSION = '0.1.0'
export const DEFAULT_SEARCH_LIMIT = 10
export const MAX_SEARCH_LIMIT = 50
export const DEFAULT_TRENDING_LIMIT = 20
export const MAX_TRENDING_LIMIT = 100
export const DEFAULT_CALENDAR_DAYS = 7
export const MAX_CALENDAR_DAYS = 31
export const DEFAULT_CALENDAR_LIMIT = 50
export const MAX_CALENDAR_LIMIT = 200
export const DEFAULT_EPISODES_PER_PAGE = 100
export const MAX_EPISODES_PER_PAGE = 200
export const DEFAULT_RANDOM_LIMIT = 1
export const MAX_RANDOM_LIMIT = 10

/** Simkl requires this attribution wherever trending data is displayed. */
export const TRENDING_ATTRIBUTION = 'Trending on Simkl'

/** Placeholder substituted for any occurrence of `clientId` in model-facing text. */
export const REDACTED = '[REDACTED]'

/** A classified Simkl failure. `message` never contains `clientId`. */
export class SimklError extends Error {
  readonly status?: number
  readonly retryAfterMs?: number

  constructor(
    message: string,
    readonly code: SimklErrorCode,
    options?: { cause?: unknown; status?: number; retryAfterMs?: number },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined)
    this.name = 'SimklError'
    if (options?.status !== undefined) this.status = options.status
    if (options?.retryAfterMs !== undefined) this.retryAfterMs = options.retryAfterMs
  }
}

/** Resolved options for {@link SimklClient}. */
export interface SimklClientOptions {
  /** Simkl app `client_id` (required for `api.simkl.com`, optional for `data.simkl.in`). */
  clientId: string
  /** Origin of Simkl's main API (`https://api.simkl.com`). */
  apiUrl?: string
  /** Origin of Simkl's static CDN (`https://data.simkl.in`). */
  dataUrl?: string
  /** Application name sent via `app-name` and `User-Agent`. */
  appName?: string
  /** Application version sent via `app-version` and `User-Agent`. */
  appVersion?: string
  /** Per-request HTTP timeout in milliseconds. */
  timeoutMs: number
  /** Injectable clock (`Date` or epoch ms) for deterministic calendar tests. */
  now?: () => number
}

/** Replace every literal occurrence of a secret/clientId in free text. */
export function redactText(text: string, secret: string): string {
  return secret.length > 0 ? text.split(secret).join(REDACTED) : text
}

// ── Kind & URL helpers ─────────────────────────────────────────────────────

/** Normalize any Simkl kind spelling (`movie`/`movies`, `show`/`shows`/`tv`, `anime`). */
export function normalizeKind(raw: string | null | undefined): SimklKind | undefined {
  if (raw === null || raw === undefined) return undefined
  switch (raw.trim().toLowerCase()) {
    case 'movie':
    case 'movies':
    case 'movie_release':
      return 'movie'
    case 'show':
    case 'shows':
    case 'tv':
      return 'show'
    case 'anime':
      return 'anime'
    default:
      return undefined
  }
}

/** Path segment for `/movies/{id}`, `/tv/{id}`, `/anime/{id}` and `https://simkl.com/{section}/{id}`. */
export function kindSection(kind: SimklKind): 'movies' | 'tv' | 'anime' {
  switch (kind) {
    case 'movie':
      return 'movies'
    case 'show':
      return 'tv'
    case 'anime':
      return 'anime'
  }
}

/** Path segment for `/search/{type}` and `type` parameter on `/redirect` and `/search/random`. */
export function kindSearchType(kind: SimklKind): 'movie' | 'tv' | 'anime' {
  switch (kind) {
    case 'movie':
      return 'movie'
    case 'show':
      return 'tv'
    case 'anime':
      return 'anime'
  }
}

/** Directory segment on `data.simkl.in/discover/trending/{type}/...`. */
export function kindTrendingType(kind: SimklKind): 'movies' | 'tv' | 'anime' {
  return kindSection(kind)
}

/** Filename stem on `data.simkl.in/calendar/v2/{type}.json`. */
export function kindCalendarType(kind: SimklKind): 'movie_release' | 'tv' | 'anime' {
  switch (kind) {
    case 'movie':
      return 'movie_release'
    case 'show':
      return 'tv'
    case 'anime':
      return 'anime'
  }
}

/** Build the canonical `https://simkl.com/...` URL required by Simkl's attribution terms. */
export function simklUrl(kind: SimklKind, simklId: number, slug?: string): string {
  const cleanSlug = slug?.trim().replace(/^\/+|\/+$/g, '') ?? ''
  return cleanSlug !== ''
    ? `https://simkl.com/${kindSection(kind)}/${String(simklId)}/${cleanSlug}`
    : `https://simkl.com/${kindSection(kind)}/${String(simklId)}`
}

/** Build a full poster URL from Simkl's poster path fragment. */
export function posterUrl(poster: string | null | undefined): string | undefined {
  const clean = nonBlank(poster)?.replace(/^\/+/, '')
  if (clean === undefined) return undefined
  if (clean.startsWith('http://') || clean.startsWith('https://')) return clean
  return `https://wsrv.nl/?url=https://simkl.in/posters/${clean}_m.webp&q=90`
}

// ── Selector & Redirect Parsing ────────────────────────────────────────────

/**
 * Parse a flexible title selector accepted by `simkl_catalog`:
 * - Bare positive integer: `"17465"` → `{ type: 'simkl', simklId: 17465 }`
 * - Prefixed Simkl ID: `"simkl:17465"` or `"id:17465"`
 * - Simkl URL: `"https://simkl.com/tv/17465/breaking-bad"` → `{ type: 'simkl', simklId: 17465, kindHint: 'show' }`
 * - Bare IMDb ID: `"tt0903747"` → `{ type: 'external', source: 'imdb', id: 'tt0903747' }`
 * - Prefixed external ID: `"imdb:tt0903747"`, `"tmdb:1396"`, `"tvdb:81189"`, `"mal:5114"`, `"anidb:6529"`, `"anilist:5114"`, `"kitsu:3936"`
 */
export function parseTitleSelector(raw: string): SimklTitleSelector {
  const trimmed = raw.trim()
  if (trimmed === '') {
    throw new SimklError('Title ID selector must not be empty', 'SIMKL_INVALID_REQUEST')
  }

  // Full or protocol-relative Simkl URL.
  const urlParsed = parseSimklLocation(trimmed)
  if (urlParsed !== undefined) {
    return { type: 'simkl', simklId: urlParsed.simklId, kindHint: urlParsed.kind }
  }

  // Bare positive integer -> Simkl ID.
  if (/^[1-9]\d*$/.test(trimmed)) {
    return { type: 'simkl', simklId: Number(trimmed) }
  }

  // Bare IMDb ID (`tt1234567`).
  if (/^tt\d{4,}$/i.test(trimmed)) {
    return { type: 'external', source: 'imdb', id: trimmed.toLowerCase() }
  }

  // Prefixed `<namespace>:<value>`.
  const colonIdx = trimmed.indexOf(':')
  if (colonIdx > 0) {
    const prefix = trimmed.slice(0, colonIdx).trim().toLowerCase()
    const value = trimmed.slice(colonIdx + 1).trim()
    if (value === '') {
      throw new SimklError(`Missing ID value after "${prefix}:"`, 'SIMKL_INVALID_REQUEST')
    }
    if (prefix === 'simkl' || prefix === 'id') {
      if (!/^[1-9]\d*$/.test(value)) {
        throw new SimklError(`Simkl ID must be a positive integer, got "${value}"`, 'SIMKL_INVALID_REQUEST')
      }
      return { type: 'simkl', simklId: Number(value) }
    }
    const kindPrefix = normalizeKind(prefix)
    if (kindPrefix !== undefined && /^[1-9]\d*$/.test(value)) {
      return { type: 'simkl', simklId: Number(value), kindHint: kindPrefix }
    }
    if ((SIMKL_EXTERNAL_ID_SOURCES as readonly string[]).includes(prefix)) {
      const normalizedValue = prefix === 'imdb' ? value.toLowerCase() : value
      return { type: 'external', source: prefix as SimklExternalIdSource, id: normalizedValue }
    }
  }

  throw new SimklError(
    `Unrecognized title ID "${trimmed}". Pass a Simkl ID (e.g. "17465" or "simkl:17465"), an IMDb ID ("tt0903747"), a Simkl URL, or a prefixed external ID ("tmdb:1396", "tvdb:81189", "mal:5114", "anidb:6529", "anilist:5114", "kitsu:3936"). To search by name, pass \`query\` instead.`,
    'SIMKL_INVALID_REQUEST',
  )
}

/**
 * Parse a Simkl title URL or `/redirect` `Location` header value such as:
 * - `https://simkl.com/tv/17465/breaking-bad`
 * - `//simkl.com/movies/390066/whiplash`
 * - `/anime/40398/fullmetal-alchemist-brotherhood`
 *
 * Returns `undefined` when `location` is empty, points to bare `//simkl.com`, or is not a Simkl title URL.
 */
export function parseSimklLocation(location: string | null | undefined): { kind: SimklKind; simklId: number; slug?: string } | undefined {
  if (location === null || location === undefined) return undefined
  let path = location.trim()
  if (path === '') return undefined
  if (path.startsWith('https://simkl.com')) path = path.slice('https://simkl.com'.length)
  else if (path.startsWith('http://simkl.com')) path = path.slice('http://simkl.com'.length)
  else if (path.startsWith('//simkl.com')) path = path.slice('//simkl.com'.length)
  else if (!path.startsWith('/')) return undefined

  if (path === '' || path === '/') return undefined
  const segments = path.replace(/^\/+/, '').split('/')
  const kind = normalizeKind(segments[0])
  const idRaw = segments[1]
  if (kind === undefined || idRaw === undefined || !/^[1-9]\d*$/.test(idRaw)) return undefined
  const slug = nonBlank(segments[2])
  return {
    kind,
    simklId: Number(idRaw),
    ...(slug !== undefined ? { slug } : {}),
  }
}

// ── Wire normalizers ───────────────────────────────────────────────────────

function nonBlank(value: string | null | undefined): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed !== '' ? trimmed : undefined
}

function positiveInt(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) return value
  if (typeof value === 'string' && /^[1-9]\d*$/.test(value.trim())) return Number(value.trim())
  return undefined
}

function nonNegativeInt(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) return value
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) return Number(value.trim())
  return undefined
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function extId(value: string | number | null | undefined): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return nonBlank(value as string | null | undefined)
}

function parseYear(raw: unknown): number | undefined {
  const n = positiveInt(raw)
  if (n !== undefined && n >= 1880 && n <= 2200) return n
  if (typeof raw === 'string') {
    const match = /\b(19\d{2}|20\d{2})\b/.exec(raw)
    if (match !== null) return Number(match[1])
  }
  return undefined
}

/** Normalize `SimklWireIds` when a valid `simkl` or `simkl_id` is present. */
export function mapIds(wire: SimklWireIds | null | undefined, fallbackSimklId?: number): SimklIds | undefined {
  const simklId = positiveInt(wire?.simkl) ?? positiveInt(wire?.simkl_id) ?? fallbackSimklId
  if (simklId === undefined) return undefined
  const slug = nonBlank(wire?.slug)
  const imdb = extId(wire?.imdb)
  const tmdb = extId(wire?.tmdb)
  const tvdb = extId(wire?.tvdb)
  const mal = extId(wire?.mal)
  const anidb = extId(wire?.anidb)
  const anilist = extId(wire?.anilist)
  const kitsu = extId(wire?.kitsu)
  return {
    simklId,
    ...(slug !== undefined ? { slug } : {}),
    ...(imdb !== undefined ? { imdb } : {}),
    ...(tmdb !== undefined ? { tmdb } : {}),
    ...(tvdb !== undefined ? { tvdb } : {}),
    ...(mal !== undefined ? { mal } : {}),
    ...(anidb !== undefined ? { anidb } : {}),
    ...(anilist !== undefined ? { anilist } : {}),
    ...(kitsu !== undefined ? { kitsu } : {}),
  }
}

function mapRatings(wire: Record<string, SimklWireRating | null | undefined> | null | undefined): Record<string, SimklRating> {
  const out: Record<string, SimklRating> = {}
  if (wire === null || wire === undefined || typeof wire !== 'object') return out
  for (const [source, val] of Object.entries(wire)) {
    if (val === null || val === undefined || typeof val !== 'object') continue
    const rating = finiteNumber(val.rating)
    const votes = nonNegativeInt(val.votes)
    if (rating !== undefined || votes !== undefined) {
      out[source.toLowerCase()] = {
        ...(rating !== undefined ? { rating: Math.round(rating * 100) / 100 } : {}),
        ...(votes !== undefined ? { votes } : {}),
      }
    }
  }
  return out
}

function attachCardRatings(card: SimklTitleCard, ratings: Record<string, SimklRating>): SimklTitleCard {
  const simklScore = ratings['simkl']?.rating
  const imdbScore = ratings['imdb']?.rating
  const malScore = ratings['mal']?.rating
  return {
    ...card,
    ...(simklScore !== undefined ? { rating: simklScore } : {}),
    ...(imdbScore !== undefined ? { imdbRating: imdbScore } : {}),
    ...(malScore !== undefined ? { malRating: malScore } : {}),
  }
}

/** Normalize one search result from `GET /search/{type}`. */
export function mapSearchItem(wire: SimklWireSearchItem, fallbackKind: SimklKind): SimklTitleCard | undefined {
  const title = nonBlank(wire?.title)
  const ids = mapIds(wire?.ids)
  if (title === undefined || ids === undefined) return undefined
  const kind = normalizeKind(wire.endpoint_type) ?? fallbackKind
  const enTitle = nonBlank(wire.title_en)
  const year = parseYear(wire.year)
  // On anime search results, `type` holds the anime format (`tv`, `movie`, `ova`, `ona`, `special`).
  const animeType = kind === 'anime' ? nonBlank(wire.type)?.toLowerCase() : undefined
  const poster = posterUrl(wire.poster)
  const rank = positiveInt(wire.rank)
  const ratings = mapRatings(wire.ratings)
  const urlSlug = ids.slug ?? parseSimklLocation(wire.url)?.slug
  const base: SimklTitleCard = {
    kind,
    title,
    ...(enTitle !== undefined && enTitle !== title ? { enTitle } : {}),
    ...(year !== undefined ? { year } : {}),
    simklId: ids.simklId,
    url: simklUrl(kind, ids.simklId, urlSlug),
    ...(animeType !== undefined ? { animeType } : {}),
    ...(poster !== undefined ? { poster } : {}),
    ...(rank !== undefined ? { rank } : {}),
    ids: urlSlug !== undefined && ids.slug === undefined ? { ...ids, slug: urlSlug } : ids,
  }
  return attachCardRatings(base, ratings)
}

/** Normalize a related/recommended title embedded inside a full title record. */
export function mapRelatedTitle(wire: SimklWireRelatedTitle, fallbackKind: SimklKind): SimklTitleCard | undefined {
  const title = nonBlank(wire?.title)
  const ids = mapIds(wire?.ids)
  if (title === undefined || ids === undefined) return undefined
  const kind = normalizeKind(wire.type) ?? fallbackKind
  const enTitle = nonBlank(wire.en_title)
  const year = parseYear(wire.year)
  const animeType = nonBlank(wire.anime_type)?.toLowerCase()
  const poster = posterUrl(wire.poster)
  const rank = positiveInt(wire.rank)
  const ratings = mapRatings(wire.ratings)
  const base: SimklTitleCard = {
    kind,
    title,
    ...(enTitle !== undefined && enTitle !== title ? { enTitle } : {}),
    ...(year !== undefined ? { year } : {}),
    simklId: ids.simklId,
    url: simklUrl(kind, ids.simklId, ids.slug),
    ...(animeType !== undefined ? { animeType } : {}),
    ...(poster !== undefined ? { poster } : {}),
    ...(rank !== undefined ? { rank } : {}),
    ids,
  }
  return attachCardRatings(base, ratings)
}

/** Normalize a full title detail payload from `GET /{section}/{id}`. */
export function mapTitleDetails(wire: SimklWireTitle, fallbackKind: SimklKind): SimklTitleDetails | undefined {
  const title = nonBlank(wire?.title)
  const ids = mapIds(wire?.ids)
  if (title === undefined || ids === undefined) return undefined
  const kind = normalizeKind(wire.type) ?? fallbackKind
  const enTitle = nonBlank(wire.en_title)
  const year = parseYear(wire.year)
  const animeType = nonBlank(wire.anime_type)?.toLowerCase()
  const poster = posterUrl(wire.poster)
  const rank = positiveInt(wire.rank)
  const ratings = mapRatings(wire.ratings)
  const card = attachCardRatings({
    kind,
    title,
    ...(enTitle !== undefined && enTitle !== title ? { enTitle } : {}),
    ...(year !== undefined ? { year } : {}),
    simklId: ids.simklId,
    url: simklUrl(kind, ids.simklId, ids.slug),
    ...(animeType !== undefined ? { animeType } : {}),
    ...(poster !== undefined ? { poster } : {}),
    ...(rank !== undefined ? { rank } : {}),
    ids,
  }, ratings)

  const seenRelated = new Set<string>()
  const related: SimklTitleCard[] = []
  const rawRelated = [...(wire.similar ?? []), ...(wire.users_recommendations ?? [])]
  for (const item of rawRelated) {
    const mapped = mapRelatedTitle(item, kind)
    if (mapped === undefined) continue
    const key = `${mapped.kind}:${String(mapped.simklId)}`
    if (seenRelated.has(key)) continue
    seenRelated.add(key)
    related.push(mapped)
    if (related.length >= 12) break
  }

  const runtimeNum = positiveInt(wire.runtime)
  const runtimeStr = typeof wire.runtime === 'string' && runtimeNum === undefined ? nonBlank(wire.runtime) : undefined
  const genres = Array.isArray(wire.genres)
    ? wire.genres.map(g => nonBlank(g)).filter((g): g is string => g !== undefined)
    : []
  const studios = Array.isArray(wire.studios)
    ? wire.studios.map(s => nonBlank(s?.name)).filter((s): s is string => s !== undefined)
    : []
  const overview = nonBlank(wire.overview)
  const certification = nonBlank(wire.certification)
  const country = nonBlank(wire.country)
  const network = nonBlank(wire.network)
  const director = nonBlank(wire.director)
  const status = nonBlank(wire.status)?.toLowerCase()
  const released = nonBlank(wire.released)
  const firstAired = nonBlank(wire.first_aired)
  const lastAired = nonBlank(wire.last_aired)
  const totalEpisodes = positiveInt(wire.total_episodes)

  return {
    card,
    ...(overview !== undefined ? { overview } : {}),
    genres,
    ...(runtimeNum !== undefined ? { runtime: runtimeNum } : {}),
    ...(runtimeStr !== undefined ? { runtimeText: runtimeStr } : {}),
    ...(certification !== undefined ? { certification } : {}),
    ...(country !== undefined ? { country } : {}),
    ...(network !== undefined ? { network } : {}),
    ...(director !== undefined ? { director } : {}),
    studios,
    ...(status !== undefined ? { status } : {}),
    ...(released !== undefined ? { released } : {}),
    ...(firstAired !== undefined ? { firstAired } : {}),
    ...(lastAired !== undefined ? { lastAired } : {}),
    ...(totalEpisodes !== undefined ? { totalEpisodes } : {}),
    ratings,
    related,
  }
}

/** Normalize a CDN data-file title (`data.simkl.in` trending or calendar metadata). */
export function mapDataTitle(wire: SimklWireDataTitle, kind: SimklKind, fallbackSimklId?: number): SimklTitleCard | undefined {
  const title = nonBlank(wire?.title)
  const loc = parseSimklLocation(wire?.url)
  const ids = mapIds(wire?.ids, fallbackSimklId ?? loc?.simklId)
  if (title === undefined || ids === undefined) return undefined
  const slug = ids.slug ?? loc?.slug
  const year = parseYear(wire.release_date)
  const animeType = nonBlank(wire.anime_type)?.toLowerCase()
  const poster = posterUrl(wire.poster)
  const rank = positiveInt(wire.rank)
  const ratings = mapRatings(wire.ratings)
  const enTitle = nonBlank(wire.title_romaji)
  const base: SimklTitleCard = {
    kind,
    title,
    ...(enTitle !== undefined && enTitle !== title ? { enTitle } : {}),
    ...(year !== undefined ? { year } : {}),
    simklId: ids.simklId,
    url: simklUrl(kind, ids.simklId, slug),
    ...(animeType !== undefined ? { animeType } : {}),
    ...(poster !== undefined ? { poster } : {}),
    ...(rank !== undefined ? { rank } : {}),
    ids: slug !== undefined && ids.slug === undefined ? { ...ids, slug } : ids,
  }
  return attachCardRatings(base, ratings)
}

/** Normalize one episode from `GET /{tv|anime}/episodes/{id}`. */
export function mapEpisode(wire: SimklWireEpisode): SimklEpisodeItem {
  const season = positiveInt(wire?.season)
  const episode = positiveInt(wire?.episode)
  const title = nonBlank(wire?.title)
  const description = nonBlank(wire?.description)
  const special = wire?.type?.toLowerCase() === 'special'
  const aired = wire?.aired === true
  const date = nonBlank(wire?.date)
  const simklId = positiveInt(wire?.ids?.simkl_id) ?? positiveInt(wire?.ids?.simkl)
  return {
    ...(season !== undefined ? { season } : {}),
    ...(episode !== undefined ? { episode } : {}),
    ...(title !== undefined ? { title } : {}),
    ...(description !== undefined ? { description } : {}),
    special,
    aired,
    ...(date !== undefined ? { date } : {}),
    ...(simklId !== undefined ? { simklId } : {}),
  }
}

// ── Calendar Date Math (UTC `YYYY-MM-DD`) ──────────────────────────────────

const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/

/** Validate and parse a `YYYY-MM-DD` date string into UTC epoch milliseconds at `00:00:00Z`. */
export function parseIsoDateUtc(dateStr: string): number {
  const match = ISO_DATE_PATTERN.exec(dateStr.trim())
  if (match === null) {
    throw new SimklError(`Invalid date "${dateStr}": expected YYYY-MM-DD`, 'SIMKL_INVALID_REQUEST')
  }
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const ms = Date.UTC(year, month - 1, day)
  const check = new Date(ms)
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    throw new SimklError(`Invalid calendar date "${dateStr}"`, 'SIMKL_INVALID_REQUEST')
  }
  return ms
}

/** Format UTC epoch milliseconds as `YYYY-MM-DD`. */
export function formatIsoDateUtc(ms: number): string {
  const d = new Date(ms)
  const y = String(d.getUTCFullYear()).padStart(4, '0')
  const m = String(d.getUTCMonth() + 1).padStart(2, '0')
  const day = String(d.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

const DAY_MS = 86_400_000

/**
 * Choose which `data.simkl.in` calendar files cover `[fromMs, untilMs)`.
 * Mirrors `simkl-mcp`: Simkl's rolling file (`null`) covers yesterday through
 * +31 days from `todayMs`; any range outside that window fetches each touched
 * `{ year, month }` archive file.
 */
export function selectCalendarFiles(
  todayMs: number,
  fromMs: number,
  untilMs: number,
): (null | { year: number; month: number })[] {
  const lastMs = untilMs - DAY_MS
  const yesterdayMs = todayMs - DAY_MS
  const todayDate = new Date(todayMs)
  const monthAheadMs = Date.UTC(todayDate.getUTCFullYear(), todayDate.getUTCMonth() + 1, todayDate.getUTCDate())

  if (fromMs >= yesterdayMs && lastMs <= monthAheadMs) {
    return [null]
  }

  const start = new Date(fromMs)
  const last = new Date(lastMs)
  let year = start.getUTCFullYear()
  let month = start.getUTCMonth() + 1
  const endYear = last.getUTCFullYear()
  const endMonth = last.getUTCMonth() + 1

  const out: { year: number; month: number }[] = []
  while (year < endYear || (year === endYear && month <= endMonth)) {
    out.push({ year, month })
    month += 1
    if (month > 12) {
      month = 1
      year += 1
    }
  }
  return out
}

// ── HTTP Client ────────────────────────────────────────────────────────────

/** Public-catalog Simkl API & CDN client. */
export class SimklClient {
  private readonly clientId: string
  private readonly apiUrl: string
  private readonly dataUrl: string
  private readonly appName: string
  private readonly appVersion: string
  private readonly timeoutMs: number
  private readonly now: () => number

  constructor(options: SimklClientOptions) {
    this.clientId = options.clientId.trim()
    this.apiUrl = (options.apiUrl ?? DEFAULT_API_URL).replace(/\/+$/, '')
    this.dataUrl = (options.dataUrl ?? DEFAULT_DATA_URL).replace(/\/+$/, '')
    this.appName = nonBlank(options.appName) ?? DEFAULT_APP_NAME
    this.appVersion = nonBlank(options.appVersion) ?? DEFAULT_APP_VERSION
    this.timeoutMs = options.timeoutMs
    this.now = options.now ?? (() => Date.now())
  }

  /** Whether `clientId` is configured for `api.simkl.com` endpoints (`search`, `title`, `episodes`, `random`). */
  hasClientId(): boolean {
    return this.clientId.length > 0 && URL.canParse(this.apiUrl)
  }

  /** Whether static CDN feeds (`trending`, `calendar`) have a valid `dataUrl`. */
  hasDataUrl(): boolean {
    return URL.canParse(this.dataUrl)
  }

  /**
   * Search Simkl for movies, TV shows, or anime by text query.
   * When `kind` is omitted, searches all three categories in parallel.
   */
  async search(request: SimklSearchRequest, signal?: AbortSignal): Promise<SimklSearchResult> {
    const query = request.query.trim()
    if (query === '') {
      throw new SimklError('Search query must not be empty', 'SIMKL_INVALID_REQUEST')
    }
    const limit = Math.min(Math.max(1, request.limit ?? DEFAULT_SEARCH_LIMIT), MAX_SEARCH_LIMIT)
    const page = Math.max(1, request.page ?? 1)
    if (page > 20) {
      throw new SimklError('Simkl search supports pages 1 through 20', 'SIMKL_INVALID_REQUEST')
    }

    const kinds: readonly SimklKind[] = request.kind !== undefined ? [request.kind] : SIMKL_KINDS
    const perKindLists = await Promise.all(
      kinds.map(async (kind) => {
        const params = new URLSearchParams({
          q: query,
          page: String(page),
          limit: String(limit),
          extended: 'full',
        })
        const body = await this.fetchApi(`/search/${kindSearchType(kind)}`, params, { method: 'GET', signal })
        if (!Array.isArray(body)) return []
        return (body as SimklWireSearchItem[])
          .map(item => mapSearchItem(item, kind))
          .filter((card): card is SimklTitleCard => card !== undefined)
      }),
    )

    return {
      query,
      ...(request.kind !== undefined ? { kind: request.kind } : {}),
      results: perKindLists.flat(),
    }
  }

  /**
   * Resolve a `SimklTitleSelector` to a concrete `(kind, simklId)` pair.
   * External IDs (`imdb:...`, `tmdb:...`, `mal:...`, etc.) resolve through
   * Simkl's lightweight `GET /redirect` (`301 Location` header, no redirect followed).
   * When a bare Simkl ID has no `kind`, tries `kind` or probes `show` -> `movie` -> `anime`.
   */
  async resolveSelector(
    selector: SimklTitleSelector,
    explicitKind?: SimklKind,
    signal?: AbortSignal,
  ): Promise<{ kind: SimklKind; simklId: number }> {
    if (selector.type === 'simkl') {
      const kind = explicitKind ?? selector.kindHint
      if (kind !== undefined) return { kind, simklId: selector.simklId }
      // Probe public Cloudflare-cached detail endpoints to discover which kind owns this Simkl ID.
      for (const candidate of ['show', 'movie', 'anime'] as const) {
        const found = await this.fetchTitleById(candidate, selector.simklId, signal)
        if (found !== undefined) return { kind: found.card.kind, simklId: selector.simklId }
      }
      throw new SimklError(`Simkl has no movie, show, or anime with ID ${String(selector.simklId)}`, 'SIMKL_NOT_FOUND')
    }

    const params = new URLSearchParams({
      to: 'simkl',
      [selector.source]: selector.id,
    })
    const hint = explicitKind ?? selector.kindHint
    if (hint !== undefined) params.set('type', kindSearchType(hint))

    const location = await this.fetchRedirectLocation('/redirect', params, signal)
    const parsed = parseSimklLocation(location)
    if (parsed === undefined) {
      throw new SimklError(
        `Simkl has no title matching ${selector.source}:${selector.id}`,
        'SIMKL_NOT_FOUND',
      )
    }
    return { kind: parsed.kind, simklId: parsed.simklId }
  }

  /**
   * Fetch full details and related/recommended titles for one movie, show, or anime.
   */
  async getTitle(request: SimklGetTitleRequest, signal?: AbortSignal): Promise<SimklTitleDetails> {
    const { selector, kind: explicitKind } = request
    // Fast path when selector is a numeric Simkl ID with no kind: probe once instead of double-fetching.
    if (selector.type === 'simkl' && explicitKind === undefined && selector.kindHint === undefined) {
      for (const candidate of ['show', 'movie', 'anime'] as const) {
        const details = await this.fetchTitleById(candidate, selector.simklId, signal)
        if (details !== undefined) return details
      }
      throw new SimklError(`Simkl has no movie, show, or anime with ID ${String(selector.simklId)}`, 'SIMKL_NOT_FOUND')
    }

    const resolved = await this.resolveSelector(selector, explicitKind, signal)
    const details = await this.fetchTitleById(resolved.kind, resolved.simklId, signal)
    if (details !== undefined) return details

    // A TV show is occasionally filed under `anime` (or vice-versa) when the caller guessed `kind`.
    if (resolved.kind === 'show' || resolved.kind === 'anime') {
      const alternate: SimklKind = resolved.kind === 'show' ? 'anime' : 'show'
      const fallback = await this.fetchTitleById(alternate, resolved.simklId, signal)
      if (fallback !== undefined) return fallback
    }

    throw new SimklError(`Simkl has no ${resolved.kind} with ID ${String(resolved.simklId)}`, 'SIMKL_NOT_FOUND')
  }

  /**
   * Fetch paginated episodes for a TV show or anime (`GET /{tv|anime}/episodes/{id}`).
   */
  async getEpisodes(request: SimklGetEpisodesRequest, signal?: AbortSignal): Promise<SimklEpisodesResult> {
    const page = Math.max(1, request.page ?? 1)
    const perPage = Math.min(Math.max(1, request.perPage ?? DEFAULT_EPISODES_PER_PAGE), MAX_EPISODES_PER_PAGE)
    const details = await this.getTitle({
      selector: request.selector,
      ...(request.kind !== undefined ? { kind: request.kind } : {}),
    }, signal)

    if (details.card.kind === 'movie') {
      throw new SimklError(`"${details.card.title}" is a movie and has no episodes`, 'SIMKL_INVALID_REQUEST')
    }

    const section = kindSection(details.card.kind)
    const body = await this.fetchApi(`/${section}/episodes/${String(details.card.simklId)}`, new URLSearchParams(), {
      method: 'GET',
      signal,
    })
    if (!Array.isArray(body)) {
      throw new SimklError('Simkl returned a non-array episode list', 'SIMKL_BAD_RESPONSE')
    }

    const allEpisodes = (body as SimklWireEpisode[])
      .map(mapEpisode)
      .filter(ep => request.season === undefined || ep.season === request.season)

    const total = allEpisodes.length
    const pageCount = Math.max(1, Math.ceil(total / perPage))
    const skip = (page - 1) * perPage
    const episodes = allEpisodes.slice(skip, skip + perPage)

    return {
      title: details.card,
      ...(request.season !== undefined ? { season: request.season } : {}),
      episodes,
      page,
      pageCount,
      total,
    }
  }

  /**
   * Fetch trending movies, TV shows, or anime from `data.simkl.in` (zero auth required).
   * Supports genre filtering (`period` is forced to `'month'`, matching Simkl's CDN layout).
   */
  async getTrending(request: SimklTrendingRequest = {}, signal?: AbortSignal): Promise<SimklTrendingResult> {
    const kind: SimklKind = request.kind ?? 'movie'
    const genreSlug = nonBlank(request.genre)?.toLowerCase()
    const period: SimklPeriod = request.period ?? (genreSlug !== undefined ? 'month' : 'week')
    const limit = Math.min(Math.max(1, request.limit ?? DEFAULT_TRENDING_LIMIT), MAX_TRENDING_LIMIT)

    let rawList: SimklWireDataTitle[]
    if (genreSlug === undefined) {
      const size = limit > 100 ? 500 : 100
      const path = `/discover/trending/${kindTrendingType(kind)}/${period}_${String(size)}.json`
      const body = await this.fetchData(path, signal)
      if (!Array.isArray(body)) {
        throw new SimklError('Simkl CDN returned a non-array trending payload', 'SIMKL_BAD_RESPONSE')
      }
      rawList = body as SimklWireDataTitle[]
    } else {
      if (period !== 'month') {
        throw new SimklError('Simkl trending by genre only supports period="month"', 'SIMKL_INVALID_REQUEST')
      }
      const genres = await this.getTrendingGenres(kind, signal)
      if (!genres.some(g => g.slug === genreSlug)) {
        const valid = genres.map(g => g.slug).join(', ')
        throw new SimklError(
          `Unknown ${kind} genre "${genreSlug}". Valid genres: ${valid}`,
          'SIMKL_INVALID_REQUEST',
        )
      }
      const path = `/discover/trending/${kindTrendingType(kind)}/genre/${genreSlug}_month_500.json`
      const body = await this.fetchData(path, signal)
      if (!Array.isArray(body)) {
        throw new SimklError('Simkl CDN returned a non-array genre trending payload', 'SIMKL_BAD_RESPONSE')
      }
      rawList = body as SimklWireDataTitle[]
    }

    const items: SimklTrendingItem[] = []
    for (const entry of rawList) {
      if (items.length >= limit) break
      const card = mapDataTitle(entry, kind)
      if (card === undefined) continue
      const watched = nonNegativeInt(entry.watched)
      const watching = nonNegativeInt(entry.watching)
      const planToWatch = nonNegativeInt(entry.plan_to_watch)
      const overview = nonBlank(entry.overview)
      const genres = Array.isArray(entry.genres)
        ? entry.genres.map(g => nonBlank(g)).filter((g): g is string => g !== undefined)
        : []
      items.push({
        rank: items.length + 1,
        title: card,
        ...(watched !== undefined ? { watched } : {}),
        ...(watching !== undefined ? { watching } : {}),
        ...(planToWatch !== undefined ? { planToWatch } : {}),
        ...(overview !== undefined ? { overview } : {}),
        genres,
      })
    }

    return {
      attribution: TRENDING_ATTRIBUTION,
      kind,
      period,
      ...(genreSlug !== undefined ? { genre: genreSlug } : {}),
      items,
    }
  }

  /** Fetch valid genre slugs for `kind` on `data.simkl.in`. */
  async getTrendingGenres(kind: SimklKind, signal?: AbortSignal): Promise<SimklGenreInfo[]> {
    const body = await this.fetchData(`/discover/trending/${kindTrendingType(kind)}/genre/index.json`, signal)
    if (!Array.isArray(body)) {
      throw new SimklError('Simkl CDN returned a non-array genre index', 'SIMKL_BAD_RESPONSE')
    }
    const out: SimklGenreInfo[] = []
    for (const g of body as SimklWireGenre[]) {
      const name = nonBlank(g?.name)
      const slug = nonBlank(g?.slug)?.toLowerCase()
      if (name !== undefined && slug !== undefined) {
        out.push({ name, slug, count: nonNegativeInt(g.count) ?? 0 })
      }
    }
    return out
  }

  /**
   * Fetch upcoming airings and movie releases from `data.simkl.in` (zero auth required).
   * Supports both `/calendar/v2/...` (`{ calendar, metadata }`) and flat v1 arrays.
   */
  async getCalendar(request: SimklCalendarRequest = {}, signal?: AbortSignal): Promise<SimklCalendarResult> {
    const todayStr = formatIsoDateUtc(this.now())
    const todayMs = parseIsoDateUtc(todayStr)
    const fromStr = request.from !== undefined ? request.from.trim() : todayStr
    const fromMs = parseIsoDateUtc(fromStr)
    const days = request.days ?? DEFAULT_CALENDAR_DAYS
    if (!Number.isInteger(days) || days < 1 || days > MAX_CALENDAR_DAYS) {
      throw new SimklError(`days must be an integer between 1 and ${String(MAX_CALENDAR_DAYS)}`, 'SIMKL_INVALID_REQUEST')
    }
    const limit = Math.min(Math.max(1, request.limit ?? DEFAULT_CALENDAR_LIMIT), MAX_CALENDAR_LIMIT)
    const untilMs = fromMs + days * DAY_MS
    const needle = request.query?.trim().toLowerCase() ?? ''

    const kinds: readonly SimklKind[] = request.kind !== undefined ? [request.kind] : SIMKL_KINDS
    const files = selectCalendarFiles(todayMs, fromMs, untilMs)

    const items: (SimklCalendarItem & { sortMs: number })[] = []
    for (const kind of kinds) {
      const calType = kindCalendarType(kind)
      for (const file of files) {
        const path = file === null
          ? `/calendar/v2/${calType}.json`
          : `/calendar/v2/${String(file.year)}/${String(file.month)}/${calType}.json`
        const body = await this.fetchData(path, signal)
        for (const parsed of parseCalendarPayload(body, kind)) {
          if (parsed.sortMs < fromMs || parsed.sortMs >= untilMs) continue
          if (needle !== '' && !parsed.title.title.toLowerCase().includes(needle) && !(parsed.title.enTitle?.toLowerCase().includes(needle) ?? false)) {
            continue
          }
          items.push(parsed)
        }
      }
    }

    items.sort((a, b) => a.sortMs - b.sortMs || a.title.simklId - b.title.simklId)
    const total = items.length
    const page = items.slice(0, limit).map(({ sortMs: _sortMs, ...rest }) => rest)

    return {
      from: formatIsoDateUtc(fromMs),
      days,
      ...(request.kind !== undefined ? { kind: request.kind } : {}),
      total,
      truncated: total > limit,
      items: page,
    }
  }

  /**
   * Pick random movie(s), TV show(s), or anime matching optional filters via
   * `POST /search/random`, hydrating each returned Simkl ID with full title cards.
   */
  async getRandom(request: SimklRandomRequest = {}, signal?: AbortSignal): Promise<SimklTitleDetails[]> {
    const limit = Math.min(Math.max(1, request.limit ?? DEFAULT_RANDOM_LIMIT), MAX_RANDOM_LIMIT)
    const params = new URLSearchParams({ service: 'simkl' })
    if (request.kind !== undefined) params.set('type', kindSearchType(request.kind))
    if (request.genre !== undefined && request.genre.trim() !== '') params.set('genre', request.genre.trim().toLowerCase())
    if (request.yearFrom !== undefined) params.set('year_from', String(request.yearFrom))
    if (request.yearTo !== undefined) params.set('year_to', String(request.yearTo))
    if (request.minRating !== undefined) params.set('rating_from', String(request.minRating))
    if (limit > 1) params.set('limit', String(limit))

    const body = await this.fetchApi('/search/random', params, { method: 'POST', signal })
    const rawItems: { simkl_id?: unknown; simkl_url?: unknown }[] = Array.isArray(body)
      ? (body as { simkl_id?: unknown; simkl_url?: unknown }[])
      : (body !== null && typeof body === 'object' ? [body as { simkl_id?: unknown; simkl_url?: unknown }] : [])

    const resolvedRefs: { kind?: SimklKind; simklId: number }[] = []
    for (const item of rawItems) {
      const simklId = positiveInt(item?.simkl_id)
      if (simklId === undefined) continue
      const loc = typeof item?.simkl_url === 'string' ? parseSimklLocation(item.simkl_url) : undefined
      const resolvedKind = loc?.kind ?? request.kind
      resolvedRefs.push({
        simklId,
        ...(resolvedKind !== undefined ? { kind: resolvedKind } : {}),
      })
    }

    if (resolvedRefs.length === 0) return []

    const hydrated = await Promise.all(
      resolvedRefs.map(ref =>
        this.getTitle({
          selector: {
            type: 'simkl',
            simklId: ref.simklId,
            ...(ref.kind !== undefined ? { kindHint: ref.kind } : {}),
          },
        }, signal),
      ),
    )
    return hydrated
  }

  // ── Internal HTTP helpers ────────────────────────────────────────────────

  private async fetchTitleById(kind: SimklKind, simklId: number, signal?: AbortSignal): Promise<SimklTitleDetails | undefined> {
    const body = await this.fetchApi(`/${kindSection(kind)}/${String(simklId)}`, new URLSearchParams(), {
      method: 'GET',
      signal,
      allowNotFound: true,
    })
    if (body === undefined || body === null) return undefined
    // Simkl returns `200 []` for an unknown title ID.
    if (Array.isArray(body) && body.length === 0) return undefined
    if (typeof body !== 'object' || Array.isArray(body)) {
      throw new SimklError('Simkl returned an unexpected title payload', 'SIMKL_BAD_RESPONSE')
    }
    const details = mapTitleDetails(body as SimklWireTitle, kind)
    if (details === undefined) return undefined
    // Guard against Simkl occasionally returning a mismatched ID record.
    if (details.card.simklId !== simklId) {
      throw new SimklError(
        `Simkl returned title ID ${String(details.card.simklId)} when ${String(simklId)} was requested`,
        'SIMKL_BAD_RESPONSE',
      )
    }
    return details
  }

  private standardAppParams(base?: URLSearchParams): URLSearchParams {
    const params = new URLSearchParams(base)
    params.set('app-name', this.appName)
    params.set('app-version', this.appVersion)
    return params
  }

  private userAgent(): string {
    return `${this.appName}/${this.appVersion}`
  }

  private async fetchApi(
    path: string,
    params: URLSearchParams,
    options: { method: 'GET' | 'POST'; signal?: AbortSignal | undefined; allowNotFound?: boolean | undefined },
  ): Promise<unknown> {
    if (!this.hasClientId()) {
      throw new SimklError(
        'Simkl Client ID is not configured: set `clientId` or $SIMKL_CLIENT_ID (register a free app at https://simkl.com/settings/developer/ — no user login or OAuth token needed). Trending and calendar views work without a Client ID.',
        'SIMKL_NOT_CONFIGURED',
      )
    }
    const url = new URL(this.apiUrl + path)
    url.search = this.standardAppParams(params).toString()

    return this.executeJson(url, {
      method: options.method,
      headers: {
        'simkl-api-key': this.clientId,
        'accept': 'application/json',
        'user-agent': this.userAgent(),
      },
      redirect: 'error',
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
      ...(options.allowNotFound !== undefined ? { allowNotFound: options.allowNotFound } : {}),
    })
  }

  private async fetchRedirectLocation(path: string, params: URLSearchParams, signal?: AbortSignal): Promise<string | undefined> {
    if (!this.hasClientId()) {
      throw new SimklError(
        'Simkl Client ID is not configured: set `clientId` or $SIMKL_CLIENT_ID to resolve external IDs',
        'SIMKL_NOT_CONFIGURED',
      )
    }
    const url = new URL(this.apiUrl + path)
    url.search = this.standardAppParams(params).toString()

    const { combined, classifyAbort } = this.createSignal(signal)
    let response: Response
    try {
      response = await fetch(url, {
        method: 'GET',
        redirect: 'manual',
        headers: {
          'simkl-api-key': this.clientId,
          'user-agent': this.userAgent(),
        },
        signal: combined,
      })
    } catch (error: unknown) {
      throw classifyAbort(error)
        ?? new SimklError(
          redactText(`Simkl request failed: ${String(error)}`, this.clientId),
          'SIMKL_NETWORK_ERROR',
          { cause: error },
        )
    }

    if (response.status >= 300 && response.status < 400) {
      return response.headers.get('location') ?? undefined
    }
    if (response.status === 404) return undefined
    await this.throwHttpError(response, classifyAbort)
  }

  private async fetchData(path: string, signal?: AbortSignal): Promise<unknown> {
    if (!this.hasDataUrl()) {
      throw new SimklError('Simkl `dataUrl` is invalid', 'SIMKL_NOT_CONFIGURED')
    }
    const url = new URL(this.dataUrl + path)
    const headers: Record<string, string> = {
      'accept': 'application/json',
      'user-agent': this.userAgent(),
    }
    if (this.clientId !== '') headers['simkl-api-key'] = this.clientId
    return this.executeJson(url, {
      method: 'GET',
      headers,
      redirect: 'follow',
      ...(signal !== undefined ? { signal } : {}),
    })
  }

  private createSignal(signal?: AbortSignal): {
    combined: AbortSignal
    classifyAbort: (error: unknown) => SimklError | undefined
  } {
    const timeout = AbortSignal.timeout(this.timeoutMs)
    const combined = signal !== undefined ? AbortSignal.any([signal, timeout]) : timeout
    const classifyAbort = (error: unknown): SimklError | undefined => {
      if (signal?.aborted === true) {
        return new SimklError('Simkl request aborted', 'SIMKL_ABORTED', { cause: error })
      }
      if (timeout.aborted) {
        return new SimklError(`Simkl request timed out after ${String(this.timeoutMs)}ms`, 'SIMKL_TIMEOUT', { cause: error })
      }
      return undefined
    }
    return { combined, classifyAbort }
  }

  private async executeJson(
    url: URL,
    options: {
      method: 'GET' | 'POST'
      headers: Record<string, string>
      redirect: RequestRedirect
      signal?: AbortSignal
      allowNotFound?: boolean
    },
  ): Promise<unknown> {
    const { combined, classifyAbort } = this.createSignal(options.signal)
    let response: Response
    try {
      response = await fetch(url, {
        method: options.method,
        headers: options.headers,
        redirect: options.redirect,
        signal: combined,
      })
    } catch (error: unknown) {
      throw classifyAbort(error)
        ?? new SimklError(
          redactText(`Simkl request failed: ${String(error)}`, this.clientId),
          'SIMKL_NETWORK_ERROR',
          { cause: error },
        )
    }

    if (options.allowNotFound === true && response.status === 404) {
      return undefined
    }

    if (!response.ok) {
      await this.throwHttpError(response, classifyAbort)
    }

    let textBody: string
    try {
      textBody = await response.text()
    } catch (error: unknown) {
      throw classifyAbort(error)
        ?? new SimklError('Failed to read Simkl response body', 'SIMKL_BAD_RESPONSE', { cause: error })
    }

    if (textBody.trim() === '') return null

    let parsed: unknown
    try {
      parsed = JSON.parse(textBody)
    } catch (error: unknown) {
      throw new SimklError('Simkl returned an unparseable JSON body', 'SIMKL_BAD_RESPONSE', { cause: error })
    }

    // Simkl sometimes returns HTTP 200 carrying `{ "error": "..." }` (e.g. `client_id_failed`, `not_found`, `premium_only`).
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const errObj = parsed as SimklWireErrorBody
      const errCode = nonBlank(errObj.error)
      if (errCode !== undefined) {
        if (errCode.toLowerCase() === 'not_found') {
          if (options.allowNotFound === true) return undefined
          return []
        }
        const status = typeof errObj.code === 'number' ? errObj.code : response.status
        const code = classifyErrorCode(status, errCode)
        const detail = nonBlank(errObj.message) ?? nonBlank(errObj.error_description) ?? errCode
        throw new SimklError(
          redactText(`Simkl API error (${errCode}): ${detail}`, this.clientId),
          code,
          { status },
        )
      }
    }

    return parsed
  }

  private async throwHttpError(
    response: Response,
    classifyAbort: (error: unknown) => SimklError | undefined,
  ): Promise<never> {
    const status = response.status
    let errCode: string | undefined
    let detail = ''
    try {
      const body = (await response.json()) as SimklWireErrorBody
      errCode = nonBlank(body?.error)
      detail = nonBlank(body?.message) ?? nonBlank(body?.error_description) ?? errCode ?? ''
    } catch (error: unknown) {
      const aborted = classifyAbort(error)
      if (aborted !== undefined) throw aborted
    }

    const retryAfterHeader = response.headers.get('retry-after')
    const retryAfterSec = retryAfterHeader !== null && /^\d+$/.test(retryAfterHeader.trim())
      ? Number(retryAfterHeader.trim())
      : undefined
    const code = classifyErrorCode(status, errCode)
    const label = errCode !== undefined && detail !== errCode && detail !== ''
      ? `${errCode} — ${detail}`
      : (detail !== '' ? detail : (errCode ?? ''))
    const message = `Simkl API error (HTTP ${String(status)})${label !== '' ? `: ${label}` : ''}`
    throw new SimklError(
      redactText(message, this.clientId),
      code,
      {
        status,
        ...(retryAfterSec !== undefined ? { retryAfterMs: retryAfterSec * 1_000 } : {}),
      },
    )
  }
}

function classifyErrorCode(status: number, simklError?: string): SimklErrorCode {
  const errLower = simklError?.toLowerCase()
  if (status === 401 || status === 403 || status === 412 || errLower === 'client_id_failed' || errLower === 'invalid_token') {
    return 'SIMKL_UNAUTHORIZED'
  }
  if (status === 429 || errLower === 'rate_limit' || errLower === 'user_limit_exceeded' || errLower === 'app_limit_exceeded') {
    return 'SIMKL_RATE_LIMITED'
  }
  if (status === 404 || errLower === 'not_found') {
    return 'SIMKL_NOT_FOUND'
  }
  if (status >= 200 && status < 300 && errLower !== undefined) {
    return 'SIMKL_API_FAILURE'
  }
  return 'SIMKL_HTTP_ERROR'
}

/** Parse both `calendar/v2/*.json` (`{ calendar, metadata }`) and v1 array payloads. */
export function parseCalendarPayload(
  body: unknown,
  kind: SimklKind,
): (SimklCalendarItem & { sortMs: number })[] {
  const out: (SimklCalendarItem & { sortMs: number })[] = []
  if (body === null || body === undefined) return out

  if (Array.isArray(body)) {
    for (const raw of body as SimklWireCalendarV1Entry[]) {
      const dateStr = nonBlank(raw?.date)
      if (dateStr === undefined) continue
      const sortMs = Date.parse(dateStr)
      if (Number.isNaN(sortMs)) continue
      const title = mapDataTitle(raw, kind)
      if (title === undefined) continue
      const season = positiveInt(raw.episode?.season)
      const episode = positiveInt(raw.episode?.episode)
      const episodeTitle = nonBlank(raw.episode?.title)
      const finaleType = positiveInt(raw.finale_type)
      out.push({
        date: dateStr,
        day: formatIsoDateUtc(sortMs),
        title,
        ...(season !== undefined ? { season } : {}),
        ...(episode !== undefined ? { episode } : {}),
        ...(episodeTitle !== undefined ? { episodeTitle } : {}),
        ...(finaleType !== undefined ? { finaleType } : {}),
        sortMs,
      })
    }
    return out
  }

  if (typeof body === 'object') {
    const file = body as SimklWireCalendarV2File
    if (!Array.isArray(file.calendar)) return out
    const metadata = file.metadata ?? {}
    for (const entry of file.calendar) {
      const simklId = positiveInt(entry?.simkl_id)
      const dateStr = nonBlank(entry?.date)
      if (simklId === undefined || dateStr === undefined) continue
      const sortMs = Date.parse(dateStr)
      if (Number.isNaN(sortMs)) continue
      const meta = metadata[String(simklId)]
      if (meta === undefined) continue
      const title = mapDataTitle(meta, kind, simklId)
      if (title === undefined) continue
      const season = positiveInt(entry.episode?.season)
      const episode = positiveInt(entry.episode?.episode)
      const episodeTitle = nonBlank(entry.episode?.title)
      const finaleType = positiveInt(entry.finale_type)
      out.push({
        date: dateStr,
        day: formatIsoDateUtc(sortMs),
        title,
        ...(season !== undefined ? { season } : {}),
        ...(episode !== undefined ? { episode } : {}),
        ...(episodeTitle !== undefined ? { episodeTitle } : {}),
        ...(finaleType !== undefined ? { finaleType } : {}),
        sortMs,
      })
    }
  }

  return out
}
