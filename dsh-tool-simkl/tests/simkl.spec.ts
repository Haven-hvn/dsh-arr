import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { checkSessionLog } from '@deepseek-ai/dsh-session'
import type { SessionHeader, SessionId } from '@deepseek-ai/dsh-session'
import { ArraySessionData, SessionDataService } from '@deepseek-ai/dsh-session-data'
import type { SessionData, SessionDataCreateOptions, SessionDataReadOptions, SessionDataWriteOptions } from '@deepseek-ai/dsh-session-data'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as SimklPlugin from '../src/index.ts'
import {
  formatIsoDateUtc,
  inferView,
  mapDataTitle,
  mapEpisode,
  mapSearchItem,
  mapTitleDetails,
  normalizeKind,
  parseIsoDateUtc,
  parseSimklLocation,
  parseTitleSelector,
  posterUrl,
  redactText,
  resolveConfig,
  selectCalendarFiles,
  SimklClient,
  SimklError,
  simklUrl,
  TRENDING_ATTRIBUTION,
} from '../src/index.ts'

const CLIENT_ID = 'simkl_test_client_id_secret_12345'

// ── Fixtures ───────────────────────────────────────────────────────────────

const movieSearchFixture = [
  {
    title: 'Whiplash',
    year: 2014,
    endpoint_type: 'movie',
    poster: '26/2607398377c9a92a54',
    url: '/movies/390066/whiplash',
    rank: 42,
    ids: {
      simkl_id: 390066,
      slug: 'whiplash',
      imdb: 'tt2582802',
      tmdb: '244786',
    },
    ratings: {
      simkl: { rating: 8.6, votes: 4200 },
      imdb: { rating: 8.5, votes: 950000 },
    },
  },
]

const showSearchFixture = [
  {
    title: 'Breaking Bad',
    year: '2008',
    endpoint_type: 'show',
    poster: '10/10875781f174a4c8f5',
    ep_count: 62,
    status: 'ended',
    rank: 1,
    ids: {
      simkl_id: 17465,
      slug: 'breaking-bad',
      imdb: 'tt0903747',
      tmdb: 1396,
      tvdb: '81189',
    },
    ratings: {
      simkl: { rating: 9.4, votes: 18500 },
      imdb: { rating: 9.5, votes: 2100000 },
    },
  },
]

const animeSearchFixture = [
  {
    title: 'Hagane no Renkinjutsushi: Fullmetal Alchemist',
    title_en: 'Fullmetal Alchemist: Brotherhood',
    year: 2009,
    endpoint_type: 'anime',
    type: 'tv',
    poster: '40/40398poster',
    ep_count: 64,
    ids: {
      simkl_id: 40398,
      slug: 'fullmetal-alchemist-brotherhood',
      mal: '5114',
      anidb: '6107',
      anilist: 5114,
    },
    ratings: {
      simkl: { rating: 9.2, votes: 12000 },
      mal: { rating: 9.1, votes: 2000000 },
    },
  },
]

const breakingBadDetailFixture = {
  title: 'Breaking Bad',
  year: 2008,
  type: 'tv',
  ids: {
    simkl: 17465,
    slug: 'breaking-bad',
    imdb: 'tt0903747',
    tmdb: '1396',
    tvdb: '81189',
  },
  overview: 'A chemistry teacher diagnosed with inoperable lung cancer turns to manufacturing and selling methamphetamine.',
  poster: '10/10875781f174a4c8f5',
  genres: ['Crime', 'Drama', 'Thriller'],
  runtime: 47,
  certification: 'TV-MA',
  country: 'us',
  network: 'AMC',
  status: 'Ended',
  first_aired: '2008-01-20',
  last_aired: '2013-09-29',
  total_episodes: 62,
  rank: 1,
  ratings: {
    simkl: { rating: 9.4, votes: 18500 },
    imdb: { rating: 9.5, votes: 2100000 },
  },
  similar: [
    {
      title: 'Better Call Saul',
      year: 2015,
      type: 'tv',
      ids: { simkl: 493172, slug: 'better-call-saul', imdb: 'tt3032476', tmdb: '60059' },
      ratings: { simkl: { rating: 8.9, votes: 9000 }, imdb: { rating: 9.0, votes: 650000 } },
    },
  ],
  users_recommendations: [
    {
      title: 'Better Call Saul', // duplicate to verify deduplication
      year: 2015,
      type: 'tv',
      ids: { simkl: 493172, slug: 'better-call-saul' },
    },
    {
      title: 'The Wire',
      year: 2002,
      type: 'tv',
      ids: { simkl: 5756, slug: 'the-wire', imdb: 'tt0306414' },
      ratings: { imdb: { rating: 9.3, votes: 380000 } },
    },
  ],
}

