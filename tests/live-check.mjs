import { loadEnvFile, env } from "node:process";

try {
  loadEnvFile(".dev.vars");
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}

const local = "http://127.0.0.1:8787";
const { INSTALL_TOKEN, AIOMETADATA_MANIFEST_URL, AIOMETADATA_ORIGIN, ANISYNC_MANIFEST_URL, ANISYNC_ORIGIN } = env;
if (!/^[A-Za-z0-9_-]{43,128}$/.test(INSTALL_TOKEN ?? "") ||
    !AIOMETADATA_MANIFEST_URL || !AIOMETADATA_ORIGIN || !ANISYNC_MANIFEST_URL || !ANISYNC_ORIGIN) {
  console.error("Live check requires the configured local bindings.");
  process.exit(1);
}

const providers = {
  aio: [AIOMETADATA_MANIFEST_URL, AIOMETADATA_ORIGIN],
  ani: [ANISYNC_MANIFEST_URL, ANISYNC_ORIGIN],
};

for (const [name, [manifest, origin]] of Object.entries(providers)) {
  const url = URL.parse(manifest);
  if (url?.protocol !== "https:" || url.origin !== origin || url.search || url.hash || url.username || url.password ||
      !url.pathname.endsWith("/manifest.json")) {
    console.error(`Invalid ${name} configuration.`);
    process.exit(1);
  }
}

const gateway = `${local}/${INSTALL_TOKEN}/`;
async function read(url) {
  try {
    const response = await fetch(url, { redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(10_000) });
    const content = response.ok ? await response.text() : "";
    return {
      status: response.status,
      payload: content ? JSON.parse(content) : null,
      cache: response.headers.get("cache-control"),
      bytes: Buffer.byteLength(content),
    };
  } catch {
    return { status: "unavailable", payload: null };
  }
}

const manifest = await read(gateway + "manifest.json");
const capabilities = manifest.payload?.resources ?? [];
if (manifest.status !== 200 || capabilities.length !== 3 || capabilities.some((value) => !["catalog", "meta"].includes(value?.name ?? value))) {
  console.error(`Manifest check failed (${manifest.status}).`);
  process.exit(1);
}
console.log(JSON.stringify({ manifest: manifest.status, catalogs: manifest.payload.catalogs.length, cache: manifest.cache }));

const fixtures = [
  ["Inception", "aio", "movie", "tt1375666"],
  ["Breaking Bad", "aio", "series", "tt0903747"],
  ["Bleach IMDb", "aio", "series", "tt0434665"],
  ["Bleach Kitsu", "ani", "series", "kitsu:244"],
  ["Bleach TYBW cour 1", "ani", "series", "kitsu:43078"],
  ["Bleach TYBW cour 2", "ani", "series", "kitsu:46903"],
  ["Bleach TYBW recap", "ani", "series", "kitsu:48914"],
  ["Mugen Train movie", "ani", "movie", "kitsu:42586"],
  ["Mugen Train TV recut", "ani", "series", "kitsu:45249"],
  ["Entertainment District arc", "ani", "series", "kitsu:44081"],
];

function sequence(videos) {
  return JSON.stringify((videos ?? []).map(({ id, season, episode }) => [id, season, episode]));
}

let failures = 0;
for (const [label, provider, type, id] of fixtures) {
  const path = `meta/${type}/${encodeURIComponent(id)}.json`;
  const [direct, unified] = await Promise.all([read(new URL(path, providers[provider][0])), read(gateway + path)]);
  const original = direct.payload?.meta;
  const forwarded = unified.payload?.meta;
  const same = Boolean(original?.id === id && forwarded?.id === id && original.type === forwarded.type &&
    sequence(original.videos) === sequence(forwarded.videos));
  if (!same || unified.cache !== "private, no-store") failures++;
  const count = (item, match) => (item?.videos ?? []).filter(match).length;
  const thumbs = (v) => Boolean(v.thumbnail);
  const filler = (v) => /\bfiller\b/i.test(v.title ?? v.name ?? "");
  const pairs = (match) => [count(original, match), count(forwarded, match)];
  console.log(JSON.stringify({
    label, id, direct: direct.status, unified: unified.status, same,
    videos: forwarded?.videos?.length ?? 0,
    artwork: [original?.poster === forwarded?.poster, original?.background === forwarded?.background],
    thumbnails: pairs(thumbs), filler: pairs(filler), bytes: [direct.bytes, unified.bytes],
  }));
}

for (const [provider, type, catalogId, extras] of [
  ["aio", "movie", "tmdb.trending", ""],
  ["aio", "series", "search.series", "search=Bleach"],
  ["ani", "anime", "anisync_search", "search=Bleach"],
  ["ani", "anime", "anisync_search", "search=Bleach&skip=20"],
  ["ani", "anime", "anisync_schedule", "genre=Monday"],
]) {
  const route = (id) => `catalog/${type}/${id}${extras ? "/" + extras : ""}.json`;
  const [direct, unified] = await Promise.all([
    read(new URL(route(catalogId), providers[provider][0])),
    read(gateway + route(`${provider}.${type}.${catalogId}`)),
  ]);
  const order = (rows) => JSON.stringify(rows.map(({ id, type }) => [id, type]));
  const before = direct.payload?.metas;
  const after = unified.payload?.metas;
  const same = Array.isArray(before) && Array.isArray(after) && order(before) === order(after);
  if (!same || unified.cache !== "private, no-store") failures++;
  console.log(JSON.stringify({ catalogId, extras, direct: direct.status, unified: unified.status, same, items: after?.length }));
}

if (failures) process.exitCode = 1;
