import { episodeReleaseMs, isPlaceholderArtworkUrl, object } from "./protocol.ts";
import type { ObjectValue } from "./protocol.ts";

export type UpstreamFetch = (url: URL, init: RequestInit) => Promise<Response>;

export interface EnrichmentKeys {
  tmdbApiKey?: string;
  mdblistApiKey?: string;
}

interface KitsuAnimeInfo {
  malId?: number;
  tvdbId?: number;
  tvdbSeason?: number;
  anilistId?: number;
  subtype?: string;
  startDate?: string;
  runtime?: string;
  status?: string;
  certification?: string;
  trailerKey?: string;
}

interface TmdbSeasonSummary {
  seasonNumber: number;
  airDate?: string;
}

interface TmdbSeasonCredits {
  castNames: string[];
  directors: string[];
  writers: string[];
  appCast: ObjectValue[];
  appDirectors: ObjectValue[];
  appWriters: ObjectValue[];
  trailers: ObjectValue[];
}

interface TmdbEnrichmentData extends TmdbSeasonCredits {
  tmdbId: number;
  imdbId?: string;
  tvdbId?: number;
  mediaType: "movie" | "tv";
  startDate?: string;
  description?: string;
  poster?: string;
  background?: string;
  releaseInfo?: string;
  runtime?: string;
  status?: string;
  country?: string;
  language?: string;
  certification?: string;
  seasons: TmdbSeasonSummary[];
}

interface DisplayFallbackData {
  runtime?: string;
  status?: string;
  country?: string;
  language?: string;
  certification?: string;
  castNames: string[];
  directors: string[];
  writers: string[];
  appCast: ObjectValue[];
  appDirectors: ObjectValue[];
  appWriters: ObjectValue[];
  trailers: ObjectValue[];
}

interface ResolvedEnrichment {
  verifiedMatch: boolean;
  transientError?: boolean;
  malId?: number;
  anilistId?: number;
  tvdbId?: number;
  tmdbId?: number;
  imdbId?: string;
  tmdb?: TmdbEnrichmentData;
  fallback?: DisplayFallbackData;
}

const enrichmentTTL = 6 * 3_600_000;
const negativeTTL = 15 * 60_000;
const maxEnrichmentEntries = 128;
const maxEnrichmentBytes = 1_048_576;
const enrichmentBudgetMs = 2_800;
const catalogPosterBudgetMs = 1_200;
const maxCatalogPosterLookups = 4;
const maxParentHops = 2;
const ytKeyPattern = /^[A-Za-z0-9_-]{11}$/;
const tmdbImageW500 = "https://image.tmdb.org/t/p/w500";
const tmdbImageW1280 = "https://image.tmdb.org/t/p/w1280";
const allowedHosts = new Set(["kitsu.app", "api.mdblist.com", "api.themoviedb.org"]);
const kitsuParentRoleOrder = new Map([
  ["parent_story", 0],
  ["full_story", 1],
  ["prequel", 2],
]);

function positiveInt(value: unknown): number | undefined {
  const num = typeof value === "number" ? value : typeof value === "string" && /^\d{1,12}$/.test(value.trim()) ? Number(value.trim()) : NaN;
  return Number.isSafeInteger(num) && num > 0 ? num : undefined;
}

function nonNegativeInt(value: unknown): number | undefined {
  const num = typeof value === "number" ? value : typeof value === "string" && /^\d{1,6}$/.test(value.trim()) ? Number(value.trim()) : NaN;
  return Number.isSafeInteger(num) && num >= 0 ? num : undefined;
}

function hasUsableArtwork(value: unknown): boolean {
  return typeof value === "string" && Boolean(value.trim()) && !isPlaceholderArtworkUrl(value);
}

function imdbString(value: unknown): string | undefined {
  return typeof value === "string" && /^tt\d{1,12}$/.test(value.trim()) ? value.trim() : undefined;
}

function tmdbIdentity(meta: ObjectValue): number | undefined {
  const id = meta.id;
  return typeof id === "string" && id.startsWith("tmdb:")
    ? positiveInt(id.slice(5))
    : positiveInt(meta.tmdbId ?? meta._tmdbId ?? object(meta.ids)?.tmdb);
}

function mapKitsuStatus(raw: unknown): string | undefined {
  const value = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (value === "finished") return "Ended";
  if (value === "current") return "Returning Series";
  if (value === "upcoming") return "Upcoming";
  if (value === "tba") return "TBA";
  return typeof raw === "string" && raw.trim() ? raw.trim() : undefined;
}

function mapKitsuCertification(raw: unknown): string | undefined {
  const value = typeof raw === "string" ? raw.trim().toUpperCase() : "";
  if (value === "G" || value === "PG" || value === "PG-13" || value === "R") return value;
  if (value === "R18") return "NC-17";
  return undefined;
}

function readReleaseStartYear(meta: ObjectValue): number | undefined {
  const raw = typeof meta.releaseInfo === "string" ? meta.releaseInfo.trim() : typeof meta.year === "string" ? meta.year.trim() : "";
  const yearMatch = /^(\d{4})/.exec(raw);
  if (yearMatch) return Number(yearMatch[1]);
  if (typeof meta.year === "number" && Number.isInteger(meta.year) && meta.year > 1900) return meta.year;
  return undefined;
}

function readFirstEpisodeMs(meta: ObjectValue): number | undefined {
  if (!Array.isArray(meta.videos)) return undefined;
  for (const raw of meta.videos) {
    const video = object(raw);
    if (!video) continue;
    const season = typeof video.season === "number" ? video.season : Number(video.season ?? 1);
    if (Number.isFinite(season) && season >= 1) {
      return episodeReleaseMs(video);
    }
  }
  return undefined;
}

function isSameTitleScope(tmdbDate: string | undefined, mediaType: "movie" | "tv", meta: ObjectValue, tvdbSeason?: number): boolean {
  if (tvdbSeason !== undefined && tvdbSeason > 1) return false;
  const targetType = meta.type === "movie" ? "movie" : "tv";
  if (targetType !== mediaType) return false;
  if (!tmdbDate || !/^\d{4}-\d{2}-\d{2}/.test(tmdbDate)) return false;

  const tmdbDay = tmdbDate.slice(0, 10);
  const tmdbYear = Number(tmdbDay.slice(0, 4));
  const tmdbMs = Date.parse(`${tmdbDay}T00:00:00Z`);
  const ep1Ms = readFirstEpisodeMs(meta);
  const startYear = readReleaseStartYear(meta);

  if (startYear !== undefined && tmdbYear === startYear) return true;
  if (ep1Ms !== undefined && Number.isFinite(tmdbMs) && Math.abs(tmdbMs - ep1Ms) <= 14 * 86_400_000) return true;
  return false;
}