const whiplashDetailFixture = {
  title: 'Whiplash',
  year: 2014,
  type: 'movie',
  ids: {
    simkl: 390066,
    slug: 'whiplash',
    imdb: 'tt2582802',
    tmdb: '244786',
  },
  overview: 'Under the direction of a ruthless instructor, a talented young drummer begins to pursue perfection at any cost.',
  genres: ['Drama', 'Music'],
  runtime: 107,
  certification: 'R',
  country: 'us',
  director: 'Damien Chazelle',
  released: '2014-10-10',
  ratings: {
    simkl: { rating: 8.6, votes: 4200 },
    imdb: { rating: 8.5, votes: 950000 },
  },
  similar: [],
  users_recommendations: [],
}

const episodesFixture = [
  {
    title: 'Pilot',
    description: 'Walter White begins a new life.',
    season: 1,
    episode: 1,
    type: 'episode',
    aired: true,
    date: '2008-01-20T05:00:00Z',
    ids: { simkl_id: 900001 },
  },
  {
    title: 'Cat\'s in the Bag...',
    season: 1,
    episode: 2,
    type: 'episode',
    aired: true,
    date: '2008-01-27T05:00:00Z',
    ids: { simkl_id: 900002 },
  },
  {
    title: 'Seven Thirty-Seven',
    season: 2,
    episode: 1,
    type: 'episode',
    aired: true,
    date: '2009-03-08T05:00:00Z',
    ids: { simkl_id: 900003 },
  },
  {
    title: 'Behind the Scenes',
    type: 'special',
    aired: false,
    ids: { simkl_id: 900099 },
  },
]

const trendingMoviesFixture = [
  {
    title: 'Dune: Part Two',
    url: '/movies/1416124/dune-part-two',
    poster: '15/15875781f174a4c8f5',
    release_date: '03/01/2024',
    rank: 12,
    watched: 9200,
    watching: 0,
    plan_to_watch: 4500,
    genres: ['Science Fiction', 'Adventure'],
    overview: 'Paul Atreides unites with Chani and the Fremen.',
    ids: {
      simkl_id: 1416124,
      slug: 'dune-part-two',
      imdb: 'tt15239678',
      tmdb: '693134',
    },
    ratings: {
      simkl: { rating: 8.7, votes: 5100 },
      imdb: { rating: 8.5, votes: 520000 },
    },
  },
  {
    title: 'Whiplash',
    url: '/movies/390066/whiplash',
    release_date: '10/10/2014',
    genres: ['Drama', 'Music'],
    ids: { simkl_id: 390066, slug: 'whiplash', imdb: 'tt2582802' },
    ratings: { simkl: { rating: 8.6, votes: 4200 } },
  },
]

const genresFixture = [
  { name: 'Action', slug: 'action', count: 500 },
  { name: 'Science Fiction', slug: 'science-fiction', count: 500 },
  { name: 'Drama', slug: 'drama', count: 500 },
]

