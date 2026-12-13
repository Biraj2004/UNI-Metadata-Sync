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
  onTransientError?: () => void;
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

const kitsuApiBase = "https://kitsu.app/api/edge";
const kitsuIdPrefixPattern = /^(kitsu:([1-9]\d{0,11})):/;
const datePrefixPattern = /^(\d{4}-\d{2}-\d{2})/;
const jsonContentTypePattern = /^application\/(?:[\w.+-]+\+)?json(?:\s*;|$)/i;
const catalogSpecialHijackPattern = /\b(?:jump\s*festa|ova|ona|oav|oad|prologue|recap|special)\b/i;
const stopTokens = new Set(["the", "a", "an", "and", "of", "in", "to", "for", "season", "part", "arc"]);
const recoveryCacheTTL = 10 * 60_000;
const maxRecoveryCacheEntries = 128;
const recoveryCaches = new WeakMap<UpstreamFetch, Map<string, { value: unknown; expires: number }>>();

function readRecoveryCache<T>(fetchUpstream: UpstreamFetch, key: string): T | undefined {
  const store = recoveryCaches.get(fetchUpstream);
  if (!store) return undefined;
  const hit = store.get(key);
  if (!hit || hit.expires <= Date.now()) {
    if (hit) store.delete(key);
    return undefined;
  }
  store.delete(key);
  store.set(key, hit);
  return hit.value as T;
}

function writeRecoveryCache<T>(fetchUpstream: UpstreamFetch, key: string, value: T): void {
  let store = recoveryCaches.get(fetchUpstream);
  if (!store) {
    store = new Map();
    recoveryCaches.set(fetchUpstream, store);
  }
  if (store.size >= maxRecoveryCacheEntries && !store.has(key)) {
    const oldest = store.keys().next().value;
    if (oldest !== undefined) store.delete(oldest);
  }
  store.set(key, { value, expires: Date.now() + recoveryCacheTTL });
}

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

function titleTokens(value: string): string[] {
  return normalizeTitleText(value).split(/\s+/).filter((token) => token.length >= 2 && !stopTokens.has(token));
}

function hasBaseTitleOverlap(candidateTitle: string, baseTitle: string): boolean {
  const normCandidate = normalizeTitleText(candidateTitle);
  const normBase = normalizeTitleText(baseTitle);
  if (!normCandidate || !normBase) return false;
  if (normCandidate.startsWith(normBase) || normCandidate.includes(normBase)) return true;
  const baseTokens = titleTokens(baseTitle);
  const candidateTokenSet = new Set(titleTokens(candidateTitle));
  if (!baseTokens.length) return false;
  const hits = baseTokens.filter((token) => candidateTokenSet.has(token)).length;
  return hits === baseTokens.length || (baseTokens.length >= 3 && hits >= baseTokens.length - 1);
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
  if (!Array.isArray(videos) || videos.length < 1 || videos.length > 4) return undefined;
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

async function fetchJsonStatusSafe(
  fetchUpstream: UpstreamFetch,
  url: string,
  signal: AbortSignal,
): Promise<{ data?: ObjectValue; transientError?: boolean }> {
  // Always use redirect: "manual" (workerd rejects redirect: "error") and fail closed on 3xx/non-2xx.
  try {
    const response = await fetchUpstream(new URL(url), {
      method: "GET",
      headers: { accept: "application/vnd.api+json, application/json" },
      redirect: "manual",
      signal,
    });
    if (!response.ok || (response.status >= 300 && response.status < 400)) {
      await response.body?.cancel().catch(() => undefined);
      // Treat 429/5xx/3xx/401/403 as transient errors so L1 negative cache never poisons across tenants.
      return response.status === 404 ? {} : { transientError: true };
    }
    const contentType = response.headers.get("content-type");
    if (contentType && !jsonContentTypePattern.test(contentType)) {
      await response.body?.cancel().catch(() => undefined);
      return { transientError: true };
    }
    const text = await response.text();
    if (!text) return {};
    if (text.length > 512 * 1024) return { transientError: true };
    return { data: object(JSON.parse(text)) };
  } catch {
    return { transientError: true };
  }
}

async function fetchJsonSafe(
  fetchUpstream: UpstreamFetch,
  url: string,
  signal: AbortSignal,
): Promise<ObjectValue | undefined> {
  return (await fetchJsonStatusSafe(fetchUpstream, url, signal)).data;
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
    subtype: stringValue(attrs.subtype)?.toLowerCase(),
    episodeCount: positiveInt(attrs.episodeCount),
    startDate: datePrefix(attrs.startDate),
    thetvdbIds,
    malId,
    anilistId,
  };
}