function selectMatchingTmdbSeason(seasons: TmdbSeasonSummary[], subtype?: string, startDate?: string): number | undefined {
  if (!seasons.length) return undefined;
  if (subtype === "special" || subtype === "ova" || subtype === "music") {
    return seasons.some((s) => s.seasonNumber === 0) ? 0 : undefined;
  }
  const candidates = seasons.filter((s) => s.seasonNumber > 1 && s.airDate && /^\d{4}-\d{2}-\d{2}/.test(s.airDate));
  if (!candidates.length || !startDate || !/^\d{4}-\d{2}-\d{2}/.test(startDate)) return undefined;

  const courMs = Date.parse(`${startDate.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(courMs)) return undefined;

  let closestNum: number | undefined;
  let closestDiff = Infinity;
  let latestPriorNum: number | undefined;
  let latestPriorMs = -Infinity;

  for (const season of candidates) {
    const seasonMs = Date.parse(`${season.airDate!.slice(0, 10)}T00:00:00Z`);
    if (!Number.isFinite(seasonMs)) continue;
    const diff = Math.abs(seasonMs - courMs);
    if (diff <= 35 * 86_400_000 && diff < closestDiff) {
      closestDiff = diff;
      closestNum = season.seasonNumber;
    }
    if (seasonMs <= courMs + 7 * 86_400_000 && seasonMs >= latestPriorMs) {
      latestPriorMs = seasonMs;
      latestPriorNum = season.seasonNumber;
    }
  }
  return closestNum ?? latestPriorNum;
}

function extractCertification(data: ObjectValue, mediaType: "movie" | "tv"): string | undefined {
  const preferredCountries = ["US"];
  if (Array.isArray(data.origin_country)) {
    for (const c of data.origin_country) {
      if (typeof c === "string" && c.trim() && !preferredCountries.includes(c.trim())) {
        preferredCountries.push(c.trim());
      }
    }
  }
  if (Array.isArray(data.production_countries)) {
    for (const entry of data.production_countries) {
      const code = object(entry)?.iso_3166_1;
      if (typeof code === "string" && code.trim() && !preferredCountries.includes(code.trim())) {
        preferredCountries.push(code.trim());
      }
    }
  }

  if (mediaType === "tv") {
    const results = object(data.content_ratings)?.results;
    if (!Array.isArray(results)) return undefined;
    const entries = results.map(object).filter((entry): entry is ObjectValue => Boolean(entry));
    for (const code of preferredCountries) {
      const match = entries.find((entry) => entry.iso_3166_1 === code && typeof entry.rating === "string" && entry.rating.trim());
      if (match) return String(match.rating).trim();
    }
    return undefined;
  }
  const results = object(data.release_dates)?.results;
  if (!Array.isArray(results)) return undefined;
  const entries = results.map(object).filter((entry): entry is ObjectValue => Boolean(entry));
  for (const code of preferredCountries) {
    const country = entries.find((entry) => entry.iso_3166_1 === code);
    const releases = Array.isArray(country?.release_dates) ? country.release_dates.map(object) : [];
    const theatrical = releases.find((item) => item?.type === 3 && typeof item.certification === "string" && item.certification.trim());
    const fallback = releases.find((item) => typeof item?.certification === "string" && item.certification.trim());
    const cert = theatrical?.certification ?? fallback?.certification;
    if (typeof cert === "string" && cert.trim()) return cert.trim();
  }
  return undefined;
}

function formatTmdbRuntime(data: ObjectValue, mediaType: "movie" | "tv"): string | undefined {
  if (mediaType === "movie") {
    const minutes = positiveInt(data.runtime);
    return minutes ? `${minutes}min` : undefined;
  }
  const runtimes = Array.isArray(data.episode_run_time) ? data.episode_run_time : [];
  for (const entry of runtimes) {
    const minutes = positiveInt(entry);
    if (minutes) return `${minutes}min`;
  }
  const lastEp = positiveInt(object(data.last_episode_to_air)?.runtime);
  return lastEp ? `${lastEp}min` : undefined;
}

function extractCountries(data: ObjectValue): string | undefined {
  if (Array.isArray(data.origin_country)) {
    const codes = data.origin_country.filter((c): c is string => typeof c === "string" && Boolean(c.trim())).map((c) => c.trim());
    if (codes.length) return codes.join(", ");
  }
  if (Array.isArray(data.production_countries)) {
    const codes = data.production_countries
      .map(object)
      .map((entry) => typeof entry?.iso_3166_1 === "string" ? entry.iso_3166_1.trim() : "")
      .filter(Boolean);
    if (codes.length) return codes.join(", ");
  }
  return undefined;
}

function toAppPerson(entry: ObjectValue, role?: string): ObjectValue | undefined {
  const name = typeof entry.name === "string" ? entry.name.trim() : "";
  if (!name) return undefined;
  const person: ObjectValue = { name };
  let character = role ?? (typeof entry.character === "string" ? entry.character.trim() : "");
  if (!character && Array.isArray(entry.roles)) {
    const firstRole = object(entry.roles[0]);
    if (typeof firstRole?.character === "string") character = firstRole.character.trim();
  }
  if (character) person.character = character.slice(0, 160);
  if (typeof entry.profile_path === "string" && entry.profile_path.startsWith("/")) {
    person.photo = `${tmdbImageW500}${entry.profile_path}`;
  }
  const id = positiveInt(entry.id);
  if (id) person.tmdbId = id;
  return person;
}

function parseAggregateCast(data: ObjectValue): ObjectValue[] {
  const rawCast = Array.isArray(data.cast) ? data.cast.map(object).filter((x): x is ObjectValue => Boolean(x)) : [];
  return rawCast.map((item) => toAppPerson(item)).filter((x): x is ObjectValue => Boolean(x)).slice(0, 20);
}

function extractTmdbTrailers(data: ObjectValue): ObjectValue[] {
  const results = object(data.videos)?.results;
  if (!Array.isArray(results)) return [];
  const trailers: ObjectValue[] = [];
  const seen = new Set<string>();
  const ranked = results
    .map(object)
    .filter((item): item is ObjectValue => Boolean(
      item &&
      item.site === "YouTube" &&
      typeof item.key === "string" &&
      ytKeyPattern.test(item.key) &&
      (item.type === "Trailer" || item.type === "Teaser"),
    ))
    .sort((a, b) => Number(b.type === "Trailer") - Number(a.type === "Trailer") || Number(Boolean(b.official)) - Number(Boolean(a.official)));

  for (const item of ranked) {
    const key = item.key as string;
    if (seen.has(key)) continue;
    seen.add(key);
    trailers.push({ source: key, type: "Trailer" });
    if (trailers.length >= 5) break;
  }
  return trailers;
}

function parseTmdbCredits(data: ObjectValue): TmdbSeasonCredits {
  const credits = object(data.credits);
  const rawCast = Array.isArray(credits?.cast) ? credits.cast.map(object).filter((x): x is ObjectValue => Boolean(x)) : [];
  const rawCrew = Array.isArray(credits?.crew) ? credits.crew.map(object).filter((x): x is ObjectValue => Boolean(x)) : [];

  const appCast = rawCast.map((item) => toAppPerson(item)).filter((x): x is ObjectValue => Boolean(x)).slice(0, 20);
  const castNames = appCast.map((item) => item.name as string);

  const directorsRaw = [
    ...(Array.isArray(data.created_by) ? data.created_by.map(object).filter((x): x is ObjectValue => Boolean(x)) : []),
    ...rawCrew.filter((item) => item.job === "Director" || item.job === "Series Director"),
  ];
  const directorsSeen = new Set<string>();
  const appDirectors: ObjectValue[] = [];
  for (const item of directorsRaw) {
    const person = toAppPerson(item, "Director");
    const name = person?.name as string | undefined;
    if (person && name && !directorsSeen.has(name.toLowerCase())) {
      directorsSeen.add(name.toLowerCase());
      appDirectors.push(person);
      if (appDirectors.length >= 10) break;
    }
  }

  const writersRaw = rawCrew.filter((item) => {
    const job = typeof item.job === "string" ? item.job.toLowerCase() : "";
    return item.department === "Writing" || job.includes("writer") || job.includes("screenplay") || job === "series composition";
  });
  const writersSeen = new Set<string>();
  const appWriters: ObjectValue[] = [];
  for (const item of writersRaw) {
    const person = toAppPerson(item, "Writer");
    const name = person?.name as string | undefined;
    if (person && name && !writersSeen.has(name.toLowerCase())) {
      writersSeen.add(name.toLowerCase());
      appWriters.push(person);
      if (appWriters.length >= 10) break;
    }
  }

  return {
    castNames,
    directors: appDirectors.map((p) => p.name as string),
    writers: appWriters.map((p) => p.name as string),
    appCast,
    appDirectors,
    appWriters,
    trailers: extractTmdbTrailers(data),
  };
}

function parseTmdbDetail(data: ObjectValue, tmdbId: number, mediaType: "movie" | "tv"): TmdbEnrichmentData {
  const baseCredits = parseTmdbCredits(data);
  const rawSeasons = Array.isArray(data.seasons) ? data.seasons.map(object).filter((x): x is ObjectValue => Boolean(x)) : [];
  const seasons: TmdbSeasonSummary[] = [];
  for (const season of rawSeasons) {
    const seasonNumber = nonNegativeInt(season.season_number);
    if (seasonNumber === undefined) continue;
    seasons.push({
      seasonNumber,
      airDate: typeof season.air_date === "string" ? season.air_date.trim() : undefined,
    });
  }

  const startDate = typeof (mediaType === "movie" ? data.release_date : data.first_air_date) === "string"
    ? String(mediaType === "movie" ? data.release_date : data.first_air_date).trim()
    : undefined;
  const releaseYear = startDate && /^\d{4}/.test(startDate) ? startDate.slice(0, 4) : undefined;

  return {
    ...baseCredits,
    tmdbId,
    imdbId: imdbString(object(data.external_ids)?.imdb_id) ?? imdbString(data.imdb_id),
    tvdbId: positiveInt(object(data.external_ids)?.tvdb_id),
    mediaType,
    startDate,
    description: typeof data.overview === "string" && data.overview.trim() ? data.overview.trim() : undefined,
    poster: typeof data.poster_path === "string" && data.poster_path.startsWith("/") ? `${tmdbImageW500}${data.poster_path}` : undefined,
    background: typeof data.backdrop_path === "string" && data.backdrop_path.startsWith("/") ? `${tmdbImageW1280}${data.backdrop_path}` : undefined,
    releaseInfo: releaseYear,
    runtime: formatTmdbRuntime(data, mediaType),
    status: typeof data.status === "string" && data.status.trim() ? data.status.trim() : undefined,
    country: extractCountries(data),
    language: typeof data.original_language === "string" && data.original_language.trim() ? data.original_language.trim() : undefined,
    certification: extractCertification(data, mediaType),
    seasons,
  };
}

function applyDisplayFields(out: ObjectValue, fields: DisplayFallbackData): void {
  const existingCastExtras = object(out.app_extras)?.cast;
  const hasRichCast = Array.isArray(existingCastExtras) && existingCastExtras.length > 0;

  if (!out.runtime && fields.runtime) out.runtime = fields.runtime;
  if (!out.status && fields.status) out.status = fields.status;
  if (!out.country && fields.country) out.country = fields.country;
  if (!out.language && fields.language) out.language = fields.language;
  if (!out.certification && fields.certification) out.certification = fields.certification;
  if ((!Array.isArray(out.trailers) || !out.trailers.length) && fields.trailers.length) {
    out.trailers = fields.trailers;
  }
  if ((!Array.isArray(out.director) || !out.director.length) && (!out.director || Array.isArray(out.director)) && fields.directors.length) {
    out.director = fields.directors;
  }
  if (!out.writer && !out.writers && fields.writers.length) {
    out.writer = fields.writers;
  }
  if ((!Array.isArray(out.cast) || !out.cast.length) && fields.castNames.length) {
    out.cast = fields.castNames;
  }
  const prevExtras = object(out.app_extras) ?? {};
  const nextExtras: ObjectValue = { ...prevExtras };
  if (!nextExtras.certification && fields.certification) nextExtras.certification = fields.certification;
  if (!hasRichCast && fields.appCast.length) nextExtras.cast = fields.appCast;
  if ((!Array.isArray(nextExtras.directors) || !nextExtras.directors.length) && fields.appDirectors.length) {
    nextExtras.directors = fields.appDirectors;
  }
  if ((!Array.isArray(nextExtras.writers) || !nextExtras.writers.length) && fields.appWriters.length) {
    nextExtras.writers = fields.appWriters;
  }
  if (Object.keys(nextExtras).length) out.app_extras = nextExtras;
}

function mergeResolvedIntoMeta(meta: ObjectValue, resolved: ResolvedEnrichment): ObjectValue {
  if (!resolved.verifiedMatch && !resolved.malId && !resolved.anilistId && !resolved.fallback) return meta;
  const id = typeof meta.id === "string" ? meta.id : "";
  if (!id.startsWith("kitsu:") && resolved.tmdb) {
    const ids = object(meta.ids);
    const imdbClaims = [id, meta.imdb_id, meta.imdbId, meta._imdbId, ids?.imdb].map(imdbString).filter(Boolean);
    const tvdbClaims = [id.startsWith("tvdb:") ? id.slice(5) : undefined, meta.tvdbId, meta._tvdbId, ids?.tvdb]
      .map(positiveInt).filter(Boolean);
    const { tmdbId, imdbId, tvdbId } = resolved.tmdb;
    const nativeImdb = imdbString(id);
    const nativeTvdb = id.startsWith("tvdb:") ? positiveInt(id.slice(5)) : undefined;
    if ((nativeImdb && imdbId && nativeImdb !== imdbId) || (nativeTvdb && tvdbId && nativeTvdb !== tvdbId)) {
      const keptIds = { ...ids };
      delete keptIds.tmdb;
      const out: ObjectValue = { ...meta, ids: keptIds };
      delete out.tmdbId;
      delete out._tmdbId;
      return out;
    }
    if ((imdbId && imdbClaims.some((claim) => claim !== imdbId)) || (tvdbId && tvdbClaims.some((claim) => claim !== tvdbId))) return meta;
    if (id !== `tmdb:${tmdbId}` && !(imdbId && imdbClaims.includes(imdbId)) && !(tvdbId && tvdbClaims.includes(tvdbId))) return meta;
  }
  const out: ObjectValue = { ...meta };
  const ids = { ...object(meta.ids) };
  const kitsuNum = typeof meta.id === "string" && meta.id.startsWith("kitsu:") ? positiveInt(meta.id.slice(6)) : undefined;

  if (kitsuNum && ids.kitsu === undefined) ids.kitsu = kitsuNum;
  if (resolved.malId) {
    if (out.malId === undefined) out.malId = resolved.malId;
    if (ids.mal === undefined) ids.mal = resolved.malId;
  }
  if (resolved.anilistId && ids.anilist === undefined) ids.anilist = resolved.anilistId;

  if (resolved.verifiedMatch) {
    if (resolved.tvdbId) {
      if (out.tvdbId === undefined) out.tvdbId = resolved.tvdbId;
      if (ids.tvdb === undefined) ids.tvdb = resolved.tvdbId;
    }
    if (resolved.tmdbId) {
      if (out.tmdbId === undefined) out.tmdbId = resolved.tmdbId;
      if (ids.tmdb === undefined) ids.tmdb = resolved.tmdbId;
    }
    if (resolved.imdbId) {
      if (out.imdb_id === undefined) out.imdb_id = resolved.imdbId;
      if (ids.imdb === undefined) ids.imdb = resolved.imdbId;
    }
    if (resolved.tmdb) {
      if (!out.description && resolved.tmdb.description) out.description = resolved.tmdb.description;
      if (!hasUsableArtwork(out.poster) && resolved.tmdb.poster) out.poster = resolved.tmdb.poster;
      if (!hasUsableArtwork(out.background) && resolved.tmdb.background) out.background = resolved.tmdb.background;
      if (!out.releaseInfo && !out.year && resolved.tmdb.releaseInfo) out.releaseInfo = resolved.tmdb.releaseInfo;
      applyDisplayFields(out, resolved.tmdb);
    }
  } else if (resolved.fallback) {
    applyDisplayFields(out, resolved.fallback);
  }

  if (Object.keys(ids).length) out.ids = ids;
  return out;
}

export function createMetaEnricher(
  fetchUpstream: UpstreamFetch,
  now: () => number = Date.now,
) {
  const cache = new Map<string, { value: ResolvedEnrichment; expires: number }>();
  const kitsuCache = new Map<number, { value: KitsuAnimeInfo; expires: number }>();
  const mdbCache = new Map<string, { value: { tmdbId?: number; imdbId?: string }; expires: number }>();
  const tmdbCache = new Map<string, { value: TmdbEnrichmentData; expires: number }>();
  const catalogPosterCache = new Map<string, { value: string; expires: number }>();
  const catalogPosterInflight = new Map<string, { apiKey: string; work: Promise<string | undefined> }>();
  const seasonCache = new Map<string, { value: TmdbSeasonCredits; expires: number }>();
  const inflight = new Map<string, Promise<ResolvedEnrichment | undefined>>();

  async function fetchJsonStatus(
    url: URL,
    signal: AbortSignal,
    accept = "application/json",
  ): Promise<{ data?: ObjectValue; transientError?: boolean }> {
    if (url.protocol !== "https:" || !allowedHosts.has(url.hostname)) return {};
    if (signal.aborted) return { transientError: true };
    try {
      const response = await fetchUpstream(url, {
        headers: { accept },
        redirect: "manual",
        signal,
      });
      if (!response.ok || (response.status >= 300 && response.status < 400) ||
          Number(response.headers.get("content-length")) > maxEnrichmentBytes) {
        await response.body?.cancel().catch(() => undefined);
        // Only treat HTTP 404 (not timeout/429/5xx/redirect/auth) as a verified non-match.
        return response.status === 404 ? {} : { transientError: true };
      }
      const contentType = response.headers.get("content-type") ?? "";
      if (contentType && !/^application\/(?:json|[\w.+-]+\+json)(?:\s*;|$)/i.test(contentType)) {
        await response.body?.cancel().catch(() => undefined);
        return { transientError: true };
      }
      if (!response.body) return { data: object(await response.json()) };
      const reader = response.body.getReader();
      const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
      let bytes = 0;
      let text = "";
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          bytes += chunk.value.byteLength;
          if (bytes > maxEnrichmentBytes) {
            await reader.cancel().catch(() => undefined);
            return { transientError: true };
          }
          text += decoder.decode(chunk.value, { stream: true });
        }
        return { data: object(JSON.parse(text + decoder.decode())) };
      } catch {
        await reader.cancel().catch(() => undefined);
        return { transientError: true };
      }
    } catch {
      return { transientError: true };
    }
  }

  async function fetchJson(url: URL, signal: AbortSignal, accept = "application/json"): Promise<ObjectValue | undefined> {
    return (await fetchJsonStatus(url, signal, accept)).data;
  }

  function remember<K, V>(store: Map<K, { value: V; expires: number }>, key: K, value: V, ttl: number) {
    if (store.size >= maxEnrichmentEntries && !store.has(key)) {
      const oldest = store.keys().next().value;
      if (oldest !== undefined) store.delete(oldest);
    }
    store.set(key, { value, expires: now() + ttl });
  }

  function readCached<K, V>(store: Map<K, { value: V; expires: number }>, key: K): V | undefined {
    const entry = store.get(key);
    if (!entry || entry.expires <= now()) return undefined;
    store.delete(key);
    store.set(key, entry);
    return entry.value;
  }

  async function fetchKitsuAnime(kitsuId: number, signal: AbortSignal): Promise<KitsuAnimeInfo> {
    const cached = readCached(kitsuCache, kitsuId);
    if (cached) return cached;

    const url = new URL(`https://kitsu.app/api/edge/anime/${kitsuId}?include=mappings`);
    const body = await fetchJson(url, signal, "application/vnd.api+json");
    const attrs = object(object(body?.data)?.attributes);
    const included = Array.isArray(body?.included) ? body.included : [];
    const epLen = positiveInt(attrs?.episodeLength);
    const ytRaw = typeof attrs?.youtubeVideoId === "string" ? attrs.youtubeVideoId.trim() : "";

    const info: KitsuAnimeInfo = {
      subtype: typeof attrs?.subtype === "string" ? attrs.subtype.trim().toLowerCase() : undefined,
      startDate: typeof attrs?.startDate === "string" ? attrs.startDate.trim() : undefined,
      runtime: epLen ? `${epLen}min` : undefined,
      status: mapKitsuStatus(attrs?.status),
      certification: mapKitsuCertification(attrs?.ageRating),
      trailerKey: ytKeyPattern.test(ytRaw) ? ytRaw : undefined,
    };

    for (const raw of included) {
      const item = object(raw);
      if (!item || item.type !== "mappings") continue;
      const mapAttrs = object(item.attributes);
      const site = typeof mapAttrs?.externalSite === "string" ? mapAttrs.externalSite : "";
      const extId = typeof mapAttrs?.externalId === "string" ? mapAttrs.externalId.trim() : String(mapAttrs?.externalId ?? "");
      if (site === "myanimelist/anime") info.malId = positiveInt(extId) ?? info.malId;
      else if (site === "anilist/anime") info.anilistId = positiveInt(extId) ?? info.anilistId;
      else if (site === "thetvdb/series") info.tvdbId = positiveInt(extId) ?? info.tvdbId;
      else if (site === "thetvdb") {
        const [seriesPart, seasonPart] = extId.split("/");
        info.tvdbId = info.tvdbId ?? positiveInt(seriesPart);
        const season = positiveInt(seasonPart);
        if (season !== undefined) info.tvdbSeason = season;
      }
    }

    if (body) remember(kitsuCache, kitsuId, info, enrichmentTTL);
    return info;
  }

  async function fetchKitsuParentIds(kitsuId: number, signal: AbortSignal): Promise<number[]> {
    const url = new URL(`https://kitsu.app/api/edge/anime/${kitsuId}/media-relationships?include=destination`);
    const body = await fetchJson(url, signal, "application/vnd.api+json");
    const items = Array.isArray(body?.data) ? body.data : [];
    const parentCandidates: Array<{ id: number; rank: number }> = [];
    for (const raw of items) {
      const item = object(raw);
      if (!item) continue;
      const relAttrs = object(item.attributes);
      const role = typeof relAttrs?.role === "string" ? relAttrs.role.trim().toLowerCase() : "";
      const rank = kitsuParentRoleOrder.get(role);
      const dest = object(object(object(item.relationships)?.destination)?.data);
      if (rank !== undefined && dest?.type === "anime") {
        const targetId = positiveInt(dest.id);
        if (targetId && targetId !== kitsuId) parentCandidates.push({ id: targetId, rank });
      }
    }
    parentCandidates.sort((a, b) => a.rank - b.rank);
    return [...new Set(parentCandidates.map((entry) => entry.id))];
  }

  async function lookupTmdbFromMappings(
    info: KitsuAnimeInfo,
    mediaType: "movie" | "tv",
    keys: EnrichmentKeys,
    signal: AbortSignal,
    initialTmdb?: number,
    initialImdb?: string,
  ): Promise<{ tmdbId?: number; imdbId?: string; transientError?: boolean }> {
    let candidateTmdb = initialTmdb;
    let candidateImdb = initialImdb;
    let transientError = false;
    const mapKey = !candidateTmdb && (info.malId || info.tvdbId || candidateImdb)
      ? `${mediaType}:${info.malId ?? ""}:${info.tvdbId ?? ""}:${candidateImdb ?? ""}:${Boolean(keys.mdblistApiKey)}:${Boolean(keys.tmdbApiKey)}`
      : undefined;
    if (mapKey) {
      const cached = readCached(mdbCache, mapKey);
      if (cached) return cached;
    }

    if (!candidateTmdb && info.malId && keys.mdblistApiKey) {
      const mdbType = mediaType === "movie" ? "movie" : "show";
      const mdbUrl = new URL(`https://api.mdblist.com/mal/${mdbType}/${info.malId}`);
      mdbUrl.searchParams.set("apikey", keys.mdblistApiKey);
      const mdbRes = await fetchJsonStatus(mdbUrl, signal);
      if (mdbRes.transientError) transientError = true;
      const mdbIds = object(mdbRes.data?.ids);
      candidateTmdb = positiveInt(mdbIds?.tmdb) ?? candidateTmdb;
      candidateImdb = imdbString(mdbIds?.imdb) ?? candidateImdb;
    }

    if (!candidateTmdb && keys.tmdbApiKey && (info.tvdbId || candidateImdb)) {
      const externalId = candidateImdb ?? String(info.tvdbId);
      const source = candidateImdb ? "imdb_id" : "tvdb_id";
      const findUrl = new URL(`https://api.themoviedb.org/3/find/${encodeURIComponent(externalId)}`);
      findUrl.searchParams.set("api_key", keys.tmdbApiKey);
      findUrl.searchParams.set("external_source", source);
      const foundRes = await fetchJsonStatus(findUrl, signal);
      if (foundRes.transientError) transientError = true;
      const results = foundRes.data?.[mediaType === "movie" ? "movie_results" : "tv_results"];
      if (Array.isArray(results)) {
        candidateTmdb = positiveInt(object(results[0])?.id);
      }
    }

    const result = { tmdbId: candidateTmdb, imdbId: candidateImdb };
    // Never poison mapping negative cache on timeouts or transient network failures.
    if (mapKey && (result.tmdbId || (!transientError && !signal.aborted))) {
      remember(mdbCache, mapKey, result, result.tmdbId ? enrichmentTTL : negativeTTL);
    }
    return { ...result, transientError };
  }

  async function fetchTmdbDetails(
    tmdbId: number,
    mediaType: "movie" | "tv",
    apiKey: string,
    signal: AbortSignal,
  ): Promise<TmdbEnrichmentData | undefined> {
    const key = `${mediaType}:${tmdbId}`;
    const cached = readCached(tmdbCache, key);
    if (cached) return cached;

    const url = new URL(`https://api.themoviedb.org/3/${mediaType}/${tmdbId}`);
    url.searchParams.set("api_key", apiKey);
    url.searchParams.set("language", "en-US");
    url.searchParams.set("append_to_response", "credits,content_ratings,release_dates,videos,external_ids");
    const body = await fetchJson(url, signal);
    if (!body || positiveInt(body.id) !== tmdbId) return undefined;
    const parsed = parseTmdbDetail(body, tmdbId, mediaType);
    if (mediaType === "tv" && parsed.appCast.length < 3) {
      const aggUrl = new URL(`https://api.themoviedb.org/3/tv/${tmdbId}/aggregate_credits`);
      aggUrl.searchParams.set("api_key", apiKey);
      aggUrl.searchParams.set("language", "en-US");
      const aggBody = await fetchJson(aggUrl, signal);
      if (aggBody) {
        const aggCast = parseAggregateCast(aggBody);
        if (aggCast.length > parsed.appCast.length) {
          parsed.appCast = aggCast;
          parsed.castNames = aggCast.map((item) => item.name as string);
        }
      }
    }
    remember(tmdbCache, key, parsed, enrichmentTTL);
    return parsed;
  }

  async function fetchTmdbSeason(
    tmdbId: number,
    seasonNumber: number,
    apiKey: string,
    signal: AbortSignal,
  ): Promise<TmdbSeasonCredits | undefined> {
    const key = `${tmdbId}:s${seasonNumber}`;
    const cached = readCached(seasonCache, key);
    if (cached) return cached;

    const url = new URL(`https://api.themoviedb.org/3/tv/${tmdbId}/season/${seasonNumber}`);
    url.searchParams.set("api_key", apiKey);
    url.searchParams.set("language", "en-US");
    url.searchParams.set("append_to_response", "credits,videos");
    const body = await fetchJson(url, signal);
    if (!body) return undefined;
    const parsed = parseTmdbCredits(body);
    if (parsed.appCast.length < 3) {
      const aggUrl = new URL(`https://api.themoviedb.org/3/tv/${tmdbId}/season/${seasonNumber}/aggregate_credits`);
      aggUrl.searchParams.set("api_key", apiKey);
      aggUrl.searchParams.set("language", "en-US");
      const aggBody = await fetchJson(aggUrl, signal);
      if (aggBody) {
        const aggCast = parseAggregateCast(aggBody);
        if (aggCast.length > parsed.appCast.length) {
          parsed.appCast = aggCast;
          parsed.castNames = aggCast.map((item) => item.name as string);
        }
      }
    }
    remember(seasonCache, key, parsed, enrichmentTTL);
    return parsed;
  }

  function kitsuFallbackOnly(info: KitsuAnimeInfo): DisplayFallbackData | undefined {
    const trailers = info.trailerKey ? [{ source: info.trailerKey, type: "Trailer" }] : [];
    if (!info.runtime && !info.status && !info.certification && !trailers.length) return undefined;
    return {
      runtime: info.runtime,
      status: info.status,
      certification: info.certification,
      castNames: [],
      directors: [],
      writers: [],
      appCast: [],
      appDirectors: [],
      appWriters: [],
      trailers,
    };
  }

  async function buildParentSeasonFallback(
    info: KitsuAnimeInfo,
    parentTmdb: TmdbEnrichmentData | undefined,
    apiKey: string | undefined,
    signal: AbortSignal,
  ): Promise<DisplayFallbackData | undefined> {
    if (!parentTmdb || !apiKey) return kitsuFallbackOnly(info);

    const matchedSeason = parentTmdb.mediaType === "tv"
      ? selectMatchingTmdbSeason(parentTmdb.seasons, info.subtype, info.startDate)
      : undefined;
    const seasonCredits = matchedSeason !== undefined
      ? await fetchTmdbSeason(parentTmdb.tmdbId, matchedSeason, apiKey, signal)
      : undefined;

    const credits = seasonCredits && seasonCredits.appCast.length ? seasonCredits : parentTmdb;
    const directors = seasonCredits && seasonCredits.appDirectors.length ? seasonCredits : parentTmdb;
    const writers = seasonCredits && seasonCredits.appWriters.length ? seasonCredits : parentTmdb;
    const trailers = info.trailerKey
      ? [{ source: info.trailerKey, type: "Trailer" }]
      : parentTmdb.mediaType === "movie" && isSameTitleScope(parentTmdb.startDate, "movie", { type: "movie", releaseInfo: info.startDate }) && parentTmdb.trailers.length
        ? parentTmdb.trailers
        : matchedSeason !== undefined && matchedSeason > 1 && seasonCredits?.trailers.length
          ? seasonCredits.trailers
          : [];

    return {
      runtime: info.runtime ?? parentTmdb.runtime,
      status: info.status,
      country: parentTmdb.country,
      language: parentTmdb.language,
      certification: info.certification ?? parentTmdb.certification,
      castNames: credits.castNames,
      directors: directors.directors,
      writers: writers.writers,
      appCast: credits.appCast,
      appDirectors: directors.appDirectors,
      appWriters: writers.appWriters,
      trailers,
    };
  }

  async function resolveKitsu(meta: ObjectValue, keys: EnrichmentKeys, signal: AbortSignal): Promise<ResolvedEnrichment | undefined> {
    const id = typeof meta.id === "string" ? meta.id : "";
    const kitsuNum = id.startsWith("kitsu:") ? positiveInt(id.slice(6)) : undefined;
    if (!kitsuNum) return undefined;

    const mediaType: "movie" | "tv" = meta.type === "movie" ? "movie" : "tv";
    const info = await fetchKitsuAnime(kitsuNum, signal);
    const metaTmdb = positiveInt(meta.tmdbId ?? meta._tmdbId ?? object(meta.ids)?.tmdb);
    const metaImdb = imdbString(meta.imdb_id ?? meta.imdbId ?? meta._imdbId ?? object(meta.ids)?.imdb);

    const direct = await lookupTmdbFromMappings(info, mediaType, keys, signal, metaTmdb, metaImdb);
    let candidateTmdb = direct.tmdbId;
    const candidateImdb = direct.imdbId;
    let resolvedViaParent = false;

    if (!candidateTmdb && (keys.tmdbApiKey || keys.mdblistApiKey)) {
      const visited = new Set([kitsuNum]);
      let frontier = await fetchKitsuParentIds(kitsuNum, signal);
      for (let hop = 0; hop < maxParentHops && frontier.length && !candidateTmdb; hop += 1) {
        const parentId = frontier.find((pid) => !visited.has(pid));
        if (!parentId) break;
        visited.add(parentId);
        const parentInfo = await fetchKitsuAnime(parentId, signal);
        const parentLookup = await lookupTmdbFromMappings(parentInfo, mediaType, keys, signal);
        if (parentLookup.tmdbId) {
          candidateTmdb = parentLookup.tmdbId;
          resolvedViaParent = true;
          break;
        }
        const nextParents = await fetchKitsuParentIds(parentId, signal);
        frontier = nextParents.filter((pid) => !visited.has(pid));
      }
    }

    let tmdbMediaType: "movie" | "tv" = mediaType;
    if (!candidateTmdb && mediaType === "tv" && (info.subtype === "ova" || info.subtype === "movie" || info.subtype === "special") && (keys.tmdbApiKey || keys.mdblistApiKey)) {
      const movieLookup = await lookupTmdbFromMappings(info, "movie", keys, signal);
      if (movieLookup.tmdbId) {
        candidateTmdb = movieLookup.tmdbId;
        tmdbMediaType = "movie";
        resolvedViaParent = true;
      }
    }

    if (!candidateTmdb || !keys.tmdbApiKey) {
      return {
        verifiedMatch: false,
        transientError: direct.transientError,
        malId: info.malId,
        anilistId: info.anilistId,
        tvdbId: info.tvdbSeason && info.tvdbSeason > 1 ? undefined : info.tvdbId,
        fallback: kitsuFallbackOnly(info),
      };
    }

    const tmdb = await fetchTmdbDetails(candidateTmdb, tmdbMediaType, keys.tmdbApiKey, signal);
    if (!resolvedViaParent && tmdb && isSameTitleScope(tmdb.startDate, mediaType, meta, info.tvdbSeason)) {
      return {
        verifiedMatch: true,
        malId: info.malId,
        anilistId: info.anilistId,
        tvdbId: tmdb.tvdbId ?? info.tvdbId,
        tmdbId: tmdb.tmdbId,
        imdbId: tmdb.imdbId ?? candidateImdb,
        tmdb,
      };
    }

    let fallbackTmdb = tmdb;
    if (mediaType === "tv" && (!fallbackTmdb || fallbackTmdb.appCast.length === 0) && info.tvdbId) {
      const tvdbFound = await lookupTmdbFromMappings({ tvdbId: info.tvdbId }, "tv", keys, signal);
      if (tvdbFound.tmdbId && tvdbFound.tmdbId !== candidateTmdb) {
        const rescued = await fetchTmdbDetails(tvdbFound.tmdbId, "tv", keys.tmdbApiKey, signal);
        if (rescued && rescued.appCast.length > 0) fallbackTmdb = rescued;
      }
    }

    const fallback = await buildParentSeasonFallback(info, fallbackTmdb, keys.tmdbApiKey, signal);
    return {
      verifiedMatch: false,
      transientError: direct.transientError || (!tmdb && Boolean(candidateTmdb)),
      malId: info.malId,
      anilistId: info.anilistId,
      fallback,
    };
  }

  async function resolveExistingTmdb(meta: ObjectValue, keys: EnrichmentKeys, signal: AbortSignal): Promise<ResolvedEnrichment | undefined> {
    if (!keys.tmdbApiKey) return undefined;
    const mediaType: "movie" | "tv" = meta.type === "movie" ? "movie" : "tv";
    let tmdbId = tmdbIdentity(meta);
    if (!tmdbId) {
      const imdbId = imdbString(meta.id) ?? imdbString(meta.imdb_id) ?? imdbString(meta.imdbId) ??
        imdbString(meta._imdbId) ?? imdbString(object(meta.ids)?.imdb);
      if (!imdbId) return undefined;
      const found = await lookupTmdbFromMappings({}, mediaType, keys, signal, undefined, imdbId);
      tmdbId = found.tmdbId;
    }
    if (!tmdbId) return undefined;
    const tmdb = await fetchTmdbDetails(tmdbId, mediaType, keys.tmdbApiKey, signal);
    if (!tmdb) return undefined;
    return {
      verifiedMatch: true,
      tmdbId: tmdb.tmdbId,
      imdbId: tmdb.imdbId,
      tvdbId: tmdb.tvdbId,
      tmdb,
    };
  }

  const runEnrichTask = async (
    cacheKey: string,
    id: string,
    isKitsu: boolean,
    meta: ObjectValue,
    keys: EnrichmentKeys,
    deadline?: AbortSignal,
  ): Promise<ResolvedEnrichment | undefined> => {
    const existingFlight = inflight.get(cacheKey);
    if (existingFlight) return existingFlight;

    const task = async (): Promise<ResolvedEnrichment | undefined> => {
      const budget = AbortSignal.timeout(enrichmentBudgetMs);
      const signal = deadline ? AbortSignal.any([deadline, budget]) : budget;
      const resolved = isKitsu
        ? await resolveKitsu(meta, keys, signal)
        : await resolveExistingTmdb(meta, keys, signal);
      if (resolved && (resolved.verifiedMatch || (!signal.aborted && !resolved.transientError && Boolean(resolved.fallback)))) {
        remember(cache, cacheKey, resolved, resolved.verifiedMatch ? enrichmentTTL : negativeTTL);
      }
      return resolved;
    };

    const promise = task().finally(() => {
      if (inflight.get(cacheKey) === promise) inflight.delete(cacheKey);
    });
    inflight.set(cacheKey, promise);
    void id;
    return promise;
  };

  const enrichMetaPayload = async (
    meta: ObjectValue,
    keys: EnrichmentKeys,
    deadline?: AbortSignal,
  ): Promise<ObjectValue> => {
    const id = typeof meta.id === "string" ? meta.id : "";
    if (!id) return meta;

    const isKitsu = id.startsWith("kitsu:");
    if (isKitsu && !keys.tmdbApiKey && !keys.mdblistApiKey) return meta;
    const rawAppCast = object(meta.app_extras)?.cast;
    const hasAppCast = Array.isArray(rawAppCast) && rawAppCast.length > 0;
    const needsFallback = !hasAppCast || !meta.country || !meta.language ||
      !Array.isArray(meta.trailers) || !meta.trailers.length ||
      !meta.description || !hasUsableArtwork(meta.poster) || !hasUsableArtwork(meta.background);
    if (!isKitsu && !needsFallback) return meta;
    if (!isKitsu && !keys.tmdbApiKey) return meta;

    const existingTmdbId = tmdbIdentity(meta);
    const existingImdbId = !isKitsu && !existingTmdbId
      ? (imdbString(meta.id) ?? imdbString(meta.imdb_id) ?? imdbString(meta.imdbId) ??
         imdbString(meta._imdbId) ?? imdbString(object(meta.ids)?.imdb))
      : undefined;
    if (!isKitsu && !existingTmdbId && !existingImdbId) return meta;

    const mediaType = meta.type === "movie" ? "movie" : "tv";
    const cacheKey = isKitsu
      ? `kitsu:${id}:${mediaType}:${Boolean(keys.tmdbApiKey)}:${Boolean(keys.mdblistApiKey)}`
      : existingTmdbId
        ? `tmdb:${existingTmdbId}:${mediaType}`
        : `imdb:${existingImdbId}:${mediaType}`;

    const cached = readCached(cache, cacheKey);
    if (cached) return mergeResolvedIntoMeta(meta, cached);

    const resolved = await runEnrichTask(cacheKey, id, isKitsu, meta, keys, deadline);
    return resolved ? mergeResolvedIntoMeta(meta, resolved) : meta;
  };

  enrichMetaPayload.prewarm = async (id: string, type: string, keys: EnrichmentKeys, deadline?: AbortSignal): Promise<void> => {
    const kitsuNum = id.startsWith("kitsu:") ? positiveInt(id.slice(6)) : undefined;
    if (!kitsuNum || (!keys.tmdbApiKey && !keys.mdblistApiKey)) return;
    const mediaType: "movie" | "tv" = type === "movie" ? "movie" : "tv";
    const cacheKey = `kitsu:${id}:${mediaType}:${Boolean(keys.tmdbApiKey)}:${Boolean(keys.mdblistApiKey)}`;
    if (readCached(cache, cacheKey)) return;
    const budget = AbortSignal.timeout(enrichmentBudgetMs);
    const signal = deadline ? AbortSignal.any([deadline, budget]) : budget;
    const info = await fetchKitsuAnime(kitsuNum, signal);
    const mapped = await lookupTmdbFromMappings(info, mediaType, keys, signal);
    if (mapped.tmdbId && keys.tmdbApiKey) {
      await fetchTmdbDetails(mapped.tmdbId, mediaType, keys.tmdbApiKey, signal);
    }
  };

  enrichMetaPayload.catalogPosters = async (
    metas: ObjectValue[],
    keys: EnrichmentKeys,
    deadline?: AbortSignal,
    ctx?: ExecutionContext,
  ): Promise<void> => {
    const apiKey = keys.tmdbApiKey;
    if (!apiKey || !metas.length || deadline?.aborted) return;

    const pendingTargets = new Map<string, { tmdbId: number; mediaType: "movie" | "tv"; items: ObjectValue[] }>();
    for (const meta of metas) {
      if (hasUsableArtwork(meta.poster)) continue;
      if (meta.type !== "movie" && meta.type !== "series") continue;
      const tmdbId = tmdbIdentity(meta);
      if (!tmdbId) continue;
      const mediaType: "movie" | "tv" = meta.type === "movie" ? "movie" : "tv";
      const key = `${mediaType}:${tmdbId}`;
      const cachedPoster = readCached(tmdbCache, key)?.poster ?? readCached(catalogPosterCache, key);
      if (cachedPoster) {
        meta.poster = cachedPoster;
        continue;
      }
      const existing = pendingTargets.get(key);
      if (existing) {
        existing.items.push(meta);
        continue;
      }
      if (pendingTargets.size >= maxCatalogPosterLookups) continue;
      pendingTargets.set(key, { tmdbId, mediaType, items: [meta] });
    }
    if (!pendingTargets.size) return;

    const budget = AbortSignal.timeout(catalogPosterBudgetMs);
    const signal = deadline ? AbortSignal.any([deadline, budget]) : budget;
    await Promise.allSettled([...pendingTargets.entries()].map(async ([key, target]) => {
      if (signal.aborted) return;
      const fetchPoster = async (fetchSignal: AbortSignal) => {
        const url = new URL(`https://api.themoviedb.org/3/${target.mediaType}/${target.tmdbId}`);
        url.searchParams.set("api_key", apiKey);
        url.searchParams.set("language", "en-US");
        const body = await fetchJson(url, fetchSignal);
        if (!body || positiveInt(body.id) !== target.tmdbId) return undefined;
        const posterPath = typeof body.poster_path === "string" ? body.poster_path : undefined;
        if (!posterPath || !/^\/[^?#\s]+\.(?:jpe?g|png|webp)$/i.test(posterPath)) return undefined;
        const posterUrl = `${tmdbImageW500}${posterPath}`;
        remember(catalogPosterCache, key, posterUrl, enrichmentTTL);
        return posterUrl;
      };
      let abort: (() => void) | undefined;
      try {
        const existing = catalogPosterInflight.get(key);
        let work: Promise<string | undefined>;
        if (existing?.apiKey === apiKey) {
          work = existing.work;
        } else if (existing || catalogPosterInflight.size >= maxEnrichmentEntries) {
          work = fetchPoster(signal);
        } else {
          // Each caller keeps its own deadline. A short deadline must not cancel a shared lookup.
          work = fetchPoster(AbortSignal.timeout(catalogPosterBudgetMs)).finally(() => catalogPosterInflight.delete(key));
          catalogPosterInflight.set(key, { apiKey, work });
          ctx?.waitUntil(work.catch(() => undefined));
        }
        const abandoned = new Promise<undefined>(resolve => {
          abort = () => resolve(undefined);
          if (signal.aborted) abort();
          else signal.addEventListener("abort", abort, { once: true });
        });
        let posterUrl = await Promise.race([work, abandoned]);
        // Joining a failed lookup must not suppress the caller's own recovery opportunity.
        if (!posterUrl && existing?.apiKey === apiKey && !signal.aborted) posterUrl = await fetchPoster(signal);
        if (!posterUrl) return;
        for (const item of target.items) {
          if (!hasUsableArtwork(item.poster)) item.poster = posterUrl;
        }
      } catch {
        // Catalog poster healing is best-effort and never degrades healthy card delivery.
      } finally {
        if (abort) signal.removeEventListener("abort", abort);
      }
    }));
  };

  return enrichMetaPayload;
}
