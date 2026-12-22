import {
  applyKitsuAnnotations,
  applyKitsuThumbnails,
  decode,
  episodeReleaseMs,
  extractKitsuAnnotations,
  extractKitsuThumbnails,
  formatMetaDescription,
  matchesRequestedId,
  object,
  privacyFilter,
  text,
  titleEntry,
  titleId,
} from "./protocol.ts";
import type { EpisodeAnnotation, ObjectValue, Safe } from "./protocol.ts";
import { maxInstallTokenLength, newInstall, normalizePrefs, openInstall, setupBodyLimit, setupKey } from "./install.ts";
import type { InstallLinks, InstallPrefs } from "./install.ts";
import { createMetaEnricher } from "./enrichment.ts";
import {
  isCatalogSpecialHijackCandidate,
  recoverHijackedAnimeSeriesCatalogCard,
  recoverHijackedAnimeSeriesMeta,
} from "./anime-recovery.ts";
import type { HealedSeriesCard } from "./anime-recovery.ts";
import {
  derivePosterSigningKey,
  handlePosterRequest,
  isPosterCredentialParameter,
  parsePosterTemplate,
  projectCatalogPosters,
  projectMetaPoster,
} from "./poster.ts";
import type { PosterTemplateConfig } from "./poster.ts";

export interface GatewayEnv {
  INSTALL_TOKEN?: string;
  GATEWAY_TIMING?: string;
  AIOMETADATA_MANIFEST_URL?: string;
  AIOMETADATA_BACKUP_MANIFEST_URL?: string;
  ANISYNC_MANIFEST_URL?: string;
  AIOMETADATA_ORIGIN?: string;
  AIOMETADATA_BACKUP_ORIGIN?: string;
  ANISYNC_ORIGIN?: string;
  ANISYNC_WATCHLIST_CATALOGS?: string;
  PUBLIC_SETUP_KEY?: string;
  PUBLIC_AIO_ORIGINS?: string;
  PUBLIC_ANI_ORIGINS?: string;
  TMDB_API_KEY?: string;
  MDBLIST_API_KEY?: string;
  POSTER_URL_TEMPLATE?: string;
  PUBLIC_SETUP_LIMIT?: { limit(input: { key: string }): Promise<{ success: boolean }> };
  PUBLIC_INSTALL_LIMIT?: { limit(input: { key: string }): Promise<{ success: boolean }> };
  PUBLIC_POSTER_LIMIT?: { limit(input: { key: string }): Promise<{ success: boolean }> };
}

type ProviderName = "aio" | "ani";
type ProviderSlot = ProviderName | "backup";
type Resource = "manifest" | "catalog" | "meta";
type Reason = "configuration" | "capabilities" | "unavailable" | "timeout" | "rate_limited" | "redirect" | "oversize" | "invalid_payload";
type Diagnostic = { provider: ProviderName; resource: Resource; reason: Reason };
type UpstreamFetch = (url: URL, init: RequestInit) => Promise<Response>;

interface CatalogExtra {
  name: string;
  isRequired?: boolean;
  options?: string[];
  optionsLimit?: number;
}

interface Catalog {
  id: string;
  upstreamId: string;
  type: string;
  name: string;
  extra: CatalogExtra[];
  extraRequired?: string[];
  extraSupported?: string[];
  posterShape?: string;
  showInHome?: boolean;
  watchlist?: boolean;
  mediaTypeFilter?: "movie" | "series";
}

interface MetaResource {
  name: "meta";
  types: string[];
  idPrefixes: string[];
}

interface Capabilities {
  catalogs: Catalog[];
  meta: MetaResource[];
  version?: string;
  name?: string;
}

interface Provider {
  name: ProviderName;
  slot: ProviderSlot;
  manifest: URL;
  watchlists: string;
  allowAllWatchlists: boolean;
}

const tokenPattern = /^[A-Za-z0-9_-]{43,128}$/;
const pathPatterns = {
  aio: /^\/stremio\/([A-Za-z0-9._~%+-]{8,1200})(?:\/([A-Za-z0-9._~%+-]{4,1200}))?\/manifest\.json$/,
  ani: /^\/([A-Za-z0-9._~%+-]{6,1024})\/manifest\.json$/,
};
const providerIds = {
  aio: ["aio-metadata", "com.aio.metadata"],
  ani: ["com.anisync.stremio"],
};
const providerRules = {
  aio: { types: ["movie", "series"], prefixes: ["tt", "tmdb:", "tvdb:", "tvdbc:", "tvmaze:"] },
  ani: { types: ["movie", "series", "anime"], prefixes: ["kitsu:"] },
};
const excludedAioCatalogs = /^(?:aiom\.error\.|trakt\.upnext$|upnext_|unwatched_|mdblist_upnext_|pmdb_resume_|simkl_upnext_)/i;
const watchlistId = /^(?:mal|anilist|simkl|combined)_(?:watching|planning|plan_to_watch|plantowatch|completed|on_hold|onhold|hold|paused|dropped|repeating)$/i;
const allowedExtras = new Set(["search", "skip", "genre", "similar", "calendarVideosIds"]);
const reservedTlds = /\.(?:local|localhost|internal|home|lan|arpa|localdomain|corp|intranet|private|onion|i2p|test|invalid|example)$/i;
const ipv4Pattern = /^(?:\d{1,3}\.){3}\d{1,3}$|^0x[0-9a-f]+$|^\d+$/i;
const responseLimits = { manifest: 256 * 1024, catalog: 2 * 1024 * 1024, meta: 4 * 1024 * 1024 };
const capabilityTTL = 300_000;
const capabilityFreshTTL = 60_000;
const foregroundTimeoutMs = 5_000;
const primaryAttemptMs = 3_200;
const aioSearchWaitMs = 4_500;
const aioSearchHedgeMs = 2_500;
const aioDiscoveryWaitMs = 8_000;
const aioUpstreamRefreshMs = 20_000;
const animeSearchWaitMs = 4_200;
const animeDiscoveryWaitMs = 8_000;
const animeUpstreamRefreshMs = 18_000;
const animeCapabilityGraceMs = 15 * 60_000;
const annotationTTL = 6 * 3_600_000;
const maxDataCacheEntries = 96;
const maxDataCacheBytes = 8 * 1024 * 1024;
const liveCatalogPattern = /\b(?:latest|trending|airing|schedule|today|new|calendar)\b|_(?:latest|trending|airing|schedule|today|calendar)\b/i;
const gatewayVersion = "0.6.0";
// Keep existing edge snapshots across compatible addon releases. Change the affected cache key
// format when its payload or validation changes incompatibly.
const edgeCacheNamespace = "v4/0.6.0";
const emptyMeta = { meta: {} };
const emptyCatalog = { metas: [] };
const textEncoder = new TextEncoder();

class UpstreamError extends Error {
  readonly reason: Reason;
  readonly status: number;
  readonly retryAfter?: string;

  constructor(reason: Reason, status = 502, retryAfter?: string) {
    super(reason);
    this.reason = reason;
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

function protocolHeaders(extra: Record<string, string> = {}) {
  return {
    "access-control-allow-origin": "*",
    "cache-control": "private, no-store",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    ...extra,
  };
}

function apiHeaders(extra: Record<string, string> = {}) {
  return {
    "cache-control": "private, no-store",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    ...extra,
  };
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}, isApi = false) {
  return Response.json(body, {
    status,
    headers: isApi ? apiHeaders(headers) : protocolHeaders(headers),
  });
}

function jsonCached(bodyJson: string, status: number, headers: Record<string, string>, method: string): Response {
  if (method === "HEAD") {
    return new Response(null, { status, headers: protocolHeaders({ "content-type": "application/json; charset=utf-8", ...headers }) });
  }
  return new Response(bodyJson, {
    status,
    headers: protocolHeaders({ "content-type": "application/json; charset=utf-8", ...headers }),
  });
}

function finishHead(response: Response, method: string): Response {
  if (method !== "HEAD") return response;
  return new Response(null, { status: response.status, headers: response.headers });
}

async function authenticated(received: string, token: string | undefined): Promise<boolean> {
  if (!token || !tokenPattern.test(token) || !tokenPattern.test(received)) return false;
  const [receivedDigest, tokenDigest] = await Promise.all([
    crypto.subtle.digest("SHA-256", textEncoder.encode(received)),
    crypto.subtle.digest("SHA-256", textEncoder.encode(token)),
  ]);
  const subtle = crypto.subtle as SubtleCrypto & { timingSafeEqual?: (a: BufferSource, b: BufferSource) => boolean };
  if (typeof subtle.timingSafeEqual === "function") {
    return subtle.timingSafeEqual(receivedDigest, tokenDigest);
  }
  const a = new Uint8Array(receivedDigest);
  const b = new Uint8Array(tokenDigest);
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) mismatch |= a[i] ^ b[i];
  return mismatch === 0;
}

function isAllowedOrigin(url: URL, allowed: string | undefined, strictAllowlist: boolean, selfOrigin?: string): boolean {
  if (selfOrigin && url.origin === selfOrigin) return false;
  if (/^\/(?:u[12]\.|api\/)/.test(url.pathname)) return false;
  const trimmed = allowed?.trim() ?? "";
  if (strictAllowlist) {
    return Boolean(trimmed) && trimmed.split(",").some((origin) => origin.trim() === url.origin);
  }
  if (trimmed && trimmed !== "*") {
    return trimmed.split(",").some((origin) => origin.trim() === url.origin);
  }
  if (ipv4Pattern.test(url.hostname) || url.hostname.includes(":") || reservedTlds.test(url.hostname)) return false;
  return true;
}

function providerFor(
  name: ProviderName,
  candidate?: string,
  allowed?: string,
  options: {
    watchlists?: string;
    allowAllWatchlists?: boolean;
    slot?: ProviderSlot;
    strictAllowlist?: boolean;
    selfOrigin?: string;
  } = {},
): Provider | undefined {
  const input = candidate?.trim().replace(/^stremio:\/\//i, "https://");
  const url = input && input.length <= 1536 && !/[\s\\]/.test(input) ? URL.parse(input) : null;
  if (!url || url.protocol !== "https:" || url.port || url.username || url.password || url.search || url.hash ||
      !/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,63}$/i.test(url.hostname) ||
      !isAllowedOrigin(url, allowed, Boolean(options.strictAllowlist), options.selfOrigin) ||
      url.pathname.includes("..") || !pathPatterns[name].test(url.pathname)) {
    return undefined;
  }
  return {
    name,
    slot: options.slot ?? name,
    manifest: url,
    watchlists: options.watchlists ?? "",
    allowAllWatchlists: Boolean(options.allowAllWatchlists),
  };
}

function configuredProvider(name: ProviderName, env: GatewayEnv): Provider | undefined {
  const [candidate, allowed] = name === "aio"
    ? [env.AIOMETADATA_MANIFEST_URL, env.AIOMETADATA_ORIGIN]
    : [env.ANISYNC_MANIFEST_URL, env.ANISYNC_ORIGIN];
  return providerFor(name, candidate, allowed, {
    watchlists: name === "ani" ? env.ANISYNC_WATCHLIST_CATALOGS : "",
    strictAllowlist: true,
  });
}

function configuredBackupProvider(env: GatewayEnv): Provider | undefined {
  const backupOrigin = env.AIOMETADATA_BACKUP_ORIGIN?.trim();
  const allowed = backupOrigin || env.AIOMETADATA_ORIGIN;
  return providerFor("aio", env.AIOMETADATA_BACKUP_MANIFEST_URL, allowed, {
    slot: "backup",
    strictAllowlist: Boolean(backupOrigin),
  });
}

function publicProviders(links: InstallLinks, env: GatewayEnv, prefs?: InstallPrefs, selfOrigin?: string) {
  return {
    primary: providerFor("aio", links.primary, env.PUBLIC_AIO_ORIGINS, {
      selfOrigin,
    }),
    backup: providerFor("aio", links.backup, env.PUBLIC_AIO_ORIGINS, {
      slot: "backup",
      selfOrigin,
    }),
    anime: providerFor("ani", links.anime, env.PUBLIC_ANI_ORIGINS, {
      allowAllWatchlists: Boolean(prefs?.watchlists),
      selfOrigin,
    }),
  };
}

function protectedValues(token: string, sources: (Provider | undefined)[], env?: GatewayEnv, posterTemplate?: string) {
  const posterSecrets: string[] = [];
  if (posterTemplate) {
    const parsed = URL.parse(posterTemplate);
    if (parsed) {
      for (const seg of parsed.pathname.split("/").filter(Boolean)) {
        if (seg.length >= 6 && !seg.includes("{") && !["poster", "default", "poster-default"].includes(seg)) {
          posterSecrets.push(seg);
        }
      }
      for (const [name, value] of parsed.searchParams) {
        if (isPosterCredentialParameter(name) && value) posterSecrets.push(value);
      }
    }
  }
  return [
    token,
    env?.TMDB_API_KEY?.trim() ?? "",
    env?.MDBLIST_API_KEY?.trim() ?? "",
    ...posterSecrets,
    ...sources.flatMap((source) => {
      const parts = source?.manifest.pathname.split("/").filter(Boolean) ?? [];
      if (parts.length < 2) return [];
      const values = parts.slice(source?.name === "aio" ? 1 : 0, -1).filter((part) => part.length >= 6);
      return values.flatMap((part) => {
        const decoded = decode(part);
        return decoded && decoded !== part && decoded.length >= 6 ? [part, decoded] : [part];
      });
    }),
  ];
}