function findMappedAnimeFromPayload(payload: ObjectValue | undefined): KitsuSummary | undefined {
  const node = Array.isArray(payload?.included)
    ? payload.included.map((x) => object(x)).find((x) => x?.type === "anime")
    : undefined;
  return parseKitsuAnime(node, []);
}

async function lookupKitsuByTvdb(
  fetchUpstream: UpstreamFetch,
  tvdbId: string,
  seasonNumber: number,
  signal: AbortSignal,
  onTransientError?: () => void,
): Promise<KitsuSummary | undefined> {
  const cacheKey = `tvdb:${tvdbId}:${seasonNumber}`;
  const cached = readRecoveryCache<KitsuSummary | null>(fetchUpstream, cacheKey);
  if (cached !== undefined) return cached ?? undefined;
  let sawError = false;
  const seasonRes = await fetchJsonStatusSafe(
    fetchUpstream,
    `${kitsuApiBase}/mappings?filter[externalSite]=thetvdb&filter[externalId]=${encodeURIComponent(`${tvdbId}/${seasonNumber}`)}&include=item`,
    signal,
  );
  if (seasonRes.transientError) sawError = true;
  const seasonHit = findMappedAnimeFromPayload(seasonRes.data);
  if (seasonHit) {
    writeRecoveryCache(fetchUpstream, cacheKey, seasonHit);
    return seasonHit;
  }
  if (seasonNumber !== 1) {
    if (sawError) onTransientError?.();
    else if (!signal.aborted) writeRecoveryCache(fetchUpstream, cacheKey, null);
    return undefined;
  }

  const seriesRes = await fetchJsonStatusSafe(
    fetchUpstream,
    `${kitsuApiBase}/mappings?filter[externalSite]=${encodeURIComponent("thetvdb/series")}&filter[externalId]=${encodeURIComponent(tvdbId)}&include=item`,
    signal,
  );
  if (seriesRes.transientError) sawError = true;
  const seriesHit = findMappedAnimeFromPayload(seriesRes.data);
  if (sawError) onTransientError?.();
  if (seriesHit || (!sawError && !signal.aborted)) writeRecoveryCache(fetchUpstream, cacheKey, seriesHit ?? null);
  return seriesHit;
}

function parseKitsuSequels(payload: ObjectValue | undefined): KitsuSummary[] {
  const rels = Array.isArray(payload?.data) ? payload.data.map((x) => object(x)).filter((x): x is ObjectValue => Boolean(x)) : [];
  const included = Array.isArray(payload?.included) ? payload.included.map((x) => object(x)).filter((x): x is ObjectValue => Boolean(x)) : [];
  const animeById = new Map<string, ObjectValue>();
  for (const inc of included) {
    const incId = numericIdString(inc.id);
    if (inc.type === "anime" && incId) animeById.set(incId, inc);
  }
  const sequels: KitsuSummary[] = [];
  for (const rel of rels) {
    const attrs = object(rel.attributes);
    const role = stringValue(attrs?.role)?.toLowerCase();
    if (role !== "sequel") continue;
    const dest = object(object(rel.relationships)?.destination);
    const destData = object(dest?.data);
    const destId = numericIdString(destData?.id);
    if (destData?.type !== "anime" || !destId) continue;
    const parsed = parseKitsuAnime(animeById.get(destId), []);
    if (parsed) sequels.push(parsed);
  }
  return sequels;
}

