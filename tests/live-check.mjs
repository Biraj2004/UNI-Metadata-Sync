import { loadEnvFile, env } from "node:process";

try {
  loadEnvFile(".dev.vars");
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}

const local = "http://127.0.0.1:8787";
const {
  INSTALL_TOKEN,
  AIOMETADATA_MANIFEST_URL,
  AIOMETADATA_BACKUP_MANIFEST_URL,
  AIOMETADATA_ORIGIN,
  AIOMETADATA_BACKUP_ORIGIN,
  ANISYNC_MANIFEST_URL,
  ANISYNC_ORIGIN,
} = env;

if (!/^[A-Za-z0-9_-]{43,128}$/.test(INSTALL_TOKEN ?? "") ||
    !AIOMETADATA_MANIFEST_URL || !AIOMETADATA_ORIGIN || !ANISYNC_MANIFEST_URL || !ANISYNC_ORIGIN) {
  console.error("Live check requires the configured local bindings.");
  process.exit(1);
}

const providers = {
  aio: [AIOMETADATA_MANIFEST_URL, AIOMETADATA_ORIGIN],
  ani: [ANISYNC_MANIFEST_URL, ANISYNC_ORIGIN],
  ...(AIOMETADATA_BACKUP_MANIFEST_URL && AIOMETADATA_BACKUP_ORIGIN
    ? { backup: [AIOMETADATA_BACKUP_MANIFEST_URL, AIOMETADATA_BACKUP_ORIGIN] }
    : {}),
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
async function read(url, method = "GET") {
  const start = performance.now();
  try {
    const response = await fetch(url, { method, redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(15_000) });
    const content = method === "GET" && response.ok ? await response.text() : "";
    return {
      status: response.status,
      ms: Math.round(performance.now() - start),
      payload: content ? JSON.parse(content) : null,
      cache: response.headers.get("cache-control"),
      cors: response.headers.get("access-control-allow-origin"),
      bytes: Buffer.byteLength(content),
    };
  } catch {
    return { status: "unavailable", ms: Math.round(performance.now() - start), payload: null };
  }
}

const health = await read(`${local}/api/health`);
if (health.status !== 200 || !health.payload?.ok || health.cors !== null) {
  console.error(`Health check failed (${health.status}).`);
  process.exit(1);
}

const manifest = await read(gateway + "manifest.json");
const capabilities = manifest.payload?.resources ?? [];
if (manifest.status !== 200 || capabilities.length < 2 || capabilities.some((value) => !["catalog", "meta"].includes(value?.name ?? value))) {
  console.error(`Manifest check failed (${manifest.status}).`);
  process.exit(1);
}
console.log(JSON.stringify({ health: health.payload, manifest: manifest.status, catalogs: manifest.payload.catalogs.length, cache: manifest.cache }));

const manifestCatalogs = manifest.payload.catalogs;
if (manifest.payload.version !== "0.6.0" || health.payload.version !== "0.6.0") {
  console.error(`Version mismatch: health=${health.payload.version}, manifest=${manifest.payload.version}`);
  process.exit(1);
}
const firstAniIdx = manifestCatalogs.findIndex((c) => c.id.startsWith("ani."));
const lastAioIdx = manifestCatalogs.reduce((acc, c, i) => (c.id.startsWith("aio.") ? i : acc), -1);
if (firstAniIdx >= 0 && lastAioIdx > firstAniIdx) {
  console.error(`Catalog order failure: last AIO catalog (${lastAioIdx}) after first AniSync (${firstAniIdx}).`);
  process.exit(1);
}
const animeSeriesIdx = manifestCatalogs.findIndex((c) => c.id === "ani.anime.anisync_search_series" && c.name === "Search - Anime Series");
const animeMoviesIdx = manifestCatalogs.findIndex((c) => c.id === "ani.anime.anisync_search_movies" && c.name === "Search - Anime Movies");
if (animeSeriesIdx < 0 || animeMoviesIdx < 0 || animeSeriesIdx > animeMoviesIdx ||
    manifestCatalogs.some((c) => c.id === "ani.anime.anisync_search")) {
  console.error("Anime search segregation failure in manifest.json.");
  process.exit(1);
}
const aioDupCheck = new Set();
for (const c of manifestCatalogs.filter((row) => row.id.startsWith("aio."))) {
  const sig = `${c.type}:${String(c.name).trim().toLowerCase()}:${(c.extraSupported ?? []).join(",")}`;
  if (aioDupCheck.has(sig)) {
    console.error(`Duplicate AIOMetadata catalog detected: ${sig}`);
    process.exit(1);
  }
  aioDupCheck.add(sig);
}

const fixtures = [
  ["The Prestige", "aio", "movie", "tt0482571"],
  ["Waktu Maghrib", "aio", "movie", "tt25872924"],
  ["The Sopranos", "aio", "series", "tt0141842"],
  ["Bloodhounds", "aio", "series", "tt26315487"],
  ["Tomodachi Game IMDb", "aio", "series", "tt15830678"],
  ["Tomodachi Game Kitsu", "ani", "series", "kitsu:45401"],
  ["Prison Break", "aio", "series", "tt0455275"],
  ["Inception", "aio", "movie", "tt1375666"],
  ["Inception TMDB", "aio", "movie", "tmdb:27205"],
  ["Interstellar", "aio", "movie", "tt0816692"],
  ["Breaking Bad", "aio", "series", "tt0903747"],
  ["Money Heist", "aio", "series", "tt6468322"],
  ["Doctor Who 2005", "aio", "series", "tt0436992"],
  ["Bleach IMDb", "aio", "series", "tt0434665"],
  ["Bleach Kitsu", "ani", "series", "kitsu:244"],
  ["Death Note IMDb", "aio", "series", "tt0877057"],
  ["Death Note Kitsu", "ani", "series", "kitsu:1376"],
  ["Bleach TYBW cour 1", "ani", "series", "kitsu:43078"],
  ["Bleach TYBW cour 2", "ani", "series", "kitsu:46903"],
  ["Bleach TYBW recap", "ani", "series", "kitsu:48914"],
  ["One Piece Kitsu", "ani", "series", "kitsu:12"],
  ["One Piece IMDb", "aio", "series", "tt0388629"],
  ["Detective Conan Kitsu", "ani", "series", "kitsu:210"],
  ["Detective Conan IMDb", "aio", "series", "tt0131179"],
  ["Mugen Train movie", "ani", "movie", "kitsu:42586"],
  ["Mugen Train TV recut", "ani", "series", "kitsu:45249"],
  ["Entertainment District arc", "ani", "series", "kitsu:44081"],
  ["Attack on Titan IMDb", "aio", "series", "tt2560140"],
  ["Attack on Titan Kitsu", "ani", "series", "kitsu:7442"],
  ["Naruto IMDb", "aio", "series", "tt0409591"],
  ["Naruto Kitsu", "ani", "series", "kitsu:11"],
  ["Naruto Shippuden IMDb", "aio", "series", "tt0988824"],
  ["Naruto Shippuden Kitsu", "ani", "series", "kitsu:1555"],
  ["Hunter x Hunter 2011 IMDb", "aio", "series", "tt2098220"],
  ["Hunter x Hunter 2011", "ani", "series", "kitsu:6448"],
  ["FMA Brotherhood IMDb", "aio", "series", "tt1355642"],
  ["FMA Brotherhood", "ani", "series", "kitsu:3936"],
  ["Black Clover Kitsu S1", "ani", "series", "kitsu:13209"],
  ["Black Clover Kitsu S2", "ani", "series", "kitsu:50024"],
  ["Black Clover IMDb", "aio", "series", "tt7441658"],
  ["Black Clover TVDB", "aio", "series", "tvdb:331753"],
  ["Black Clover TMDB", "aio", "series", "tmdb:73223"],
];

function sequence(videos) {
  return JSON.stringify((videos ?? []).map(({ id, season, episode }) => [id, season, episode]));
}

function episodeAnnotation(v) {
  for (const label of [v?.title, v?.name]) {
    if (typeof label === "string") {
      const m = /^\s*\[([^\]]+)\]/.exec(label);
      if (m && /^(?:filler|mixed|recap)\b/i.test(m[1])) return m[1].toLowerCase();
    }
  }
  if (v?.isMixedFiller) return "mixed";
  if (v?.isFiller) return "filler";
  if (v?.isRecap) return "recap";
  return undefined;
}