function supportsMeta(model: Capabilities, type: string, id: string) {
  return model.meta.some((entry) => entry.types.includes(type) && entry.idPrefixes.some((prefix) => id.startsWith(prefix)));
}

function catalogEntry(value: unknown, provider: Provider, safe: Safe): Catalog | undefined {
  const row = object(value);
  if (!row || !text(row.id, safe) || typeof row.type !== "string" ||
      !text(row.name, safe) || !row.name.trim() || row.id.length > 120) return;

  let isWatchlist = false;
  let allowed = false;
  if (provider.name === "aio") {
    if (excludedAioCatalogs.test(row.id)) return;
    allowed = row.type === "movie" || row.type === "series";
  } else {
    isWatchlist = watchlistId.test(row.id);
    allowed = row.type === "anime" && (!isWatchlist || provider.allowAllWatchlists ||
      provider.watchlists.split(",").some((id) => id.trim() === row.id));
  }
  if (!allowed) return;

  const extra: CatalogExtra[] = [];
  const supported = Array.isArray(row.extraSupported) ? row.extraSupported : [];
  const required = Array.isArray(row.extraRequired) ? row.extraRequired : [];
  const declarations = Array.isArray(row.extra) && row.extra.length
    ? row.extra : [...new Set([...supported, ...required])].map((name) => ({ name }));
  for (const declaration of declarations) {
    const field = object(declaration);
    if (!field || typeof field.name !== "string") {
      if (field?.isRequired === true) return;
      continue;
    }
    const isReq = field.isRequired === true || required.includes(field.name);
    if (!allowedExtras.has(field.name)) {
      if (isReq) return;
      continue;
    }
    if (extra.some((known) => known.name === field.name)) continue;
    const input: CatalogExtra = { name: field.name };
    if (typeof field.isRequired === "boolean") input.isRequired = field.isRequired;
    else if (required.includes(field.name)) input.isRequired = true;
    if (Array.isArray(field.options)) input.options = field.options.filter((option) => text(option, safe));
    if (typeof field.optionsLimit === "number" && Number.isSafeInteger(field.optionsLimit) && field.optionsLimit > 0) {
      input.optionsLimit = field.optionsLimit;
    }
    extra.push(input);
  }
  if (required.some((name) => !extra.some((field) => field.name === name))) return;
  return {
    id: `${provider.name}.${row.type}.${row.id}`,
    upstreamId: row.id,
    type: row.type,
    name: row.name,
    extra,
    ...(Array.isArray(row.extraSupported) && { extraSupported: extra.map(({ name }) => name) }),
    ...(Array.isArray(row.extraRequired) && { extraRequired: extra.filter((field) => field.isRequired).map(({ name }) => name) }),
    ...(typeof row.showInHome === "boolean" && { showInHome: row.showInHome }),
    ...(typeof row.posterShape === "string" && ["poster", "landscape", "square"].includes(row.posterShape) && { posterShape: row.posterShape }),
    ...(isWatchlist && { watchlist: true }),
  };
}

function capabilities(payload: ObjectValue, provider: Provider, safe: Safe): Capabilities {
  const { name } = provider;
  if (typeof payload.id !== "string" || !providerIds[name].includes(payload.id) ||
      !Array.isArray(payload.resources) || !Array.isArray(payload.types) || !Array.isArray(payload.catalogs)) {
    throw new UpstreamError("capabilities");
  }
  const rules = providerRules[name];
  const meta: MetaResource[] = [];
  for (const resource of payload.resources) {
    const entry = object(resource);
    if (resource !== "meta" && entry?.name !== "meta") continue;
    const declaredTypes = Array.isArray(entry?.types) ? entry.types : payload.types;
    const prefixes = Array.isArray(entry?.idPrefixes) ? entry.idPrefixes
      : resource === "meta" && Array.isArray(payload.idPrefixes) ? payload.idPrefixes : [];
    const availableTypes = rules.types.filter((type) => declaredTypes.includes(type));
    const availablePrefixes = rules.prefixes.filter((prefix) => !prefixes.length ||
      prefixes.some((declared) => typeof declared === "string" && prefix.startsWith(declared)));
    if (availableTypes.length && availablePrefixes.length) meta.push({ name: "meta", types: availableTypes, idPrefixes: availablePrefixes });
  }
  const catalogs = new Map<string, Catalog>();
  const seenSignatures = new Set<string>();
  if (payload.resources.some((resource) => resource === "catalog" || object(resource)?.name === "catalog")) {
    for (const raw of payload.catalogs) {
      const row = catalogEntry(raw, provider, safe);
      if (!row || catalogs.has(row.id)) continue;
      if (provider.name === "ani" && row.extra.some((e) => e.name === "search")) {
        const seriesId = `${row.id}_series`;
        const movieId = `${row.id}_movies`;
        const seriesName = row.upstreamId === "anisync_search" ? "Search - Anime Series" : `${row.name} (Series)`;
        const movieName = row.upstreamId === "anisync_search" ? "Search - Anime Movies" : `${row.name} (Movies)`;
        if (!catalogs.has(seriesId)) catalogs.set(seriesId, { ...row, id: seriesId, name: seriesName, mediaTypeFilter: "series" });
        if (!catalogs.has(movieId)) catalogs.set(movieId, { ...row, id: movieId, name: movieName, mediaTypeFilter: "movie" });
        continue;
      }
      const sig = `${row.type}:${row.name.trim().toLowerCase()}:${row.extra.map((e) => e.name).join(",")}`;
      if (provider.name === "aio" && seenSignatures.has(sig)) continue;
      seenSignatures.add(sig);
      catalogs.set(row.id, row);
    }
  }
  if (!meta.length && !catalogs.size) throw new UpstreamError("capabilities");
  return {
    catalogs: Array.from(catalogs.values()),
    meta,
    ...(text(payload.version, safe) && payload.version.length <= 24 && { version: payload.version }),
    ...(typeof payload.name === "string" && text(payload.name, safe) && payload.name.length <= 64 && { name: payload.name }),
  };
}

function compareAioCapabilities(primary: Capabilities, backup: Capabilities) {
  const backupKeys = new Set(backup.catalogs.map((c) => `${c.type}:${c.upstreamId}`));
  const primaryKeys = new Set(primary.catalogs.map((c) => `${c.type}:${c.upstreamId}`));
  let matchedCatalogs = 0;
  for (const key of primaryKeys) {
    if (backupKeys.has(key)) matchedCatalogs++;
  }
  const missingCatalogs = primaryKeys.size - matchedCatalogs;
  const extraCatalogs = backupKeys.size - matchedCatalogs;
  const primaryMovieMeta = primary.meta.find((m) => m.types.includes("movie"));
  const backupMovieMeta = backup.meta.find((m) => m.types.includes("movie"));
  const primaryMoviePrefixes = new Set(primaryMovieMeta?.idPrefixes ?? []);
  const backupMoviePrefixes = new Set(backupMovieMeta?.idPrefixes ?? []);
  const missingMoviePrefixes = [...primaryMoviePrefixes].filter((p) => !backupMoviePrefixes.has(p));
  const extraMoviePrefixes = [...backupMoviePrefixes].filter((p) => !primaryMoviePrefixes.has(p));
  const exactMatch = missingCatalogs === 0 && extraCatalogs === 0 &&
    missingMoviePrefixes.length === 0 && extraMoviePrefixes.length === 0;
  return {
    exactMatch,
    primaryCatalogs: primaryKeys.size,
    backupCatalogs: backupKeys.size,
    matchedCatalogs,
    missingCatalogs,
    missingMoviePrefixes,
    extraMoviePrefixes,
  };
}

function hasControlChars(value: string) {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function parseExtras(raw: string, declared: CatalogExtra[]): Map<string, string> | undefined {
  const parsed = new Map<string, string>();
  if (raw) {
    for (const pair of raw.split("&")) {
      const equals = pair.indexOf("=");
      if (equals < 1) return undefined;
      const name = pair.slice(0, equals);
      const value = decode(pair.slice(equals + 1));
      if (!declared.some((field) => field.name === name) || parsed.has(name) ||
          value === undefined || !value.trim() || value.length > 512 || hasControlChars(value)) return undefined;
      if (name === "skip" && !/^[0-9]{1,6}$/.test(value)) return undefined;
      if (name === "similar" && !titleId(value)) return undefined;
      if (name === "calendarVideosIds" && !value.split(",").every((item) => titleId(item))) return undefined;
      parsed.set(name, value);
    }
  }
  if (!declared.every(({ name, isRequired }) => !isRequired || parsed.has(name))) return undefined;
  return parsed;
}

function normalizeTitleForSearch(value: string): string {
  return value.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}\s]+/gu, " ").replace(/\s+/g, " ").trim();
}

