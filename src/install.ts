import { object } from "./protocol.ts";

export interface InstallLinks {
  primary: string;
  backup: string;
  anime: string;
}

export interface InstallPrefs {
  watchlists?: boolean;
  aioAnime?: boolean;
  searchRank?: boolean;
  disabled?: string[];
  order?: string[];
  labels?: Record<string, string>;
}

export type Install = InstallLinks & {
  tenant: string;
  expires: number;
  prefs?: InstallPrefs;
};

export interface SetupKeys {
  v1: CryptoKey;
  v2: CryptoKey;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
const aadV1 = encoder.encode("unifiedmeta:install:v1");
const aadV2 = encoder.encode("unifiedmeta:install:v2");
const hkdfSalt = encoder.encode("unifiedmeta:hkdf:v2");
const hkdfInfo = encoder.encode("unifiedmeta:install:aes-gcm:v2");
const configLifetime = 365 * 24 * 60 * 60;
const maxDecompressedBytes = 16 * 1024;
const catalogIdPattern = /^(?:aio|ani)\.(?:movie|series|anime)\.[A-Za-z0-9._:-]{1,120}$/;

export const setupBodyLimit = 12_288;
export const maxInstallTokenLength = 7600;

function base64url(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

const b64UrlAlphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

function unbase64url(value: string) {
  const mod = value.length % 4;
  if (!/^[A-Za-z0-9_-]+$/.test(value) || mod === 1) return undefined;
  const last = b64UrlAlphabet.indexOf(value.charAt(value.length - 1));
  if ((mod === 2 && (last & 0x0f) !== 0) || (mod === 3 && (last & 0x03) !== 0)) return undefined;
  const padded = value + "=".repeat((4 - mod) % 4);
  const binary = atob(padded.replaceAll("-", "+").replaceAll("_", "/"));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

async function deflate(bytes: Uint8Array): Promise<Uint8Array> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const stream = new Blob([copy]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function inflate(bytes: Uint8Array): Promise<Uint8Array> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxDecompressedBytes) throw new Error("oversize");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

export function normalizePrefs(raw: unknown): InstallPrefs | undefined {
  const input = object(raw);
  if (!input) return undefined;
  const prefs: InstallPrefs = {};
  if (typeof input.watchlists === "boolean") prefs.watchlists = input.watchlists;
  if (typeof input.aioAnime === "boolean") prefs.aioAnime = input.aioAnime;
  if (typeof input.searchRank === "boolean") prefs.searchRank = input.searchRank;
  if (Array.isArray(input.disabled)) {
    const disabled = [...new Set(input.disabled.filter((id): id is string =>
      typeof id === "string" && catalogIdPattern.test(id)))].slice(0, 160);
    if (disabled.length) prefs.disabled = disabled;
  }
  if (Array.isArray(input.order)) {
    const order = [...new Set(input.order.filter((id): id is string =>
      typeof id === "string" && catalogIdPattern.test(id)))].slice(0, 160);
    if (order.length) prefs.order = order;
  }
  const rawLabels = object(input.labels);
  if (rawLabels) {
    const labels: Record<string, string> = {};
    let count = 0;
    for (const [id, title] of Object.entries(rawLabels)) {
      if (count >= 80) break;
      if (!catalogIdPattern.test(id) || typeof title !== "string") continue;
      const cleaned = title.trim().slice(0, 80);
      if (cleaned) {
        labels[id] = cleaned;
        count++;
      }
    }
    if (count) prefs.labels = labels;
  }
  return Object.keys(prefs).length ? prefs : undefined;
}

export async function setupKey(secret?: string): Promise<SetupKeys | undefined> {
  if (!secret || !/^[a-f0-9]{64}$/i.test(secret) || /^0{64}$/.test(secret)) return undefined;
  const bytes = Uint8Array.from(secret.match(/.{2}/g) ?? [], (hex) => parseInt(hex, 16));
  const [v1, master] = await Promise.all([
    crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]),
    crypto.subtle.importKey("raw", bytes, "HKDF", false, ["deriveKey"]),
  ]);
  const v2 = await crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: hkdfSalt, info: hkdfInfo },
    master,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
  return { v1, v2 };
}