const calendarTvV2Fixture = {
  calendar: [
    {
      simkl_id: 17465,
      date: '2026-12-12T02:00:00Z',
      finale_type: 2,
      episode: { season: 5, episode: 16, title: 'Felina', runtime: 55 },
    },
    {
      simkl_id: 493172,
      date: '2026-12-20T03:00:00Z',
      finale_type: null,
      episode: { season: 6, episode: 13, title: 'Saul Gone', runtime: 63 },
    },
  ],
  metadata: {
    '17465': {
      title: 'Breaking Bad',
      url: '/tv/17465/breaking-bad',
      release_date: '2008-01-20T05:00:00Z',
      ids: { simkl_id: 17465, slug: 'breaking-bad', imdb: 'tt0903747', tvdb: '81189' },
      ratings: { imdb: { rating: 9.5, votes: 2100000 } },
      genres: ['Crime', 'Drama'],
    },
    '493172': {
      title: 'Better Call Saul',
      url: '/tv/493172/better-call-saul',
      release_date: '2015-02-08T05:00:00Z',
      ids: { simkl_id: 493172, slug: 'better-call-saul', imdb: 'tt3032476' },
      ratings: { imdb: { rating: 9.0, votes: 650000 } },
      genres: ['Crime', 'Drama'],
    },
  },
}

const calendarMovieV2Fixture = {
  calendar: [
    {
      simkl_id: 1416124,
      date: '2026-12-14T00:00:00Z',
      finale_type: null,
      episode: null,
    },
  ],
  metadata: {
    '1416124': {
      title: 'Dune: Part Two',
      url: '/movies/1416124/dune-part-two',
      release_date: '2026-12-14T00:00:00Z',
      ids: { simkl_id: 1416124, slug: 'dune-part-two', imdb: 'tt15239678', tmdb: '693134' },
    },
  },
}

const calendarAnimeEmptyFixture = {
  calendar: [],
  metadata: {},
}

// ── Fake Simkl API + CDN HTTP Server ───────────────────────────────────────

let server: Server
let apiUrl: string
let dataUrl: string
let requests: IncomingMessage[] = []
let failWith: { status: number; body: string; headers?: Record<string, string> } | undefined