async function fetchTmdbTvSummary(
  fetchUpstream: UpstreamFetch,
  tmdbApiKey: string,
  tmdbId: string | undefined,
  imdbId: string | undefined,
  signal: AbortSignal,
  expectedTvdbId?: string,
): Promise<TmdbTvSummary | undefined> {
  const matchesExpectation = (summary: TmdbTvSummary) => {
    if (expectedTvdbId && summary.tvdbId && summary.tvdbId !== expectedTvdbId) return false;
    if (imdbId && summary.imdbId && summary.imdbId !== imdbId) return false;
    // If candidate supplied a tmdbId alongside native imdb/tvdb identity, require external_ids confirmation.
    if (tmdbId && (expectedTvdbId || imdbId) &&
        !(expectedTvdbId && summary.tvdbId === expectedTvdbId) &&
        !(imdbId && summary.imdbId === imdbId)) {
      return false;
    }
    return true;
  };
  const lookupKey = expectedTvdbId ? `findtvdb:${expectedTvdbId}` : imdbId ? `imdb:${imdbId}` : tmdbId ? `tmdb:${tmdbId}` : undefined;
  if (lookupKey) {
    const cached = readRecoveryCache<TmdbTvSummary>(fetchUpstream, lookupKey);
    if (cached && matchesExpectation(cached)) return cached;
  }
  const loadDetails = async (targetTmdbId: string): Promise<TmdbTvSummary | undefined> => {
    const cached = readRecoveryCache<TmdbTvSummary>(fetchUpstream, `tmdb:${targetTmdbId}`);
    if (cached) return cached;
    const tv = await fetchJsonSafe(
      fetchUpstream,
      `https://api.themoviedb.org/3/tv/${encodeURIComponent(targetTmdbId)}?append_to_response=external_ids&api_key=${encodeURIComponent(tmdbApiKey)}`,
      signal,
    );
    const id = positiveInt(tv?.id);
    if (!tv || !id || String(id) !== targetTmdbId) return undefined;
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
    const summary: TmdbTvSummary = {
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
    writeRecoveryCache(fetchUpstream, `tmdb:${id}`, summary);
    return summary;
  };

  if (tmdbId) {
    const candidateSummary = await loadDetails(tmdbId);
    if (candidateSummary && matchesExpectation(candidateSummary)) {
      if (lookupKey) writeRecoveryCache(fetchUpstream, lookupKey, candidateSummary);
      return candidateSummary;
    }
  }

  let resolvedTmdbId: string | undefined;
  if (imdbId && /^tt\d{1,12}$/.test(imdbId)) {
    const found = await fetchJsonSafe(
      fetchUpstream,
      `https://api.themoviedb.org/3/find/${encodeURIComponent(imdbId)}?external_source=imdb_id&api_key=${encodeURIComponent(tmdbApiKey)}`,
      signal,
    );
    const firstTv = Array.isArray(found?.tv_results) ? object(found.tv_results[0]) : undefined;
    resolvedTmdbId = numericIdString(firstTv?.id);
  }
  if (!resolvedTmdbId && expectedTvdbId && /^\d{1,12}$/.test(expectedTvdbId)) {
    const found = await fetchJsonSafe(
      fetchUpstream,
      `https://api.themoviedb.org/3/find/${encodeURIComponent(expectedTvdbId)}?external_source=tvdb_id&api_key=${encodeURIComponent(tmdbApiKey)}`,
      signal,
    );
    const firstTv = Array.isArray(found?.tv_results) ? object(found.tv_results[0]) : undefined;
    resolvedTmdbId = numericIdString(firstTv?.id);
  }
  if (!resolvedTmdbId) return undefined;
  const summary = await loadDetails(resolvedTmdbId);
  if (!summary) return undefined;
  if (expectedTvdbId && summary.tvdbId && summary.tvdbId !== expectedTvdbId) return undefined;
  if (imdbId && summary.imdbId && summary.imdbId !== imdbId) return undefined;
  if (lookupKey) writeRecoveryCache(fetchUpstream, lookupKey, summary);
  return summary;
}

async function fetchVerifiedSequelSeasons<TProvider>(
  deps: AnimeRecoveryDeps<TProvider>,
  baseName: string,
  primaryKitsuId: string,
  tvdbId: string | undefined,
  kitsuSequels: KitsuSummary[],
  seasons: TmdbTvSummary["seasons"],
  seenVideoIds: Set<string>,
  signal: AbortSignal,
): Promise<ObjectValue[]> {
  const boundedSeasons = seasons.slice(0, 6);
  if (!boundedSeasons.length || signal.aborted) return [];

  const seenKitsuIds = new Set<string>([primaryKitsuId]);
  const seenPositions = new Set<string>();
  let searchMetasPromise: Promise<ObjectValue[]> | undefined;
  let searchCandidateFetches = 0;
  const maxSearchCandidateFetches = 8;

  async function resolveSeasonVideos(season: TmdbTvSummary["seasons"][number]): Promise<ObjectValue[]> {
    if (signal.aborted) return [];
    let resolvedSequelId: string | undefined;

    // 1. Check Kitsu sequel graph edge matched by TV subtype + exact TMDB season air date.
    const graphSequel = kitsuSequels.find((seq) =>
      !seenKitsuIds.has(seq.id) &&
      (seq.subtype === "tv" || seq.subtype === "ona") &&
      Boolean(seq.startDate) &&
      daysBetweenDates(seq.startDate!, season.airDate) <= 1,
    );
    if (graphSequel) {
      // Confirm sequel does not own a conflicting TVDB ID when checking its mappings.
      const detail = await fetchJsonSafe(
        deps.fetchUpstream,
        `${kitsuApiBase}/anime/${encodeURIComponent(graphSequel.id)}?include=mappings`,
        signal,
      ).catch(() => undefined);
      const parsedDetail = parseKitsuAnime(
        object(detail?.data),
        Array.isArray(detail?.included) ? detail.included : [],
      );
      const conflictsTvdb = Boolean(
        tvdbId &&
        parsedDetail?.thetvdbIds.some((ext) => !ext.startsWith(`${tvdbId}/`) && ext !== tvdbId),
      );
      if (!conflictsTvdb) resolvedSequelId = graphSequel.id;
    }

    // 2. Check explicit Kitsu TVDB season mapping (thetvdb:{tvdbId}/{seasonNumber}).
    if (!resolvedSequelId && tvdbId) {
      const mapped = await lookupKitsuByTvdb(deps.fetchUpstream, tvdbId, season.seasonNumber, signal).catch(() => undefined);
      if (mapped && !seenKitsuIds.has(mapped.id) && (mapped.subtype === "tv" || mapped.subtype === "ona")) {
        resolvedSequelId = mapped.id;
      }
    }

    if (resolvedSequelId) {
      if (seenKitsuIds.has(resolvedSequelId)) return [];
      seenKitsuIds.add(resolvedSequelId);
      const seqId = `kitsu:${resolvedSequelId}`;
      const seqPayload = await deps.readUpstream(
        deps.fetchUpstream,
        deps.resourceUrl(deps.animeProvider, "meta", "series", seqId),
        "meta",
        false,
        signal,
      ).catch(() => undefined);
      const seqMeta = object(seqPayload?.meta);
      if (!seqMeta || seqMeta.type === "movie" || !matchesRequestedId(seqMeta, seqId) || !Array.isArray(seqMeta.videos)) {
        return [];
      }
      const firstEpDate = datePrefix(object(seqMeta.videos[0])?.released ?? object(seqMeta.videos[0])?.firstAired);
      if (firstEpDate && daysBetweenDates(firstEpDate, season.airDate) > 1) return [];
      return collectSeasonVideos(seqMeta.videos, season.seasonNumber, seenVideoIds, seenPositions);
    }

    // 3. Fallback search ONLY requiring non-movie + title correspondence + exact premiere date + >= 2 eps (when season has >= 2).
    if (!searchMetasPromise) {
      searchMetasPromise = deps.readUpstream(
        deps.fetchUpstream,
        deps.resourceUrl(deps.animeProvider, "catalog", "anime", "anisync_search", `search=${encodeURIComponent(baseName)}`),
        "catalog",
        true,
        signal,
      )
        .then((searchPayload) => (Array.isArray(searchPayload?.metas)
          ? searchPayload.metas.map((x) => object(x)).filter((x): x is ObjectValue => Boolean(x))
          : []))
        .catch(() => [] as ObjectValue[]);
    }
    const searchMetas = await searchMetasPromise;

    const minExpectedEps = season.episodeCount >= 2 ? Math.min(season.episodeCount, 2) : 1;
    const candidates = searchMetas
      .filter((entry) => {
        const entryId = stringValue(entry.id);
        const entryName = stringValue(entry.name);
        if (!entryId || !entryId.startsWith("kitsu:") || !entryName || entry.type === "movie") return false;
        const kid = entryId.slice(6);
        if (seenKitsuIds.has(kid)) return false;
        return matchesSeasonTitle(entryName, baseName, season.seasonNumber) ||
          (hasBaseTitleOverlap(entryName, baseName) && yearPrefix(entry.releaseInfo) === season.airDate.slice(0, 4));
      })
      .sort((a, b) => {
        const aExplicit = matchesSeasonTitle(stringValue(a.name) ?? "", baseName, season.seasonNumber) ? 0 : 1;
        const bExplicit = matchesSeasonTitle(stringValue(b.name) ?? "", baseName, season.seasonNumber) ? 0 : 1;
        return aExplicit - bExplicit;
      })
      .slice(0, 4);

    for (const candidate of candidates) {
      if (signal.aborted || searchCandidateFetches >= maxSearchCandidateFetches) break;
      const candidateId = stringValue(candidate.id);
      if (!candidateId) continue;
      const kid = candidateId.slice(6);
      if (seenKitsuIds.has(kid)) continue;
      searchCandidateFetches += 1;
      const seqPayload = await deps.readUpstream(
        deps.fetchUpstream,
        deps.resourceUrl(deps.animeProvider, "meta", "series", candidateId),
        "meta",
        false,
        signal,
      ).catch(() => undefined);
      const seqMeta = object(seqPayload?.meta);
      if (!seqMeta || seqMeta.type === "movie" || !matchesRequestedId(seqMeta, candidateId) ||
          !Array.isArray(seqMeta.videos) || seqMeta.videos.length < minExpectedEps) {
        continue;
      }
      const seqName = stringValue(seqMeta.name) ?? stringValue(candidate.name) ?? "";
      if (!hasBaseTitleOverlap(seqName, baseName)) continue;
      const firstEpDate = datePrefix(object(seqMeta.videos[0])?.released ?? object(seqMeta.videos[0])?.firstAired);
      if (!firstEpDate) continue;
      const explicitTitle = matchesSeasonTitle(seqName, baseName, season.seasonNumber);
      const exactDay = firstEpDate === season.airDate;
      const closeDayWithSeasonTitle = explicitTitle && daysBetweenDates(firstEpDate, season.airDate) <= 1;
      if (!exactDay && !closeDayWithSeasonTitle) continue;
      seenKitsuIds.add(kid);
      return collectSeasonVideos(seqMeta.videos, season.seasonNumber, seenVideoIds, seenPositions);
    }
    return [];
  }

  const perSeason = await Promise.all(boundedSeasons.map(resolveSeasonVideos));
  return perSeason.flat();
}

function collectSeasonVideos(
  rawVideos: unknown[],
  seasonNumber: number,
  seenVideoIds: Set<string>,
  seenPositions?: Set<string>,
): ObjectValue[] {
  const out: ObjectValue[] = [];
  for (const rawVideo of rawVideos) {
    const video = object(rawVideo);
    const vid = stringValue(video?.id);
    if (!video || !vid || seenVideoIds.has(vid)) continue;
    const ep = positiveInt(video.episode);
    if (ep && seenPositions) {
      const posKey = `${seasonNumber}:${ep}`;
      if (seenPositions.has(posKey)) continue;
      seenPositions.add(posKey);
    }
    seenVideoIds.add(vid);
    out.push({ ...video, season: seasonNumber });
  }
  return out;
}

/**
 * Heals non-Kitsu anime series payloads (`tt*`, `tvdb:*`, `tmdb:*`) when upstream AIOMetadata
 * collides on a small Kitsu OVA/Special/Movie instead of the verified multi-episode TV series.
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
    ? fetchTmdbTvSummary(deps.fetchUpstream, deps.tmdbApiKey, tmdbId, imdbId, signal, tvdbId).catch(() => undefined)
    : Promise.resolve(undefined);
  const wrongKitsuPromise = fetchJsonStatusSafe(
    deps.fetchUpstream,
    `${kitsuApiBase}/anime/${encodeURIComponent(wrongKitsuId)}?include=mappings`,
    signal,
  );
  const tvdbMappingPromise = tvdbId
    ? lookupKitsuByTvdb(deps.fetchUpstream, tvdbId, 1, signal, deps.onTransientError)
    : Promise.resolve(undefined);

  const [tmdbTv, wrongRes, prePrimaryKitsu] = await Promise.all([tmdbPromise, wrongKitsuPromise, tvdbMappingPromise]);
  if (wrongRes.transientError) deps.onTransientError?.();
  const wrongPayload = wrongRes.data;
  if (tmdbTv) {
    tmdbId = String(tmdbTv.id);
    tvdbId ??= tmdbTv.tvdbId;
  }
  if (!tvdbId || signal.aborted) return undefined;

  const wrongKitsu = parseKitsuAnime(
    object(wrongPayload?.data),
    Array.isArray(wrongPayload?.included) ? wrongPayload.included : [],
  );
  if (!wrongKitsu) return undefined;

  const wrongSubtype = wrongKitsu.subtype;
  const isSmallWrongEntity = wrongSubtype === "special" || wrongSubtype === "ova" ||
    wrongSubtype === "movie" || (wrongKitsu.episodeCount !== undefined && wrongKitsu.episodeCount <= 4);
  const wrongMapsToTvdbSeries = wrongKitsu.thetvdbIds.some((ext) => ext === tvdbId || ext === `${tvdbId}/1`);
  if (!isSmallWrongEntity || wrongMapsToTvdbSeries) return undefined;

  const primaryKitsu = prePrimaryKitsu ?? await lookupKitsuByTvdb(deps.fetchUpstream, tvdbId, 1, signal, deps.onTransientError);
  // Allow episodeCount === undefined (null on Kitsu for ongoing TV/ONA series); require s1Meta.videos >= 6 below.
  if (!primaryKitsu || primaryKitsu.id === wrongKitsuId ||
      (primaryKitsu.subtype !== "tv" && primaryKitsu.subtype !== "ona") ||
      (primaryKitsu.episodeCount !== undefined && primaryKitsu.episodeCount < 6)) {
    return undefined;
  }

  const tmdbStartYear = yearPrefix(tmdbTv?.firstAirDate);
  const primaryStartYear = yearPrefix(primaryKitsu.startDate);
  if (tmdbStartYear && primaryStartYear && tmdbStartYear !== primaryStartYear) return undefined;

  const s1Id = `kitsu:${primaryKitsu.id}`;
  const [s1Payload, primaryDetailPayload, sequelRelPayload] = await Promise.all([
    deps.readUpstream(
      deps.fetchUpstream,
      deps.resourceUrl(deps.animeProvider, "meta", "series", s1Id),
      "meta",
      false,
      signal,
    ).catch(() => undefined),
    fetchJsonSafe(
      deps.fetchUpstream,
      `${kitsuApiBase}/anime/${encodeURIComponent(primaryKitsu.id)}?include=mappings`,
      signal,
    ).catch(() => undefined),
    fetchJsonSafe(
      deps.fetchUpstream,
      `${kitsuApiBase}/anime/${encodeURIComponent(primaryKitsu.id)}/media-relationships?include=destination`,
      signal,
    ).catch(() => undefined),
  ]);

  const s1Meta = object(s1Payload?.meta);
  if (!s1Meta || !matchesRequestedId(s1Meta, s1Id) || !Array.isArray(s1Meta.videos) || s1Meta.videos.length < 6) {
    return undefined;
  }

  const primaryFull = parseKitsuAnime(
    object(primaryDetailPayload?.data),
    Array.isArray(primaryDetailPayload?.included) ? primaryDetailPayload.included : [],
  );
  const kitsuSequels = parseKitsuSequels(sequelRelPayload);
  const baseName = tmdbTv?.name ?? stringValue(s1Meta.name) ?? "Series";

  const seenVideoIds = new Set<string>();
  const seenS1Positions = new Set<string>();
  const s1Videos: ObjectValue[] = [];
  for (const raw of s1Meta.videos) {
    const v = object(raw);
    const vid = stringValue(v?.id);
    if (!v || !vid || seenVideoIds.has(vid)) continue;
    const targetSeason = v.season === 0 ? 0 : 1;
    const ep = positiveInt(v.episode);
    if (ep) {
      const posKey = `${targetSeason}:${ep}`;
      if (seenS1Positions.has(posKey)) continue;
      seenS1Positions.add(posKey);
    }
    seenVideoIds.add(vid);
    s1Videos.push({ ...v, season: targetSeason });
  }

  const sequelVideos = tmdbTv?.seasons.length
    ? await fetchVerifiedSequelSeasons(
        deps, baseName, primaryKitsu.id, tvdbId, kitsuSequels, tmdbTv.seasons, seenVideoIds, signal,
      ).catch(() => [] as ObjectValue[])
    : [];

  const mergedVideos = [...s1Videos, ...sequelVideos];

  const recovered: ObjectValue = { ...candidate };
  for (const staleKey of [
    "imdb_id", "imdbId", "_imdbId", "tmdbId", "_tmdbId", "tvdbId", "_tvdbId",
    "kitsuId", "_kitsuId", "malId", "_malId", "_anilistId", "_anidbId", "ids",
    "_metaProvider", "_providerArt", "_rawPosterUrl", "runtime", "cast", "director",
    "writer", "app_extras", "links",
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
  const verifiedImdbId = tmdbTv?.imdbId ?? (requestedId.startsWith("tt") ? requestedId : undefined);
  const verifiedTmdbId = tmdbTv ? String(tmdbTv.id) : (requestedId.startsWith("tmdb:") ? requestedId.slice(5) : undefined);
  if (verifiedImdbId) recovered.imdb_id = verifiedImdbId;
  if (verifiedTmdbId) recovered.tmdbId = positiveInt(verifiedTmdbId) ?? verifiedTmdbId;
  if (tvdbId) recovered.tvdbId = positiveInt(tvdbId) ?? tvdbId;
  if (primaryFull?.malId) recovered.malId = primaryFull.malId;
  recovered.ids = {
    ...(verifiedImdbId ? { imdb: verifiedImdbId } : {}),
    ...(verifiedTmdbId ? { tmdb: positiveInt(verifiedTmdbId) ?? verifiedTmdbId } : {}),
    ...(tvdbId ? { tvdb: positiveInt(tvdbId) ?? tvdbId } : {}),
    kitsu: Number(primaryKitsu.id),
    ...(primaryFull?.malId ? { mal: primaryFull.malId } : {}),
    ...(primaryFull?.anilistId ? { anilist: primaryFull.anilistId } : {}),
  };
  recovered.videos = mergedVideos;
  return recovered;
}

export interface HealedSeriesCard {
  name: string;
  poster?: string;
  releaseInfo?: string;
  year?: string;
  aliases: string[];
}

export function isCatalogSpecialHijackCandidate(card: ObjectValue): boolean {
  if (card.type !== "series" || typeof card.id !== "string" || typeof card.name !== "string") return false;
  if (!(card.id.startsWith("tt") || card.id.startsWith("tvdb:") || card.id.startsWith("tmdb:"))) return false;
  return catalogSpecialHijackPattern.test(card.name);
}

/**
 * Verifies and heals an OVA/Special-hijacked series catalog card (e.g. Black Clover: Jump Festa
 * on tt7441658 / tmdb:73223) without fetching episode rosters or delaying healthy catalogs.
 */
export async function recoverHijackedAnimeSeriesCatalogCard<TProvider>(
  card: ObjectValue,
  deps: AnimeRecoveryDeps<TProvider>,
): Promise<HealedSeriesCard | undefined> {
  if (!isCatalogSpecialHijackCandidate(card) || deps.signal.aborted) return undefined;
  const cardId = stringValue(card.id);
  const cardName = stringValue(card.name);
  if (!cardId || !cardName) return undefined;

  const cardIds = object(card.ids);
  const imdbId = stringValue(card.imdb_id) ?? stringValue(card._imdbId) ??
    (cardId.startsWith("tt") ? cardId : undefined);
  let tmdbId = numericIdString(card.tmdbId) ?? numericIdString(card._tmdbId) ??
    numericIdString(cardIds?.tmdb) ?? (cardId.startsWith("tmdb:") ? cardId.slice(5) : undefined);
  let tvdbId = numericIdString(card.tvdbId) ?? numericIdString(card._tvdbId) ??
    numericIdString(cardIds?.tvdb) ?? (cardId.startsWith("tvdb:") ? cardId.slice(5) : undefined);

  if (!deps.tmdbApiKey && !tvdbId) return undefined;
  const signal = AbortSignal.any([deps.signal, AbortSignal.timeout(1_100)]);

  const tmdbPromise = deps.tmdbApiKey
    ? fetchTmdbTvSummary(deps.fetchUpstream, deps.tmdbApiKey, tmdbId, imdbId, signal, tvdbId).catch(() => undefined)
    : Promise.resolve(undefined);
  const tvdbPromise = tvdbId
    ? lookupKitsuByTvdb(deps.fetchUpstream, tvdbId, 1, signal).catch(() => undefined)
    : Promise.resolve(undefined);

  const [tmdbTv, prePrimaryKitsu] = await Promise.all([tmdbPromise, tvdbPromise]);
  if (tmdbTv) {
    tmdbId = String(tmdbTv.id);
    tvdbId ??= tmdbTv.tvdbId;
  }
  const effectiveImdbId = imdbId ?? tmdbTv?.imdbId;
  if (!tvdbId || signal.aborted) return undefined;

  if (tmdbTv) {
    const tmdbName = stringValue(tmdbTv.name);
    if (!tmdbName || normalizeTitleText(tmdbName) === normalizeTitleText(cardName) ||
        cardName.length <= tmdbName.length || !hasBaseTitleOverlap(cardName, tmdbName)) {
      return undefined;
    }
  }

  const primaryKitsu = prePrimaryKitsu ?? await lookupKitsuByTvdb(deps.fetchUpstream, tvdbId, 1, signal).catch(() => undefined);
  if (!primaryKitsu || (primaryKitsu.subtype !== "tv" && primaryKitsu.subtype !== "ona") ||
      (primaryKitsu.episodeCount !== undefined && primaryKitsu.episodeCount < 6)) {
    return undefined;
  }

  const tmdbStartYear = yearPrefix(tmdbTv?.firstAirDate);
  const primaryStartYear = yearPrefix(primaryKitsu.startDate);
  if (tmdbStartYear && primaryStartYear && tmdbStartYear !== primaryStartYear) return undefined;

  let s1Meta: ObjectValue | undefined;
  if (!tmdbTv || primaryKitsu.episodeCount === undefined) {
    const s1Id = `kitsu:${primaryKitsu.id}`;
    const s1Payload = await deps.readUpstream(
      deps.fetchUpstream,
      deps.resourceUrl(deps.animeProvider, "meta", "series", s1Id),
      "meta",
      false,
      signal,
    ).catch(() => undefined);
    const candidateS1 = object(s1Payload?.meta);
    if (!candidateS1 || !matchesRequestedId(candidateS1, s1Id) ||
        !Array.isArray(candidateS1.videos) || candidateS1.videos.length < 6) {
      return undefined;
    }
    s1Meta = candidateS1;
  }

  const name = tmdbTv?.name ?? stringValue(s1Meta?.name);
  if (!name || normalizeTitleText(name) === normalizeTitleText(cardName) ||
      cardName.length <= name.length || !hasBaseTitleOverlap(cardName, name)) {
    return undefined;
  }

  const startYear = primaryStartYear ?? tmdbStartYear ?? yearPrefix(s1Meta?.releaseInfo);

  const ongoing = Boolean(tmdbTv && (tmdbTv.status === "Returning Series" || tmdbTv.inProduction || tmdbTv.seasons.length > 0));
  const releaseInfo = ongoing && startYear ? `${startYear}-` : startYear ?? stringValue(s1Meta?.releaseInfo);
  const poster = tmdbTv?.posterPath ? `https://image.tmdb.org/t/p/w500${tmdbTv.posterPath}` : stringValue(s1Meta?.poster);

  const aliases = [...new Set([
    cardId,
    effectiveImdbId,
    tmdbId ? `tmdb:${tmdbId}` : undefined,
    tvdbId ? `tvdb:${tvdbId}` : undefined,
  ].filter((x): x is string => Boolean(x)))];

  return {
    name,
    ...(poster ? { poster } : {}),
    ...(releaseInfo ? { releaseInfo, year: releaseInfo } : {}),
    aliases,
  };
}
