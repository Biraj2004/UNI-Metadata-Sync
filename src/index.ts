import { decode, object, privacyFilter, text, titleEntry, titleId } from "./protocol.ts";
import type { ObjectValue } from "./protocol.ts";

interface Env {
  INSTALL_TOKEN?: string;
  AIOMETADATA_MANIFEST_URL?: string;
  AIOMETADATA_ORIGIN?: string;
  ANISYNC_MANIFEST_URL?: string;
  ANISYNC_ORIGIN?: string;
  ANISYNC_WATCHLIST_CATALOGS?: string;
}

type ProviderName = "aio" | "ani";
type Resource = "manifest" | "catalog" | "meta";
type Reason = "configuration" | "capabilities" | "unavailable" | "rate_limited" | "redirect" | "oversize" | "invalid_payload";
type Diagnostic = { provider: ProviderName; resource: Resource; reason: Reason };
type UpstreamFetch = (url: URL, init: RequestInit) => Promise<Response>;
type Safe = (value: string) => boolean;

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
}

interface MetaResource {
  name: "meta";
  types: string[];
  idPrefixes: string[];
}

interface Capabilities {
  catalogs: Catalog[];
  meta: MetaResource[];
}

interface Provider {
  name: ProviderName;
  manifest: URL;
  watchlists: string;
}

const tokenPattern = /^[A-Za-z0-9_-]{43,128}$/;
const pathPatterns = {
  aio: /^\/stremio\/([A-Za-z0-9_-]{8,128})\/manifest\.json$/,
  ani: /^\/([A-Za-z0-9_-]{8,128})\/manifest\.json$/,
};
const providerIds = {
  aio: ["aio-metadata", "com.aio.metadata"],
  ani: ["com.anisync.stremio"],
};
const providerRules = {
  aio: { types: ["movie", "series"], prefixes: ["tt", "tmdb:", "tvdb:", "tvmaze:"] },
  ani: { types: ["movie", "series", "anime"], prefixes: ["kitsu:"] },
};
const aioCatalogIds = new Set([
  "search.movie", "search.series", "tmdb.trending", "tmdb.top_rated", "tmdb.year", "tmdb.language",
  "tmdb.top", "tmdb.airing_today", "tvdb.genres", "tvdb.trending",
]);
const aniCatalogIds = new Set([
  "anisync_search", "anisync_schedule", "anisync_seasonal", "anisync_spotlight", "anisync_trending",
  "anisync_top_airing", "anisync_highest_rated", "anisync_most_popular", "anisync_movies",
]);
const watchlistId = /^(?:mal|anilist|simkl|combined)_(?:watching|planning|plan_to_watch|plantowatch|completed|on_hold|onhold|hold|paused|dropped|repeating)$/;
const responseLimits = { manifest: 192 * 1024, catalog: 512 * 1024, meta: 2 * 1024 * 1024 };
const capabilityTTL = 60_000;
const emptyMeta = { meta: {} };
const emptyCatalog = { metas: [] };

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

function json(body: unknown, status = 200, headers = {}) {
  return Response.json(body, {
    status,
    headers: {
      "access-control-allow-origin": "*",
      "cache-control": "private, no-store",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      ...headers,
    },
  });
}

function authenticated(received: string, token: string | undefined) {
  if (!token || !tokenPattern.test(token) || received.length !== token.length) return false;
  let mismatch = 0;
  for (let index = 0; index < token.length; index++) mismatch |= token.charCodeAt(index) ^ received.charCodeAt(index);
  return mismatch === 0;
}

function configuredProvider(name: ProviderName, env: Env): Provider | undefined {
  const [candidate, allowed] = name === "aio"
    ? [env.AIOMETADATA_MANIFEST_URL, env.AIOMETADATA_ORIGIN]
    : [env.ANISYNC_MANIFEST_URL, env.ANISYNC_ORIGIN];
  const url = candidate ? URL.parse(candidate) : null;
  if (!url || url.protocol !== "https:" || url.origin !== allowed || url.port ||
      url.username || url.password || url.search || url.hash ||
      !/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,63}$/.test(url.hostname) ||
      /\.(?:local|localhost|internal|home|lan)$/.test(url.hostname) ||
      !pathPatterns[name].test(url.pathname)) return;
  return { name, manifest: url, watchlists: name === "ani" ? (env.ANISYNC_WATCHLIST_CATALOGS ?? "") : "" };
}