beforeAll(async () => {
  server = createServer((req, res) => {
    requests.push(req)
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')

    if (failWith !== undefined) {
      res.writeHead(failWith.status, { 'content-type': 'application/json', ...failWith.headers })
      res.end(failWith.body)
      return
    }

    // CDN routes under /data/... require NO client_id!
    if (url.pathname.startsWith('/data/')) {
      const cdnPath = url.pathname.slice('/data'.length)
      res.writeHead(200, { 'content-type': 'application/json' })
      if (cdnPath === '/discover/trending/movies/week_100.json' || cdnPath === '/discover/trending/movies/today_100.json') {
        res.end(JSON.stringify(trendingMoviesFixture))
        return
      }
      if (cdnPath === '/discover/trending/movies/genre/index.json') {
        res.end(JSON.stringify(genresFixture))
        return
      }
      if (cdnPath === '/discover/trending/movies/genre/science-fiction_month_500.json') {
        res.end(JSON.stringify([trendingMoviesFixture[0]]))
        return
      }
      if (cdnPath === '/calendar/v2/tv.json' || cdnPath === '/calendar/v2/2026/12/tv.json') {
        res.end(JSON.stringify(calendarTvV2Fixture))
        return
      }
      if (cdnPath === '/calendar/v2/movie_release.json' || cdnPath === '/calendar/v2/2026/12/movie_release.json') {
        res.end(JSON.stringify(calendarMovieV2Fixture))
        return
      }
      if (cdnPath === '/calendar/v2/anime.json' || cdnPath === '/calendar/v2/2026/12/anime.json') {
        res.end(JSON.stringify(calendarAnimeEmptyFixture))
        return
      }
      res.statusCode = 404
      res.end(JSON.stringify({ error: 'not_found' }))
      return
    }

    // API routes under /api/... require simkl-api-key header (or client_id param).
    if (url.pathname.startsWith('/api/')) {
      const key = req.headers['simkl-api-key'] ?? url.searchParams.get('client_id')
      if (key !== CLIENT_ID) {
        // Simkl notoriously returns 200 or 412 with client_id_failed
        res.writeHead(412, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'client_id_failed', code: 412, message: 'Your client_id is wrong' }))
        return
      }

      const apiPath = url.pathname.slice('/api'.length)

      if (apiPath === '/redirect') {
        const imdb = url.searchParams.get('imdb')
        const tmdb = url.searchParams.get('tmdb')
        const type = url.searchParams.get('type')
        if (imdb === 'tt0903747' || (tmdb === '1396' && type === 'tv')) {
          res.writeHead(301, { location: 'https://simkl.com/tv/17465/breaking-bad' })
          res.end()
          return
        }
        if (imdb === 'tt2582802' || (tmdb === '244786' && type === 'movie')) {
          res.writeHead(301, { location: '//simkl.com/movies/390066/whiplash' })
          res.end()
          return
        }
        // Simkl's convention for unmatched /redirect: bare //simkl.com
        res.writeHead(302, { location: '//simkl.com' })
        res.end()
        return
      }

      res.writeHead(200, { 'content-type': 'application/json' })

      if (apiPath === '/search/movie') {
        const q = (url.searchParams.get('q') ?? '').toLowerCase()
        res.end(JSON.stringify(q.includes('whiplash') || q.includes('all') ? movieSearchFixture : []))
        return
      }
      if (apiPath === '/search/tv') {
        const q = (url.searchParams.get('q') ?? '').toLowerCase()
        res.end(JSON.stringify(q.includes('breaking') || q.includes('all') ? showSearchFixture : []))
        return
      }
      if (apiPath === '/search/anime') {
        const q = (url.searchParams.get('q') ?? '').toLowerCase()
        res.end(JSON.stringify(q.includes('alchemist') || q.includes('all') ? animeSearchFixture : []))
        return
      }
      if (apiPath === '/tv/17465') {
        res.end(JSON.stringify(breakingBadDetailFixture))
        return
      }
      if (apiPath === '/movies/390066') {
        res.end(JSON.stringify(whiplashDetailFixture))
        return
      }
      if (apiPath === '/tv/390066' || apiPath === '/anime/390066' || apiPath === '/movies/999999' || apiPath === '/tv/999999' || apiPath === '/anime/999999') {
        // Simkl answers 200 [] for unknown IDs
        res.end('[]')
        return
      }
      if (apiPath === '/tv/episodes/17465') {
        res.end(JSON.stringify(episodesFixture))
        return
      }
      if (apiPath === '/search/random' && req.method === 'POST') {
        const limit = Number(url.searchParams.get('limit') ?? '1')
        if (url.searchParams.get('genre') === 'nonexistent') {
          res.end(JSON.stringify({ error: 'not_found' }))
          return
        }
        if (limit > 1) {
          res.end(JSON.stringify([
            { simkl_id: 390066, simkl_url: 'https://simkl.com/movies/390066/whiplash' },
            { simkl_id: 17465, simkl_url: 'https://simkl.com/tv/17465/breaking-bad' },
          ]))
          return
        }
        res.end(JSON.stringify({ simkl_id: 390066, simkl_url: 'https://simkl.com/movies/390066/whiplash' }))
        return
      }

      res.statusCode = 404
      res.end('{}')
      return
    }

    res.writeHead(404)
    res.end()
  })

  const address = await new Promise<AddressInfo>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve(server.address() as AddressInfo)
    })
  })
  const origin = `http://127.0.0.1:${String(address.port)}`
  apiUrl = `${origin}/api`
  dataUrl = `${origin}/data`
})

afterAll(async () => {
  await new Promise<void>((resolve) => {
    server.close(() => { resolve() })
  })
})

afterEach(() => {
  requests = []
  failWith = undefined
  vi.unstubAllGlobals()
})

// ── Harness Mount Helper ───────────────────────────────────────────────────

class MemorySessionData extends SessionDataService {
  protected async createData(header: SessionHeader, options: SessionDataCreateOptions): Promise<SessionData> {
    return new ArraySessionData(checkSessionLog(header.id, header, options.seed, options.inheritedEventCount, 'snapshot'), this)
  }
  async open(_id: SessionId, _options: SessionDataWriteOptions | SessionDataReadOptions): Promise<never> {
    throw new Error('memory session data: open unsupported')
  }
}

async function mount(config: SimklPlugin.Config = {}) {
  const ctx = new Context()
  await ctx.plugin(MemorySessionData)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  const fiber = await ctx.plugin(SimklPlugin, {
    clientId: CLIENT_ID,
    apiUrl,
    dataUrl,
    ...config,
  })
  let n = 0
  const call = async (toolName: string, args: unknown) => {
    const batch = await ctx.tools.execute({
      signal: new AbortController().signal,
      calls: [{ type: 'tool-call', id: ToolCallId(`c${String(++n)}`), name: toolName, arguments: JSON.stringify(args) }],
    })
    return batch.results[0]!.result
  }
  return { ctx, fiber, call }
}

