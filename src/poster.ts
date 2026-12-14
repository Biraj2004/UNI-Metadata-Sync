import { decode, object, privacyFilter } from "./protocol.ts";
import type { ObjectValue, Safe } from "./protocol.ts";

export interface PosterTemplateConfig {
  templateUrl: URL;
  rawTemplate: string;
  digest: string;
  preserveCredentials: boolean;
  requiresImdb: boolean;
  requiresTmdb: boolean;
}

export interface PosterKeys {
  tmdbApiKey?: string;
  mdblistApiKey?: string;
}

export type UpstreamFetch = (url: URL, init: RequestInit) => Promise<Response>;

const encoder = new TextEncoder();
const posterFetchBudgetMs = 4_500;
const maxPosterBytes = 4 * 1024 * 1024;
const credentialParamNames = new Set([
  "tmdb_key",
  "mdblist_key",
  "api_key",
  "apikey",
  "access_token",
  "key",
  "token",
  "secret",
  "password",
  "authorization",
  "signature",
  "sig",
]);
const supportedStremioIdPattern = /^(?:tt[0-9]{1,12}|tmdb:[1-9][0-9]{0,11}|tvdb:[1-9][0-9]{0,11}|kitsu:[1-9][0-9]{0,11})$/;
const imdbPattern = /^tt[0-9]{1,12}$/;
const positiveNumericPattern = /^[1-9][0-9]{0,11}$/;
const safeImageContentType = /^image\/(?!svg\+xml\b)[a-z0-9.+-]+(?:\s*;|$)/i;

export function isPosterCredentialParameter(name: string): boolean {
  return credentialParamNames.has(name.toLowerCase());
}

// Exact SHA-256 digests of PostersPlus's "Unknown Title" fallback renders (portrait & landscape).
export const unknownPosterPlaceholderDigests = new Set([
  "c0306e06c9ea97c575c4a46ad9428221cb3479fb6337a412c22d5ccfab5f94c5",
  "775e725d28bb519740beb87649cf9e605aec46e2017e9f927dde55ccf82fa8cf",
]);

function base64urlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function base64urlDecode(value: string): Uint8Array | undefined {
  const mod = value.length % 4;
  if (!/^[A-Za-z0-9_-]+$/.test(value) || mod === 1) return undefined;
  const padded = value + "=".repeat((4 - mod) % 4);
  try {
    const binary = atob(padded.replaceAll("-", "+").replaceAll("_", "/"));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    return undefined;
  }
}

export async function sha256Hex(data: BufferSource | string): Promise<string> {
  const bytes = typeof data === "string" ? encoder.encode(data) : data;
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function parsePosterTemplate(
  raw: string | undefined,
  selfOrigin: string,
  isAllowedHost: (url: URL) => boolean,
  options: { preserveCredentials?: boolean; scope?: string } = {},
): Promise<PosterTemplateConfig | undefined> {
  const trimmed = raw?.trim();
  if (!trimmed || trimmed.length > 2048 || /[\s\\]/.test(trimmed)) return undefined;
  const parsed = URL.parse(trimmed);
  if (!parsed || parsed.protocol !== "https:" || parsed.port || parsed.username || parsed.password || parsed.hash ||
      !/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,63}$/i.test(parsed.hostname)) {
    return undefined;
  }
  if (parsed.origin === selfOrigin || !isAllowedHost(parsed)) return undefined;
  const preserveCredentials = Boolean(options.preserveCredentials);
  const sanitized = new URL(parsed.origin + parsed.pathname);
  for (const [k, v] of parsed.searchParams) {
    if (!preserveCredentials && isPosterCredentialParameter(k)) continue;
    sanitized.searchParams.append(k, v);
  }
  const decodedHref = decode(sanitized.href) ?? sanitized.href;
  const decodedPath = decode(sanitized.pathname) ?? sanitized.pathname;
  const idTokens = ["{id}", "{stremio_id}", "{tmdb_id}", "{tmdb_id?}", "{imdb_id}", "{imdb_id?}"];
  if (!idTokens.some((token) => decodedHref.includes(token))) return undefined;

  let requiresImdb = decodedPath.includes("{imdb_id}") || decodedPath.includes("{imdb_id?}");
  let requiresTmdb = decodedPath.includes("{tmdb_id}") || decodedPath.includes("{tmdb_id?}");
  for (const [, v] of sanitized.searchParams) {
    if (v.includes("{imdb_id}")) requiresImdb = true;
    if (v.includes("{tmdb_id}")) requiresTmdb = true;
  }
  return {
    templateUrl: sanitized,
    rawTemplate: sanitized.href,
    digest: await sha256Hex(JSON.stringify([selfOrigin, options.scope ?? "", sanitized.href])),
    preserveCredentials,
    requiresImdb,
    requiresTmdb,
  };
}

