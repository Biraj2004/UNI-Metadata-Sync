import type { UpstreamFetch } from "./enrichment.ts";
import { matchesRequestedId, object, type ObjectValue } from "./protocol.ts";

export interface AnimeRecoveryDeps<TProvider> {
  fetchUpstream: UpstreamFetch;
  animeProvider: TProvider;
  tmdbApiKey?: string;
  readUpstream: (
    fetchUpstream: UpstreamFetch,
    upstreamUrl: URL,
    resource: "manifest" | "catalog" | "meta",
    noCache: boolean,
    signal: AbortSignal,
  ) => Promise<ObjectValue>;
  resourceUrl: (
    provider: TProvider,
    resource: "manifest" | "catalog" | "meta",
    type: string,
    id: string,
    extra?: string,
  ) => URL;
  signal: AbortSignal;
}

interface KitsuSummary {
  id: string;
  subtype?: string;
  episodeCount?: number;
  startDate?: string;
  thetvdbIds: string[];
  malId?: number;
  anilistId?: number;
}

interface TmdbTvSummary {
  id: number;
  name?: string;
  overview?: string;
  posterPath?: string;
  firstAirDate?: string;
  status?: string;
  inProduction?: boolean;
  tvdbId?: string;
  imdbId?: string;
  seasons: Array<{ seasonNumber: number; airDate: string; episodeCount: number }>;
}

const kitsuIdPrefixPattern = /^(kitsu:([1-9]\d{0,11})):/;
const datePrefixPattern = /^(\d{4}-\d{2}-\d{2})/;

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function positiveInt(value: unknown): number | undefined {
  const num = typeof value === "number" ? value : typeof value === "string" && /^\d+$/.test(value.trim()) ? Number(value.trim()) : NaN;
  return Number.isSafeInteger(num) && num > 0 ? num : undefined;
}

function numericIdString(value: unknown): string | undefined {
  const num = positiveInt(value);
  return num ? String(num) : undefined;
}

function yearPrefix(value: unknown): string | undefined {
  const raw = stringValue(value);
  return raw ? /^(\d{4})/.exec(raw)?.[1] : undefined;
}

function datePrefix(value: unknown): string | undefined {
  const raw = stringValue(value);
  return raw ? datePrefixPattern.exec(raw)?.[1] : undefined;
}