function catalogEntry(value: unknown, provider: Provider, safe: Safe): Catalog | undefined {
  const row = object(value);
  if (!row || typeof row.id !== "string" || typeof row.type !== "string" ||
      !text(row.name, safe) || !row.name.trim()) return;
  const allowed = provider.name === "aio"
    ? (row.type === "series" || row.type === "movie") && aioCatalogIds.has(row.id)
    : row.type === "anime" && (aniCatalogIds.has(row.id) ||
      (watchlistId.test(row.id) && provider.watchlists.split(",").some((id) => id.trim() === row.id)));
  if (!allowed) return;
  const extra: CatalogExtra[] = [];
  const supported = Array.isArray(row.extraSupported) ? row.extraSupported : [];
  const required = Array.isArray(row.extraRequired) ? row.extraRequired : [];
  const declarations = Array.isArray(row.extra) && row.extra.length
    ? row.extra : [...new Set([...supported, ...required])].map((name) => ({ name }));
  for (const declaration of declarations) {
    const field = object(declaration);
    if (!field || typeof field.name !== "string" || !["search", "skip", "genre"].includes(field.name) ||
        extra.some((known) => known.name === field.name)) return;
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
    id: `${provider.name}.${row.type}.${row.id}`, upstreamId: row.id, type: row.type, name: row.name, extra,
    ...(Array.isArray(row.extraSupported) && { extraSupported: extra.map(({ name }) => name) }),
    ...(Array.isArray(row.extraRequired) && { extraRequired: extra.filter((field) => field.isRequired).map(({ name }) => name) }),
    ...(typeof row.showInHome === "boolean" && { showInHome: row.showInHome }),
    ...(typeof row.posterShape === "string" && ["poster", "landscape", "square"].includes(row.posterShape) && { posterShape: row.posterShape }),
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
  if (payload.resources.some((resource) => resource === "catalog" || object(resource)?.name === "catalog")) {
    for (const raw of payload.catalogs) {
      const row = catalogEntry(raw, provider, safe);
      if (row && !catalogs.has(row.id)) catalogs.set(row.id, row);
    }
  }
  if (!meta.length && !catalogs.size) throw new UpstreamError("capabilities");
  return { catalogs: Array.from(catalogs.values()), meta };
}

function validExtras(raw: string, declared: CatalogExtra[]) {
  const seen = new Set<string>();
  if (raw) {
    for (const pair of raw.split("&")) {
      const equals = pair.indexOf("=");
      if (equals < 1) return false;
      const name = pair.slice(0, equals);
      const value = decode(pair.slice(equals + 1));
      if (!declared.some((field) => field.name === name) || seen.has(name) ||
          value === undefined || !value.trim() || value.length > 256 ||
          Array.from(value).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) return false;
      if (name === "skip" && !/^[0-9]{1,6}$/.test(value)) return false;
      seen.add(name);
    }
  }
  return declared.every(({ name, isRequired }) => !isRequired || seen.has(name));
}

async function readUpstream(fetchUpstream: UpstreamFetch, url: URL, resource: Resource) {
  const signal = AbortSignal.timeout(resource === "manifest" ? 3_500 : 5_000);
  const response = await fetchUpstream(url, {
    redirect: "manual",
    credentials: "omit",
    cache: "no-store",
    headers: { accept: "application/json", "cache-control": "no-store" },
    signal,
  });
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status >= 300 && response.status < 400) throw new UpstreamError("redirect");
    if (response.status === 429) {
      const retry = response.headers.get("retry-after");
      throw new UpstreamError("rate_limited", 503, retry && /^\d{1,5}$/.test(retry) ? retry : undefined);
    }
    throw new UpstreamError("unavailable", 503);
  }
  const maximum = responseLimits[resource];
  if (Number(response.headers.get("content-length")) > maximum) {
    await response.body?.cancel();
    throw new UpstreamError("oversize");
  }
  if (!response.body || !/^application\/(?:json|[\w.+-]+\+json)(?:\s*;|$)/i.test(response.headers.get("content-type") ?? "")) {
    await response.body?.cancel();
    throw new UpstreamError("invalid_payload");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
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
    if (signal.aborted) throw new UpstreamError("unavailable", 503);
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
  key: string;
  expires: number;
  model: Capabilities;
}

