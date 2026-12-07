import { episodeReleaseMs, object } from "./protocol.ts";
import type { ObjectValue } from "./protocol.ts";

export type UpstreamFetch = (url: URL, init: RequestInit) => Promise<Response>;

export interface EnrichmentKeys {
  tmdbApiKey?: string;
  mdblistApiKey?: string;
}

interface KitsuMappings {
  malId?: number;
  tvdbId?: number;
  tvdbSeason?: number;
  anilistId?: number;
}

interface TmdbEnrichmentData {
  tmdbId: number;
  imdbId?: string;
  tvdbId?: number;
  mediaType: "movie" | "tv";
  startDate?: string;
  runtime?: string;
  status?: string;
  country?: string;
  language?: string;
  certification?: string;
  imdbRating?: string;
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
  malId?: number;
  anilistId?: number;
  tvdbId?: number;
  tmdbId?: number;
  imdbId?: string;
  tmdb?: TmdbEnrichmentData;
}

const enrichmentTTL = 6 * 3_600_000;
const negativeTTL = 15 * 60_000;
const maxEnrichmentEntries = 128;
const enrichmentBudgetMs = 2_400;
const ytKeyPattern = /^[A-Za-z0-9_-]{11}$/;
const tmdbImageW500 = "https://image.tmdb.org/t/p/w500";
const allowedHosts = new Set(["kitsu.app", "api.mdblist.com", "api.themoviedb.org"]);

function positiveInt(value: unknown): number | undefined {
  const num = typeof value === "number" ? value : typeof value === "string" && /^\d{1,12}$/.test(value.trim()) ? Number(value.trim()) : NaN;
  return Number.isSafeInteger(num) && num > 0 ? num : undefined;
}