function normalizeTitleText(value: string): string {
  return value.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[''`]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
}

function matchesSeasonTitle(candidateTitle: string, baseTitle: string, seasonNumber: number): boolean {
  const normCandidate = normalizeTitleText(candidateTitle);
  const normBase = normalizeTitleText(baseTitle);
  if (!normCandidate || !normBase || !normCandidate.startsWith(normBase)) return false;
  const suffix = normCandidate.slice(normBase.length).trim();
  const s = String(seasonNumber);
  return suffix === `season ${s}` || suffix === `s${s}` ||
    suffix === `${s}nd season` || suffix === `${s}rd season` || suffix === `${s}th season` ||
    new RegExp(`\\b(?:season\\s*${s}|${s}(?:st|nd|rd|th)\\s+season|part\\s*${s})\\b`).test(suffix);
}

function daysBetweenDates(a: string, b: string): number {
  const msA = Date.parse(`${a}T00:00:00Z`);
  const msB = Date.parse(`${b}T00:00:00Z`);
  if (!Number.isFinite(msA) || !Number.isFinite(msB)) return Infinity;
  return Math.abs(msA - msB) / 86_400_000;
}

function extractSingleKitsuSeriesId(videos: unknown): string | undefined {
  if (!Array.isArray(videos) || videos.length < 1 || videos.length > 2) return undefined;
  let sharedKitsuId: string | undefined;
  for (const raw of videos) {
    const vid = stringValue(object(raw)?.id);
    const match = vid ? kitsuIdPrefixPattern.exec(vid) : null;
    if (!match) return undefined;
    sharedKitsuId ??= match[2];
    if (sharedKitsuId !== match[2]) return undefined;
  }
  return sharedKitsuId;
}

async function fetchJsonSafe(
  fetchUpstream: UpstreamFetch,
  url: string,
  signal: AbortSignal,
): Promise<ObjectValue | undefined> {
  const response = await fetchUpstream(new URL(url), {
    method: "GET",
    headers: { accept: "application/vnd.api+json, application/json" },
    redirect: "error",
    signal,
  });
  if (!response.ok) return undefined;
  return object(await response.json());
}

function parseKitsuAnime(anime: ObjectValue | undefined, included: unknown[]): KitsuSummary | undefined {
  const id = numericIdString(anime?.id);
  const attrs = object(anime?.attributes);
  if (!id || !attrs) return undefined;
  const thetvdbIds: string[] = [];
  let malId: number | undefined;
  let anilistId: number | undefined;
  for (const raw of included) {
    const item = object(raw);
    const itemAttrs = object(item?.attributes);
    if (item?.type !== "mappings" || !itemAttrs) continue;
    const site = stringValue(itemAttrs.externalSite);
    const extId = stringValue(itemAttrs.externalId);
    if (!site || !extId) continue;
    if (site.startsWith("thetvdb")) thetvdbIds.push(extId);
    else if (site === "myanimelist/anime") malId ??= positiveInt(extId);
    else if (site === "anilist/anime") anilistId ??= positiveInt(extId);
  }
  return {
    id,
    subtype: stringValue(attrs.subtype),
    episodeCount: positiveInt(attrs.episodeCount),
    startDate: stringValue(attrs.startDate),
    thetvdbIds,
    malId,
    anilistId,
  };
}

async function fetchTmdbTvSummary(
  fetchUpstream: UpstreamFetch,
  tmdbApiKey: string,
  tmdbId: string | undefined,
  imdbId: string | undefined,
  signal: AbortSignal,
): Promise<TmdbTvSummary | undefined> {
  let resolvedTmdbId = tmdbId;
  if (!resolvedTmdbId && imdbId && /^tt\d{1,12}$/.test(imdbId)) {
    const found = await fetchJsonSafe(
      fetchUpstream,
      `https://api.themoviedb.org/3/find/${encodeURIComponent(imdbId)}?external_source=imdb_id&api_key=${encodeURIComponent(tmdbApiKey)}`,
      signal,
    );
    const firstTv = Array.isArray(found?.tv_results) ? object(found.tv_results[0]) : undefined;
    resolvedTmdbId = numericIdString(firstTv?.id);
  }
  if (!resolvedTmdbId) return undefined;
  const tv = await fetchJsonSafe(
    fetchUpstream,
    `https://api.themoviedb.org/3/tv/${encodeURIComponent(resolvedTmdbId)}?append_to_response=external_ids&api_key=${encodeURIComponent(tmdbApiKey)}`,
    signal,
  );
  const id = positiveInt(tv?.id);
  if (!tv || !id) return undefined;
  const ext = object(tv.external_ids);
  const seasons = Array.isArray(tv.seasons)
    ? tv.seasons
        .map((raw) => object(raw))
        .filter((s): s is ObjectValue => Boolean(s))
        .map((s) => ({
          seasonNumber: positiveInt(s.season_number) ?? 0,
          airDate: datePrefix(s.air_date) ?? "",
          episodeCount: positiveInt(s.episode_count) ?? 0,
        }))
        .filter((s) => s.seasonNumber >= 2 && s.airDate.length === 10 && s.episodeCount >= 1)
    : [];
  return {
    id,
    name: stringValue(tv.name),
    overview: stringValue(tv.overview),
    posterPath: stringValue(tv.poster_path),
    firstAirDate: datePrefix(tv.first_air_date),
    status: stringValue(tv.status),
    inProduction: tv.in_production === true,
    tvdbId: numericIdString(ext?.tvdb_id),
    imdbId: stringValue(ext?.imdb_id),
    seasons,
  };
}