const signingKeyCache = new Map<string, CryptoKey>();

export async function derivePosterSigningKey(secret: string | undefined): Promise<CryptoKey | undefined> {
  const trimmed = secret?.trim();
  if (!trimmed) return undefined;
  const cacheId = await sha256Hex(`unifiedmeta:poster:v1:${trimmed}`);
  const cached = signingKeyCache.get(cacheId);
  if (cached) return cached;
  const rawBytes = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(`unifiedmeta:poster:v1:${trimmed}`)));
  const key = await crypto.subtle.importKey(
    "raw",
    rawBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
  if (signingKeyCache.size >= 16) {
    const oldest = signingKeyCache.keys().next().value;
    if (oldest !== undefined) signingKeyCache.delete(oldest);
  }
  signingKeyCache.set(cacheId, key);
  return key;
}

function readImdbId(meta: ObjectValue): string | undefined {
  const ids = object(meta.ids);
  for (const candidate of [meta.imdb_id, meta.imdbId, meta._imdbId, ids?.imdb, meta.id]) {
    if (typeof candidate === "string" && imdbPattern.test(candidate.trim())) return candidate.trim();
  }
  return undefined;
}

function readTmdbId(meta: ObjectValue): string | undefined {
  const ids = object(meta.ids);
  const candidates: unknown[] = [
    meta.tmdbId,
    meta._tmdbId,
    ids?.tmdb,
    typeof meta.id === "string" && meta.id.startsWith("tmdb:") ? meta.id.slice(5) : undefined,
  ];
  for (const candidate of candidates) {
    const str = typeof candidate === "number" && Number.isSafeInteger(candidate) && candidate > 0
      ? String(candidate)
      : typeof candidate === "string" ? candidate.trim() : "";
    if (positiveNumericPattern.test(str)) return str;
  }
  return undefined;
}

function safeBackupPoster(value: unknown, selfOrigin: string, safe: Safe): string | undefined {
  if (typeof value !== "string" || !value || value.length > 2048 || !safe(value)) return undefined;
  const parsed = URL.parse(value);
  // Never create self-referential /poster loops; backup must be external HTTPS.
  if (!parsed || parsed.protocol !== "https:" || parsed.origin === selfOrigin || parsed.username || parsed.password) return undefined;
  return parsed.href;
}

function canonicalPosterSearchParams(fields: {
  id: string;
  type: "movie" | "series";
  shape: "poster" | "landscape";
  tmdbId?: string;
  imdbId?: string;
  fb?: string;
  v: string;
}): URLSearchParams {
  const params = new URLSearchParams();
  params.set("id", fields.id);
  params.set("type", fields.type);
  params.set("shape", fields.shape);
  if (fields.tmdbId) params.set("tmdb_id", fields.tmdbId);
  if (fields.imdbId) params.set("imdb_id", fields.imdbId);
  if (fields.fb) params.set("fb", fields.fb);
  params.set("v", fields.v);
  return params;
}

export async function signPosterFields(
  signingKey: CryptoKey,
  fields: {
    id: string;
    type: "movie" | "series";
    shape: "poster" | "landscape";
    tmdbId?: string;
    imdbId?: string;
    fb?: string;
    v: string;
  },
): Promise<URLSearchParams> {
  const params = canonicalPosterSearchParams(fields);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", signingKey, encoder.encode(params.toString())));
  params.set("sig", base64urlEncode(mac.slice(0, 16)));
  return params;
}

async function verifyPosterSignature(signingKey: CryptoKey, searchParams: URLSearchParams): Promise<{
  id: string;
  type: "movie" | "series";
  shape: "poster" | "landscape";
  tmdbId?: string;
  imdbId?: string;
  fb?: string;
  v: string;
} | undefined> {
  const sigRaw = searchParams.get("sig");
  const id = searchParams.get("id");
  const type = searchParams.get("type");
  const shape = searchParams.get("shape");
  const v = searchParams.get("v");
  if (!sigRaw || !id || !v || (type !== "movie" && type !== "series") || (shape !== "poster" && shape !== "landscape")) {
    return undefined;
  }
  const tmdbId = searchParams.get("tmdb_id") || undefined;
  const imdbId = searchParams.get("imdb_id") || undefined;
  const fb = searchParams.get("fb") || undefined;
  if (tmdbId && !positiveNumericPattern.test(tmdbId)) return undefined;
  if (imdbId && !imdbPattern.test(imdbId)) return undefined;
  const sigBytes = base64urlDecode(sigRaw);
  if (!sigBytes || sigBytes.byteLength !== 16) return undefined;
  const canonical = canonicalPosterSearchParams({ id, type, shape, tmdbId, imdbId, fb, v });
  const fullMac = new Uint8Array(await crypto.subtle.sign("HMAC", signingKey, encoder.encode(canonical.toString())));
  let diff = 0;
  for (let i = 0; i < 16; i++) diff |= sigBytes[i] ^ fullMac[i];
  if (diff !== 0) return undefined;
  return { id, type, shape, tmdbId, imdbId, fb, v };
}