function imdbString(value: unknown): string | undefined {
  return typeof value === "string" && /^tt\d{1,12}$/.test(value.trim()) ? value.trim() : undefined;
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

function extractUsCertification(data: ObjectValue, mediaType: "movie" | "tv"): string | undefined {
  if (mediaType === "tv") {
    const results = object(data.content_ratings)?.results;
    if (!Array.isArray(results)) return undefined;
    const us = results.map(object).find((entry) => entry?.iso_3166_1 === "US");
    return typeof us?.rating === "string" && us.rating.trim() ? us.rating.trim() : undefined;
  }
  const results = object(data.release_dates)?.results;
  if (!Array.isArray(results)) return undefined;
  const us = results.map(object).find((entry) => entry?.iso_3166_1 === "US");
  const releases = Array.isArray(us?.release_dates) ? us.release_dates.map(object) : [];
  const theatrical = releases.find((item) => item?.type === 3 && typeof item.certification === "string" && item.certification.trim());
  const fallback = releases.find((item) => typeof item?.certification === "string" && item.certification.trim());
  const cert = theatrical?.certification ?? fallback?.certification;
  return typeof cert === "string" ? cert.trim() : undefined;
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
  const character = role ?? (typeof entry.character === "string" ? entry.character.trim() : "");
  if (character) person.character = character.slice(0, 160);
  if (typeof entry.profile_path === "string" && entry.profile_path.startsWith("/")) {
    person.photo = `${tmdbImageW500}${entry.profile_path}`;
  }
  const id = positiveInt(entry.id);
  if (id) person.tmdbId = id;
  return person;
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

function parseTmdbDetail(data: ObjectValue, tmdbId: number, mediaType: "movie" | "tv"): TmdbEnrichmentData {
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

  const voteAverage = typeof data.vote_average === "number" && Number.isFinite(data.vote_average) && data.vote_average > 0
    ? data.vote_average.toFixed(1)
    : undefined;

  return {
    tmdbId,
    imdbId: imdbString(object(data.external_ids)?.imdb_id) ?? imdbString(data.imdb_id),
    tvdbId: positiveInt(object(data.external_ids)?.tvdb_id),
    mediaType,
    startDate: typeof (mediaType === "movie" ? data.release_date : data.first_air_date) === "string"
      ? String(mediaType === "movie" ? data.release_date : data.first_air_date)
      : undefined,
    runtime: formatTmdbRuntime(data, mediaType),
    status: typeof data.status === "string" && data.status.trim() ? data.status.trim() : undefined,
    country: extractCountries(data),
    language: typeof data.original_language === "string" && data.original_language.trim() ? data.original_language.trim() : undefined,
    certification: extractUsCertification(data, mediaType),
    imdbRating: voteAverage,
    castNames,
    directors: appDirectors.map((p) => p.name as string),
    writers: appWriters.map((p) => p.name as string),
    appCast,
    appDirectors,
    appWriters,
    trailers: extractTmdbTrailers(data),
  };
}

function mergeResolvedIntoMeta(meta: ObjectValue, resolved: ResolvedEnrichment): ObjectValue {
  if (!resolved.verifiedMatch && !resolved.malId && !resolved.anilistId) return meta;
  const out: ObjectValue = { ...meta };
  const ids = { ...object(meta.ids) };
  const existingCastExtras = object(meta.app_extras)?.cast;
  const hasRichCast = Array.isArray(existingCastExtras) && existingCastExtras.length > 0;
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

    const tmdb = resolved.tmdb;
    if (tmdb) {
      if (!out.runtime && tmdb.runtime) out.runtime = tmdb.runtime;
      if (!out.status && tmdb.status) out.status = tmdb.status;
      if (!out.country && tmdb.country) out.country = tmdb.country;
      if (!out.language && tmdb.language) out.language = tmdb.language;
      if (!out.imdbRating && tmdb.imdbRating) out.imdbRating = tmdb.imdbRating;
      if (!out.certification && tmdb.certification) out.certification = tmdb.certification;
      if ((!Array.isArray(out.trailers) || !out.trailers.length) && tmdb.trailers.length) {
        out.trailers = tmdb.trailers;
      }
      if (!out.director && (!Array.isArray(out.director) || !out.director.length) && tmdb.directors.length) {
        out.director = tmdb.directors;
      }
      if (!out.writer && !out.writers && tmdb.writers.length) {
        out.writer = tmdb.writers;
      }
      if ((!Array.isArray(out.cast) || !out.cast.length) && tmdb.castNames.length) {
        out.cast = tmdb.castNames;
      }
      const prevExtras = object(out.app_extras) ?? {};
      const nextExtras: ObjectValue = { ...prevExtras };
      if (!nextExtras.certification && tmdb.certification) nextExtras.certification = tmdb.certification;
      if (!hasRichCast && tmdb.appCast.length) nextExtras.cast = tmdb.appCast;
      if (!Array.isArray(nextExtras.directors) && tmdb.appDirectors.length) nextExtras.directors = tmdb.appDirectors;
      if (!Array.isArray(nextExtras.writers) && tmdb.appWriters.length) nextExtras.writers = tmdb.appWriters;
      if (Object.keys(nextExtras).length) out.app_extras = nextExtras;
    }
  }

  if (Object.keys(ids).length) out.ids = ids;
  return out;
}

export function createMetaEnricher(
  fetchUpstream: UpstreamFetch,
  now: () => number = Date.now,
) {
  const cache = new Map<string, { value: ResolvedEnrichment; expires: number }>();
  const inflight = new Map<string, Promise<ResolvedEnrichment | undefined>>();

  async function fetchJson(url: URL, signal: AbortSignal, accept = "application/json"): Promise<ObjectValue | undefined> {
    if (url.protocol !== "https:" || !allowedHosts.has(url.hostname)) return undefined;
    try {
      const response = await fetchUpstream(url, {
        headers: { accept },
        redirect: "manual",
        signal,
      });
      if (!response.ok || (response.status >= 300 && response.status < 400)) {
        await response.body?.cancel().catch(() => undefined);
        return undefined;
      }
      const body = await response.json();
      return object(body);
    } catch {
      return undefined;
    }
  }

  function remember(key: string, value: ResolvedEnrichment, ttl: number) {
    if (cache.size >= maxEnrichmentEntries && !cache.has(key)) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(key, { value, expires: now() + ttl });
  }

  async function fetchKitsuMappings(kitsuId: number, signal: AbortSignal): Promise<KitsuMappings> {
    const url = new URL(`https://kitsu.app/api/edge/anime/${kitsuId}/mappings`);
    const body = await fetchJson(url, signal, "application/vnd.api+json");
    const data = Array.isArray(body?.data) ? body.data : [];
    const mappings: KitsuMappings = {};
    for (const raw of data) {
      const attrs = object(object(raw)?.attributes);
      const site = typeof attrs?.externalSite === "string" ? attrs.externalSite : "";
      const extId = typeof attrs?.externalId === "string" ? attrs.externalId.trim() : String(attrs?.externalId ?? "");
      if (site === "myanimelist/anime") mappings.malId = positiveInt(extId) ?? mappings.malId;
      else if (site === "anilist/anime") mappings.anilistId = positiveInt(extId) ?? mappings.anilistId;
      else if (site === "thetvdb/series") mappings.tvdbId = positiveInt(extId) ?? mappings.tvdbId;
      else if (site === "thetvdb") {
        const [seriesPart, seasonPart] = extId.split("/");
        mappings.tvdbId = mappings.tvdbId ?? positiveInt(seriesPart);
        const season = positiveInt(seasonPart);
        if (season !== undefined) mappings.tvdbSeason = season;
      }
    }
    return mappings;
  }

  async function fetchTmdbDetails(
    tmdbId: number,
    mediaType: "movie" | "tv",
    apiKey: string,
    signal: AbortSignal,
  ): Promise<TmdbEnrichmentData | undefined> {
    const url = new URL(`https://api.themoviedb.org/3/${mediaType}/${tmdbId}`);
    url.searchParams.set("api_key", apiKey);
    url.searchParams.set("language", "en-US");
    url.searchParams.set("append_to_response", "credits,content_ratings,release_dates,videos,external_ids");
    const body = await fetchJson(url, signal);
    return body ? parseTmdbDetail(body, tmdbId, mediaType) : undefined;
  }

  async function resolveKitsu(meta: ObjectValue, keys: EnrichmentKeys, signal: AbortSignal): Promise<ResolvedEnrichment | undefined> {
    const id = typeof meta.id === "string" ? meta.id : "";
    const kitsuNum = id.startsWith("kitsu:") ? positiveInt(id.slice(6)) : undefined;
    if (!kitsuNum) return undefined;

    const mediaType: "movie" | "tv" = meta.type === "movie" ? "movie" : "tv";
    const mappings = await fetchKitsuMappings(kitsuNum, signal);
    let candidateTmdb = positiveInt(meta.tmdbId ?? meta._tmdbId ?? object(meta.ids)?.tmdb);
    let candidateImdb = imdbString(meta.imdb_id ?? meta.imdbId ?? meta._imdbId ?? object(meta.ids)?.imdb);
    const candidateTvdb = mappings.tvdbId;

    if (!candidateTmdb && mappings.malId && keys.mdblistApiKey) {
      const mdbType = mediaType === "movie" ? "movie" : "show";
      const mdbUrl = new URL(`https://api.mdblist.com/mal/${mdbType}/${mappings.malId}`);
      mdbUrl.searchParams.set("apikey", keys.mdblistApiKey);
      const mdbBody = await fetchJson(mdbUrl, signal);
      const mdbIds = object(mdbBody?.ids);
      candidateTmdb = positiveInt(mdbIds?.tmdb) ?? candidateTmdb;
      candidateImdb = imdbString(mdbIds?.imdb) ?? candidateImdb;
    }

    if (!candidateTmdb && keys.tmdbApiKey && (candidateTvdb || candidateImdb)) {
      const externalId = candidateImdb ?? String(candidateTvdb);
      const source = candidateImdb ? "imdb_id" : "tvdb_id";
      const findUrl = new URL(`https://api.themoviedb.org/3/find/${encodeURIComponent(externalId)}`);
      findUrl.searchParams.set("api_key", keys.tmdbApiKey);
      findUrl.searchParams.set("external_source", source);
      const found = await fetchJson(findUrl, signal);
      const results = found?.[mediaType === "movie" ? "movie_results" : "tv_results"];
      if (Array.isArray(results)) {
        candidateTmdb = positiveInt(object(results[0])?.id);
      }
    }

    if (!candidateTmdb || !keys.tmdbApiKey) {
      return {
        verifiedMatch: false,
        malId: mappings.malId,
        anilistId: mappings.anilistId,
        tvdbId: mappings.tvdbSeason && mappings.tvdbSeason > 1 ? undefined : candidateTvdb,
      };
    }

    const tmdb = await fetchTmdbDetails(candidateTmdb, mediaType, keys.tmdbApiKey, signal);
    if (!tmdb || !isSameTitleScope(tmdb.startDate, mediaType, meta, mappings.tvdbSeason)) {
      return {
        verifiedMatch: false,
        malId: mappings.malId,
        anilistId: mappings.anilistId,
      };
    }

    return {
      verifiedMatch: true,
      malId: mappings.malId,
      anilistId: mappings.anilistId,
      tvdbId: tmdb.tvdbId ?? candidateTvdb,
      tmdbId: tmdb.tmdbId,
      imdbId: tmdb.imdbId ?? candidateImdb,
      tmdb,
    };
  }

  async function resolveExistingTmdb(meta: ObjectValue, keys: EnrichmentKeys, signal: AbortSignal): Promise<ResolvedEnrichment | undefined> {
    if (!keys.tmdbApiKey) return undefined;
    const tmdbId = positiveInt(meta.tmdbId ?? meta._tmdbId ?? object(meta.ids)?.tmdb);
    if (!tmdbId) return undefined;
    const mediaType: "movie" | "tv" = meta.type === "movie" ? "movie" : "tv";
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

  return async function enrichMetaPayload(
    meta: ObjectValue,
    keys: EnrichmentKeys,
  ): Promise<ObjectValue> {
    const id = typeof meta.id === "string" ? meta.id : "";
    if (!id) return meta;

    const isKitsu = id.startsWith("kitsu:");
    if (isKitsu && !keys.tmdbApiKey && !keys.mdblistApiKey) return meta;
    const rawAppCast = object(meta.app_extras)?.cast;
    const hasAppCast = Array.isArray(rawAppCast) && rawAppCast.length > 0;
    const needsFallback = !hasAppCast || !meta.country || !meta.language || !Array.isArray(meta.trailers) || !meta.trailers.length;
    if (!isKitsu && !needsFallback) return meta;
    if (!isKitsu && !keys.tmdbApiKey) return meta;

    const existingTmdbId = positiveInt(meta.tmdbId ?? meta._tmdbId ?? object(meta.ids)?.tmdb);
    if (!isKitsu && !existingTmdbId) return meta;

    const mediaType = meta.type === "movie" ? "movie" : "tv";
    const cacheKey = isKitsu
      ? `kitsu:${id}:${mediaType}:${Boolean(keys.tmdbApiKey)}:${Boolean(keys.mdblistApiKey)}`
      : `tmdb:${existingTmdbId}:${mediaType}`;

    const ts = now();
    const cached = cache.get(cacheKey);
    if (cached && cached.expires > ts) {
      cache.delete(cacheKey);
      cache.set(cacheKey, cached);
      return mergeResolvedIntoMeta(meta, cached.value);
    }

    const task = async (): Promise<ResolvedEnrichment | undefined> => {
      const signal = AbortSignal.timeout(enrichmentBudgetMs);
      const resolved = isKitsu
        ? await resolveKitsu(meta, keys, signal)
        : await resolveExistingTmdb(meta, keys, signal);
      if (resolved) {
        remember(cacheKey, resolved, resolved.verifiedMatch ? enrichmentTTL : negativeTTL);
      }
      return resolved;
    };

    const existingFlight = inflight.get(cacheKey);
    const promise = existingFlight ?? task().finally(() => {
      if (inflight.get(cacheKey) === promise) inflight.delete(cacheKey);
    });
    if (!existingFlight) inflight.set(cacheKey, promise);

    const resolved = await promise;
    return resolved ? mergeResolvedIntoMeta(meta, resolved) : meta;
  };
}