let failures = 0;
const unifiedById = new Map();
for (const [label, provider, type, id] of fixtures) {
  const path = `meta/${type}/${encodeURIComponent(id)}.json`;
  const [direct, unified] = await Promise.all([read(new URL(path, providers[provider][0])), read(gateway + path)]);
  const original = direct.payload?.meta;
  const forwarded = unified.payload?.meta;
  if (forwarded?.id) unifiedById.set(forwarded.id, forwarded);
  const origVideos = original?.videos ?? [];
  const fwdVideos = forwarded?.videos ?? [];
  const trimmedOngoing = ["kitsu:12", "tt0388629", "kitsu:210", "tt0131179", "kitsu:50024"].includes(id);
  const healedBlackClover = ["tt7441658", "tvdb:331753", "tmdb:73223"].includes(id);
  let same = false;
  if (healedBlackClover) {
    const s1 = fwdVideos.filter((v) => v.season === 1);
    const s2 = fwdVideos.filter((v) => v.season === 2);
    same = Boolean(
      forwarded?.id === id &&
      forwarded?.name === "Black Clover" &&
      forwarded?.imdb_id === "tt7441658" &&
      s1.length >= 170 &&
      s2.length >= 10 &&
      s1[0]?.id === "kitsu:13209:1" &&
      s2[0]?.id === "kitsu:50024:1",
    );
  } else if (trimmedOngoing) {
    const airedCutoff = Date.now() + 24 * 3600_000;
    const origReleased = origVideos.filter((v) => {
      const ms = Date.parse(v.released ?? v.firstAired ?? "");
      return Number.isFinite(ms) && ms <= airedCutoff;
    });
    const fwdIds = new Set(fwdVideos.map((v) => v.id));
    let lastAiredIdx = -1;
    fwdVideos.forEach((v, idx) => {
      const ms = Date.parse(v.released ?? v.firstAired ?? "");
      if (Number.isFinite(ms) && ms <= airedCutoff) lastAiredIdx = idx;
    });
    const trailingExtra = lastAiredIdx >= 0 ? fwdVideos.slice(lastAiredIdx + 1).filter((v) => {
      const hasOverview = (typeof v.overview === "string" && v.overview.trim().length > 0) ||
        (typeof v.description === "string" && v.description.trim().length > 0);
      return !hasOverview;
    }).length : 0;
    same = Boolean(
      original?.id &&
      forwarded?.id === original.id &&
      original.type === forwarded.type &&
      fwdVideos.length <= origVideos.length &&
      sequence(origVideos.slice(0, fwdVideos.length)) === sequence(fwdVideos) &&
      origReleased.every((v) => fwdIds.has(v.id)) &&
      trailingExtra <= 1,
    );
  } else {
    same = Boolean(original?.id && forwarded?.id === original.id && original.type === forwarded.type &&
      sequence(origVideos) === sequence(fwdVideos));
  }
  const validPrivateCache = typeof unified.cache === "string" && unified.cache.startsWith("private, ");
  if (!same || !validPrivateCache) failures++;
  if (["tt0482571", "tt25872924"].includes(id) && !(forwarded?.description && forwarded?.poster && forwarded?.background)) failures++;
  const expectedRegularSeasons = {
    tt0141842: [13, 13, 13, 13, 13, 21],
    tt26315487: [8, 7],
    tt15830678: [12],
    tt0877057: [37],
    "kitsu:45401": [12],
    "kitsu:1376": [37],
  }[id];
  if (expectedRegularSeasons) {
    const counts = new Map();
    for (const row of fwdVideos) {
      const season = Number(row.season);
      if (season > 0) counts.set(season, (counts.get(season) ?? 0) + 1);
    }
    if (counts.size !== expectedRegularSeasons.length ||
        expectedRegularSeasons.some((count, index) => counts.get(index + 1) !== count)) failures++;
  }
  if (["kitsu:244", "kitsu:12", "kitsu:13209", "kitsu:1376", "kitsu:7442", "kitsu:11", "kitsu:1555", "kitsu:6448", "kitsu:3936"].includes(id)) {
    const hasExpectedCrossId = typeof forwarded?.imdb_id === "string" && forwarded.imdb_id.startsWith("tt") &&
      typeof forwarded?.tmdbId === "number" && forwarded.tmdbId > 0 &&
      Boolean(forwarded?.runtime) && Array.isArray(forwarded?.app_extras?.cast) && forwarded.app_extras.cast.length > 0;
    if (!hasExpectedCrossId) failures++;
  }
  if (["kitsu:43078", "kitsu:46903", "kitsu:48914", "kitsu:45249", "kitsu:44081", "kitsu:50024"].includes(id)) {
    const validSplitIsolation = forwarded?.imdb_id === undefined &&
      forwarded?.tmdbId === undefined &&
      Boolean(forwarded?.runtime) &&
      Array.isArray(forwarded?.app_extras?.cast) &&
      forwarded.app_extras.cast.length > 0;
    if (!validSplitIsolation) failures++;
  }
  const count = (item, match) => (item?.videos ?? []).filter(match).length;
  const thumbs = (v) => Boolean(v.thumbnail);
  const filler = (v) => /\bfiller\b/i.test(v.title ?? v.name ?? "");
  const sourceEpisodes = new Map(origVideos.map((v) => [v.id, v]));
  const annotationsMatch = healedBlackClover
    ? true
    : fwdVideos.every((v) => {
        const srcAnn = episodeAnnotation(sourceEpisodes.get(v.id));
        const fwdAnn = episodeAnnotation(v);
        if (srcAnn === undefined) return true;
        return fwdAnn === srcAnn || (fwdAnn === "mixed" && srcAnn === "filler");
      });
  if (!annotationsMatch) failures++;
  const pairs = (match) => [count(original, match), count(forwarded, match)];
  console.log(JSON.stringify({
    label, id, direct: direct.status, unified: unified.status, same,
    imdb_id: forwarded?.imdb_id ?? null, tmdbId: forwarded?.tmdbId ?? null,
    runtime: forwarded?.runtime ?? null,
    castCount: forwarded?.app_extras?.cast?.length ?? 0, trailers: forwarded?.trailers?.length ?? 0,
    ms: unified.ms, rawVideos: origVideos.length, videos: fwdVideos.length,
    artwork: [original?.poster === forwarded?.poster, original?.background === forwarded?.background], annotationsMatch,
    thumbnails: pairs(thumbs), filler: pairs(filler), bytes: [direct.bytes, unified.bytes],
    cache: unified.cache,
  }));
}