export async function projectMetaPoster(
  meta: ObjectValue,
  options: {
    config: PosterTemplateConfig;
    signingKey: CryptoKey;
    selfOrigin: string;
    safe: Safe;
    catalogPosterShape?: string;
    posterPath?: string;
  },
): Promise<void> {
  const id = typeof meta.id === "string" ? meta.id : "";
  if (!id) return;
  const rawShape = typeof meta.posterShape === "string" ? meta.posterShape : options.catalogPosterShape;
  if (rawShape === "square") return;
  const shape: "poster" | "landscape" = rawShape === "landscape" ? "landscape" : "poster";
  const imdbId = readImdbId(meta);
  const tmdbId = readTmdbId(meta);
  if (options.config.requiresImdb && !imdbId) return;
  if (options.config.requiresTmdb && !tmdbId) return;
  if (!tmdbId && !imdbId && !supportedStremioIdPattern.test(id)) return;
  const type: "movie" | "series" = meta.type === "movie" ? "movie" : "series";
  const fb = safeBackupPoster(meta.poster, options.selfOrigin, options.safe);
  const params = await signPosterFields(options.signingKey, {
    id,
    type,
    shape,
    tmdbId,
    imdbId,
    fb,
    v: options.config.digest,
  });
  const basePath = options.posterPath ?? "/poster";
  meta.poster = `${options.selfOrigin}${basePath}?${params.toString()}`;
}

export async function projectCatalogPosters(
  metas: ObjectValue[],
  options: {
    config: PosterTemplateConfig;
    signingKey: CryptoKey;
    selfOrigin: string;
    safe: Safe;
    catalogPosterShape?: string;
    posterPath?: string;
  },
): Promise<void> {
  await Promise.all(metas.map((meta) => projectMetaPoster(meta, options)));
}

export function buildUpstreamPosterUrl(
  config: PosterTemplateConfig,
  fields: {
    id: string;
    type: "movie" | "series";
    shape: "poster" | "landscape";
    tmdbId?: string;
    imdbId?: string;
  },
  keys: PosterKeys,
): URL {
  const replacements: Record<string, string | undefined> = {
    "{id}": fields.id,
    "{stremio_id}": fields.id,
    "{type}": fields.type,
    "{shape}": fields.shape,
    "{tmdb_id}": fields.tmdbId,
    "{tmdb_id?}": fields.tmdbId,
    "{imdb_id}": fields.imdbId,
    "{imdb_id?}": fields.imdbId,
  };
  let pathname = config.templateUrl.pathname;
  for (const [token, value] of Object.entries(replacements)) {
    const encoded = encodeURIComponent(token);
    pathname = pathname.replaceAll(token, encodeURIComponent(value ?? "")).replaceAll(encoded, encodeURIComponent(value ?? ""));
  }
  const upstream = new URL(config.templateUrl.origin + pathname);
  for (const [key, rawVal] of config.templateUrl.searchParams) {
    if (Object.hasOwn(replacements, rawVal)) {
      const value = replacements[rawVal];
      if (value) upstream.searchParams.set(key, value);
      continue;
    }
    let rendered = rawVal;
    for (const [token, value] of Object.entries(replacements)) {
      if (rendered.includes(token)) rendered = rendered.replaceAll(token, value ?? "");
    }
    upstream.searchParams.set(key, rendered);
  }
  if (!config.preserveCredentials && config.templateUrl.origin === "https://postersplus.slokker.cc") {
    if (keys.tmdbApiKey && !upstream.searchParams.has("tmdb_key")) {
      upstream.searchParams.set("tmdb_key", keys.tmdbApiKey);
    }
    if (keys.mdblistApiKey && !upstream.searchParams.has("mdblist_key")) {
      upstream.searchParams.set("mdblist_key", keys.mdblistApiKey);
    }
  }
  return upstream;
}