async function fetchVerifiedSequelSeasons<TProvider>(
  deps: AnimeRecoveryDeps<TProvider>,
  baseName: string,
  primaryKitsuId: string,
  tvdbId: string | undefined,
  seasons: TmdbTvSummary["seasons"],
  signal: AbortSignal,
): Promise<ObjectValue[]> {
  if (!seasons.length || signal.aborted) return [];
  let searchMetas: ObjectValue[] | undefined;
  const recoveredVideos: ObjectValue[] = [];

  for (const season of seasons) {
    if (signal.aborted) break;
    let sequelKitsuId: string | undefined;

    const mappingPromise = tvdbId
      ? fetchJsonSafe(
          deps.fetchUpstream,
          `https://kitsu.io/api/edge/mappings?filter[externalSite]=thetvdb&filter[externalId]=${encodeURIComponent(`${tvdbId}/${season.seasonNumber}`)}&include=item`,
          signal,
        ).catch(() => undefined)
      : Promise.resolve(undefined);

    const searchPromise = searchMetas
      ? Promise.resolve(searchMetas)
      : deps.readUpstream(
          deps.fetchUpstream,
          deps.resourceUrl(deps.animeProvider, "catalog", "anime", "anisync_search", `search=${encodeURIComponent(baseName)}`),
          "catalog",
          true,
          signal,
        ).then((payload) =>
          Array.isArray(payload?.metas)
            ? payload.metas.map((x) => object(x)).filter((x): x is ObjectValue => Boolean(x))
            : [],
        ).catch(() => [] as ObjectValue[]);

    const [mapping, loadedSearch] = await Promise.all([mappingPromise, searchPromise]);
    searchMetas ??= loadedSearch;
    const includedAnime = Array.isArray(mapping?.included)
      ? mapping.included.map((x) => object(x)).find((x) => x?.type === "anime")
      : undefined;
    const mappedId = numericIdString(includedAnime?.id);
    if (mappedId && mappedId !== primaryKitsuId) sequelKitsuId = mappedId;

    if (!sequelKitsuId) {
      const candidates = searchMetas.filter((entry) => {
        const entryId = stringValue(entry.id);
        const entryName = stringValue(entry.name);
        if (!entryId || !entryId.startsWith("kitsu:") || entryId === `kitsu:${primaryKitsuId}` || !entryName) return false;
        const yearMatch = yearPrefix(entry.releaseInfo) === season.airDate.slice(0, 4);
        return matchesSeasonTitle(entryName, baseName, season.seasonNumber) || yearMatch;
      });
      for (const candidate of candidates) {
        if (signal.aborted) break;
        const candidateId = stringValue(candidate.id);
        if (!candidateId) continue;
        const seqPayload = await deps.readUpstream(
          deps.fetchUpstream,
          deps.resourceUrl(deps.animeProvider, "meta", "series", candidateId),
          "meta",
          false,
          signal,
        ).catch(() => undefined);
        const seqMeta = object(seqPayload?.meta);
        if (!seqMeta || !matchesRequestedId(seqMeta, candidateId) || !Array.isArray(seqMeta.videos) || !seqMeta.videos.length) continue;
        const firstEpDate = datePrefix(object(seqMeta.videos[0])?.released ?? object(seqMeta.videos[0])?.firstAired);
        if (!firstEpDate) continue;
        const explicitTitle = matchesSeasonTitle(stringValue(seqMeta.name) ?? stringValue(candidate.name) ?? "", baseName, season.seasonNumber);
        const exactDay = firstEpDate === season.airDate;
        const closeDayWithSeasonTitle = explicitTitle && daysBetweenDates(firstEpDate, season.airDate) <= 1;
        if (!exactDay && !closeDayWithSeasonTitle) continue;
        for (const rawVideo of seqMeta.videos) {
          const video = object(rawVideo);
          if (!video) continue;
          recoveredVideos.push({ ...video, season: season.seasonNumber });
        }
        sequelKitsuId = candidateId.slice(6);
        break;
      }
    } else {
      const seqId = `kitsu:${sequelKitsuId}`;
      const seqPayload = await deps.readUpstream(
        deps.fetchUpstream,
        deps.resourceUrl(deps.animeProvider, "meta", "series", seqId),
        "meta",
        false,
        signal,
      ).catch(() => undefined);
      const seqMeta = object(seqPayload?.meta);
      if (seqMeta && matchesRequestedId(seqMeta, seqId) && Array.isArray(seqMeta.videos)) {
        for (const rawVideo of seqMeta.videos) {
          const video = object(rawVideo);
          if (!video) continue;
          recoveredVideos.push({ ...video, season: season.seasonNumber });
        }
      }
    }
    void sequelKitsuId;
  }
  return recoveredVideos;
}

/**
 * Heals non-Kitsu anime series payloads (`tt*`, `tvdb:*`, `tmdb:*`) when upstream AIOMetadata
 * collides on a 1-episode Kitsu OVA/Special instead of the multi-episode TV series.
 */