function textOf(result: { content: readonly { type: string; text?: string }[] }): string {
  return result.content.map(block => block.text ?? '').join('')
}

// ── Unit Tests: Selectors, URLs, Calendar File Selection, Mapping ──────────

describe('selectors & URL helpers', () => {
  it('parses Simkl IDs, IMDb IDs, Simkl URLs, and prefixed external IDs', () => {
    expect(parseTitleSelector('17465')).toEqual({ type: 'simkl', simklId: 17465 })
    expect(parseTitleSelector('simkl:390066')).toEqual({ type: 'simkl', simklId: 390066 })
    expect(parseTitleSelector('id:40398')).toEqual({ type: 'simkl', simklId: 40398 })
    expect(parseTitleSelector('tv:17465')).toEqual({ type: 'simkl', simklId: 17465, kindHint: 'show' })
    expect(parseTitleSelector('TT0903747')).toEqual({ type: 'external', source: 'imdb', id: 'tt0903747' })
    expect(parseTitleSelector('imdb:TT2582802')).toEqual({ type: 'external', source: 'imdb', id: 'tt2582802' })
    expect(parseTitleSelector('tmdb:1396')).toEqual({ type: 'external', source: 'tmdb', id: '1396' })
    expect(parseTitleSelector('mal:5114')).toEqual({ type: 'external', source: 'mal', id: '5114' })
    expect(parseTitleSelector('https://simkl.com/tv/17465/breaking-bad')).toEqual({
      type: 'simkl',
      simklId: 17465,
      kindHint: 'show',
    })
  })

  it('rejects bare title names and malformed selectors with actionable guidance', () => {
    expect(() => parseTitleSelector('Breaking Bad')).toThrow(/Pass a Simkl ID/)
    expect(() => parseTitleSelector('   ')).toThrow(/must not be empty/)
    expect(() => parseTitleSelector('simkl:abc')).toThrow(/positive integer/)
    expect(() => parseTitleSelector('tmdb:')).toThrow(/Missing ID value/)
  })

  it('parses protocol-relative and full Simkl redirect locations and rejects bare roots', () => {
    expect(parseSimklLocation('https://simkl.com/tv/17465/breaking-bad')).toEqual({
      kind: 'show',
      simklId: 17465,
      slug: 'breaking-bad',
    })
    expect(parseSimklLocation('//simkl.com/movies/390066/whiplash')).toEqual({
      kind: 'movie',
      simklId: 390066,
      slug: 'whiplash',
    })
    expect(parseSimklLocation('//simkl.com')).toBeUndefined()
    expect(parseSimklLocation('https://simkl.com/')).toBeUndefined()
    expect(parseSimklLocation('https://example.com/tv/123')).toBeUndefined()
  })

  it('normalizes Simkl kind aliases and builds attribution URLs and posters', () => {
    expect(normalizeKind('movies')).toBe('movie')
    expect(normalizeKind('tv')).toBe('show')
    expect(normalizeKind('shows')).toBe('show')
    expect(normalizeKind('anime')).toBe('anime')
    expect(normalizeKind('unknown')).toBeUndefined()
    expect(simklUrl('show', 17465, 'breaking-bad')).toBe('https://simkl.com/tv/17465/breaking-bad')
    expect(simklUrl('movie', 390066)).toBe('https://simkl.com/movies/390066')
    expect(posterUrl('26/abc')).toBe('https://wsrv.nl/?url=https://simkl.in/posters/26/abc_m.webp&q=90')
    expect(redactText(`err with ${CLIENT_ID}`, CLIENT_ID)).toBe('err with [REDACTED]')
  })

  it('chooses rolling vs monthly archive calendar files matching simkl-mcp rules', () => {
    const today = parseIsoDateUtc('2026-10-10')
    expect(selectCalendarFiles(today, parseIsoDateUtc('2026-10-10'), parseIsoDateUtc('2026-10-17'))).toEqual([null])
    expect(selectCalendarFiles(today, parseIsoDateUtc('2026-10-09'), parseIsoDateUtc('2026-10-16'))).toEqual([null])
    expect(selectCalendarFiles(today, parseIsoDateUtc('2026-10-01'), parseIsoDateUtc('2026-10-08'))).toEqual([
      { year: 2026, month: 10 },
    ])
    expect(selectCalendarFiles(today, parseIsoDateUtc('2026-11-05'), parseIsoDateUtc('2026-11-12'))).toEqual([
      { year: 2026, month: 11 },
    ])
    // until is exclusive: [2026-09-25, 2026-10-01) touches only September
    expect(selectCalendarFiles(today, parseIsoDateUtc('2026-09-25'), parseIsoDateUtc('2026-10-01'))).toEqual([
      { year: 2026, month: 9 },
    ])
    expect(selectCalendarFiles(today, parseIsoDateUtc('2026-12-28'), parseIsoDateUtc('2027-01-04'))).toEqual([
      { year: 2026, month: 12 },
      { year: 2027, month: 1 },
    ])
    expect(formatIsoDateUtc(today)).toBe('2026-10-10')
  })

  it('infers progressive-disclosure views from natural parameter combinations', () => {
    expect(inferView({})).toBe('trending')
    expect(inferView({ kind: 'anime', period: 'today' })).toBe('trending')
    expect(inferView({ query: 'Whiplash' })).toBe('search')
    expect(inferView({ id: '17465' })).toBe('title')
    expect(inferView({ id: '17465', season: 1 })).toBe('episodes')
    expect(inferView({ from: '2026-12-11' })).toBe('calendar')
    expect(inferView({ days: 14, query: 'Breaking' })).toBe('calendar')
    expect(inferView({ minRating: 8, yearFrom: 2010 })).toBe('random')
  })

  it('normalizes search, detail, data, and episode wire records and deduplicates recommendations', () => {
    const searchCard = mapSearchItem(animeSearchFixture[0]!, 'anime')
    expect(searchCard).toMatchObject({
      kind: 'anime',
      title: 'Hagane no Renkinjutsushi: Fullmetal Alchemist',
      enTitle: 'Fullmetal Alchemist: Brotherhood',
      animeType: 'tv',
      simklId: 40398,
      malRating: 9.1,
      url: 'https://simkl.com/anime/40398/fullmetal-alchemist-brotherhood',
    })

    const detail = mapTitleDetails(breakingBadDetailFixture, 'show')
    expect(detail?.related).toHaveLength(2)
    expect(detail?.related.map(r => r.title)).toEqual(['Better Call Saul', 'The Wire'])

    const dataCard = mapDataTitle(trendingMoviesFixture[0]!, 'movie')
    expect(dataCard).toMatchObject({
      kind: 'movie',
      title: 'Dune: Part Two',
      year: 2024,
      simklId: 1416124,
      url: 'https://simkl.com/movies/1416124/dune-part-two',
    })

    const specialEp = mapEpisode(episodesFixture[3]!)
    expect(specialEp).toEqual({ title: 'Behind the Scenes', special: true, aired: false, simklId: 900099 })
  })

  it('resolves config defaults from environment variables', () => {
    const envMap: Record<string, string> = {
      SIMKL_CLIENT_ID: 'env_cid',
      SIMKL_API_URL: 'https://custom.api',
    }
    const resolved = resolveConfig({}, k => envMap[k])
    expect(resolved.clientId).toBe('env_cid')
    expect(resolved.apiUrl).toBe('https://custom.api')
    expect(resolved.dataUrl).toBe('https://data.simkl.in')
    expect(resolved.toolPrefix).toBe('simkl')
  })
})