for (const [imdbId, kitsuId] of [
  ["tt0877057", "kitsu:1376"],
  ["tt0434665", "kitsu:244"],
  ["tt0388629", "kitsu:12"],
  ["tt0131179", "kitsu:210"],
  ["tt2560140", "kitsu:7442"],
  ["tt0409591", "kitsu:11"],
  ["tt0988824", "kitsu:1555"],
  ["tt2098220", "kitsu:6448"],
  ["tt1355642", "kitsu:3936"],
  ["tt7441658", "kitsu:13209"],
  ["tvdb:331753", "kitsu:13209"],
  ["tmdb:73223", "kitsu:13209"],
]) {
  const imdbMeta = unifiedById.get(imdbId);
  const kitsuMeta = unifiedById.get(kitsuId);
  const kitsuVideos = kitsuMeta?.videos ?? [];
  const imdbVideos = imdbMeta?.videos ?? [];
  const imdbEps = new Map(imdbVideos.map((v) => [v.id, v]));
  const shared = kitsuVideos.filter((v) => imdbEps.has(v.id));
  const fullSeasonMatch = kitsuVideos.length > 0 && shared.length === kitsuVideos.length;
  const correspondenceOk = shared.every((v) => {
    const counterpart = imdbEps.get(v.id);
    return counterpart &&
      Number(counterpart.episode) === Number(v.episode) &&
      episodeAnnotation(v) === episodeAnnotation(counterpart);
  });
  const parity = Boolean(imdbMeta && kitsuMeta) && fullSeasonMatch && correspondenceOk;
  if (!parity) failures++;
  console.log(JSON.stringify({
    crossRouteAnnotationParity: [imdbId, kitsuId],
    parity,
    shared: shared.length,
    kitsuTotal: kitsuVideos.length,
  }));
}