export async function recoverHijackedAnimeSeriesMeta<TProvider>(
  candidate: ObjectValue,
  requestedId: string,
  deps: AnimeRecoveryDeps<TProvider>,
): Promise<ObjectValue | undefined> {
  const wrongKitsuId = extractSingleKitsuSeriesId(candidate.videos);
  if (!wrongKitsuId || deps.signal.aborted) return undefined;

  const candidateIds = object(candidate.ids);
  const imdbId = stringValue(candidate.imdb_id) ?? stringValue(candidate._imdbId) ??
    (requestedId.startsWith("tt") ? requestedId : undefined);
  let tmdbId = numericIdString(candidate.tmdbId) ?? numericIdString(candidate._tmdbId) ??
    numericIdString(candidateIds?.tmdb) ?? (requestedId.startsWith("tmdb:") ? requestedId.slice(5) : undefined);
  let tvdbId = numericIdString(candidate.tvdbId) ?? numericIdString(candidate._tvdbId) ??
    numericIdString(candidateIds?.tvdb) ?? (requestedId.startsWith("tvdb:") ? requestedId.slice(5) : undefined);

  if (!tmdbId && !tvdbId && !imdbId) return undefined;
  const signal = AbortSignal.any([deps.signal, AbortSignal.timeout(3_500)]);

  const tmdbPromise = deps.tmdbApiKey
    ? fetchTmdbTvSummary(deps.fetchUpstream, deps.tmdbApiKey, tmdbId, imdbId, signal).catch(() => undefined)
    : Promise.resolve(undefined);
  const wrongKitsuPromise = fetchJsonSafe(
    deps.fetchUpstream,
    `https://kitsu.io/api/edge/anime/${encodeURIComponent(wrongKitsuId)}?include=mappings`,
    signal,
  ).catch(() => undefined);

  const tvdbMappingPromise = tvdbId
    ? fetchJsonSafe(
        deps.fetchUpstream,
        `https://kitsu.io/api/edge/mappings?filter[externalSite]=thetvdb&filter[externalId]=${encodeURIComponent(`${tvdbId}/1`)}&include=item`,
        signal,
      ).catch(() => undefined)
    : Promise.resolve(undefined);

  const [tmdbTv, wrongPayload, preTvdbMapping] = await Promise.all([tmdbPromise, wrongKitsuPromise, tvdbMappingPromise]);
  if (tmdbTv) {
    tmdbId ??= String(tmdbTv.id);
    tvdbId ??= tmdbTv.tvdbId;
  }
  if (!tvdbId || signal.aborted) return undefined;

  const wrongKitsu = parseKitsuAnime(
    object(wrongPayload?.data),
    Array.isArray(wrongPayload?.included) ? wrongPayload.included : [],
  );
  if (!wrongKitsu) return undefined;

  const isSmallSpecial = wrongKitsu.subtype === "special" || wrongKitsu.subtype === "OVA" || (wrongKitsu.episodeCount ?? 99) <= 2;
  const wrongMapsToTvdbSeries = wrongKitsu.thetvdbIds.some((ext) => ext === tvdbId || ext === `${tvdbId}/1`);
  if (!isSmallSpecial || wrongMapsToTvdbSeries) return undefined;

  const tvdbMappingPayload = preTvdbMapping ?? await fetchJsonSafe(
    deps.fetchUpstream,
    `https://kitsu.io/api/edge/mappings?filter[externalSite]=thetvdb&filter[externalId]=${encodeURIComponent(`${tvdbId}/1`)}&include=item`,
    signal,
  ).catch(() => undefined);
  const mappedAnimeNode = Array.isArray(tvdbMappingPayload?.included)
    ? tvdbMappingPayload.included.map((x) => object(x)).find((x) => x?.type === "anime")
    : undefined;
  const primaryKitsu = parseKitsuAnime(mappedAnimeNode, []);
  if (!primaryKitsu || primaryKitsu.id === wrongKitsuId || primaryKitsu.subtype !== "TV" || (primaryKitsu.episodeCount ?? 0) < 6) {
    return undefined;
  }

  const tmdbStartYear = yearPrefix(tmdbTv?.firstAirDate);
  const primaryStartYear = yearPrefix(primaryKitsu.startDate);
  if (tmdbStartYear && primaryStartYear && tmdbStartYear !== primaryStartYear) return undefined;

  const s1Id = `kitsu:${primaryKitsu.id}`;
  const sequelBaseName = tmdbTv?.name ?? stringValue(candidate.name);
  const sequelPromise = tmdbTv?.seasons.length && sequelBaseName
    ? fetchVerifiedSequelSeasons(deps, sequelBaseName, primaryKitsu.id, tvdbId, tmdbTv.seasons, signal).catch(() => [] as ObjectValue[])
    : Promise.resolve([] as ObjectValue[]);

  const [s1Payload, primaryDetailPayload, preSequelVideos] = await Promise.all([
    deps.readUpstream(
      deps.fetchUpstream,
      deps.resourceUrl(deps.animeProvider, "meta", "series", s1Id),
      "meta",
      false,
      signal,
    ).catch(() => undefined),
    fetchJsonSafe(
      deps.fetchUpstream,
      `https://kitsu.io/api/edge/anime/${encodeURIComponent(primaryKitsu.id)}?include=mappings`,
      signal,
    ).catch(() => undefined),
    sequelPromise,
  ]);

  const s1Meta = object(s1Payload?.meta);
  if (!s1Meta || !matchesRequestedId(s1Meta, s1Id) || !Array.isArray(s1Meta.videos) || s1Meta.videos.length < 6) {
    return undefined;
  }

  const primaryFull = parseKitsuAnime(
    object(primaryDetailPayload?.data),
    Array.isArray(primaryDetailPayload?.included) ? primaryDetailPayload.included : [],
  );
  const baseName = tmdbTv?.name ?? stringValue(s1Meta.name) ?? "Series";
  const sequelVideos = preSequelVideos.length || !tmdbTv?.seasons.length || sequelBaseName === baseName
    ? preSequelVideos
    : await fetchVerifiedSequelSeasons(deps, baseName, primaryKitsu.id, tvdbId, tmdbTv.seasons, signal).catch(() => []);

  const s1Videos = s1Meta.videos
    .map((raw) => object(raw))
    .filter((v): v is ObjectValue => Boolean(v))
    .map((v) => ({ ...v, season: 1 }));
  const mergedVideos = [...s1Videos, ...sequelVideos];

  const recovered: ObjectValue = { ...candidate };
  for (const staleKey of [
    "_kitsuId", "_malId", "_anilistId", "_anidbId", "_metaProvider", "_providerArt",
    "_rawPosterUrl", "runtime", "cast", "director", "writer", "app_extras", "links",
  ]) {
    delete recovered[staleKey];
  }

  const s1Year = primaryStartYear ?? yearPrefix(s1Meta.releaseInfo) ?? tmdbStartYear;
  const ongoing = sequelVideos.length > 0 && (tmdbTv?.status === "Returning Series" || tmdbTv?.inProduction);
  const releaseInfo = ongoing && s1Year ? `${s1Year}-` : stringValue(s1Meta.releaseInfo) ?? s1Year;

  recovered.id = stringValue(candidate.id) ?? requestedId;
  recovered.type = stringValue(candidate.type) ?? "series";
  recovered.name = baseName;
  if (stringValue(s1Meta.description) ?? tmdbTv?.overview) {
    recovered.description = stringValue(s1Meta.description) ?? tmdbTv?.overview;
  }
  const posterUrl = tmdbTv?.posterPath ? `https://image.tmdb.org/t/p/w500${tmdbTv.posterPath}` : stringValue(s1Meta.poster);
  if (posterUrl) recovered.poster = posterUrl;
  if (releaseInfo) {
    recovered.releaseInfo = releaseInfo;
    recovered.year = releaseInfo;
  }
  if (tmdbTv?.status) recovered.status = tmdbTv.status;
  if (Array.isArray(s1Meta.genres) && s1Meta.genres.length) recovered.genres = s1Meta.genres;
  if (!stringValue(recovered.logo) && stringValue(s1Meta.logo)) recovered.logo = s1Meta.logo;
  if (!stringValue(recovered.background) && stringValue(s1Meta.background)) recovered.background = s1Meta.background;
  if (Array.isArray(s1Meta.links)) recovered.links = s1Meta.links;
  if (imdbId) recovered.imdb_id = imdbId;
  if (tmdbId) recovered.tmdbId = positiveInt(tmdbId) ?? tmdbId;
  if (tvdbId) recovered.tvdbId = positiveInt(tvdbId) ?? tvdbId;
  if (primaryFull?.malId) recovered.malId = primaryFull.malId;
  recovered.ids = {
    ...(imdbId ? { imdb: imdbId } : {}),
    ...(tmdbId ? { tmdb: positiveInt(tmdbId) ?? tmdbId } : {}),
    ...(tvdbId ? { tvdb: positiveInt(tvdbId) ?? tvdbId } : {}),
    kitsu: Number(primaryKitsu.id),
    ...(primaryFull?.malId ? { mal: primaryFull.malId } : {}),
    ...(primaryFull?.anilistId ? { anilist: primaryFull.anilistId } : {}),
  };
  recovered.videos = mergedVideos;
  return recovered;
}