// ── Integration Tests through real dsh-tools Registry ──────────────────────

describe('simkl_catalog tool integration', () => {
  it('registers no default export (Cordis function-plugin invariant) and disposes cleanly on HMR', async () => {
    expect('default' in SimklPlugin).toBe(false)
    const { ctx, fiber, call } = await mount()
    const ok = await call('simkl_catalog', { query: 'Whiplash', kind: 'movie' })
    expect(ok.isError).not.toBe(true)

    await fiber.dispose()
    const afterDispose = await call('simkl_catalog', { query: 'Whiplash', kind: 'movie' })
    expect(afterDispose.isError).toBe(true)
    expect(ctx).toBeDefined()
  })

  it('serves trending and calendar views with ZERO auth (no clientId configured)', async () => {
    const client = new SimklClient({
      clientId: '',
      apiUrl,
      dataUrl,
      timeoutMs: 10_000,
      now: () => parseIsoDateUtc('2026-12-11'),
    })

    const trending = await client.getTrending({ kind: 'movie', period: 'week', limit: 5 })
    expect(trending.attribution).toBe(TRENDING_ATTRIBUTION)
    expect(trending.items).toHaveLength(2)
    expect(trending.items[0]?.title.title).toBe('Dune: Part Two')

    const calendar = await client.getCalendar({ from: '2026-12-11', days: 7 })
    expect(calendar.total).toBe(2)
    expect(calendar.items.map(i => i.title.title)).toEqual(['Breaking Bad', 'Dune: Part Two'])

    // Meanwhile an API call without clientId fails cleanly with SIMKL_NOT_CONFIGURED
    await expect(client.search({ query: 'Whiplash' })).rejects.toMatchObject({
      name: 'SimklError',
      code: 'SIMKL_NOT_CONFIGURED',
    } satisfies Partial<SimklError>)
  })

  it('searches across all 3 kinds when kind is omitted, sending simkl-api-key header (never leaking in URLs)', async () => {
    const { call } = await mount()
    const result = await call('simkl_catalog', { query: 'all' })
    expect(result.isError).not.toBe(true)
    const text = textOf(result)
    expect(text).toContain('Whiplash (2014)')
    expect(text).toContain('Breaking Bad (2008)')
    expect(text).toContain('Fullmetal Alchemist: Brotherhood')
    expect(text).toContain('https://simkl.com/movies/390066/whiplash')
    expect(text).not.toContain(CLIENT_ID)

    // Verify client_id was sent in header rather than URL query string
    expect(requests.length).toBe(3)
    for (const req of requests) {
      expect(req.headers['simkl-api-key']).toBe(CLIENT_ID)
      expect(req.url).not.toContain(CLIENT_ID)
      expect(req.url).toContain('app-name=dsh-tool-simkl')
    }
  })

  it('resolves IMDb IDs via /redirect and returns full title details + deduplicated recommendations', async () => {
    const { call } = await mount()
    const result = await call('simkl_catalog', { id: 'tt0903747' })
    expect(result.isError).not.toBe(true)
    const text = textOf(result)
    expect(text).toContain('Breaking Bad (2008) · show (simkl:17465, imdb:tt0903747, tmdb:1396, tvdb:81189)')
    expect(text).toContain('network: AMC')
    expect(text).toContain('Related & recommended (2):')
    expect(text).toContain('1. Better Call Saul (2015)')
    expect(text).toContain('2. The Wire (2002)')
    expect(text).toContain('prowlarr_search({ query: "Breaking Bad", type: "tvsearch" })')
  })

  it('probes numeric Simkl IDs automatically when kind is omitted', async () => {
    const { call } = await mount()
    const result = await call('simkl_catalog', { id: '390066' })
    expect(result.isError).not.toBe(true)
    const text = textOf(result)
    expect(text).toContain('Whiplash (2014) · movie')
    expect(text).toContain('director: Damien Chazelle')
    expect(text).toContain('prowlarr_search({ query: "Whiplash", type: "movie" })')
  })

  it('requires kind when resolving ambiguous TMDB IDs', async () => {
    const { call } = await mount()
    const missingKind = await call('simkl_catalog', { id: 'tmdb:1396' })
    expect(missingKind.isError).toBe(true)
    expect(textOf(missingKind)).toContain('TMDB IDs are shared between movies and shows')

    const withKind = await call('simkl_catalog', { id: 'tmdb:1396', kind: 'show' })
    expect(withKind.isError).not.toBe(true)
    expect(textOf(withKind)).toContain('Breaking Bad (2008)')
  })

  it('fetches episode guides, supports season filtering, and rejects episodes on movies', async () => {
    const { call } = await mount()

    const s1 = await call('simkl_catalog', { id: '17465', kind: 'show', season: 1 })
    expect(s1.isError).not.toBe(true)
    const s1Text = textOf(s1)
    expect(s1Text).toContain('2 episode(s) (season 1)')
    expect(s1Text).toContain('S01E01 Pilot · 2008-01-20')
    expect(s1Text).toContain("S01E02 Cat's in the Bag...")
    expect(s1Text).not.toContain('S02E01')

    const allEps = await call('simkl_catalog', { id: '17465', kind: 'show', view: 'episodes' })
    expect(allEps.isError).not.toBe(true)
    expect(textOf(allEps)).toContain('Behind the Scenes (special, not aired)')

    const movieEps = await call('simkl_catalog', { id: '390066', kind: 'movie', view: 'episodes' })
    expect(movieEps.isError).toBe(true)
    expect(textOf(movieEps)).toContain('is a movie and has no episodes')
  })

  it('validates trending genre slugs and reports available genres on unknown slugs', async () => {
    const { call } = await mount()

    const ok = await call('simkl_catalog', { view: 'trending', kind: 'movie', genre: 'science-fiction' })
    expect(ok.isError).not.toBe(true)
    expect(textOf(ok)).toContain('Trending on Simkl (movie in science-fiction, month):')
    expect(textOf(ok)).toContain('Dune: Part Two')

    const badPeriod = await call('simkl_catalog', { view: 'trending', kind: 'movie', genre: 'action', period: 'today' })
    expect(badPeriod.isError).toBe(true)
    expect(textOf(badPeriod)).toContain('only supports period="month"')

    const badSlug = await call('simkl_catalog', { view: 'trending', kind: 'movie', genre: 'cyberpunk' })
    expect(badSlug.isError).toBe(true)
    expect(textOf(badSlug)).toContain('Valid genres: action, science-fiction, drama')
  })

  it('filters calendar entries by date window and optional title query', async () => {
    const { call } = await mount()
    const cal = await call('simkl_catalog', { from: '2026-12-11', days: 14, query: 'saul' })
    expect(cal.isError).not.toBe(true)
    const text = textOf(cal)
    expect(text).toContain('2026-12-20 S06E13 "Saul Gone"')
    expect(text).not.toContain('Breaking Bad')
  })

  it('supports random picks and hydrates returned Simkl IDs', async () => {
    const { call } = await mount()
    const single = await call('simkl_catalog', { view: 'random', kind: 'movie', minRating: 8 })
    expect(single.isError).not.toBe(true)
    expect(textOf(single)).toContain('Whiplash (2014)')

    const multi = await call('simkl_catalog', { view: 'random', limit: 2 })
    expect(multi.isError).not.toBe(true)
    expect(textOf(multi)).toContain('Random Simkl picks (2):')
    expect(textOf(multi)).toContain('1. Whiplash (2014)')
    expect(textOf(multi)).toContain('2. Breaking Bad (2008)')

    const empty = await call('simkl_catalog', { view: 'random', genre: 'nonexistent' })
    expect(empty.isError).not.toBe(true)
    expect(textOf(empty)).toContain('No random Simkl titles matched')
  })

  it('classifies HTTP 429, HTTP 200 embedded error bodies, and redacts clientId from errors', async () => {
    const { call } = await mount({ toolPrefix: 'media' })

    failWith = {
      status: 429,
      headers: { 'retry-after': '12' },
      body: JSON.stringify({ error: 'rate_limit', message: `Slow down ${CLIENT_ID}` }),
    }
    const rateLimited = await call('media_catalog', { query: 'Whiplash' })
    expect(rateLimited.isError).toBe(true)
    expect(textOf(rateLimited)).toContain('[REDACTED]')
    expect(textOf(rateLimited)).not.toContain(CLIENT_ID)

    failWith = {
      status: 200,
      body: JSON.stringify({ error: 'premium_only', message: 'VIP required' }),
    }
    const okError = await call('media_catalog', { query: 'Whiplash' })
    expect(okError.isError).toBe(true)
    expect(textOf(okError)).toContain('premium_only')
  })
})