// Verify Black Clover Season 2 parity between healed TVDB/IMDb/TMDB Season 2 and AniSync kitsu:50024.
const bcS2 = unifiedById.get("kitsu:50024");
for (const tvId of ["tt7441658", "tvdb:331753", "tmdb:73223"]) {
  const tvMeta = unifiedById.get(tvId);
  const tvS2 = (tvMeta?.videos ?? []).filter((v) => v.season === 2);
  const bcS2Videos = bcS2?.videos ?? [];
  const s2Parity = Boolean(tvMeta && bcS2) &&
    tvS2.length === bcS2Videos.length &&
    bcS2Videos.length > 0 &&
    bcS2Videos.every((v, idx) => tvS2[idx]?.id === v.id && Number(tvS2[idx]?.episode) === Number(v.episode));
  if (!s2Parity) failures++;
  console.log(JSON.stringify({ blackCloverS2Parity: [tvId, "kitsu:50024"], s2Parity, s2Count: tvS2.length }));
}

for (const [provider, type, catalogId, extras] of [
  ["aio", "movie", "tmdb.trending", ""],
  ["aio", "movie", "mdblist.126135", ""],
  ["aio", "series", "search.series", "search=Bleach"],
  ["aio", "series", "search.series", "search=One%20Piece"],
  ["aio", "series", "search.series", "search=Detective%20Conan"],
  ["ani", "anime", "anisync_search_movies", "search=Demon%20Slayer"],
  ["ani", "anime", "anisync_search_series", "search=Demon%20Slayer"],
  ["ani", "anime", "anisync_search_movies", "search=One%20Piece"],
  ["ani", "anime", "anisync_search_series", "search=One%20Piece"],
  ["ani", "anime", "anisync_search_series", "search=Detective%20Conan"],
  ["ani", "anime", "anisync_search_series", "search=Bleach&skip=20"],
  ["ani", "anime", "anisync_schedule", "genre=Monday"],
]) {
  const upstreamId = catalogId.startsWith("anisync_search_") ? "anisync_search" : catalogId;
  const route = (id) => `catalog/${type}/${id}${extras ? "/" + extras : ""}.json`;
  const [direct, unified] = await Promise.all([
    read(new URL(route(upstreamId), providers[provider][0])),
    read(gateway + route(`${provider}.${type}.${catalogId}`)),
  ]);
  const order = (rows) => JSON.stringify(rows.map(({ id, type: itemType }) => [id, itemType]));
  const keys = (rows) => rows.map(({ id, type: itemType }) => JSON.stringify([id, itemType]));
  const rawBefore = direct.payload?.metas;
  const before = catalogId === "anisync_search_movies"
    ? (rawBefore ?? []).filter((item) => item.type === "movie")
    : catalogId === "anisync_search_series"
      ? (rawBefore ?? []).filter((item) => item.type !== "movie")
      : rawBefore;
  const after = unified.payload?.metas;
  const isSearchRank = extras.startsWith("search=") && !extras.includes("skip=");
  const same = Array.isArray(rawBefore) && Array.isArray(before) && Array.isArray(after) && (isSearchRank
    ? JSON.stringify([...new Set(keys(before))].sort()) === JSON.stringify(keys(after).sort())
    : order(before) === order(after));
  const warmSecond = await read(gateway + route(`${provider}.${type}.${catalogId}`));
  const validCache = typeof unified.cache === "string" && unified.cache.startsWith("private, ");
  if (!same || !validCache || warmSecond.status !== 200) failures++;
  console.log(JSON.stringify({
    catalogId, extras, direct: direct.status, unified: unified.status,
    same, items: after?.length, topResult: after?.[0]?.name, msCold: unified.ms, msWarm: warmSecond.ms,
  }));
}