async function readPosterBytes(response: Response, maximum: number): Promise<Uint8Array | undefined> {
  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maximum) {
    await response.body?.cancel();
    return undefined;
  }
  if (!response.body) return undefined;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maximum) {
        await reader.cancel().catch(() => undefined);
        return undefined;
      }
      chunks.push(value);
    }
  } catch {
    await reader.cancel().catch(() => undefined);
    return undefined;
  }
  if (!total) return undefined;
  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

function posterHeaders(extra: Record<string, string>): Record<string, string> {
  return {
    "access-control-allow-origin": "*",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    ...extra,
  };
}

function matchesImageHeader(bytes: Uint8Array, contentType: string): boolean {
  const signature = (offset: number, value: string) =>
    Array.from(value).every((char, index) => bytes[offset + index] === char.charCodeAt(0));
  switch (contentType) {
    case "image/webp": return signature(0, "RIFF") && signature(8, "WEBP");
    case "image/jpeg":
    case "image/jpg": return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    case "image/png": return signature(0, "\x89PNG\r\n\x1a\n");
    case "image/gif": return signature(0, "GIF87a") || signature(0, "GIF89a");
    case "image/avif": return signature(4, "ftyp");
    default: return false;
  }
}

function redirectBackupResponse(fb: string, cacheControl: string): Response {
  return new Response(null, {
    status: 302,
    headers: posterHeaders({
      location: fb,
      "cache-control": cacheControl,
    }),
  });
}

function finishPosterHead(response: Response, method: string): Response {
  if (method !== "HEAD") return response;
  return new Response(null, { status: response.status, headers: response.headers });
}

function edgeCache(): Cache | undefined {
  try {
    const storage = typeof caches !== "undefined" ? (caches as CacheStorage & { default?: Cache }) : undefined;
    return storage?.default;
  } catch {
    return undefined;
  }
}