export function createGateway(
  fetchUpstream: UpstreamFetch = (url, init) => fetch(url, init),
  diagnostic: (event: Diagnostic) => void = (event) => console.warn("unifiedmeta", event),
) {
  // One private slot per upstream. Cache capability projections only, with no response bytes or title data.
  const cache: Partial<Record<ProviderName, CapabilityCache>> = {};

  async function getCapabilities(provider: Provider, safe: Safe, secrets: readonly string[]) {
    const key = JSON.stringify([provider.manifest.href, provider.watchlists, secrets]);
    const current = cache[provider.name];
    if (current?.key === key && current.expires > Date.now()) return current.model;
    try {
      const model = capabilities(await readUpstream(fetchUpstream, provider.manifest, "manifest"), provider, safe);
      cache[provider.name] = { key, expires: Date.now() + capabilityTTL, model };
      return model;
    } catch (error) {
      diagnostic({ provider: provider.name, resource: "manifest", reason: error instanceof UpstreamError ? error.reason : "unavailable" });
      return undefined;
    }
  }

  return {
    async fetch(request: Request, env: Env) {
      const url = new URL(request.url);
      const [key, ...segments] = url.pathname.slice(1).split("/");
      if (!authenticated(key, env.INSTALL_TOKEN)) return json({}, 404);
      if (request.method !== "GET") return json({}, 405, { allow: "GET" });
      if (url.search || url.pathname.length > 2200 || !url.pathname.endsWith(".json")) return json({}, 400);
      const secrets = [key];
      for (const name of ["aio", "ani"] as const) {
        const raw = name === "aio" ? env.AIOMETADATA_MANIFEST_URL : env.ANISYNC_MANIFEST_URL;
        const profile = raw && URL.parse(raw)?.pathname.split("/").at(-2);
        if (profile && profile.length >= 8) secrets.push(profile);
      }
      const safe = privacyFilter(secrets);
      if (segments.length === 1 && segments[0] === "manifest.json") {
        const inputs = (["aio", "ani"] as const).map((name) => configuredProvider(name, env));
        const models = await Promise.all(inputs.map((provider) => provider && getCapabilities(provider, safe, secrets)));
        const catalogs = models.flatMap((model) => model?.catalogs ?? []);
        const meta = models.flatMap((model) => model?.meta ?? []);
        if (!catalogs.length && !meta.length) return json({}, 503);
        const types = [...new Set([...catalogs.map(({ type }) => type), ...meta.flatMap((entry) => entry.types)])];
        return json({
          id: "com.unifiedmeta.gateway", version: "0.1.0", name: "UnifiedMeta",
          description: "Configured movie, TV and anime metadata catalogs",
          resources: [...(catalogs.length ? ["catalog"] : []), ...meta],
          types,
          catalogs: catalogs.map(({ upstreamId: _upstreamId, ...row }) => row),
        });
      }

      const [resource, type, rawId, rawExtra] = segments;
      if (resource !== "meta" && resource !== "catalog") return json({}, 404);
      const empty = resource === "meta" ? emptyMeta : emptyCatalog;
      if (segments.length !== 3 && !(resource === "catalog" && segments.length === 4)) return json(empty, 400);
      const id = decode(rawExtra === undefined ? rawId.slice(0, -5) : rawId);
      if (!id || !safe(id) || !["movie", "series", "anime"].includes(type)) return json(empty, 400);
      let providerName: ProviderName;
      if (resource === "meta") {
        if (!titleId(id)) return json(empty, 400);
        providerName = id.startsWith("kitsu:") ? "ani" : "aio";
      } else if (id.startsWith(`aio.${type}.`)) providerName = "aio";
      else if (id.startsWith(`ani.${type}.`)) providerName = "ani";
      else return json(empty, 404);

      const provider = configuredProvider(providerName, env);
      if (!provider) {
        diagnostic({ provider: providerName, resource, reason: "configuration" });
        return json(empty, 503);
      }
      const model = await getCapabilities(provider, safe, secrets);
      if (!model) return json(empty, 503);

      let upstream: URL;
      if (resource === "meta") {
        if (!model.meta.some((entry) => entry.types.includes(type) && entry.idPrefixes.some((prefix) => id.startsWith(prefix)))) {
          return json(empty, 404);
        }
        upstream = resourceUrl(provider, resource, type, id);
      } else {
        const row = model.catalogs.find((entry) => entry.id === id && entry.type === type);
        if (!row) return json(empty, 404);
        const extra = rawExtra?.slice(0, -5) ?? "";
        if (!safe(extra) || !validExtras(extra, row.extra)) return json(empty, 400);
        upstream = resourceUrl(provider, resource, type, row.upstreamId, extra);
      }
      try {
        const payload = await readUpstream(fetchUpstream, upstream, resource);
        if (resource === "meta") {
          const candidate = object(payload.meta);
          if (candidate && !Object.keys(candidate).length) return json(empty);
          const meta = titleEntry(candidate, safe, true);
          const compatible = meta?.type === type || (type === "anime" && (meta?.type === "series" || meta?.type === "movie"));
          if (!meta || meta.id !== id || !compatible) throw new UpstreamError("invalid_payload");
          return json({ meta });
        }
        if (!Array.isArray(payload.metas)) throw new UpstreamError("invalid_payload");
        const metas: ObjectValue[] = [];
        for (const candidate of payload.metas) {
          const meta = titleEntry(candidate, safe, false);
          if (!meta || (type !== "anime" && meta.type !== type)) throw new UpstreamError("invalid_payload");
          metas.push(meta);
        }
        return json({ metas });
      } catch (error) {
        const failure = error instanceof UpstreamError ? error : new UpstreamError("unavailable", 503);
        diagnostic({ provider: providerName, resource, reason: failure.reason });
        return json(empty, failure.status, failure.retryAfter ? { "retry-after": failure.retryAfter } : {});
      }
    },
  };
}

export default createGateway();