for (const [cid, expectedId] of [
  ["aio.series.custom.community_betterposters.series.trakt_trending", "tt7441658"],
  ["aio.series.tmdb.trending", "tmdb:73223"],
]) {
  const catalogRes = await read(gateway + `catalog/series/${encodeURIComponent(cid)}.json`);
  const warmRes = await read(gateway + `catalog/series/${encodeURIComponent(cid)}.json`);
  const item = (catalogRes.payload?.metas ?? []).find((entry) => entry.id === expectedId);
  const posterFallback = typeof item?.poster === "string" && item.poster.includes("/poster?")
    ? URL.parse(item.poster)?.searchParams.get("fb")
    : item?.poster;
  const healedOk = catalogRes.status === 200 && warmRes.status === 200 && Boolean(item) &&
    item.name === "Black Clover" &&
    String(item.releaseInfo ?? "").startsWith("2017") &&
    typeof posterFallback === "string" && posterFallback.startsWith("https://image.tmdb.org/t/p/w500/");
  if (!healedOk) failures++;
  if (typeof item?.poster === "string" && item.poster.startsWith(local)) {
    const imgRes = await fetch(item.poster, { redirect: "manual", signal: AbortSignal.timeout(10_000) });
    if (imgRes.status !== 200 && imgRes.status !== 302) failures++;
    await imgRes.body?.cancel().catch(() => undefined);
  }
  console.log(JSON.stringify({
    catalogCardHeal: cid,
    id: expectedId,
    status: catalogRes.status,
    name: item?.name ?? null,
    releaseInfo: item?.releaseInfo ?? null,
    healedOk,
    msCold: catalogRes.ms,
    msWarm: warmRes.ms,
  }));
}