export async function handlePosterRequest(
  request: Request,
  url: URL,
  deps: {
    config?: PosterTemplateConfig;
    signingKey?: CryptoKey;
    keys: PosterKeys;
    fetchUpstream: UpstreamFetch;
    isAllowedHost: (candidate: URL) => boolean;
    selfOrigin: string;
    allowUpstream?: () => Promise<boolean>;
    ctx?: ExecutionContext;
    unknownDigests?: Set<string>;
  },
): Promise<Response> {
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: posterHeaders({
        "access-control-allow-methods": "GET, HEAD, OPTIONS",
        "access-control-allow-headers": "Content-Type",
        "access-control-max-age": "86400",
        "cache-control": "public, max-age=86400",
      }),
    });
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, {
      status: 405,
      headers: posterHeaders({ allow: "GET, HEAD, OPTIONS", "cache-control": "private, no-store" }),
    });
  }
  if (!deps.signingKey) {
    return finishPosterHead(new Response(null, { status: 403, headers: posterHeaders({ "cache-control": "private, no-store" }) }), request.method);
  }
  const verified = await verifyPosterSignature(deps.signingKey, url.searchParams);
  if (!verified) {
    return finishPosterHead(new Response(null, { status: 403, headers: posterHeaders({ "cache-control": "private, no-store" }) }), request.method);
  }
  const secretSafe = privacyFilter([deps.keys.tmdbApiKey ?? "", deps.keys.mdblistApiKey ?? ""]);
  const fb = verified.fb ? safeBackupPoster(verified.fb, deps.selfOrigin, secretSafe) : undefined;
  const fbUrl = fb ? URL.parse(fb) : null;
  const safeFb = fbUrl && deps.isAllowedHost(fbUrl) ? fbUrl.href : undefined;

  if (!deps.config || verified.v !== deps.config.digest) {
    // Cached pre-upgrade URLs can still display their signed provider fallback.
    if (safeFb && /^[a-f0-9]{8}$/.test(verified.v)) return redirectBackupResponse(safeFb, "private, no-store");
    return finishPosterHead(new Response(null, { status: 404, headers: posterHeaders({ "cache-control": "private, no-store" }) }), request.method);
  }

  const cacheIdentity = await sha256Hex(JSON.stringify([
    deps.config.digest,
    verified.id,
    verified.type,
    verified.shape,
    verified.tmdbId ?? "",
    verified.imdbId ?? "",
    safeFb ?? "",
  ]));
  const cacheReq = new Request(`https://cache.unifiedmeta.internal/poster/v2/${cacheIdentity}`);
  const edge = edgeCache();
  if (edge) {
    try {
      const cached = await edge.match(cacheReq);
      if (cached) {
        if (cached.status === 302 && safeFb) {
          await cached.body?.cancel();
          return redirectBackupResponse(safeFb, "private, max-age=3600");
        }
        if (cached.status === 404) {
          await cached.body?.cancel();
          return finishPosterHead(new Response(null, {
            status: 404,
            headers: posterHeaders({ "cache-control": "private, max-age=300" }),
          }), request.method);
        }
        const headers = posterHeaders({
          "content-type": cached.headers.get("content-type") ?? "image/webp",
          "cache-control": "private, max-age=86400, stale-while-revalidate=604800",
        });
        if (request.method === "HEAD") {
          await cached.body?.cancel();
          return new Response(null, { status: cached.status, headers });
        }
        return new Response(cached.body, { status: cached.status, headers });
      }
    } catch {
      // Proceed to upstream on Edge Cache read errors.
    }
  }

  let upstreamRes: Response;
  try {
    if (deps.allowUpstream && !(await deps.allowUpstream())) {
      if (safeFb) return redirectBackupResponse(safeFb, "private, no-store");
      return finishPosterHead(new Response(null, {
        status: 429, headers: posterHeaders({ "cache-control": "private, no-store", "retry-after": "60" }),
      }), request.method);
    }
    const upstreamUrl = buildUpstreamPosterUrl(deps.config, verified, deps.keys);
    upstreamRes = await deps.fetchUpstream(upstreamUrl, {
      method: "GET",
      redirect: "manual",
      headers: { accept: "image/webp,image/*;q=0.8" },
      signal: AbortSignal.timeout(posterFetchBudgetMs),
    });
  } catch {
    if (safeFb) return redirectBackupResponse(safeFb, "private, no-store");
    return finishPosterHead(new Response(null, { status: 503, headers: posterHeaders({ "cache-control": "private, no-store" }) }), request.method);
  }

  const permanentFallback = () => {
    if (safeFb) {
      if (edge && deps.ctx) deps.ctx.waitUntil(edge.put(cacheReq, redirectBackupResponse(safeFb, "public, max-age=3600")).catch(() => undefined));
      return redirectBackupResponse(safeFb, "private, max-age=3600");
    }
    const notFound = finishPosterHead(
      new Response(null, { status: 404, headers: posterHeaders({ "cache-control": "public, max-age=300" }) }),
      request.method,
    );
    if (edge && deps.ctx) deps.ctx.waitUntil(edge.put(cacheReq, notFound).catch(() => undefined));
    return new Response(null, { status: 404, headers: posterHeaders({ "cache-control": "private, max-age=300" }) });
  };

  if (!upstreamRes.ok) {
    const permanent = upstreamRes.status >= 400 && upstreamRes.status < 500 && upstreamRes.status !== 429;
    await upstreamRes.body?.cancel().catch(() => undefined);
    if (permanent) return permanentFallback();
    if (safeFb) return redirectBackupResponse(safeFb, "private, no-store");
    return finishPosterHead(new Response(null, { status: 503, headers: posterHeaders({ "cache-control": "private, no-store" }) }), request.method);
  }

  const contentType = upstreamRes.headers.get("content-type")?.trim() ?? "";
  if (!safeImageContentType.test(contentType)) {
    await upstreamRes.body?.cancel().catch(() => undefined);
    return permanentFallback();
  }

  const bytes = await readPosterBytes(upstreamRes, maxPosterBytes);
  if (!bytes) {
    if (safeFb) return redirectBackupResponse(safeFb, "private, no-store");
    return finishPosterHead(new Response(null, { status: 503, headers: posterHeaders({ "cache-control": "private, no-store" }) }), request.method);
  }

  const normalizedType = contentType.split(";")[0].trim().toLowerCase();
  if (!matchesImageHeader(bytes, normalizedType)) return permanentFallback();
  const digest = await sha256Hex(bytes);
  const placeholders = deps.unknownDigests ?? unknownPosterPlaceholderDigests;
  if (placeholders.has(digest)) return permanentFallback();

  const cacheCopy = new Response(bytes, {
    status: 200,
    headers: posterHeaders({
      "content-type": normalizedType,
      "cache-control": "public, max-age=86400, stale-while-revalidate=604800",
    }),
  });
  if (edge && deps.ctx) {
    deps.ctx.waitUntil(edge.put(cacheReq, cacheCopy.clone()).catch(() => undefined));
  }
  return new Response(request.method === "HEAD" ? null : bytes, {
    status: 200,
    headers: posterHeaders({
      "content-type": normalizedType,
      "cache-control": "private, max-age=86400, stale-while-revalidate=604800",
    }),
  });
}