export async function newInstall(links: InstallLinks, keys: SetupKeys, prefs?: InstallPrefs) {
  const cleanPrefs = normalizePrefs(prefs);
  const expires = Math.floor(Date.now() / 1000) + configLifetime;
  const tenant = crypto.randomUUID();
  const payload: Record<string, unknown> = {
    p: links.primary,
    b: links.backup,
    a: links.anime,
    t: tenant,
    e: expires,
  };
  if (cleanPrefs) {
    const compact: Record<string, unknown> = {};
    if (cleanPrefs.watchlists !== undefined) compact.w = cleanPrefs.watchlists;
    if (cleanPrefs.aioAnime !== undefined) compact.aa = cleanPrefs.aioAnime;
    if (cleanPrefs.searchRank !== undefined) compact.sr = cleanPrefs.searchRank;
    if (cleanPrefs.disabled?.length) compact.d = cleanPrefs.disabled;
    if (cleanPrefs.order?.length) compact.o = cleanPrefs.order;
    if (cleanPrefs.labels) compact.l = cleanPrefs.labels;
    if (Object.keys(compact).length) payload.c = compact;
  }
  const raw = encoder.encode(JSON.stringify(payload));
  let body: Uint8Array;
  let flag = 0;
  try {
    const deflated = await deflate(raw);
    if (deflated.byteLength < raw.byteLength) {
      body = deflated;
      flag = 1;
    } else {
      body = raw;
    }
  } catch {
    body = raw;
  }
  const envelope = new Uint8Array(1 + body.byteLength);
  envelope[0] = flag;
  envelope.set(body, 1);

  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: aadV2 }, keys.v2, envelope,
  ));
  const bytes = new Uint8Array(iv.length + ciphertext.length);
  bytes.set(iv);
  bytes.set(ciphertext, iv.length);
  return {
    install: { ...links, tenant, expires, ...(cleanPrefs ? { prefs: cleanPrefs } : {}) } satisfies Install,
    token: "u2." + base64url(bytes),
  };
}

export async function openInstall(token: string, keys: SetupKeys): Promise<Install | undefined> {
  const isV1 = token.startsWith("u1.");
  const isV2 = token.startsWith("u2.");
  if ((!isV1 && !isV2) || token.length < 43 || token.length > maxInstallTokenLength) return undefined;
  try {
    const bytes = unbase64url(token.slice(3));
    if (!bytes || bytes.byteLength < 28) return undefined;
    const key = isV1 ? keys.v1 : keys.v2;
    const additionalData = isV1 ? aadV1 : aadV2;
    const plaintext = new Uint8Array(await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: bytes.slice(0, 12), additionalData }, key, bytes.slice(12),
    ));
    if (isV1) {
      const data = object(JSON.parse(decoder.decode(plaintext)));
      if (typeof data?.primary !== "string" || typeof data.backup !== "string" || typeof data.anime !== "string" ||
          typeof data.tenant !== "string" || typeof data.expires !== "number" || data.expires <= Date.now() / 1000) return undefined;
      return { primary: data.primary, backup: data.backup, anime: data.anime, tenant: data.tenant, expires: data.expires };
    }
    if (plaintext.byteLength < 2 || (plaintext[0] !== 0 && plaintext[0] !== 1)) return undefined;
    const unpacked = plaintext[0] === 1 ? await inflate(plaintext.slice(1)) : plaintext.slice(1);
    const data = object(JSON.parse(decoder.decode(unpacked)));
    if (typeof data?.p !== "string" || typeof data.b !== "string" || typeof data.a !== "string" ||
        typeof data.t !== "string" || typeof data.e !== "number" || data.e <= Date.now() / 1000) return undefined;
    const rawC = object(data.c);
    const prefs = rawC ? normalizePrefs({
      watchlists: rawC.w,
      aioAnime: rawC.aa,
      searchRank: rawC.sr,
      disabled: rawC.d,
      order: rawC.o,
      labels: rawC.l,
    }) : undefined;
    return {
      primary: data.p,
      backup: data.b,
      anime: data.a,
      tenant: data.t,
      expires: data.e,
      ...(prefs ? { prefs } : {}),
    };
  } catch {
    return undefined;
  }
}