if (AIOMETADATA_BACKUP_MANIFEST_URL && AIOMETADATA_BACKUP_MANIFEST_URL !== AIOMETADATA_MANIFEST_URL) {
  const backupMeta = await read(new URL("meta/movie/tt1375666.json", AIOMETADATA_BACKUP_MANIFEST_URL));
  const setupRes = await fetch(`${local}/api/setup`, {
    method: "POST",
    headers: { origin: local, "content-type": "application/json" },
    body: JSON.stringify({
      primary: AIOMETADATA_MANIFEST_URL,
      backup: AIOMETADATA_BACKUP_MANIFEST_URL,
      anime: ANISYNC_MANIFEST_URL,
      prefs: { watchlists: true },
    }),
    signal: AbortSignal.timeout(14_000),
  });
  const setupData = setupRes.ok ? await setupRes.json() : null;
  const publicManifest = setupData?.manifestPath ? await read(local + setupData.manifestPath) : null;
  const publicHead = setupData?.manifestPath ? await read(local + setupData.manifestPath, "HEAD") : null;
  const publicCatalogs = publicManifest?.payload?.catalogs ?? [];
  const publicSeriesIdx = publicCatalogs.findIndex((c) => c.id === "ani.anime.anisync_search_series" && c.name === "Search - Anime Series");
  const publicMoviesIdx = publicCatalogs.findIndex((c) => c.id === "ani.anime.anisync_search_movies" && c.name === "Search - Anime Movies");
  const hasAnimeSeries = publicSeriesIdx >= 0;
  const hasAnimeMovies = publicMoviesIdx >= 0 && publicSeriesIdx < publicMoviesIdx;
  const publicFirstAni = publicCatalogs.findIndex((c) => c.id.startsWith("ani."));
  const publicLastAio = publicCatalogs.reduce((acc, c, i) => (c.id.startsWith("aio.") ? i : acc), -1);
  const publicOk = Boolean(
    backupMeta.status === 200 &&
    backupMeta.payload?.meta?.id === "tt1375666" &&
    setupRes.status === 201 &&
    setupData?.manifestPath?.startsWith("/u2.") &&
    publicManifest?.status === 200 &&
    publicHead?.status === 200 &&
    hasAnimeMovies &&
    hasAnimeSeries &&
    (publicFirstAni < 0 || publicLastAio < publicFirstAni),
  );
  if (!publicOk) failures++;
  console.log(JSON.stringify({
    backupMovieDirect: backupMeta.status,
    publicSetup: setupRes.status,
    publicManifestCatalogs: publicCatalogs.length,
    hasAnimeMovies,
    hasAnimeSeries,
    publicOk,
  }));
}

if (failures) process.exitCode = 1;