function refineCatalogMetas(metas: ObjectValue[], searchQuery?: string, hasSkip = false, rank = false): ObjectValue[] {
  const unique: ObjectValue[] = [];
  const seen = new Set<string>();
  for (const item of metas) {
    const key = `${String(item.type)}:${String(item.id)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
  }
  if (!rank || !searchQuery || hasSkip || unique.length <= 1) return unique;
  const query = normalizeTitleForSearch(searchQuery);
  if (!query) return unique;
  const words = query.split(" ");
  const hasDatedItems = unique.some((item) => Boolean(item.releaseInfo || item.year));
  const score = (item: ObjectValue) => {
    if (hasDatedItems && !(item.releaseInfo || item.year) && !item.imdbRating && !item.background) {
      return 0;
    }
    const name = typeof item.name === "string" ? item.name : "";
    const norm = normalizeTitleForSearch(name);
    if (norm === query) return 4;
    if (norm.startsWith(query + " ") || norm.startsWith(query)) return 3;
    if (words.every((w) => norm.includes(w))) return 2;
    if (norm.includes(query)) return 1;
    return 0;
  };
  return unique
    .map((item, index) => ({ item, index, s: score(item) }))
    .sort((a, b) => b.s - a.s || a.index - b.index)
    .map((entry) => entry.item);
}

function mergeMetaResources(entries: MetaResource[]): MetaResource[] {
  if (!entries.length) return [];
  const types = [...new Set(entries.flatMap((entry) => entry.types))];
  const idPrefixes = [...new Set(entries.flatMap((entry) => entry.idPrefixes))];
  if (!types.length || !idPrefixes.length) return [];
  return [{ name: "meta", types, idPrefixes }];
}

function orderCatalogs(catalogs: Catalog[]): Catalog[] {
  const uniqueCatalogs: Catalog[] = [];
  const seen = new Set<string>();
  for (const row of catalogs) {
    const key = `${row.id}:${row.type}`;
    if (seen.has(key)) continue;
    seen.add(key);
    uniqueCatalogs.push(row);
  }
  const aioRows: Catalog[] = [];
  const aniDiscoveryRows: Catalog[] = [];
  const aniWatchlistRows: Catalog[] = [];
  for (const row of uniqueCatalogs) {
    if (row.id.startsWith("aio.")) aioRows.push(row);
    else if (row.watchlist) aniWatchlistRows.push(row);
    else aniDiscoveryRows.push(row);
  }
  const maxCatalogs = 150;
  const keptAniDiscovery = aniDiscoveryRows.slice(0, maxCatalogs);
  const keptAio = aioRows.slice(0, Math.max(0, maxCatalogs - keptAniDiscovery.length));
  const remaining = Math.max(0, maxCatalogs - keptAniDiscovery.length - keptAio.length);
  const keptAniWatchlist = aniWatchlistRows.slice(0, remaining);
  return [...keptAio, ...keptAniDiscovery, ...keptAniWatchlist]
    .map(({ watchlist: _watchlist, mediaTypeFilter: _mediaTypeFilter, ...publicRow }) => publicRow);
}

async function readUpstream(
  fetchUpstream: UpstreamFetch, url: URL, resource: Resource, bypassCache = false,
  signal = AbortSignal.timeout(7_500),
) {
  let response: Response;
  try {
    signal.throwIfAborted();
    response = await fetchUpstream(url, {
      redirect: "manual",
      ...(bypassCache ? { cache: "no-store" as const } : {}),
      headers: bypassCache ? { accept: "application/json", "cache-control": "no-store" } : { accept: "application/json" },
      signal,
    });
  } catch (error) {
    if (signal.aborted) throw new UpstreamError("timeout", 503);
    if (error instanceof UpstreamError) throw error;
    throw new UpstreamError("unavailable", 503);
  }
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status >= 300 && response.status < 400) throw new UpstreamError("redirect");
    if (response.status === 429) {
      const retry = response.headers.get("retry-after");
      throw new UpstreamError("rate_limited", 503, retry && /^\d{1,5}$/.test(retry) ? retry : undefined);
    }
    throw new UpstreamError("unavailable", 503);
  }
  try {
    return await readJsonBody(response, responseLimits[resource]);
  } catch (error) {
    if (signal.aborted) throw new UpstreamError("timeout", 503);
    throw error;
  }
}

// Coalesced work can have been started by a request with a different budget.
async function awaitWithin<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  let abort: (() => void) | undefined;
  const timeout = new Promise<never>((_, reject) => {
    abort = () => reject(new UpstreamError("timeout", 503));
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    if (abort) signal.removeEventListener("abort", abort);
  }
}

async function readJsonBody(message: Request | Response, maximum: number) {
  if (Number(message.headers.get("content-length")) > maximum) {
    await message.body?.cancel();
    throw new UpstreamError("oversize");
  }
  if (!message.body || !/^application\/(?:json|[\w.+-]+\+json)(?:\s*;|$)/i.test(message.headers.get("content-type") ?? "")) {
    await message.body?.cancel();
    throw new UpstreamError("invalid_payload");
  }
  const reader = message.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
  let bytes = 0;
  let body = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > maximum) throw new UpstreamError("oversize");
      body += decoder.decode(chunk.value, { stream: true });
    }
    const result = object(JSON.parse(body + decoder.decode()));
    if (!result) throw new UpstreamError("invalid_payload");
    return result;
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    if (error instanceof UpstreamError) throw error;
    throw new UpstreamError("invalid_payload");
  }
}

function resourceUrl(provider: Provider, resource: Resource, type: string, id: string, extra = "") {
  const url = new URL(provider.manifest);
  url.pathname = url.pathname.slice(0, -"manifest.json".length) +
    `${resource}/${encodeURIComponent(type)}/${encodeURIComponent(id)}${extra ? `/${extra}` : ""}.json`;
  return url;
}

interface CapabilityCache {
  freshUntil: number;
  expires: number;
  model: Capabilities;
}

interface DataCacheEntry {
  body?: unknown;
  bodyJson: string;
  header: string;
  freshUntil: number;
  staleUntil: number;
  emergencyUntil?: number;
  dayBucket: string;
  dayBound?: boolean;
  nextReleaseMs?: number;
  metaDescriptionFormatted?: boolean;
  sourceDescriptionMissing?: boolean;
  bytes: number;
}

function edgeCache(): Cache | undefined {
  try {
    const storage = typeof caches !== "undefined" ? (caches as CacheStorage & { default?: Cache }) : undefined;
    return storage?.default;
  } catch {
    return undefined;
  }
}

async function edgeCacheRequest(key: string): Promise<Request> {
  const digest = await crypto.subtle.digest("SHA-256", textEncoder.encode(key));
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  return new Request(`https://cache.unifiedmeta.internal/${edgeCacheNamespace}/${hex}`);
}

function isEntryExpired(entry: { dayBucket: string; dayBound?: boolean; staleUntil: number; nextReleaseMs?: number }, ts: number): boolean {
  return (entry.dayBound !== false && entry.dayBucket !== utcDayBucket(ts)) ||
    ts > entry.staleUntil ||
    (entry.nextReleaseMs !== undefined && ts >= entry.nextReleaseMs);
}

function canServeEmergency(entry: DataCacheEntry, ts: number) {
  return ts <= (entry.emergencyUntil ?? entry.freshUntil + 23 * 3600_000);
}

function isIncompleteMovie(meta: ObjectValue): boolean {
  return !meta.description || !meta.poster || !meta.background || !meta.runtime || !(meta.releaseInfo || meta.year);
}

function mergeMissingMovieFields(target: ObjectValue, donor: ObjectValue): ObjectValue {
  const merged: ObjectValue = { ...target };
  for (const field of [
    "description", "overview", "poster", "background", "logo", "runtime",
    "releaseInfo", "year", "imdbRating", "language", "certification", "country",
  ]) {
    if (!merged[field] && donor[field]) merged[field] = donor[field];
  }
  for (const field of ["genres", "genre", "cast", "director", "writer", "writers", "trailers", "links"]) {
    const cur = merged[field];
    if ((!cur || (Array.isArray(cur) && !cur.length)) && donor[field]) merged[field] = donor[field];
  }
  const tExtras = object(merged.app_extras);
  const dExtras = object(donor.app_extras);
  if (dExtras) {
    const nextExtras: ObjectValue = { ...tExtras };
    if (!nextExtras.certification && dExtras.certification) nextExtras.certification = dExtras.certification;
    for (const k of ["cast", "directors", "writers"]) {
      const cur = nextExtras[k];
      if ((!Array.isArray(cur) || !cur.length) && Array.isArray(dExtras[k]) && dExtras[k].length) {
        nextExtras[k] = dExtras[k];
      }
    }
    if (Object.keys(nextExtras).length) merged.app_extras = nextExtras;
  }
  return merged;
}

function utcDayBucket(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function formattedMetaPayload(meta: ObjectValue): { meta: ObjectValue } {
  const description = formatMetaDescription(meta.name, meta.description);
  return { meta: description === undefined || description === meta.description ? meta : { ...meta, description } };
}

function matchesTomodachiRoster(meta: ObjectValue | undefined): boolean {
  const videos = meta?.videos;
  return meta?.id === "tt15830678" && Array.isArray(videos) && videos.length === 12 &&
    videos.every((value, index) => {
      const episode = index + 1;
      const video = object(value);
      return video?.id === `kitsu:45401:${episode}` &&
        String(video.season) === "1" && String(video.episode) === String(episode);
    });
}

function isDynamicMeta(meta: ObjectValue, nowMs: number): { dynamic: boolean; nextReleaseMs?: number } {
  const status = typeof meta.status === "string" ? meta.status : "";
  const nowDate = new Date(nowMs);
  const yearNum = nowDate.getUTCFullYear();
  const relStr = String(meta.year ?? meta.releaseInfo ?? "");
  const recentYear = relStr.includes(String(yearNum)) || relStr.includes(String(yearNum + 1)) ||
    (nowDate.getUTCMonth() === 0 && relStr.includes(String(yearNum - 1)));
  const desc = typeof meta.description === "string" ? meta.description : "";
  const nearCountdown = /\[Next Airing:[^\]]*\breleases in\s+\d+[hm]\b/i.test(desc);
  let dynamic = /current|returning|continuing|airing|upcoming/i.test(status) ||
    recentYear || /-\s*$/.test(relStr) || nearCountdown;
  let nextReleaseMs: number | undefined;
  if (Array.isArray(meta.videos)) {
    const recentWindowStart = nowMs - 30 * 24 * 3600_000;
    const recentWindowEnd = nowMs + 30 * 24 * 3600_000;
    const firstDated = meta.videos.length >= 2 && episodeReleaseMs(object(meta.videos[0]) ?? {}) !== undefined;
    const lastUndated = meta.videos.length >= 2 && episodeReleaseMs(object(meta.videos.at(-1)) ?? {}) === undefined;
    if (firstDated && lastUndated) dynamic = true;
    for (const raw of meta.videos) {
      const video = object(raw);
      if (!video) continue;
      const ms = episodeReleaseMs(video);
      if (ms === undefined) continue;
      if (ms >= recentWindowStart && ms <= recentWindowEnd) dynamic = true;
      if (ms > nowMs && (nextReleaseMs === undefined || ms < nextReleaseMs)) {
        nextReleaseMs = ms;
      }
    }
  }
  return { dynamic, nextReleaseMs };
}

function installScope(tenant: string, prefs?: InstallPrefs) {
  return `${tenant}:${Number(Boolean(prefs?.watchlists))}`;
}

export function createGateway(
  fetchUpstream: UpstreamFetch = (url, init) => fetch(url, init),
  diagnostic: (event: Diagnostic) => void = (event) => console.warn("unifiedmeta", event),
  now: () => number = Date.now,
) {
  const cache = new Map<string, CapabilityCache>();
  const dataCache = new Map<string, DataCacheEntry>();
  const annotationCache = new Map<
    string,
    { tags: Record<string, EpisodeAnnotation>; thumbnails: Record<string, string>; expires: number }
  >();
  const healedSeriesCards = new Map<string, { card: HealedSeriesCard; expires: number }>();
  const inflight = new Map<string, Promise<unknown>>();
  const primaryCooldown = new Map<string, number>();
  const enrichMeta = createMetaEnricher(fetchUpstream, now);
  let cachedBytes = 0;

  async function readAnnotationCache(
    key: string,
    ts: number,
  ): Promise<{ tags: Record<string, EpisodeAnnotation>; thumbnails: Record<string, string> } | undefined> {
    const entry = annotationCache.get(key);
    if (entry && entry.expires > ts) {
      annotationCache.delete(key);
      annotationCache.set(key, entry);
      return { tags: entry.tags, thumbnails: entry.thumbnails };
    }
    const edge = edgeCache();
    if (!edge) return undefined;
    try {
      const match = await edge.match(await edgeCacheRequest(`ann:v2:${key}`));
      if (!match) return undefined;
      const parsed = object(await match.json());
      const tags = object(parsed?.tags) as Record<string, EpisodeAnnotation> | undefined;
      const rawThumbs = object(parsed?.thumbnails);
      const thumbnails: Record<string, string> = {};
      if (rawThumbs) {
        for (const [k, v] of Object.entries(rawThumbs)) {
          if (typeof v === "string" && v.length > 0) thumbnails[k] = v;
        }
      }
      const expires = typeof parsed?.expires === "number" ? parsed.expires : 0;
      if (!tags || expires <= ts) return undefined;
      if (annotationCache.size >= 128 && !annotationCache.has(key)) {
        const oldest = annotationCache.keys().next().value;
        if (oldest !== undefined) annotationCache.delete(oldest);
      }
      annotationCache.set(key, { tags, thumbnails, expires });
      return { tags, thumbnails };
    } catch {
      return undefined;
    }
  }

  async function readHealedSeriesCard(id: string, ts: number): Promise<HealedSeriesCard | undefined> {
    const entry = healedSeriesCards.get(id);
    if (entry && entry.expires > ts) {
      healedSeriesCards.delete(id);
      healedSeriesCards.set(id, entry);
      return entry.card;
    }
    const edge = edgeCache();
    if (!edge) return undefined;
    try {
      const match = await edge.match(await edgeCacheRequest(`heal:v1:${id}`));
      if (!match) return undefined;
      const parsed = object(await match.json());
      const name = typeof parsed?.name === "string" ? parsed.name : undefined;
      const expires = typeof parsed?.expires === "number" ? parsed.expires : 0;
      const aliases = Array.isArray(parsed?.aliases)
        ? parsed.aliases.filter((x): x is string => typeof x === "string" && x.length > 0)
        : [id];
      if (!name || expires <= ts) return undefined;
      const card: HealedSeriesCard = {
        name,
        ...(typeof parsed?.poster === "string" ? { poster: parsed.poster } : {}),
        ...(typeof parsed?.releaseInfo === "string" ? { releaseInfo: parsed.releaseInfo } : {}),
        ...(typeof parsed?.year === "string" ? { year: parsed.year } : {}),
        aliases,
      };
      if (healedSeriesCards.size >= 64 && !healedSeriesCards.has(id)) {
        const oldest = healedSeriesCards.keys().next().value;
        if (oldest !== undefined) healedSeriesCards.delete(oldest);
      }
      healedSeriesCards.set(id, { card, expires });
      return card;
    } catch {
      return undefined;
    }
  }

  function writeHealedSeriesCard(card: HealedSeriesCard, ctx?: ExecutionContext) {
    const expires = now() + 24 * 3_600_000;
    for (const alias of card.aliases) {
      if (healedSeriesCards.size >= 64 && !healedSeriesCards.has(alias)) {
        const oldest = healedSeriesCards.keys().next().value;
        if (oldest !== undefined) healedSeriesCards.delete(oldest);
      }
      healedSeriesCards.set(alias, { card, expires });
    }
    const edge = edgeCache();
    if (edge && ctx) {
      const payload = JSON.stringify({ ...card, expires });
      ctx.waitUntil(Promise.all(card.aliases.map(async (alias) => {
        const req = await edgeCacheRequest(`heal:v1:${alias}`);
        await edge.put(req, new Response(payload, {
          headers: { "content-type": "application/json", "cache-control": "public, max-age=86400" },
        }));
      })).catch(() => undefined));
    }
  }

  function applyHealedSeriesCard(meta: ObjectValue, card: HealedSeriesCard, safe: Safe) {
    if (text(card.name, safe)) meta.name = card.name;
    if (card.poster && card.poster.startsWith("https://") && safe(card.poster)) {
      meta.poster = card.poster;
    }
    if (card.releaseInfo && text(card.releaseInfo, safe)) meta.releaseInfo = card.releaseInfo;
    if (card.year && text(card.year, safe)) meta.year = card.year;
  }

  function writeAnnotationCache(
    key: string,
    tags: Record<string, EpisodeAnnotation>,
    thumbnails: Record<string, string>,
    ctx?: ExecutionContext,
  ) {
    if (annotationCache.size >= 128 && !annotationCache.has(key)) {
      const oldest = annotationCache.keys().next().value;
      if (oldest !== undefined) annotationCache.delete(oldest);
    }
    const ttlMs = (Object.keys(tags).length || Object.keys(thumbnails).length) ? annotationTTL : 10 * 60_000;
    const expires = now() + ttlMs;
    annotationCache.set(key, { tags, thumbnails, expires });
    const edge = edgeCache();
    if (edge && ctx) {
      ctx.waitUntil((async () => {
        const req = await edgeCacheRequest(`ann:v2:${key}`);
        await edge.put(req, new Response(JSON.stringify({ tags, thumbnails, expires }), {
          headers: { "content-type": "application/json", "cache-control": `public, max-age=${Math.round(ttlMs / 1000)}` },
        }));
      })().catch(() => undefined));
    }
  }

  function isPrimaryCoolingDown(scope: string): boolean {
    const until = primaryCooldown.get(scope);
    if (until === undefined) return false;
    if (now() >= until) {
      primaryCooldown.delete(scope);
      return false;
    }
    return true;
  }

  function notePrimaryFailure(scope: string, error: unknown) {
    if (primaryCooldown.size >= 64 && !primaryCooldown.has(scope)) {
      const oldest = primaryCooldown.keys().next().value;
      if (oldest !== undefined) primaryCooldown.delete(oldest);
    }
    const ts = now();
    if (error instanceof UpstreamError && error.reason === "rate_limited") {
      const retrySec = error.retryAfter ? Number(error.retryAfter) : 45;
      const waitMs = Number.isFinite(retrySec) ? Math.min(120_000, Math.max(15_000, retrySec * 1000)) : 45_000;
      primaryCooldown.set(scope, ts + waitMs);
      return;
    }
    if (error instanceof UpstreamError && error.reason === "unavailable") {
      primaryCooldown.set(scope, ts + 20_000);
    }
  }

  function clearPrimaryCooldown(scope: string) {
    primaryCooldown.delete(scope);
  }

  function remember(key: string, model: Capabilities, ctx?: ExecutionContext) {
    if (cache.size >= 64 && !cache.has(key)) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    const ts = now();
    const record: CapabilityCache = { model, freshUntil: ts + capabilityFreshTTL, expires: ts + capabilityTTL };
    cache.set(key, record);
    const edge = edgeCache();
    if (edge && ctx) {
      ctx.waitUntil((async () => {
        const req = await edgeCacheRequest(`cap:v2:${key}`);
        await edge.put(req, new Response(JSON.stringify(record), {
          headers: { "content-type": "application/json", "cache-control": "public, max-age=300" },
        }));
      })().catch(() => undefined));
    }
  }

  async function readEdgeCapabilities(key: string, ts: number, staleGraceMs: number, ctx?: ExecutionContext): Promise<CapabilityCache | undefined> {
    const edge = edgeCache();
    if (!edge) return undefined;
    try {
      const match = await edge.match(await edgeCacheRequest(`cap:v2:${key}`));
      if (!match) return undefined;
      const parsed = object(await match.json());
      if (!parsed || typeof parsed.freshUntil !== "number" || typeof parsed.expires !== "number") return undefined;
      const model = object(parsed.model) as Capabilities | undefined;
      if (!model || !Array.isArray(model.catalogs) || !Array.isArray(model.meta)) return undefined;
      const record: CapabilityCache = { model, freshUntil: parsed.freshUntil, expires: parsed.expires };
      if (record.expires + (ctx ? staleGraceMs : 0) <= ts) return undefined;
      if (cache.size >= 64 && !cache.has(key)) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
      cache.set(key, record);
      return record;
    } catch {
      return undefined;
    }
  }

  function storeData(key: string, entry: Omit<DataCacheEntry, "bytes" | "bodyJson"> & { bodyJson?: string }, ctx?: ExecutionContext): string {
    const bodyJson = entry.bodyJson ?? JSON.stringify(entry.body);
    const approxBytes = bodyJson.length * 2;
    if (approxBytes <= 2_200_000) {
      const existing = dataCache.get(key);
      if (existing) {
        cachedBytes = Math.max(0, cachedBytes - existing.bytes);
        dataCache.delete(key);
      }
      while ((dataCache.size >= maxDataCacheEntries || cachedBytes + approxBytes > maxDataCacheBytes) && dataCache.size > 0) {
        const oldestKey = dataCache.keys().next().value;
        if (oldestKey === undefined) break;
        const evicted = dataCache.get(oldestKey);
        dataCache.delete(oldestKey);
        if (evicted) cachedBytes = Math.max(0, cachedBytes - evicted.bytes);
      }
      const stored: DataCacheEntry = { ...entry, bodyJson, bytes: approxBytes };
      dataCache.set(key, stored);
      cachedBytes += approxBytes;
    }
    const edge = edgeCache();
    if (edge && ctx && bodyJson.length <= 4 * 1024 * 1024) {
      const metaHeader = JSON.stringify({
        header: entry.header,
        freshUntil: entry.freshUntil,
        staleUntil: entry.staleUntil,
        emergencyUntil: entry.emergencyUntil,
        dayBucket: entry.dayBucket,
        ...(entry.dayBound === false ? { dayBound: false } : {}),
        ...(entry.nextReleaseMs !== undefined ? { nextReleaseMs: entry.nextReleaseMs } : {}),
        ...(entry.metaDescriptionFormatted ? { metaDescriptionFormatted: true } : {}),
        ...(entry.sourceDescriptionMissing ? { sourceDescriptionMissing: true } : {}),
      });
      const edgeMaxAge = entry.emergencyUntil !== undefined
        ? Math.min(7 * 86_400, Math.max(86_400, Math.ceil((entry.emergencyUntil - entry.freshUntil) / 1000) + 3_600))
        : 86_400;
      ctx.waitUntil((async () => {
        const req = await edgeCacheRequest(`data:${key}`);
        await edge.put(req, new Response(bodyJson, {
          headers: {
            "content-type": "application/json; charset=utf-8",
            "cache-control": `public, max-age=${edgeMaxAge}`,
            "x-um-meta": metaHeader,
          },
        }));
      })().catch(() => undefined));
    }
    return bodyJson;
  }

  function readDataCache(key: string, ts: number): { hit?: DataCacheEntry; stale: boolean; expired: boolean } {
    const entry = dataCache.get(key);
    if (!entry) return { stale: false, expired: false };
    // LRU touch
    dataCache.delete(key);
    dataCache.set(key, entry);
    return {
      hit: entry,
      stale: ts > entry.freshUntil,
      expired: isEntryExpired(entry, ts),
    };
  }

  async function readEdgeData(key: string, ts: number): Promise<{ hit?: DataCacheEntry; stale: boolean; expired: boolean }> {
    const edge = edgeCache();
    if (!edge) return { stale: false, expired: false };
    try {
      const match = await edge.match(await edgeCacheRequest(`data:${key}`));
      if (!match) return { stale: false, expired: false };
      const rawMeta = match.headers.get("x-um-meta");
      const meta = rawMeta ? object(JSON.parse(rawMeta)) : undefined;
      if (!meta || typeof meta.header !== "string" || typeof meta.freshUntil !== "number" ||
          typeof meta.staleUntil !== "number" || typeof meta.dayBucket !== "string") {
        return { stale: false, expired: false };
      }
      let bodyJson = await match.text();
      if (!bodyJson) return { stale: false, expired: false };
      let body: unknown;
      let sourceDescriptionMissing = meta.sourceDescriptionMissing === true;
      const metadata = key.startsWith("meta:");
      if (metadata && meta.metaDescriptionFormatted !== true) {
        body = JSON.parse(bodyJson);
        const raw = object(object(body)?.meta);
        if (raw) {
          sourceDescriptionMissing = !raw.description;
          bodyJson = JSON.stringify(formattedMetaPayload(raw));
        }
      }
      const nextReleaseMs = typeof meta.nextReleaseMs === "number" ? meta.nextReleaseMs : undefined;
      const entry: DataCacheEntry = {
        body,
        bodyJson,
        header: meta.header,
        freshUntil: meta.freshUntil,
        staleUntil: meta.staleUntil,
        emergencyUntil: typeof meta.emergencyUntil === "number" ? meta.emergencyUntil : undefined,
        dayBucket: meta.dayBucket,
        dayBound: meta.dayBound === false ? false : undefined,
        nextReleaseMs,
        metaDescriptionFormatted: metadata,
        sourceDescriptionMissing,
        bytes: bodyJson.length * 2,
      };
      const expired = isEntryExpired(entry, ts);
      const l1Current = dataCache.get(key);
      if (!expired && entry.bytes <= 2_200_000 && (!l1Current || isEntryExpired(l1Current, ts))) {
        storeData(key, entry);
      }
      return { hit: entry, stale: ts > entry.freshUntil, expired };
    } catch {
      return { stale: false, expired: false };
    }
  }

  async function readAnyDataCache(key: string, ts: number, allowEdge = true) {
    const l1 = readDataCache(key, ts);
    if (l1.hit && !l1.expired) return { ...l1, layer: "l1" };
    if (allowEdge) {
      const l2 = await readEdgeData(key, ts);
      if (l2.hit && (!l2.expired || !l1.hit)) return { ...l2, layer: "l2" };
    }
    return { ...l1, layer: l1.hit ? "l1" : "miss" };
  }

  function coalesce<T>(flightKey: string, task: (retain: (work: Promise<unknown>) => void) => Promise<T>): Promise<T> {
    const existing = inflight.get(flightKey) as Promise<T> | undefined;
    if (existing) return existing;
    let retained: Promise<unknown> | undefined;
    const clear = () => {
      if (inflight.get(flightKey) === promise) inflight.delete(flightKey);
    };
    const promise = task((work) => { retained = work; }).finally(() => {
      if (retained) void retained.then(clear, clear);
      else clear();
    });
    inflight.set(flightKey, promise);
    return promise;
  }

  async function getCapabilities(
    provider: Provider, safe: Safe, scope: string, signal: AbortSignal, ctx?: ExecutionContext, staleGraceMs = 0, fetchSignal: AbortSignal = signal,
  ) {
    const key = scope + ":" + provider.slot;
    const ts = now();
    const current = cache.get(key) ?? await coalesce(`edgecap:${key}`, () => readEdgeCapabilities(key, ts, staleGraceMs, ctx));
    if (provider.slot === "aio" && (!current || current.expires <= ts) && isPrimaryCoolingDown(scope)) {
      return undefined;
    }
    const refresh = (upstreamSignal: AbortSignal) => coalesce(`cap:${key}`, async () => {
      const model = capabilities(await readUpstream(fetchUpstream, provider.manifest, "manifest", false, upstreamSignal), provider, safe);
      remember(key, model, ctx);
      if (provider.slot === "aio") clearPrimaryCooldown(scope);
      return model;
    });
    if (current && current.expires + (ctx ? staleGraceMs : 0) > ts) {
      if (ts > current.freshUntil && ctx && !(provider.slot === "aio" && isPrimaryCoolingDown(scope))) {
        ctx.waitUntil(refresh(AbortSignal.timeout(8_000)).catch(() => undefined));
      }
      return current.model;
    }
    const pending = refresh(fetchSignal);
    if (ctx && fetchSignal !== signal) {
      ctx.waitUntil(pending.catch(() => undefined));
    }
    try {
      return await awaitWithin(pending, signal);
    } catch (error) {
      if (provider.slot === "aio") notePrimaryFailure(scope, error);
      diagnostic({ provider: provider.name, resource: "manifest", reason: error instanceof UpstreamError ? error.reason : "unavailable" });
      if (current && !(provider.slot === "aio" && isPrimaryCoolingDown(scope))) {
        return current.model;
      }
      return undefined;
    }
  }

  async function verifyThreeLinks(request: Request, url: URL, env: GatewayEnv, parsePrefs = false) {
    if (request.method !== "POST") {
      return { ok: false as const, error: json({ error: "method_not_allowed" }, 405, { allow: "POST" }, true) };
    }
    if (request.headers.get("origin") !== url.origin || url.search) {
      return { ok: false as const, error: json({ error: "invalid_origin" }, 403, {}, true) };
    }
    const keys = await setupKey(env.PUBLIC_SETUP_KEY);
    if (!keys || !env.PUBLIC_SETUP_LIMIT) {
      return { ok: false as const, error: json({ error: "setup_unavailable" }, 503, {}, true) };
    }
    try {
      const { success } = await env.PUBLIC_SETUP_LIMIT.limit({ key: request.headers.get("cf-connecting-ip") ?? "local" });
      if (!success) return { ok: false as const, error: json({ error: "setup_rate_limited" }, 429, { "retry-after": "60" }, true) };
    } catch {
      return { ok: false as const, error: json({ error: "setup_unavailable" }, 503, {}, true) };
    }
    let payload: ObjectValue;
    try {
      payload = await readJsonBody(request, setupBodyLimit);
    } catch {
      return { ok: false as const, error: json({ error: "invalid_setup" }, 400, {}, true) };
    }
    const rawPoster = typeof payload.poster === "string" ? payload.poster.trim() : "";
    const parsedPoster = rawPoster
      ? await parsePosterTemplate(rawPoster, url.origin, (candidate) => isAllowedOrigin(candidate, undefined, false, url.origin), { preserveCredentials: true })
      : undefined;
    if (rawPoster && !parsedPoster) {
      return { ok: false as const, error: json({ error: "invalid_poster_template", field: "poster" }, 400, {}, true) };
    }
    const links: InstallLinks = {
      primary: typeof payload.primary === "string" ? payload.primary : "",
      backup: typeof payload.backup === "string" ? payload.backup : "",
      anime: typeof payload.anime === "string" ? payload.anime : "",
      ...(parsedPoster ? { poster: parsedPoster.rawTemplate } : {}),
    };
    const prefs = parsePrefs ? normalizePrefs(payload.prefs) : undefined;
    const effectivePrefs = parsePrefs ? prefs : { watchlists: true };
    const providers = publicProviders(links, env, effectivePrefs, url.origin);
    for (const field of ["primary", "backup", "anime"] as const) {
      if (!providers[field]) return { ok: false as const, error: json({ error: "invalid_manifest_link", field }, 400, {}, true) };
    }
    const { primary, backup, anime } = providers;
    if (!primary || !backup || !anime) return { ok: false as const, error: json({ error: "invalid_setup" }, 400, {}, true) };
    if (primary.manifest.href === backup.manifest.href) {
      return { ok: false as const, error: json({ error: "duplicate_backup", field: "backup" }, 400, {}, true) };
    }
    const safe = privacyFilter(protectedValues("", [primary, backup, anime], env, parsedPoster?.rawTemplate));
    const checked = await Promise.all(([
      ["primary", primary], ["backup", backup], ["anime", anime],
    ] as const).map(async ([field, provider]) => {
      try {
        const raw = await readUpstream(fetchUpstream, provider.manifest, "manifest");
        if (object(raw.behaviorHints)?.configurationRequired === true) throw new UpstreamError("capabilities");
        const model = capabilities(raw, provider, safe);
        const usable = field === "anime"
          ? supportsMeta(model, "series", "kitsu:1") || supportsMeta(model, "anime", "kitsu:1")
          : field === "backup"
            ? supportsMeta(model, "movie", "tt0000001") || supportsMeta(model, "movie", "tmdb:1")
            : supportsMeta(model, "movie", "tt0000001") || supportsMeta(model, "movie", "tmdb:1") ||
              supportsMeta(model, "series", "tt0000001") || supportsMeta(model, "series", "tvdb:1");
        if (!usable) throw new UpstreamError("capabilities");
        return { ok: true as const, field, slot: provider.slot, model };
      } catch (error) {
        const reason = error instanceof UpstreamError ? error.reason : "unavailable";
        diagnostic({ provider: provider.name, resource: "manifest", reason });
        return { ok: false as const, field, reason };
      }
    }));
    const valid: { field: "primary" | "backup" | "anime"; slot: ProviderSlot; model: Capabilities }[] = [];
    for (const result of checked) {
      if (!result.ok) {
        const config = result.reason === "capabilities";
        return {
          ok: false as const,
          error: json({ error: config ? "manifest_needs_configuration" : "manifest_unreachable", field: result.field }, config ? 422 : 502, {}, true),
        };
      }
      valid.push({ field: result.field, slot: result.slot, model: result.model });
    }
    return { ok: true as const, keys, primary, backup, anime, poster: links.poster, prefs, checked: valid };
  }

  async function inspect(request: Request, url: URL, env: GatewayEnv): Promise<Response> {
    const verified = await verifyThreeLinks(request, url, env, false);
    if (!verified.ok) return verified.error;
    const [primaryRes, backupRes, animeRes] = verified.checked;
    const primaryCatalogs = primaryRes.model.catalogs.map((c) => ({
      id: c.id, type: c.type, name: c.name, provider: "primary" as const,
      recommended: true,
    }));
    const animeCatalogs = animeRes.model.catalogs.map((c) => ({
      id: c.id, type: c.type, name: c.name, provider: "anime" as const,
      watchlist: Boolean(c.watchlist),
      recommended: !c.watchlist,
    }));
    return json({
      providers: {
        primary: { version: primaryRes.model.version ?? null, catalogs: primaryRes.model.catalogs.length },
        backup: { version: backupRes.model.version ?? null, catalogs: backupRes.model.catalogs.length, movieFallback: true },
        anime: { version: animeRes.model.version ?? null, catalogs: animeRes.model.catalogs.length },
        aioParity: compareAioCapabilities(primaryRes.model, backupRes.model),
      },
      catalogs: [...primaryCatalogs, ...animeCatalogs],
    }, 200, {}, true);
  }

  async function setup(request: Request, url: URL, env: GatewayEnv): Promise<Response> {
    const verified = await verifyThreeLinks(request, url, env, true);
    if (!verified.ok) return verified.error;
    const { keys, primary, backup, anime, poster, prefs, checked } = verified;
    const { install, token } = await newInstall({
      primary: primary.manifest.href, backup: backup.manifest.href, anime: anime.manifest.href, ...(poster ? { poster } : {}),
    }, keys, prefs);
    if (token.length > maxInstallTokenLength) {
      return json({ error: "token_too_large" }, 400, {}, true);
    }
    const scope = installScope(install.tenant, prefs);
    for (const result of checked) {
      remember(scope + ":" + result.slot, result.model);
    }
    const activeCatalogs = orderCatalogs([
      ...checked[0].model.catalogs,
      ...checked[2].model.catalogs,
    ]);
    return json({
      manifestPath: `/${token}/manifest.json`,
      expires: install.expires,
      summary: {
        totalCatalogs: activeCatalogs.length,
        primaryVersion: checked[0].model.version ?? null,
        backupVersion: checked[1].model.version ?? null,
        animeVersion: checked[2].model.version ?? null,
        posterService: Boolean(poster),
        aioParity: compareAioCapabilities(checked[0].model, checked[1].model),
      },
    }, 201, {}, true);
  }

  async function fetchAnimeAnnotationTags(
    meta: ObjectValue,
    id: string,
    safe: Safe,
    scope: string,
    primaryProvider: Provider | undefined,
    animeProvider: Provider | undefined,
    signal: AbortSignal,
    ctx?: ExecutionContext,
  ): Promise<{
    kitsuPrefix: string;
    authoritative: boolean;
    tags: Record<string, EpisodeAnnotation>;
    thumbnails: Record<string, string>;
  } | undefined> {
    if (meta.type === "movie" || !Array.isArray(meta.videos) || !meta.videos.length) return undefined;
    const isKitsu = id.startsWith("kitsu:");
    if (isKitsu) {
      const kitsuNum = id.slice(6);
      const kitsuPrefix = `kitsu:${kitsuNum}:`;
      const imdbClaims = new Set(
        [meta.imdb_id, meta.imdbId, meta._imdbId, object(meta.ids)?.imdb]
          .filter((value): value is string => typeof value === "string" && /^tt\d{1,12}$/.test(value)),
      );
      const resolvedImdb = imdbClaims.size === 1 ? imdbClaims.values().next().value : undefined;
      if (!resolvedImdb || !primaryProvider || isPrimaryCoolingDown(scope)) return undefined;
      if (!meta.videos.some((v) => typeof object(v)?.id === "string" && String(object(v)?.id).startsWith(kitsuPrefix))) return undefined;
      const annKey = `${scope}:${resolvedImdb}:${kitsuPrefix}`;
      const cached = await readAnnotationCache(annKey, now());
      if (cached) return { kitsuPrefix, authoritative: true, tags: cached.tags, thumbnails: cached.thumbnails };
      const fetchTags = async (fetchSignal: AbortSignal) => {
        const payload = await readUpstream(fetchUpstream, resourceUrl(primaryProvider, "meta", "series", resolvedImdb), "meta", false, fetchSignal);
        const remote = object(payload.meta);
        if (!remote || !matchesRequestedId(remote, resolvedImdb)) return undefined;
        const tags = extractKitsuAnnotations(remote.videos, kitsuPrefix);
        const thumbnails = extractKitsuThumbnails(remote.videos, kitsuPrefix, safe);
        writeAnnotationCache(annKey, tags, thumbnails, ctx);
        return { tags, thumbnails };
      };
      const work = fetchTags(AbortSignal.timeout(4_500)).catch(() => undefined);
      if (ctx && meta.videos.length > 600) ctx.waitUntil(work);
      try {
        const waitBudget = AbortSignal.any([signal, AbortSignal.timeout(meta.videos.length > 600 ? 2_500 : 2_400)]);
        const resolved = await awaitWithin(work, waitBudget);
        if (resolved) return { kitsuPrefix, authoritative: true, tags: resolved.tags, thumbnails: resolved.thumbnails };
      } catch {
        // Optional annotation sync never degrades the native response or Primary health.
      }
      return undefined;
    }

    if (!animeProvider) return undefined;
    const firstKitsu = meta.videos.find((v) => typeof object(v)?.id === "string" && /^kitsu:[1-9]\d*:/.test(String(object(v)?.id)));
    const kitsuMatch = typeof object(firstKitsu)?.id === "string" ? /^(kitsu:[1-9]\d*):/.exec(String(object(firstKitsu)?.id)) : null;
    if (!kitsuMatch) return undefined;
    const kitsuId = kitsuMatch[1];
    const kitsuPrefix = `${kitsuId}:`;
    const annKey = `${scope}:ani:${kitsuPrefix}`;
    const cached = await readAnnotationCache(annKey, now());
    if (cached) return { kitsuPrefix, authoritative: false, tags: cached.tags, thumbnails: cached.thumbnails };
    try {
      const fetchSignal = AbortSignal.any([signal, AbortSignal.timeout(2_500)]);
      const payload = await readUpstream(fetchUpstream, resourceUrl(animeProvider, "meta", "series", kitsuId), "meta", false, fetchSignal);
      const remote = object(payload.meta);
      if (!remote || !matchesRequestedId(remote, kitsuId)) return undefined;
      const tags = extractKitsuAnnotations(remote.videos, kitsuPrefix);
      const thumbnails = extractKitsuThumbnails(remote.videos, kitsuPrefix, safe);
      writeAnnotationCache(annKey, tags, thumbnails, ctx);
      return { kitsuPrefix, authoritative: false, tags, thumbnails };
    } catch {
      // Optional annotation sync never degrades the base response.
      return undefined;
    }
  }

  async function syncAnimeAnnotations(
    meta: ObjectValue,
    id: string,
    safe: Safe,
    scope: string,
    primaryProvider: Provider | undefined,
    animeProvider: Provider | undefined,
    signal: AbortSignal,
    ctx?: ExecutionContext,
    prefetched?: Promise<{
      kitsuPrefix: string;
      authoritative: boolean;
      tags: Record<string, EpisodeAnnotation>;
      thumbnails: Record<string, string>;
    } | undefined>,
  ) {
    const resolved = prefetched
      ? (await prefetched.catch(() => undefined)) ??
        await fetchAnimeAnnotationTags(meta, id, safe, scope, primaryProvider, animeProvider, signal, ctx)
      : await fetchAnimeAnnotationTags(meta, id, safe, scope, primaryProvider, animeProvider, signal, ctx);
    if (resolved && Array.isArray(meta.videos)) {
      applyKitsuAnnotations(meta.videos, resolved.kitsuPrefix, resolved.tags, resolved.authoritative);
      applyKitsuThumbnails(meta.videos, resolved.kitsuPrefix, resolved.thumbnails);
    }
  }

  async function fetchMeta(
    provider: Provider,
    type: string,
    id: string,
    safe: Safe,
    env: GatewayEnv,
    signal: AbortSignal,
    upstreamType = type,
    options: { scope?: string; primaryProvider?: Provider; animeProvider?: Provider; ctx?: ExecutionContext } = {},
  ) {
    const enrichmentKeys = {
      tmdbApiKey: env.TMDB_API_KEY?.trim() || undefined,
      mdblistApiKey: env.MDBLIST_API_KEY?.trim() || undefined,
    };
    let verifiedMeta: ObjectValue | undefined;
    const prewarm = id.startsWith("kitsu:")
      ? enrichMeta.prewarm(id, type, enrichmentKeys, signal, () => verifiedMeta).catch(() => undefined)
      : undefined;
    const payload = await readUpstream(fetchUpstream, resourceUrl(provider, "meta", upstreamType, id), "meta", true, signal);
    const candidate = object(payload.meta);
    if (candidate && !Object.keys(candidate).length) return emptyMeta;
    const rawCompatible = candidate &&
      (candidate.type === type || (type === "anime" && (candidate.type === "series" || candidate.type === "movie")));
    if (!candidate || !rawCompatible || !matchesRequestedId(candidate, id)) throw new UpstreamError("invalid_payload");
    verifiedMeta = candidate;
    let prepared = candidate;
    if (type === "series" && !id.startsWith("kitsu:") && options.animeProvider && !signal.aborted) {
      try {
        const healed = await recoverHijackedAnimeSeriesMeta(prepared, id, {
          fetchUpstream,
          animeProvider: options.animeProvider,
          tmdbApiKey: enrichmentKeys.tmdbApiKey,
          readUpstream,
          resourceUrl,
          signal,
        });
        if (healed) {
          prepared = healed;
          const healedName = typeof healed.name === "string" ? healed.name : undefined;
          if (healedName) {
            const aliases = [...new Set([
              id,
              typeof healed.imdb_id === "string" ? healed.imdb_id : undefined,
              healed.tmdbId !== undefined ? `tmdb:${healed.tmdbId}` : undefined,
              healed.tvdbId !== undefined ? `tvdb:${healed.tvdbId}` : undefined,
            ].filter((x): x is string => Boolean(x)))];
            writeHealedSeriesCard({
              name: healedName,
              ...(typeof healed.poster === "string" ? { poster: healed.poster } : {}),
              ...(typeof healed.releaseInfo === "string" ? { releaseInfo: healed.releaseInfo } : {}),
              ...(typeof healed.year === "string" ? { year: healed.year } : {}),
              aliases,
            }, options.ctx);
          }
        }
      } catch {
        // Fail closed: preserve Primary response if anime series recovery fails.
      }
    }
    const annotationPrefetch = options.scope && !signal.aborted && prepared.type !== "movie" &&
      Array.isArray(prepared.videos) && prepared.videos.length > 0
      ? fetchAnimeAnnotationTags(
          prepared, id, safe, options.scope, options.primaryProvider, options.animeProvider, signal, options.ctx,
        ).catch(() => undefined)
      : undefined;
    let enriched = prepared;
    try {
      if (prewarm) await awaitWithin(prewarm, signal);
      if (!signal.aborted) enriched = await awaitWithin(enrichMeta(prepared, enrichmentKeys, signal), signal);
    } catch (error) {
      diagnostic({ provider: provider.name, resource: "meta", reason: error instanceof UpstreamError ? error.reason : "unavailable" });
    }
    let malformedVideo = false;
    const meta = titleEntry(enriched, safe, true, now(), () => { malformedVideo = true; });
    const compatible = meta?.type === type || (type === "anime" && (meta?.type === "series" || meta?.type === "movie"));
    if (!meta || !compatible || !matchesRequestedId(meta, id)) throw new UpstreamError("invalid_payload");
    if (malformedVideo) diagnostic({ provider: provider.name, resource: "meta", reason: "invalid_payload" });
    if (options.scope && !signal.aborted) {
      await syncAnimeAnnotations(
        meta, id, safe, options.scope, options.primaryProvider, options.animeProvider, signal, options.ctx, annotationPrefetch,
      );
    }
    return { meta, cacheable: !malformedVideo && !signal.aborted };
  }

  async function healCatalogSpecialCards(
    metas: ObjectValue[],
    safe: Safe,
    env: GatewayEnv,
    animeProvider: Provider | undefined,
    signal: AbortSignal,
    ctx?: ExecutionContext,
    onHealPending?: () => void,
  ): Promise<void> {
    if (signal.aborted) return;
    const candidates = metas.filter(isCatalogSpecialHijackCandidate).slice(0, 2);
    if (!candidates.length) return;
    const tmdbApiKey = env.TMDB_API_KEY?.trim() || undefined;
    const ts = now();
    const healBudget = AbortSignal.any([signal, AbortSignal.timeout(950)]);
    await Promise.all(candidates.map(async (item) => {
      const itemId = typeof item.id === "string" ? item.id : undefined;
      if (!itemId) return;
      const cachedCard = await readHealedSeriesCard(itemId, ts);
      if (cachedCard) {
        applyHealedSeriesCard(item, cachedCard, safe);
        return;
      }
      if (!animeProvider || (!tmdbApiKey && !itemId.startsWith("tvdb:"))) return;
      const work = coalesce(`healcard:${itemId}`, async () => {
        const resolved = await recoverHijackedAnimeSeriesCatalogCard(item, {
          fetchUpstream,
          animeProvider,
          tmdbApiKey,
          readUpstream,
          resourceUrl,
          signal: AbortSignal.timeout(2_500),
        });
        if (resolved) writeHealedSeriesCard(resolved, ctx);
        return resolved;
      });
      ctx?.waitUntil(work.catch(() => undefined));
      try {
        const resolved = await awaitWithin(work, healBudget);
        if (resolved) applyHealedSeriesCard(item, resolved, safe);
      } catch {
        onHealPending?.();
      }
    }));
  }

  async function fetchRawCatalogPage(
    provider: Provider,
    type: string,
    upstreamId: string,
    extra: string,
    parsedExtras: Map<string, string>,
    safe: Safe,
    signal: AbortSignal,
    env?: GatewayEnv,
    animeProvider?: Provider,
    ctx?: ExecutionContext,
    onUpstreamData?: () => void,
    onHealPending?: () => void,
    posterOptions?: {
      config: PosterTemplateConfig;
      signingKey: CryptoKey;
      selfOrigin: string;
      catalogPosterShape?: string;
    },
  ): Promise<ObjectValue[]> {
    const bypass = parsedExtras.has("search");
    const upstream = resourceUrl(provider, "catalog", type, upstreamId, extra);
    const payload = await readUpstream(fetchUpstream, upstream, "catalog", bypass, signal);
    const rawList = Array.isArray(payload.metas)
      ? payload.metas
      : upstreamId === "calendar-videos" && Array.isArray(payload.metasDetailed)
        ? payload.metasDetailed
        : undefined;
    if (!rawList) throw new UpstreamError("invalid_payload");
    const metas: ObjectValue[] = [];
    const ts = now();
    for (const candidate of rawList) {
      const meta = titleEntry(candidate, safe, false, ts);
      if (!meta || (type !== "anime" && meta.type !== type)) continue;
      metas.push(meta);
    }
    if (rawList.length > 0 && !metas.length) throw new UpstreamError("invalid_payload");
    onUpstreamData?.();
    if (env && metas.some(isCatalogSpecialHijackCandidate)) {
      await healCatalogSpecialCards(metas, safe, env, animeProvider, signal, ctx, onHealPending);
    }
    if (posterOptions) {
      await projectCatalogPosters(metas, { ...posterOptions, safe });
    }
    return metas;
  }

  function filterAndRankCatalog(
    metas: ObjectValue[],
    parsedExtras: Map<string, string>,
    mediaTypeFilter?: "movie" | "series",
  ): ObjectValue[] {
    const filtered = mediaTypeFilter === "movie"
      ? metas.filter((item) => item.type === "movie")
      : mediaTypeFilter === "series"
        ? metas.filter((item) => item.type !== "movie")
        : metas;
    return refineCatalogMetas(filtered, parsedExtras.get("search"), parsedExtras.has("skip"), true);
  }

  function cacheMetaResult(
    cacheKey: string,
    data: { meta?: ObjectValue; cacheable?: boolean },
    failover = false,
    ctx?: ExecutionContext,
    accepted?: DataCacheEntry,
  ): { header: string; bodyJson?: string; meta?: ObjectValue } {
    if (!data.meta || !data.cacheable) return { header: "private, no-store" };
    const ts = now();
    let next: ObjectValue = data.meta;
    const prevHit = readDataCache(cacheKey, ts);
    const snapshot = prevHit.hit && !prevHit.expired ? prevHit.hit : accepted;
    let previous: ObjectValue | undefined;
    if (snapshot && !isEntryExpired(snapshot, ts)) {
      try {
        previous = object(object(snapshot.body ?? JSON.parse(snapshot.bodyJson))?.meta);
        if (previous && snapshot.sourceDescriptionMissing) {
          previous = { ...previous };
          delete previous.description;
        }
      } catch {
        previous = undefined;
      }
    }
    const prevLen = Array.isArray(previous?.videos) ? previous.videos.length : 0;
    const nextLen = Array.isArray(next.videos) ? next.videos.length : 0;
    const gainedEpisodes = !failover && Boolean(previous) && previous!.id === next.id && previous!.type === next.type && nextLen > prevLen;
    if (gainedEpisodes && previous) {
      // Carry forward display fields if upstream published new episodes while transiently dropping optional fields.
      const mergedNext: ObjectValue = { ...next };
      for (const field of ["description", "poster", "background", "logo", "runtime", "imdbRating", "releaseInfo", "year"]) {
        if (!mergedNext[field] && previous[field]) mergedNext[field] = previous[field];
      }
      next = mergedNext;
    }
    if (previous && (failover || previous.id !== next.id || previous.type !== next.type ||
        (!gainedEpisodes && (
          ["description", "poster", "background", "logo", "runtime", "imdbRating"].some((field) => previous[field] && !next[field]) ||
          ((previous.releaseInfo || previous.year) && !(next.releaseInfo || next.year))
        )) ||
        (prevLen > 0 && (!Array.isArray(next.videos) || prevLen > nextLen)))) {
      return { header: "private, no-store" };
    }
    const { dynamic, nextReleaseMs } = isDynamicMeta(next, ts);
    const freshMs = failover ? 30_000 : dynamic ? 120_000 : 900_000;
    const staleMs = failover ? 90_000 : dynamic ? 600_000 : 3_600_000;
    const header = failover
      ? "private, max-age=30, stale-while-revalidate=90"
      : dynamic
        ? "private, max-age=90, stale-while-revalidate=300"
        : "private, max-age=600, stale-while-revalidate=1800";
    const bodyJson = storeData(cacheKey, {
      body: formattedMetaPayload(next),
      header,
      freshUntil: ts + freshMs,
      staleUntil: ts + staleMs,
      emergencyUntil: ts + 24 * 3_600_000,
      dayBucket: utcDayBucket(ts),
      dayBound: failover || dynamic,
      nextReleaseMs,
      metaDescriptionFormatted: true,
      sourceDescriptionMissing: !next.description,
    }, ctx);
    return { header, bodyJson, meta: next };
  }

  function cacheCatalogResult(
    cacheKey: string,
    metas: ObjectValue[],
    upstreamId: string,
    parsedExtras: Map<string, string>,
    isWatchlist: boolean,
    failover = false,
    ctx?: ExecutionContext,
  ): { header: string; bodyJson?: string } {
    if (!metas.length || isWatchlist) return { header: "private, no-store" };
    const ts = now();
    const volatile = failover || parsedExtras.has("search") || liveCatalogPattern.test(upstreamId);
    const freshMs = failover ? 30_000 : volatile ? 45_000 : 180_000;
    const staleMs = failover ? 90_000 : volatile ? 180_000 : 900_000;
    const header = volatile
      ? "private, max-age=30, stale-while-revalidate=90"
      : "private, max-age=120, stale-while-revalidate=600";
    const bodyJson = storeData(cacheKey, {
      body: { metas },
      header,
      freshUntil: ts + freshMs,
      staleUntil: ts + staleMs,
      emergencyUntil: ts + 24 * 3_600_000,
      dayBucket: utcDayBucket(ts),
      dayBound: volatile,
    }, ctx);
    return { header, bodyJson };
  }

  return {
    async fetch(request: Request, env: GatewayEnv, ctx?: ExecutionContext) {
      try {
        const url = new URL(request.url);
      if (url.pathname === "/api/health") {
        if (request.method !== "GET" && request.method !== "HEAD") {
          return finishHead(json({ error: "method_not_allowed" }, 405, { allow: "GET, HEAD" }, true), request.method);
        }
        const setupReady = Boolean(await setupKey(env.PUBLIC_SETUP_KEY));
        return finishHead(json({ ok: true, setupReady, version: gatewayVersion }, 200, {}, true), request.method);
      }
      if (url.pathname === "/api/inspect") return inspect(request, url, env);
      if (url.pathname === "/api/setup") return setup(request, url, env);
      const isAllowedPosterHost = (candidate: URL) => isAllowedOrigin(candidate, undefined, false, url.origin);
      const posterSigningSecret = env.PUBLIC_SETUP_KEY?.trim() || env.INSTALL_TOKEN?.trim();
      const posterKeys = {
        tmdbApiKey: env.TMDB_API_KEY?.trim() || undefined,
        mdblistApiKey: env.MDBLIST_API_KEY?.trim() || undefined,
      };
      const operatorPoster = () => parsePosterTemplate(env.POSTER_URL_TEMPLATE, url.origin, isAllowedPosterHost, {
        scope: JSON.stringify([posterKeys.tmdbApiKey, posterKeys.mdblistApiKey]),
      });
      if (url.pathname === "/poster") {
        const posterConfig = await operatorPoster();
        const posterSigningKey = await derivePosterSigningKey(posterSigningSecret);
        return handlePosterRequest(request, url, {
          config: posterConfig,
          signingKey: posterSigningKey,
          keys: posterKeys,
          fetchUpstream,
          isAllowedHost: isAllowedPosterHost,
          selfOrigin: url.origin,
          ctx,
        });
      }

      if (url.pathname.length > 8192) return json({}, 400);
      const [key, ...segments] = url.pathname.slice(1).split("/");
      const keys = (key.startsWith("u1.") || key.startsWith("u2.")) ? await setupKey(env.PUBLIC_SETUP_KEY) : undefined;
      const install = keys ? await openInstall(key, keys) : undefined;
      if (!install && !(await authenticated(key, env.INSTALL_TOKEN))) return json({}, 404);

      const activePosterConfig = install?.poster
        ? await parsePosterTemplate(install.poster, url.origin, isAllowedPosterHost, { preserveCredentials: true, scope: install.tenant })
        : !install && env.POSTER_URL_TEMPLATE ? await operatorPoster() : undefined;
      if (segments.length === 1 && segments[0] === "poster") {
        const posterSigningKey = await derivePosterSigningKey(posterSigningSecret);
        const posterLimiter = env.PUBLIC_POSTER_LIMIT;
        return handlePosterRequest(request, url, {
          config: activePosterConfig,
          signingKey: posterSigningKey,
          keys: install ? {} : posterKeys,
          allowUpstream: install && posterLimiter
            ? async () => (await posterLimiter.limit({ key: install.tenant })).success
            : undefined,
          fetchUpstream,
          isAllowedHost: isAllowedPosterHost,
          selfOrigin: url.origin,
          ctx,
        });
      }

      if (request.method === "OPTIONS") {
        return new Response(null, {
          status: 204,
          headers: protocolHeaders({
            "access-control-allow-methods": "GET, HEAD, OPTIONS",
            "access-control-allow-headers": "Content-Type",
            "access-control-max-age": "86400",
          }),
        });
      }
      if (request.method !== "GET" && request.method !== "HEAD") {
        return json({}, 405, { allow: "GET, HEAD, OPTIONS" });
      }
      if (url.search || !url.pathname.endsWith(".json")) return finishHead(json({}, 400), request.method);

      if (install && env.PUBLIC_INSTALL_LIMIT) {
        try {
          if (!(await env.PUBLIC_INSTALL_LIMIT.limit({ key: install.tenant })).success) {
            return finishHead(json({}, 429, { "retry-after": "60" }), request.method);
          }
        } catch {
          return finishHead(json({}, 503), request.method);
        }
      }

      const { primary, backup, anime } = install
        ? publicProviders(install, env, install.prefs, url.origin)
        : {
            primary: configuredProvider("aio", env),
            backup: configuredBackupProvider(env),
            anime: configuredProvider("ani", env),
          };
      const baseScope = install
        ? installScope(install.tenant, install.prefs)
        : JSON.stringify([key, primary?.manifest.href, backup?.manifest.href, anime?.manifest.href, anime?.watchlists]);
      const posterSigningKey = activePosterConfig ? await derivePosterSigningKey(posterSigningSecret) : undefined;
      const posterOptions = activePosterConfig && posterSigningKey
        ? {
            config: activePosterConfig,
            signingKey: posterSigningKey,
            selfOrigin: url.origin,
            posterPath: install ? `/${key}/poster` : "/poster",
          }
        : undefined;
      const scope = posterOptions
        ? `${baseScope}:p=${url.origin}:${posterOptions.config.digest}`
        : baseScope;
      const safe = privacyFilter(protectedValues(key, [primary, backup, anime], env, install?.poster));

      if (segments.length === 1 && segments[0] === "manifest.json") {
        const deadline = AbortSignal.timeout(foregroundTimeoutMs);
        const primaryDeadline = backup ? AbortSignal.any([deadline, AbortSignal.timeout(primaryAttemptMs)]) : deadline;
        const animeRefreshDeadline = ctx ? AbortSignal.timeout(animeUpstreamRefreshMs) : deadline;
        const models = await Promise.all([
          primary && getCapabilities(primary, safe, scope, primaryDeadline, ctx, 0, deadline),
          anime && getCapabilities(anime, safe, scope, deadline, ctx, animeCapabilityGraceMs, animeRefreshDeadline),
        ]);
        if (anime && !models[1]) {
          return finishHead(json({}, 503, ctx ? { "retry-after": "1" } : {}), request.method);
        }
        let catalogs = models.flatMap((model) => model?.catalogs ?? []);
        const meta = models.flatMap((model) => model?.meta ?? []);
        if (models[1] && supportsMeta(models[1], "anime", "kitsu:1")) {
          meta.push({ name: "meta", types: ["movie", "series"], idPrefixes: ["kitsu:"] });
        }
        if (!models[0] && primary && backup) {
          const standby = await getCapabilities(backup, safe, scope, deadline);
          if (standby) {
            // Restore matching movie & series discovery/search rows from Backup while keeping series meta locked.
            const backupCatalogs = standby.catalogs.filter((row) => row.type === "movie" || row.type === "series");
            catalogs = [...backupCatalogs, ...catalogs];
            const moviePrefixes = ["tt", "tmdb:"].filter((prefix) => supportsMeta(standby, "movie", `${prefix}1`));
            if (moviePrefixes.length) {
              meta.unshift({ name: "meta", types: ["movie"], idPrefixes: moviePrefixes });
            }
          }
        }
        const mergedMeta = mergeMetaResources(meta);
        const finalCatalogs = orderCatalogs(catalogs);
        if (!finalCatalogs.length && !mergedMeta.length) return finishHead(json({}, 503), request.method);
        const types = [...new Set([...finalCatalogs.map(({ type }) => type), ...mergedMeta.flatMap((entry) => entry.types)])];
        return finishHead(json({
          id: "com.unifiedmeta.gateway",
          version: gatewayVersion,
          name: "UnifiedMeta",
          description: "Unified Stremio and Nuvio metadata gateway combining configured Primary AIOMetadata, Backup AIOMetadata, and AniSync feeds. Maintained by Biraj Sarkar (Biraj2004).",
          logo: `${url.origin}/icon-512.png`,
          background: `${url.origin}/addon-background.png`,
          resources: [...(finalCatalogs.length ? ["catalog"] : []), ...mergedMeta],
          types,
          catalogs: finalCatalogs.map(({ upstreamId: _upstreamId, ...row }) => row),
        }), request.method);
      }

      const [resource, type, rawId, rawExtra] = segments;
      if (resource !== "meta" && resource !== "catalog") return finishHead(json({}, 404), request.method);
      const empty = resource === "meta" ? emptyMeta : emptyCatalog;
      if (segments.length !== 3 && !(resource === "catalog" && segments.length === 4)) {
        return finishHead(json(empty, 400), request.method);
      }
      const id = decode(rawExtra === undefined ? rawId.slice(0, -5) : rawId);
      if (!id || !safe(id) || !["movie", "series", "anime"].includes(type)) {
        return finishHead(json(empty, 400), request.method);
      }

      let providerName: ProviderName;
      if (resource === "meta") {
        if (!titleId(id)) return finishHead(json(empty, 400), request.method);
        providerName = id.startsWith("kitsu:") ? "ani" : "aio";
      } else if (id.startsWith(`aio.${type}.`)) providerName = "aio";
      else if (id.startsWith(`ani.${type}.`)) providerName = "ani";
      else return finishHead(json(empty, 404), request.method);

      const provider = providerName === "aio" ? primary : anime;
      if (!provider) {
        diagnostic({ provider: providerName, resource, reason: "configuration" });
        return finishHead(json(empty, 503), request.method);
      }
      const timingStart = !install && env.GATEWAY_TIMING === "1" ? performance.now() : undefined;
      function finishData(response: Response, lookup: Awaited<ReturnType<typeof readAnyDataCache>>, servedCache: boolean) {
        if (timingStart !== undefined) {
          const read = servedCache ? `${lookup.layer}-${lookup.expired ? "emergency" : lookup.stale ? "stale" : "fresh"}` : "upstream";
          response.headers.set("server-timing", `gateway;dur=${Math.max(0, performance.now() - timingStart).toFixed(1)}, ${resource};desc="${read}"`);
        }
        return finishHead(response, request.method);
      }
      if (resource === "meta") {
        const recoveryContext = providerName === "ani" ? ctx : undefined;
        const seriesBackgroundContext = providerName === "aio" && type === "series" ? ctx : undefined;
        const backgroundContext = recoveryContext ?? seriesBackgroundContext;
        // Both configured AIOMetadata providers returned this exact completed roster.
        const verifiedTomodachiSeries = type === "series" && id === "tt15830678";
        const fallback = backup && providerName === "aio" && (verifiedTomodachiSeries ||
          (type === "movie" && (id.startsWith("tt") || id.startsWith("tmdb:"))))
          ? backup : undefined;
        const metaCacheKey = `meta:${scope}:${providerName}:${type}:${id}`;
        const cached = await readAnyDataCache(metaCacheKey, now(), true);
        const runMeta = async () => coalesce(metaCacheKey, async () => {
          const upstreamMs = recoveryContext ? animeUpstreamRefreshMs : seriesBackgroundContext ? aioUpstreamRefreshMs : foregroundTimeoutMs;
          const deadline = AbortSignal.timeout(upstreamMs);
          const primaryDeadline = fallback
            ? AbortSignal.any([deadline, AbortSignal.timeout(verifiedTomodachiSeries ? foregroundTimeoutMs : primaryAttemptMs)])
            : deadline;
          const model = await getCapabilities(provider, safe, scope, primaryDeadline, backgroundContext, animeCapabilityGraceMs, deadline);
          let failure = new UpstreamError("unavailable", 503);
          let missed = false;
          const skipPrimaryForCooldown = Boolean(fallback && isPrimaryCoolingDown(scope));
          const upstreamType = model && (supportsMeta(model, type, id) ? type
            : providerName === "ani" && supportsMeta(model, "anime", id) ? "anime" : undefined);
          const fetchBackupMeta = async (signal: AbortSignal) => {
            if (!fallback) return undefined;
            if (verifiedTomodachiSeries && cached.hit) {
              const accepted = object(object(cached.hit.body ?? JSON.parse(cached.hit.bodyJson))?.meta);
              if (!matchesTomodachiRoster(accepted)) return undefined;
            }
            const standby = await getCapabilities(fallback, safe, scope, signal);
            if (!standby || !supportsMeta(standby, type, id)) return undefined;
            const data = await fetchMeta(fallback, type, id, safe, env, signal);
            if (data === emptyMeta) return undefined;
            const fallbackMeta = object(data.meta);
            if (!fallbackMeta) throw new UpstreamError("invalid_payload");
            if (verifiedTomodachiSeries) {
              if (!("cacheable" in data && data.cacheable) || !matchesTomodachiRoster(fallbackMeta)) {
                throw new UpstreamError("invalid_payload");
              }
              return { ...data, meta: fallbackMeta };
            }
            if ("videos" in fallbackMeta && (!Array.isArray(fallbackMeta.videos) ||
                fallbackMeta.videos.length > 1 ||
                fallbackMeta.videos.some((video) => {
                  const vid = object(video)?.id;
                  return typeof vid !== "string" || (vid !== id && vid !== fallbackMeta.id);
                }))) {
              throw new UpstreamError("invalid_payload");
            }
            return { ...data, meta: fallbackMeta };
          };

          if (!skipPrimaryForCooldown && upstreamType) {
            try {
              const data = await fetchMeta(provider, type, id, safe, env, primaryDeadline, upstreamType, {
                scope,
                primaryProvider: primary,
                animeProvider: anime,
                ctx: backgroundContext,
              });
              if (data !== emptyMeta || !fallback || verifiedTomodachiSeries) {
                if (providerName === "aio") clearPrimaryCooldown(scope);
                let finalMeta: ObjectValue = data.meta;
                const isCacheable = "cacheable" in data && data.cacheable;
                if (isCacheable && fallback && type === "movie" && isIncompleteMovie(finalMeta) && !deadline.aborted) {
                  try {
                    const recovered = await fetchBackupMeta(deadline);
                    if (recovered?.meta) finalMeta = mergeMissingMovieFields(finalMeta, recovered.meta);
                  } catch {
                    // Keep valid Primary movie response if Backup recovery fails.
                  }
                }
                if (posterOptions) {
                  await projectMetaPoster(finalMeta, { ...posterOptions, safe });
                }
                const saved = cacheMetaResult(metaCacheKey, { meta: finalMeta, cacheable: isCacheable }, false, ctx, cached.hit);
                return { body: { meta: saved.meta ?? finalMeta }, bodyJson: saved.bodyJson, status: 200, header: saved.header };
              }
              missed = true;
            } catch (error) {
              if (error instanceof UpstreamError) failure = error;
              if (providerName === "aio") notePrimaryFailure(scope, error);
              diagnostic({ provider: providerName, resource, reason: failure.reason });
            }
          } else if (!skipPrimaryForCooldown && model) {
            return { body: empty, status: 404, header: "private, no-store" };
          }
          if (fallback && (!verifiedTomodachiSeries || failure.status === 503)) {
            try {
              const recovered = await fetchBackupMeta(deadline);
              if (recovered) {
                if (posterOptions && "meta" in recovered && recovered.meta) {
                  await projectMetaPoster(recovered.meta, { ...posterOptions, safe });
                }
                const saved = cacheMetaResult(metaCacheKey, recovered, true, ctx, cached.hit);
                return { body: { meta: saved.meta ?? recovered.meta }, bodyJson: saved.bodyJson, status: 200, header: saved.header };
              }
            } catch (error) {
              const backupFailure = error instanceof UpstreamError ? error : new UpstreamError("unavailable", 503);
              if (backupFailure.retryAfter && !failure.retryAfter) failure = backupFailure;
              diagnostic({ provider: fallback.name, resource, reason: backupFailure.reason });
            }
          }
          return {
            body: empty,
            status: missed ? 200 : failure.status,
            header: "private, no-store",
            retryAfter: failure.retryAfter,
          };
        });

        if (cached.hit && !cached.expired) {
          if (cached.stale && ctx) ctx.waitUntil(runMeta().catch(() => undefined));
          return finishData(jsonCached(cached.hit.bodyJson, 200, { "cache-control": cached.hit.header }, request.method), cached, true);
        }
        const pending = runMeta();
        backgroundContext?.waitUntil(pending.catch(() => undefined));
        let resolved: { body: unknown; bodyJson?: string; status: number; header: string; retryAfter?: string };
        if (backgroundContext) {
          resolved = await awaitWithin(pending, AbortSignal.timeout(foregroundTimeoutMs)).catch((error) => {
            if (!(error instanceof UpstreamError) || error.reason !== "timeout") throw error;
            diagnostic({ provider: providerName, resource, reason: error.reason });
            return { body: emptyMeta, status: 503, header: "private, no-store", retryAfter: "1" };
          });
        } else {
          resolved = await pending;
        }
        if (resolved.status >= 500 && cached.hit && canServeEmergency(cached.hit, now())) {
          return finishData(jsonCached(cached.hit.bodyJson, 200, { "cache-control": "private, no-store" }, request.method), cached, true);
        }
        const extraHeaders: Record<string, string> = { "cache-control": resolved.header };
        if (resolved.retryAfter) extraHeaders["retry-after"] = resolved.retryAfter;
        const rawResolvedMeta = !resolved.bodyJson && resolved.status === 200 && request.method !== "HEAD"
          ? object(object(resolved.body)?.meta) : undefined;
        return finishData(
          resolved.bodyJson || request.method === "HEAD"
            ? jsonCached(resolved.bodyJson ?? "", resolved.status, extraHeaders, request.method)
            : json(rawResolvedMeta ? formattedMetaPayload(rawResolvedMeta) : resolved.body, resolved.status, extraHeaders),
          cached, false,
        );
      }

      const canCatalogFailover = providerName === "aio" && (type === "movie" || type === "series") && Boolean(backup);
      const extra = rawExtra?.slice(0, -5) ?? "";
      if (!safe(extra)) return finishHead(json(empty, 400), request.method);
      const upstreamCatalogId = id.slice(`ani.${type}.`.length).replace(/_(?:series|movies)$/, "");
      const isSearchCatalog = extra.split("&").some((pair) => pair.startsWith("search="));
      const recoverAnimeCatalog = providerName === "ani" && !watchlistId.test(upstreamCatalogId);
      const recoverAioCatalog = providerName === "aio";
      const recoveryContext = (recoverAnimeCatalog || recoverAioCatalog) ? ctx : undefined;
      const waitMs = recoverAnimeCatalog
        ? (isSearchCatalog ? animeSearchWaitMs : animeDiscoveryWaitMs)
        : recoverAioCatalog
          ? (isSearchCatalog ? aioSearchWaitMs : aioDiscoveryWaitMs)
          : foregroundTimeoutMs;
      const hedgeMs = isSearchCatalog ? aioSearchHedgeMs : primaryAttemptMs;
      type CatalogResult = { body: unknown; bodyJson?: string; status: number; header: string; retryAfter?: string };
      const catalogCacheKey = `cat:${scope}:${providerName}:${type}:${id}:${extra}`;
      const allowCatalogCache = !watchlistId.test(upstreamCatalogId);
      const cached = await readAnyDataCache(catalogCacheKey, now(), allowCatalogCache);
      const runCatalog = async (): Promise<CatalogResult> => coalesce(catalogCacheKey, async (retain): Promise<CatalogResult> => {
        const upstreamMs = recoveryContext ? (providerName === "ani" ? animeUpstreamRefreshMs : aioUpstreamRefreshMs) : waitMs;
        const deadline = AbortSignal.timeout(upstreamMs);
        const capSignal = canCatalogFailover ? AbortSignal.any([deadline, AbortSignal.timeout(hedgeMs)]) : deadline;
        const model = await getCapabilities(provider, safe, scope, capSignal, recoveryContext, animeCapabilityGraceMs, deadline);
        const activeModel = model ?? (canCatalogFailover && backup ? await getCapabilities(backup, safe, scope, deadline) : undefined);
        const unavailable = { body: empty, header: "private, no-store" };
        if (!activeModel) return { ...unavailable, status: 503 };
        function findCatalog(capabilities: Capabilities) {
          const direct = capabilities.catalogs.find((entry) => entry.id === id && entry.type === type);
          if (direct || providerName !== "ani" || id !== "ani.anime.anisync_search") return direct;
          const base = capabilities.catalogs.find((entry) => entry.upstreamId === "anisync_search" && entry.type === type);
          return base && { ...base, id, mediaTypeFilter: undefined };
        }
        const row = findCatalog(activeModel);
        if (!row) return { ...unavailable, status: 404 };
        const parsedExtras = parseExtras(extra, row.extra);
        if (!parsedExtras) return { ...unavailable, status: 400 };
        const rawCacheKey = `rawcat:${scope}:${providerName}:${type}:${row.upstreamId}:${extra}`;
        const isWatchlist = Boolean(row.watchlist);
        const rowPosterOptions = posterOptions ? { ...posterOptions, catalogPosterShape: row.posterShape } : undefined;
        const loadRawPrimary = async (upstreamProvider: Provider, upstreamId: string, upstreamSignal: AbortSignal, onUpstreamData?: () => void, onHealPending?: () => void) => {
          if (!isWatchlist && (row.mediaTypeFilter || (providerName === "ani" && row.upstreamId === "anisync_search"))) {
            const cachedRaw = await readAnyDataCache(rawCacheKey, now(), true);
            if (cachedRaw.hit && !cachedRaw.expired) {
              try {
                const rawBody = object(cachedRaw.hit.body ?? JSON.parse(cachedRaw.hit.bodyJson));
                if (Array.isArray(rawBody?.metas)) {
                  onUpstreamData?.();
                  if (cachedRaw.stale && ctx) {
                    ctx.waitUntil(coalesce(rawCacheKey, async () => {
                      let freshPending = false;
                      const fresh = await fetchRawCatalogPage(upstreamProvider, type, upstreamId, extra, parsedExtras, safe, AbortSignal.timeout(12_000), env, anime, ctx, undefined, () => { freshPending = true; }, rowPosterOptions);
                      if (!freshPending) cacheCatalogResult(rawCacheKey, fresh, upstreamId, parsedExtras, false, false, ctx);
                      return fresh;
                    }).catch(() => undefined));
                  }
                  return rawBody.metas as ObjectValue[];
                }
              } catch {
                // Fall through to fresh fetch on malformed cached payload.
              }
            }
            return coalesce(rawCacheKey, async () => {
              let rawHealPending = false;
              const rawMetas = await fetchRawCatalogPage(upstreamProvider, type, upstreamId, extra, parsedExtras, safe, upstreamSignal, env, anime, ctx, onUpstreamData, () => { rawHealPending = true; }, rowPosterOptions);
              if (rawHealPending) onHealPending?.();
              else cacheCatalogResult(rawCacheKey, rawMetas, upstreamId, parsedExtras, false, false, ctx);
              return rawMetas;
            });
          }
          return fetchRawCatalogPage(upstreamProvider, type, upstreamId, extra, parsedExtras, safe, upstreamSignal, env, anime, ctx, onUpstreamData, onHealPending, rowPosterOptions);
        };
        let failure = new UpstreamError("unavailable", 503);
        const skipPrimaryForCooldown = Boolean(canCatalogFailover && isPrimaryCoolingDown(scope));
        const primaryRow = !skipPrimaryForCooldown && model ? findCatalog(model) : undefined;
        let primaryFailed = false;
        let hedgeTimer: ReturnType<typeof setTimeout> | undefined;
        const stopHedgeTimer = () => {
          if (hedgeTimer !== undefined) {
            clearTimeout(hedgeTimer);
            hedgeTimer = undefined;
          }
        };
        const tryPrimary = async () => {
          if (!primaryRow) throw failure;
          try {
            let healPending = false;
            const rawMetas = await loadRawPrimary(provider, primaryRow.upstreamId, deadline, stopHedgeTimer, () => { healPending = true; });
            if (providerName === "aio") clearPrimaryCooldown(scope);
            const metas = filterAndRankCatalog(rawMetas, parsedExtras, primaryRow.mediaTypeFilter);
            const saved = cacheCatalogResult(catalogCacheKey, metas, primaryRow.upstreamId, parsedExtras, isWatchlist || healPending, false, ctx);
            return { body: { metas }, bodyJson: saved.bodyJson, status: 200, header: saved.header };
          } catch (error) {
            primaryFailed = true;
            if (error instanceof UpstreamError) failure = error;
            if (providerName === "aio") notePrimaryFailure(scope, error);
            diagnostic({ provider: providerName, resource, reason: failure.reason });
            throw failure;
          }
        };
        const tryBackup = async (primaryWork?: Promise<CatalogResult>) => {
          if (!canCatalogFailover || !backup) throw failure;
          const standby = model ? await getCapabilities(backup, safe, scope, deadline) : activeModel;
          const backupRow = standby?.catalogs.find((entry) => entry.upstreamId === row.upstreamId && entry.type === type);
          if (!backupRow || !parseExtras(extra, backupRow.extra)) throw failure;
          try {
            let healPending = false;
            const backupRowPosterOptions = posterOptions ? { ...posterOptions, catalogPosterShape: backupRow.posterShape } : undefined;
            const rawMetas = await fetchRawCatalogPage(backup, type, backupRow.upstreamId, extra, parsedExtras, safe, deadline, env, anime, ctx, undefined, () => { healPending = true; }, backupRowPosterOptions);
            const metas = filterAndRankCatalog(rawMetas, parsedExtras);
            if (!metas.length) throw failure;
            if ((!primaryWork || primaryFailed) && !(cached.hit && !cached.expired)) {
              const saved = cacheCatalogResult(catalogCacheKey, metas, backupRow.upstreamId, parsedExtras, healPending, true, ctx);
              return { body: { metas }, bodyJson: saved.bodyJson, status: 200, header: saved.header };
            }
            // A speculative backup can respond immediately, but only an actual Primary failure may publish it.
            if (primaryWork && metas.length && !(cached.hit && !cached.expired) && !healPending) {
              const onPrimaryFailure = primaryWork.then(() => undefined, () => {
                cacheCatalogResult(catalogCacheKey, metas, backupRow.upstreamId, parsedExtras, false, true, ctx);
              });
              ctx?.waitUntil(onPrimaryFailure);
            }
            return { body: { metas }, status: 200, header: "private, no-store" };
          } catch (error) {
            const backupFailure = error instanceof UpstreamError ? error : new UpstreamError("unavailable", 503);
            if (backupFailure.retryAfter && !failure.retryAfter) failure = backupFailure;
            diagnostic({ provider: backup.name, resource, reason: backupFailure.reason });
            throw backupFailure;
          }
        };

        if (primaryRow && canCatalogFailover && backup) {
          const primaryWork = tryPrimary();
          retain(primaryWork);
          ctx?.waitUntil(primaryWork.catch(() => undefined));
          let backupStarted = false;
          const backupTrigger = new Promise<CatalogResult>((resolve, reject) => {
            const launchBackup = () => {
              if (backupStarted) return;
              backupStarted = true;
              stopHedgeTimer();
              tryBackup(primaryWork).then(resolve, reject);
            };
            hedgeTimer = setTimeout(launchBackup, hedgeMs);
            primaryWork.catch(() => launchBackup());
          });
          try {
            return await Promise.any([primaryWork, backupTrigger]);
          } catch {
            // Both failed; return captured failure below.
          } finally {
            stopHedgeTimer();
          }
        } else {
          if (primaryRow) {
            try {
              return await tryPrimary();
            } catch {
              // Fall through to backup or failure.
            }
          }
          if (canCatalogFailover && backup) {
            try {
              return await tryBackup();
            } catch {
              // Return failure below.
            }
          }
        }
        return {
          body: empty,
          status: failure.status,
          header: "private, no-store",
          retryAfter: failure.retryAfter,
        };
      });

      if (cached.hit && !cached.expired) {
        if (cached.stale && ctx) ctx.waitUntil(runCatalog().catch(() => undefined));
        return finishData(jsonCached(cached.hit.bodyJson, 200, { "cache-control": cached.hit.header }, request.method), cached, true);
      }
      const pending = runCatalog();
      recoveryContext?.waitUntil(pending.catch(() => undefined));
      try {
        const resolved = recoveryContext ? await awaitWithin(pending, AbortSignal.timeout(waitMs)) : await pending;
        if (resolved.status >= 500 && cached.hit && allowCatalogCache && canServeEmergency(cached.hit, now())) {
          return finishData(jsonCached(cached.hit.bodyJson, 200, { "cache-control": "private, no-store" }, request.method), cached, true);
        }
        const extraHeaders: Record<string, string> = { "cache-control": resolved.header };
        if (resolved.retryAfter) extraHeaders["retry-after"] = resolved.retryAfter;
        return finishData(
          resolved.bodyJson
            ? jsonCached(resolved.bodyJson, resolved.status, extraHeaders, request.method)
            : json(resolved.body, resolved.status, extraHeaders),
          cached, false,
        );
      } catch (error) {
        if (error instanceof UpstreamError && error.reason === "timeout") {
          if (cached.hit && allowCatalogCache && canServeEmergency(cached.hit, now())) {
            return finishData(jsonCached(cached.hit.bodyJson, 200, { "cache-control": "private, no-store" }, request.method), cached, true);
          }
          diagnostic({ provider: providerName, resource, reason: error.reason });
          return finishData(json(empty, 503, { "retry-after": "1" }), cached, false);
        }
        throw error;
      }
      } catch {
        return finishHead(json({}, 503), request.method);
      }
    },
  } satisfies ExportedHandler<GatewayEnv>;
}

export default createGateway();
