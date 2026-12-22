import assert from "node:assert/strict";
import test from "node:test";
import { createGateway } from "../src/index.ts";
import { applyKitsuAnnotations, formatMetaDescription, titleEntry } from "../src/protocol.ts";
import { newInstall, setupKey } from "../src/install.ts";
import {
  derivePosterSigningKey,
  handlePosterRequest,
  parsePosterTemplate,
  sha256Hex,
  signPosterFields,
  unknownPosterPlaceholderDigests,
} from "../src/poster.ts";

const key = "f".repeat(64);
const profile = "fixture-profile";
const env = {
  INSTALL_TOKEN: key,
  AIOMETADATA_MANIFEST_URL: `https://aio.example/stremio/${profile}/manifest.json`,
  AIOMETADATA_ORIGIN: "https://aio.example",
  ANISYNC_MANIFEST_URL: `https://ani.example/${profile}/manifest.json`,
  ANISYNC_ORIGIN: "https://ani.example",
};

const aio = {
  id: "com.aio.metadata", version: "4.2.3", name: "AIOMetadata",
  resources: ["catalog", { name: "meta", types: ["series", "movie"], idPrefixes: ["tt", "tmdb:", "tvdb:"] }, "stream"],
  types: ["movie", "series", "collection"],
  catalogs: [
    { type: "series", id: "search.series", name: "Series search", extra: [{ name: "search", isRequired: true }, { name: "skip" }] },
    { type: "series", id: "trakt.upnext", name: "Private list" },
  ],
};
const ani = {
  id: "com.anisync.stremio", version: "1.5.3", name: "AniSync",
  resources: ["subtitles", "catalog", "meta"], types: ["anime", "series", "movie"],
  idPrefixes: ["kitsu", "mal", "anilist", "simkl"],
  catalogs: [
    { type: "anime", id: "anisync_search", name: "Anime search", extra: [{ name: "search", isRequired: true }, { name: "skip" }], extraRequired: ["search"], posterShape: "landscape" },
    { type: "anime", id: "combined_watching", name: "Watchlist" },
  ],
};

const native = {
  id: "kitsu:244", type: "series", name: "Bleach", poster: "https://cdn.example/bleach.jpg",
  background: "https://cdn.example/bleach-background.jpg",
  videos: [
    { id: "kitsu:244:64", season: 1, episode: 64, title: "[Filler] Example label", thumbnail: "https://cdn.example/64.jpg" },
    { id: "kitsu:244:366", season: 1, episode: 366, title: "Example title" },
  ],
};
const imdb = {
  id: "tt0434665", type: "series", name: "Bleach",
  videos: [
    { id: "tt0434665:0:1", season: 0, episode: 1, title: "Special" },
    { id: "tt0434665:4:1", season: 4, episode: 1, title: "Episode" },
  ],
};

function harness(respond, overrides = {}, now = Date.now) {
  const calls = [];
  const diagnostics = [];
  const gateway = createGateway(async (input, options) => {
    const url = new URL(input);
    calls.push({ url, options });
    const response = respond?.(url);
    if (response !== undefined) return response instanceof Response ? response : Response.json(response);
    if (url.pathname.endsWith("/manifest.json")) return Response.json(url.hostname === "aio.example" ? aio : ani);
    throw new Error("Unexpected fixture request");
  }, (event) => diagnostics.push(event), now);
  return {
    calls,
    diagnostics,
    request: (path, options) => gateway.fetch(new Request(`http://localhost:8787${path}`, options), { ...env, ...overrides }),
  };
}

test("serves warm metadata without refreshing an expired capabilities entry", async () => {
  let now = Date.parse("2026-12-11T10:00:00Z");
  const h = harness((url) => url.pathname.includes("/meta/") ? { meta: imdb } : undefined, {}, () => now);
  const path = `/${key}/meta/series/${imdb.id}.json`;
  assert.equal((await h.request(path)).status, 200);
  now += 301_000;
  const count = h.calls.length;
  const cached = await h.request(path);
  assert.equal(cached.status, 200);
  assert.deepEqual((await cached.json()).meta.videos, imdb.videos);
  assert.equal(h.calls.length, count);
});

test("opt-in authenticated timing exposes only the route category, duration and cache state", async () => {
  const mock = (url) => url.pathname.includes("/meta/") ? { meta: imdb } : undefined;
  const path = `/${key}/meta/series/${imdb.id}.json`;
  assert.equal((await harness(mock).request(path)).headers.has("server-timing"), false);
  const h = harness(mock, { GATEWAY_TIMING: "1" });
  const malformed = await h.request(`/wrong/meta/series/${imdb.id}.json`);
  assert.equal(malformed.headers.has("server-timing"), false);
  assert.match((await h.request(path)).headers.get("server-timing"), /^gateway;dur=\d+\.\d, meta;desc="upstream"$/);
  const warm = await h.request(path, { method: "HEAD" });
  assert.match(warm.headers.get("server-timing"), /^gateway;dur=\d+\.\d, meta;desc="l1-fresh"$/);
  assert.equal(await warm.text(), "");
});

test("an AniSync metadata outage does not put Primary AIO in cooldown", async () => {
  const h = harness((url) => {
    if (url.pathname.includes("/meta/series/kitsu")) return new Response(null, { status: 503 });
    if (url.pathname.includes("/meta/series/tt")) return { meta: imdb };
  });
  assert.equal((await h.request(`/${key}/meta/series/kitsu%3A244.json`)).status, 503);
  assert.equal((await h.request(`/${key}/meta/series/${imdb.id}.json`)).status, 200);
});

test("serves a cached discovery page even if the provider manifest expired", async () => {
  let now = Date.parse("2026-12-11T10:00:00Z");
  const h = harness((url) => {
    if (url.pathname.includes("/catalog/")) return { metas: [imdb] };
    if (url.hostname === "aio.example") return {
      ...aio, catalogs: [{ type: "series", id: "discovery", name: "Discovery" }],
    };
  }, {}, () => now);
  const path = `/${key}/catalog/series/aio.series.discovery.json`;
  assert.equal((await h.request(path)).status, 200);
  now += 301_000;
  const count = h.calls.length;
  assert.equal((await h.request(path)).status, 200);
  assert.equal(h.calls.length, count);
});

test("gives a cold series capability lookup and metadata fetch the same deadline", async () => {
  const h = harness((url) => url.pathname.includes("/meta/") ? { meta: imdb } : undefined);
  assert.equal((await h.request(`/${key}/meta/series/${imdb.id}.json`)).status, 200);
  assert.equal(h.calls.length, 2);
  assert.equal(h.calls[1].options.signal, h.calls[0].options.signal);
});

test("removes release filenames from episode labels and salvages unambiguous rows", async () => {
  const clean = { ...imdb.videos[0], title: "Series.S00E01.1080p.BluRay.mkv", name: "Special" };
  const unknown = { ...imdb.videos[1], episode: "01", title: "Series (2023) - S04E01 - 2160p NF WEB-DL", isFiller: true };
  const h = harness((url) => url.pathname.includes("/meta/") ? {
    meta: { ...imdb, videos: [clean, { id: "bad/row" }, { ...clean }, unknown] },
  } : undefined);
  const response = await h.request(`/${key}/meta/series/${imdb.id}.json`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  const { meta } = await response.json();
  const [special, unnamed] = meta.videos;
  assert.deepEqual(meta.videos.map((v) => v.id), imdb.videos.map((v) => v.id));
  assert.equal(special.title, "Special");
  assert.equal(special.name, "Special");
  assert.equal(unnamed.title, "[Filler] Episode 1");
  assert.equal(unnamed.episode, "01");
});

test("does not silently choose between conflicting rows with the same video ID", async () => {
  const row = imdb.videos[0];
  const h = harness((url) => url.pathname.includes("/meta/") ? {
    meta: { ...imdb, videos: [row, { ...row, episode: 2 }] },
  } : undefined);
  assert.equal((await h.request(`/${key}/meta/series/${imdb.id}.json`)).status, 502);
});

test("preserves a name-only episode label and rejects underscore-delimited release names", async () => {
  const annotated = { id: native.videos[0].id, season: 1, episode: 64, name: "[Mixed] The verified label" };
  const filename = { ...native.videos[1], title: "Example_S01E366_1080p_WEB-DL", name: "The finale" };
  const h = harness((url) => url.pathname.includes("/meta/") ? { meta: { ...native, videos: [annotated, filename] } } : undefined);
  const { meta } = await (await h.request(`/${key}/meta/series/kitsu%3A244.json`)).json();
  assert.deepEqual(meta.videos.map(({ id, title }) => [id, title]), [
    [annotated.id, annotated.name], [filename.id, filename.name],
  ]);
});

test("TMDB enrichment preserves rating attribution and cannot leak title identity through a warm cache", async () => {
  const correct = { id: "tt1375666", type: "movie", name: "Inception", tmdbId: 27205 };
  const wrong = { id: "tt0482571", type: "movie", name: "The Prestige", tmdbId: 27205, imdbRating: "8.5" };
  const h = harness((url) => {
    if (url.pathname === "/3/movie/27205") return { id: 27205, imdb_id: correct.id, runtime: 148, vote_average: 8.7,
      credits: { cast: [{ id: 1, name: "Fixture Actor", character: "Fixture Character" }] } };
    if (url.pathname.includes("/meta/")) return { meta: url.pathname.includes(correct.id) ? correct : wrong };
  }, { TMDB_API_KEY: "fixture-tmdb-key" });
  const { meta: enriched } = await (await h.request(`/${key}/meta/movie/${correct.id}.json`)).json();
  assert.ok(enriched.runtime);
  assert.equal(enriched.imdbRating, undefined);
  const { meta: kept } = await (await h.request(`/${key}/meta/movie/${wrong.id}.json`)).json();
  assert.equal(kept.id, wrong.id);
  assert.equal(kept.imdbRating, wrong.imdbRating);
  assert.equal(kept.runtime, undefined);
  assert.equal(kept.imdb_id, undefined);
  assert.equal(kept.tmdbId, undefined);
  assert.equal(kept.app_extras?.cast, undefined);
});

test("optional TMDB data must return the exact source ID that was requested", async () => {
  const film = { id: "tmdb:27205", type: "movie", name: "Inception", tmdbId: 27205 };
  const h = harness((url) => {
    if (url.pathname === "/3/movie/27205") return { id: 999, runtime: 148, imdb_id: "tt1375666" };
    if (url.pathname.includes("/meta/")) return { meta: film };
  }, { TMDB_API_KEY: "fixture-tmdb-key" });
  const { meta } = await (await h.request(`/${key}/meta/movie/tmdb%3A27205.json`)).json();
  assert.equal(meta.id, film.id);
  assert.equal(meta.runtime, undefined);
  assert.equal(meta.imdb_id, undefined);
});

test("a TMDB-native title never fetches optional fields from a conflicting TMDB alias", async () => {
  const film = { id: "tmdb:123", type: "movie", name: "Native title", tmdbId: 456, imdb_id: "tt1234567" };
  const h = harness((url) => {
    if (url.pathname === "/3/movie/123") return { id: 123, runtime: 95 };
    if (url.pathname === "/3/movie/456") return { id: 456, imdb_id: film.imdb_id, runtime: 159 };
    if (url.pathname.includes("/meta/")) return { meta: film };
  }, { TMDB_API_KEY: "fixture-tmdb-key" });
  const { meta } = await (await h.request(`/${key}/meta/movie/tmdb%3A123.json`)).json();
  assert.equal(meta.id, film.id);
  assert.equal(meta.runtime, "95min");
  assert.ok(!h.calls.some(({ url }) => url.pathname === "/3/movie/456"));
});

test("keeps announced episodes with real display fields even when they air far in the future", async () => {
  const videos = Array.from({ length: 29 }, (_, index) => ({
    id: `kitsu:244:${index + 1}`, season: 1, episode: index + 1,
    title: `Verified episode label ${index + 1}`, overview: "A provider-supplied announcement.",
    released: index < 21 ? "2020-01-01" : "2027-06-01",
  }));
  const h = harness((url) => url.pathname.includes("/meta/") ? { meta: { ...native, videos } } : undefined,
    {}, () => Date.parse("2026-12-12T08:00:00Z"));
  const { meta } = await (await h.request(`/${key}/meta/series/kitsu%3A244.json`)).json();
  assert.deepEqual(meta.videos.map(({ id }) => id), videos.map(({ id }) => id));
});

test("does not let a sparse refresh overwrite usable complete movie metadata", async () => {
  let now = Date.parse("2026-12-12T08:00:00Z");
  const film = { id: "tt0482571", type: "movie", name: "The Prestige" };
  let sparse = false;
  const complete = { ...film, description: "Fixture overview", poster: "https://cdn.example/poster.jpg", releaseInfo: "2006" };
  const h = createGateway(async (url) => {
    if (url.pathname.endsWith("/manifest.json")) return Response.json(aio);
    return Response.json({ meta: sparse ? film : complete });
  }, () => {}, () => now);
  const request = (ctx) => h.fetch(new Request(`http://localhost:8787/${key}/meta/movie/${film.id}.json`), env, ctx);
  const background = [];
  const expectedComplete = { ...complete, description: formatMetaDescription(complete.name, complete.description) };
  const expectedFilm = { ...film, description: formatMetaDescription(film.name, film.description) };
  assert.deepEqual((await (await request()).json()).meta, expectedComplete);
  sparse = true;
  now += 900_001;
  assert.deepEqual((await (await request({ waitUntil: (p) => background.push(p) })).json()).meta, expectedComplete);
  await Promise.all(background);
  assert.deepEqual((await (await request()).json()).meta, expectedComplete);
  now += 3_600_000;
  assert.deepEqual((await (await request()).json()).meta, expectedFilm);
});

test("ends a stalled metadata body within the deadline without caching a failure", { timeout: 6500 }, async () => {
  let stall = true;
  const events = [];
  const gateway = createGateway(async (url, { signal }) => {
    if (url.pathname.endsWith("manifest.json")) return Response.json(aio);
    if (!stall) return Response.json({ meta: imdb });
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"meta":'));
        signal.addEventListener("abort", () => controller.error(signal.reason), { once: true });
      },
    }), { headers: { "content-type": "application/json" } });
  }, (event) => events.push(event));
  const url = `http://localhost:8787/${key}/meta/series/${imdb.id}.json`;
  const keepAlive = setInterval(() => {}, 1000);
  try {
    const failed = await gateway.fetch(new Request(url), env);
    assert.equal(failed.status, 503);
    assert.equal(events.at(-1).reason, "timeout");
    assert.equal(failed.headers.get("cache-control"), "private, no-store");
    stall = false;
    const retry = await gateway.fetch(new Request(url), env);
    assert.equal(retry.status, 200);
    assert.deepEqual((await retry.json()).meta.videos, imdb.videos);
  } finally {
    clearInterval(keepAlive);
  }
});

test("coalesces concurrent discovery requests and preserves required genre and skip", async () => {
  const h = harness((url) => {
    if (url.pathname.includes("/catalog/")) return { metas: [imdb] };
    if (url.hostname === "aio.example") return {
      ...aio,
      catalogs: [{ type: "series", id: "discovery", name: "Discovery",
        extra: [{ name: "genre", isRequired: true, options: ["All Series"] }, { name: "skip" }] }],
    };
  });
  const base = `/${key}/catalog/series/aio.series.discovery`;
  assert.equal((await h.request(`${base}.json`)).status, 400);
  const page = `${base}/genre=All%20Series&skip=20.json`;
  const result = await Promise.all(Array.from({ length: 4 }, () => h.request(page)));
  assert.deepEqual(result.map((response) => response.status), [200, 200, 200, 200]);
  const forwarded = h.calls.filter(({ url }) => url.pathname.includes("/catalog/"));
  assert.equal(forwarded.length, 1);
  assert.ok(forwarded[0].url.pathname.endsWith("/genre=All%20Series&skip=20.json"));
});

test("a slow AniSync search can finish once in the background and feed both split rows", { timeout: 7500 }, async () => {
  const blocked = Promise.withResolvers();
  const background = [];
  const ctx = { waitUntil: (promise) => background.push(promise) };
  const movie = { id: "kitsu:42586", type: "movie", name: "Mugen Train" };
  let catalogCalls = 0;
  let catalogSignal;
  const gateway = createGateway(async (url, { signal }) => {
    if (url.pathname.endsWith("manifest.json")) return Response.json(ani);
    catalogCalls++;
    catalogSignal = signal;
    await Promise.race([blocked.promise, new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    })]);
    return Response.json({ metas: [native, movie] });
  }, () => {});
  const request = (suffix) => gateway.fetch(new Request(`http://localhost:8787/${key}/catalog/anime/ani.anime.anisync_search_${suffix}/search=Test.json`), env, ctx);
  const keepAlive = setInterval(() => {}, 1000);
  try {
    const first = await request("series");
    assert.equal(first.status, 503);
    assert.equal(first.headers.get("retry-after"), "1");
    assert.equal(first.headers.get("cache-control"), "private, no-store");
    assert.equal(catalogSignal.aborted, false);
    blocked.resolve();
    await Promise.all(background);
    const [series, movies] = await Promise.all([request("series"), request("movies")]);
    assert.equal(series.status, 200);
    assert.equal(movies.status, 200);
    assert.deepEqual((await series.json()).metas.map(({ id, type }) => [id, type]), [[native.id, "series"]]);
    assert.deepEqual((await movies.json()).metas.map(({ id, type }) => [id, type]), [[movie.id, "movie"]]);
    const legacy = await gateway.fetch(new Request(`http://localhost:8787/${key}/catalog/anime/ani.anime.anisync_search/search=Test.json`), env, ctx);
    assert.equal(legacy.status, 200);
    assert.deepEqual((await legacy.json()).metas.map(({ id, type }) => [id, type]), [[native.id, "series"], [movie.id, "movie"]]);
    assert.equal(catalogCalls, 1);
  } finally {
    blocked.resolve();
    clearInterval(keepAlive);
  }
});

test("a slow native anime detail finishes for retry with the same exact roster", { timeout: 7500 }, async () => {
  const release = Promise.withResolvers();
  const background = [];
  let metaCalls = 0;
  let metaSignal;
  const gateway = createGateway(async (url, { signal }) => {
    if (url.pathname.endsWith("manifest.json")) return Response.json(ani);
    metaCalls++;
    metaSignal = signal;
    await Promise.race([release.promise, new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    })]);
    return Response.json({ meta: native });
  }, () => {});
  const request = () => gateway.fetch(new Request(`http://localhost:8787/${key}/meta/series/kitsu%3A244.json`), env,
    { waitUntil: (pending) => background.push(pending) });
  const keepAlive = setInterval(() => {}, 1000);
  try {
    const first = await request();
    assert.equal(first.status, 503);
    assert.equal(first.headers.get("retry-after"), "1");
    assert.equal(metaSignal.aborted, false);
    release.resolve();
    await Promise.all(background);
    const next = await request();
    assert.equal(next.status, 200);
    const { meta } = await next.json();
    assert.equal(meta.id, native.id);
    assert.deepEqual(meta.videos, native.videos);
    assert.equal(metaCalls, 1);
  } finally {
    release.resolve();
    clearInterval(keepAlive);
  }
});

test("a known AniSync catalog can load while its expired manifest refreshes", { timeout: 7500 }, async () => {
  let clock = Date.parse("2026-12-11T10:00:00Z");
  let manifestCalls = 0;
  const refresh = Promise.withResolvers();
  const background = [];
  const ctx = { waitUntil: (promise) => background.push(promise) };
  const gateway = createGateway(async (url, { signal }) => {
    if (url.pathname.endsWith("manifest.json")) {
      if (++manifestCalls === 1) return Response.json(ani);
      await Promise.race([refresh.promise, new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      })]);
      return Response.json(ani);
    }
    return Response.json({ metas: [native] });
  }, () => {}, () => clock);
  const request = (query) => gateway.fetch(new Request(`http://localhost:8787/${key}/catalog/anime/ani.anime.anisync_search_series/search=${query}.json`), env, ctx);
  const keepAlive = setInterval(() => {}, 1000);
  try {
    assert.equal((await request("First")).status, 200);
    clock += 301_000;
    const loaded = await request("Second");
    assert.equal(loaded.status, 200);
    assert.equal((await loaded.json()).metas[0].id, native.id);
    assert.equal(manifestCalls, 2);
  } finally {
    refresh.resolve();
    await Promise.all(background);
    clearInterval(keepAlive);
  }
});

test("reserves time for an exact backup movie when the primary hangs", { timeout: 6500 }, async () => {
  const movie = { id: "tt0482571", type: "movie", name: "The Prestige" };
  const eventLog = [];
  const gateway = createGateway(async (url, { signal }) => {
    if (url.pathname.endsWith("manifest.json")) return Response.json(aio);
    if (url.hostname === "backup.example") return Response.json({ meta: movie });
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  }, (event) => eventLog.push(event));
  const keepAlive = setInterval(() => {}, 1000);
  try {
    const response = await gateway.fetch(new Request(`http://localhost:8787/${key}/meta/movie/${movie.id}.json`), {
      ...env,
      AIOMETADATA_BACKUP_ORIGIN: "https://backup.example",
      AIOMETADATA_BACKUP_MANIFEST_URL: "https://backup.example/stremio/fixture-backup/manifest.json",
    });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).meta, { ...movie, description: formatMetaDescription(movie.name, movie.description) });
    assert.match(response.headers.get("cache-control"), /max-age=30/);
    assert.ok(eventLog.some(({ provider, reason }) => provider === "aio" && reason === "timeout"));
  } finally {
    clearInterval(keepAlive);
  }
});

test("a shared capabilities lookup cannot consume a movie's backup allowance", { timeout: 6500 }, async () => {
  const pendingPrimary = Promise.withResolvers();
  const primaryStarted = Promise.withResolvers();
  const movie = { id: "tt0482571", type: "movie", name: "The Prestige" };
  const configured = {
    ...env,
    AIOMETADATA_BACKUP_ORIGIN: "https://backup.example",
    AIOMETADATA_BACKUP_MANIFEST_URL: "https://backup.example/stremio/fixture-backup/manifest.json",
  };
  const gateway = createGateway(async (url) => {
    if (url.pathname.endsWith("manifest.json")) {
      if (url.hostname === "aio.example") {
        primaryStarted.resolve();
        await pendingPrimary.promise;
      }
      return Response.json(aio);
    }
    return Response.json({ meta: url.hostname === "backup.example" ? movie : imdb });
  }, () => {});
  const request = (type, id) => gateway.fetch(new Request(`http://localhost:8787/${key}/meta/${type}/${id}.json`), configured);
  const series = request("series", imdb.id);
  await primaryStarted.promise;
  const release = setTimeout(pendingPrimary.resolve, 4300);
  try {
    const response = await request("movie", movie.id);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("cache-control"), /max-age=30/);
    assert.deepEqual((await response.json()).meta, { ...movie, description: formatMetaDescription(movie.name, movie.description) });
  } finally {
    clearTimeout(release);
    pendingPrimary.resolve();
    assert.equal((await series).status, 200);
  }
});

test("authenticates before any upstream request", async () => {
  const h = harness();
  assert.equal((await h.request("/bad/manifest.json")).status, 404);
  assert.equal((await h.request(`/${key}/manifest.json`, { method: "POST" })).status, 405);
  assert.equal(h.calls.length, 0);
});

test("supports OPTIONS CORS preflight, HEAD requests, and /api/health", async () => {
  const h = publicHarness();
  const health = await h.request("/api/health");
  assert.equal(health.status, 200);
  assert.equal(health.headers.get("access-control-allow-origin"), null);
  assert.deepEqual(await health.json(), { ok: true, setupReady: true, version: "0.6.0" });

  const preflight = await h.request(`/${key}/manifest.json`, { method: "OPTIONS" });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), "*");
  assert.match(preflight.headers.get("access-control-allow-methods") ?? "", /HEAD/);

  const head = await h.request(`/${key}/manifest.json`, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");
});

test("publishes only implemented resources and known catalogs", async () => {
  const h = harness();
  const response = await h.request(`/${key}/manifest.json`);
  assert.equal(response.status, 200);
  const m = await response.json();
  assert.deepEqual(m.catalogs.map(({ id }) => id), [
    "aio.series.search.series",
    "ani.anime.anisync_search_series",
    "ani.anime.anisync_search_movies",
  ]);
  assert.equal(m.version, "0.6.0");
  assert.equal(m.logo, "http://localhost:8787/icon-512.png");
  assert.equal(m.background, "http://localhost:8787/addon-background.png");
  assert.equal(m.catalogs[1].name, "Search - Anime Series");
  assert.equal(m.catalogs[1].posterShape, "landscape");
  assert.deepEqual(m.catalogs[1].extraRequired, ["search"]);
  assert.equal(m.catalogs[2].name, "Search - Anime Movies");
  assert.deepEqual(new Set(m.resources.map((resource) => typeof resource === "string" ? resource : resource.name)), new Set(["catalog", "meta"]));
  const metaResources = m.resources.filter((resource) => typeof resource === "object" && resource.name === "meta");
  assert.equal(metaResources.length, 1);
  assert.ok(metaResources[0].types.includes("anime"));
  assert.ok(metaResources[0].idPrefixes.includes("kitsu:"));
  assert.ok(metaResources[0].idPrefixes.includes("tt"));
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal(h.calls.length, 2);
  assert.equal(JSON.stringify(m).includes(profile), false);
});

test("discovers custom AIOMetadata catalogs and compressed config URLs while excluding internal pseudo-lists", async () => {
  const customAio = {
    ...aio,
    catalogs: [
      ...aio.catalogs,
      { type: "movie", id: "mdblist.126135", name: "Latest India" },
      { type: "movie", id: "streaming.nfx_movie", name: "Netflix" },
      { type: "movie", id: "aiom.similar", name: "More Like This", extra: [{ name: "similar", isRequired: true }] },
      { type: "movie", id: "aiom.error.missing", name: "Broken internal" },
      { type: "series", id: "upnext_trakt", name: "Up Next" },
      { type: "anime", id: "mal.top_movies_anime", name: "MAL Top Anime Movies" },
    ],
  };
  const h = harness((url) => url.hostname === "aio.example" ? customAio : undefined, {
    AIOMETADATA_MANIFEST_URL: `https://aio.example/stremio/${profile}/compressedCfg99/manifest.json`,
  });
  const response = await h.request(`/${key}/manifest.json`);
  assert.equal(response.status, 200);
  const { catalogs } = await response.json();
  assert.deepEqual(catalogs.map(({ id }) => id), [
    "aio.series.search.series",
    "aio.movie.mdblist.126135",
    "aio.movie.streaming.nfx_movie",
    "aio.movie.aiom.similar",
    "ani.anime.anisync_search_series",
    "ani.anime.anisync_search_movies",
  ]);
});

test("preserves search escaping, segregates Anime Movies & Anime Series with 1 upstream fetch, and keeps legacy search fallback", async () => {
  const items = [
    { id: "kitsu:11785", type: "series", name: "Onigiri" },
    { id: "kitsu:42586", type: "movie", name: "Demon Slayer -Kimetsu no Yaiba- The Movie: Mugen Train" },
    { id: "kitsu:41370", type: "series", name: "Demon Slayer" },
    { id: "kitsu:44389", type: "movie", name: "Demon Slayer: Kimetsu no Yaiba - Mt. Natagumo Arc" },
  ];
  const h = harness((url) => url.pathname.includes("/catalog/") ? { metas: items, cacheMaxAge: 3600 } : undefined);
  await h.request(`/${key}/manifest.json`);

  // Concurrent Anime Movies + Anime Series search coalesces to 1 upstream AniSync fetch
  const [moviesRes, seriesRes] = await Promise.all([
    h.request(`/${key}/catalog/anime/ani.anime.anisync_search_movies/search=Demon%20Slayer.json`),
    h.request(`/${key}/catalog/anime/ani.anime.anisync_search_series/search=Demon%20Slayer.json`),
  ]);
  assert.equal(moviesRes.status, 200);
  assert.equal(seriesRes.status, 200);
  assert.equal(h.calls.filter(({ url }) => url.pathname.includes("/catalog/")).length, 1);

  const moviesJson = await moviesRes.json();
  const seriesJson = await seriesRes.json();
  assert.deepEqual(moviesJson.metas.map(({ id, type }) => [id, type]), [
    ["kitsu:42586", "movie"],
    ["kitsu:44389", "movie"],
  ]);
  assert.deepEqual(seriesJson.metas.map(({ id, type }) => [id, type]), [
    ["kitsu:41370", "series"],
    ["kitsu:11785", "series"],
  ]);

  // Escaping, skip offset preservation, and legacy route compatibility
  const extra = "search=%E9%AC%BC%E6%BB%85%20%26%20A%2BB%3DC%2FD%2520&skip=20";
  const legacyRes = await h.request(`/${key}/catalog/anime/ani.anime.anisync_search/${extra}.json`);
  assert.equal(legacyRes.status, 200);
  const { metas, cacheMaxAge } = await legacyRes.json();
  assert.equal(metas.length, 4);
  assert.equal(cacheMaxAge, undefined);
  assert.equal(h.calls.at(-1).url.pathname, `/${profile}/catalog/anime/anisync_search/${extra}.json`);
});

test("routes both Bleach identities independently and retains exact videos", async () => {
  const h = harness((url) => url.pathname.includes("/meta/") ? { meta: url.hostname === "ani.example" ? native : imdb } : undefined);
  await h.request(`/${key}/manifest.json`);
  for (const expected of [native, imdb]) {
    const result = await h.request(`/${key}/meta/series/${encodeURIComponent(expected.id)}.json`);
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), { meta: { ...expected, description: formatMetaDescription(expected.name, expected.description) } });
  }
  assert.deepEqual(h.calls.slice(2).map(({ url }) => url.hostname), ["ani.example", "aio.example"]);
});

test("accepts verified tmdb-to-imdb cross-ID meta and projects safe Nuvio/Stremio fields", async () => {
  const h = harness((url) => url.pathname.includes("/meta/movie/tmdb%3A27205.json") ? {
    meta: {
      id: "tt1375666",
      type: "movie",
      name: "Inception",
      imdb_id: "tt1375666",
      _tmdbId: 27205,
      _rawPosterUrl: `https://aio.example/stremio/${profile}/raw.jpg`,
      poster: "https://cdn.example/inception.jpg",
      landscapePoster: "https://cdn.example/inception-wide.jpg",
      certificationLocal: "PG-13",
      writers: ["Christopher Nolan"],
      trailers: [{ source: "Yo9XZ8", type: "Trailer" }],
      links: [
        { name: "Sci-Fi", category: "Genres", url: "stremio:///discover/..." },
        { name: "Secret", category: "Other", url: `https://aio.example/stremio/${profile}/leak` },
      ],
      app_extras: {
        certification: "PG-13",
        cast: [{ name: "Leonardo DiCaprio", character: "Cobb", photo: "https://cdn.example/leo.jpg" }],
      },
    },
  } : undefined);
  const response = await h.request(`/${key}/meta/movie/tmdb%3A27205.json`);
  assert.equal(response.status, 200);
  const { meta } = await response.json();
  assert.equal(meta.id, "tt1375666");
  assert.equal(meta.ids.imdb, "tt1375666");
  assert.equal(meta.ids.tmdb, 27205);
  assert.equal(meta.landscapePoster, "https://cdn.example/inception-wide.jpg");
  assert.equal(meta.certificationLocal, "PG-13");
  assert.deepEqual(meta.writers, ["Christopher Nolan"]);
  assert.deepEqual(meta.trailers, [{ source: "Yo9XZ8", type: "Trailer" }]);
  assert.equal(meta.links.length, 1);
  assert.equal(meta.app_extras.cast[0].photo, "https://cdn.example/leo.jpg");
  assert.equal(JSON.stringify(meta).includes(profile), false);
});

test("anime-only upstream cards open the same native series and movie from discovery and search", async () => {
  const movie = { id: "kitsu:42586", type: "movie", name: "Mugen Train" };
  const manifest = { ...ani, types: ["anime"], catalogs: [
    ...ani.catalogs, { type: "anime", id: "discovery", name: "Anime Discovery" },
  ] };
  const h = harness((url) => {
    if (url.hostname !== "ani.example") return;
    if (url.pathname.endsWith("/manifest.json")) return manifest;
    if (url.pathname.includes("/catalog/")) return { metas: [native, movie] };
    if (url.pathname.includes("/meta/anime/")) return { meta: url.pathname.includes("42586") ? movie : native };
  }, { AIOMETADATA_MANIFEST_URL: undefined });
  const m = await (await h.request(`/${key}/manifest.json`)).json();
  const metadata = m.resources.find((r) => r.name === "meta");
  assert.ok(metadata.types.includes("series") && metadata.types.includes("movie"));
  const discovery = await (await h.request(`/${key}/catalog/anime/ani.anime.discovery.json`)).json();
  const series = await (await h.request(`/${key}/catalog/anime/ani.anime.anisync_search_series/search=Bleach.json`)).json();
  const films = await (await h.request(`/${key}/catalog/anime/ani.anime.anisync_search_movies/search=Mugen.json`)).json();
  assert.deepEqual([...series.metas, ...films.metas], discovery.metas);
  for (const row of discovery.metas) {
    const detail = await h.request(`/${key}/meta/${row.type}/${encodeURIComponent(row.id)}.json`);
    assert.equal(detail.status, 200);
    const { meta } = await detail.json();
    assert.equal(meta.id, row.id);
    assert.equal(meta.type, row.type);
    if (meta.type === "series") assert.deepEqual(meta.videos, native.videos);
  }
  const wrongType = await h.request(`/${key}/meta/movie/${encodeURIComponent(native.id)}.json`);
  assert.equal(wrongType.status, 502);
  const actual = h.calls.filter(({ url }) => url.pathname.includes("/meta/"));
  assert.ok(actual.every(({ url }) => url.pathname.includes("/meta/anime/")));
});

test("rejects a different title from the same ID namespace even if it claims the requested ID", async () => {
  const h = harness((url) => url.pathname.includes("/meta/") ? {
    meta: { ...imdb, id: "tt0903747", imdb_id: imdb.id },
  } : undefined);
  assert.equal((await h.request(`/${key}/meta/series/${imdb.id}.json`)).status, 502);
});

test("keeps native identity and removes conflicting aliases from both catalog and detail responses", async () => {
  const exact = { ...imdb, imdb_id: "tt0903747", ids: { imdb: imdb.id } };
  const conflict = { id: "tmdb:123", type: "series", name: "Conflict", imdb_id: imdb.id, ids: { imdb: "tt2468101" } };
  const h = harness((url) => {
    if (url.pathname.includes("/catalog/")) return { metas: [exact] };
    if (url.pathname.includes("/meta/")) return { meta: url.pathname.includes("tt2468101") ? conflict : exact };
  });
  const catalog = (await (await h.request(`/${key}/catalog/series/aio.series.search.series/search=Bleach.json`)).json()).metas[0];
  const detail = (await (await h.request(`/${key}/meta/series/${imdb.id}.json`)).json()).meta;
  assert.equal(catalog.id, imdb.id);
  assert.equal(catalog.imdb_id, undefined);
  assert.equal(catalog.ids.imdb, imdb.id);
  assert.equal(detail.id, imdb.id);
  assert.equal(detail.imdb_id, imdb.id);
  assert.equal(detail.ids.imdb, imdb.id);
  assert.deepEqual(detail.videos, imdb.videos);
  assert.equal((await h.request(`/${key}/meta/series/tt2468101.json`)).status, 502);
});

test("preserves catalog offset for an empty page", async () => {
  const h = harness((url) => url.pathname.includes("/catalog/") ? { metas: [] } : undefined);
  const result = await h.request(`/${key}/catalog/series/aio.series.search.series/search=Bleach&skip=40.json`);
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { metas: [] });
  assert.match(h.calls.at(-1).url.pathname, /skip=40\.json$/);
});

test("distinguishes malformed metadata, ambiguous empty meta and upstream rate limiting", async () => {
  for (const [upstream, status] of [
    [{ meta: { ...native, id: "kitsu:44081" } }, 502],
    [{ meta: {} }, 200],
    [new Response(null, { status: 429, headers: { "retry-after": "12" } }), 503],
    [new Response(null, { status: 302, headers: { location: "https://elsewhere.example" } }), 502],
  ]) {
    const h = harness((url) => url.pathname.includes("/meta/") ? upstream : undefined);
    const result = await h.request(`/${key}/meta/series/kitsu%3A244.json`);
    assert.equal(result.status, status);
    assert.deepEqual(await result.json(), { meta: {} });
    assert.equal(h.calls.filter(({ url }) => url.pathname.includes("/meta/")).length, 1);
    assert.equal(h.calls.at(-1).options.redirect, "manual");
  }
});

test("sanitizes private artwork, extracts safe decorator fallback, and strips embedded playback data", async () => {
  const h = harness((url) => url.pathname.includes("/meta/") ? {
    meta: {
      ...native,
      poster: `https://ani.example/${profile}/poster/test.jpg?url=${encodeURIComponent("https://cdn.example/safe-original.jpg")}`,
      logo: `https://ani.example/${profile}/logo/test.png`,
      description: `Link https://ani.example/${profile}/manifest.json`,
      background: "https://cdn.example/back.jpg",
      behaviorHints: { defaultVideoId: native.videos[0].id },
      videos: [{ ...native.videos[0], streams: [{ url: "https://media.example/test" }] }],
    },
  } : undefined);
  const result = await h.request(`/${key}/meta/series/kitsu:244.json`);
  const payload = await result.json();
  assert.equal(payload.meta.poster, "https://cdn.example/safe-original.jpg");
  assert.equal(payload.meta.logo, undefined);
  assert.equal(payload.meta.description, "[𝗧𝗶𝘁𝗹𝗲: 𝗕𝗹𝗲𝗮𝗰𝗵]");
  assert.equal(payload.meta.videos[0].streams, undefined);
  assert.equal(payload.meta.background, "https://cdn.example/back.jpg");
  assert.equal(payload.meta.behaviorHints.defaultVideoId, native.videos[0].id);
  assert.equal(JSON.stringify(payload).includes(profile), false);
});

test("rejects malformed routes and extras without forwarding them", async () => {
  const h = harness();
  for (const suffix of [
    "catalog/anime/ani.anime.anisync_search.json",
    "catalog/anime/ani.anime.anisync_search/search=%ZZ.json",
    "catalog/anime/ani.anime.anisync_search/search=A&search=B.json",
    "catalog/anime/ani.anime.anisync_search/search=A&skip=-1.json",
    "catalog/anime/ani.anime.anisync_search/search=A&url=https%3A%2F%2Fother.example.json",
    "meta/series/kitsu%3A244%2Fbad.json",
    "stream/series/kitsu%3A244%3A1.json",
  ]) {
    const result = await h.request(`/${key}/${suffix}`);
    assert.ok([400, 404].includes(result.status), suffix);
  }
  assert.equal(h.calls.filter(({ url }) => !url.pathname.endsWith("/manifest.json")).length, 0);
});

test("never follows a configured URL outside its allowed origin", async () => {
  const h = harness(undefined, { ANISYNC_MANIFEST_URL: "https://elsewhere.example/abc/manifest.json" });
  const result = await h.request(`/${key}/manifest.json`);
  assert.equal(result.status, 200);
  assert.deepEqual(h.calls.map(({ url }) => url.hostname), ["aio.example"]);
  assert.equal(JSON.stringify(h.diagnostics).includes("elsewhere"), false);
});

test("does not advertise unavailable or unconfigured providers", async () => {
  const h = harness((url) => url.hostname === "aio.example" ? new Response(null, { status: 429 }) : { ...ani, catalogs: [], resources: ["subtitles"] });
  const result = await h.request(`/${key}/manifest.json`);
  assert.equal(result.status, 503);
  assert.equal(h.calls.length, 2);
});

test("admits only explicitly selected AniSync watchlists", async () => {
  const h = harness(undefined, { ANISYNC_WATCHLIST_CATALOGS: "combined_watching" });
  const response = await h.request(`/${key}/manifest.json`);
  const manifest = await response.json();
  assert.ok(manifest.catalogs.some(({ id }) => id === "ani.anime.combined_watching"));
  assert.equal(response.headers.get("cache-control"), "private, no-store");
});

test("keeps duplicate catalog IDs distinct across types", async () => {
  const h = harness((url) => url.hostname === "aio.example" ? {
    ...aio,
    catalogs: ["movie", "series"].map((type) => ({ id: "tmdb.trending", type, name: "Trending" })),
  } : undefined);
  const response = await h.request(`/${key}/manifest.json`);
  const { catalogs } = await response.json();
  assert.deepEqual(catalogs.slice(0, 2).map(({ id }) => id), ["aio.movie.tmdb.trending", "aio.series.tmdb.trending"]);
});

test("caps bytes while reading a success without a content length", async () => {
  let cancelled = false;
  const stream = new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(512 * 1024)); },
    cancel() { cancelled = true; },
  });
  const h = harness((url) => url.pathname.includes("/catalog/") ? new Response(stream, {
    headers: { "content-type": "application/json" },
  }) : undefined);
  const response = await h.request(`/${key}/catalog/series/aio.series.search.series/search=Bleach.json`);
  assert.equal(response.status, 502);
  assert.equal(cancelled, true);
  assert.deepEqual(h.diagnostics, [{ provider: "aio", resource: "catalog", reason: "oversize" }]);
});

const publicInput = {
  primary: "https://aio.example/stremio/primary-profile/manifest.json",
  backup: "https://aio.example/stremio/backup-profile/manifest.json",
  anime: "https://ani.example/anime-profile/manifest.json",
};

function publicHarness(respond, overrides = {}) {
  return harness(respond, {
    PUBLIC_SETUP_KEY: "a".repeat(64),
    PUBLIC_AIO_ORIGINS: "https://aio.example",
    PUBLIC_ANI_ORIGINS: "https://ani.example",
    PUBLIC_SETUP_LIMIT: { limit: async () => ({ success: true }) },
    ...overrides,
  });
}

function setup(h, values = publicInput, origin = "http://localhost:8787") {
  return h.request("/api/setup", {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify(values),
  });
}

test("creates a private v2 installation after verifying three configured manifests", async () => {
  const h = publicHarness();
  const result = await setup(h);
  assert.equal(result.status, 201);
  assert.equal(result.headers.get("cache-control"), "private, no-store");
  assert.equal(result.headers.get("access-control-allow-origin"), null);
  const { manifestPath } = await result.json();
  assert.match(manifestPath, /^\/u2\.[\w-]+\/manifest\.json$/);
  for (const url of Object.values(publicInput)) {
    assert.equal(manifestPath.includes(new URL(url).pathname.split("/").at(-2)), false);
  }
  assert.equal(h.calls.length, 3);
  const manifest = await h.request(manifestPath);
  assert.equal(manifest.status, 200);
  assert.equal(h.calls.length, 3);
  assert.deepEqual((await manifest.json()).catalogs.map(({ id }) => id), [
    "aio.series.search.series",
    "ani.anime.anisync_search_series",
    "ani.anime.anisync_search_movies",
  ]);
  const invalid = manifestPath.replace(/u2\.([A-Za-z0-9_-])/, (_, c) => "u2." + (c === "A" ? "B" : "A"));
  assert.notEqual(invalid, manifestPath);
  assert.equal((await h.request(invalid)).status, 404);
});

test("ignores catalog customization overrides, keeps AIO first then AniSync, and honors watchlist opt-in", async () => {
  const aioWithMovies = {
    ...aio,
    catalogs: [
      { type: "movie", id: "tmdb.trending", name: "TMDB Trending" },
      ...aio.catalogs,
    ],
  };
  const h = publicHarness((url) => url.hostname === "aio.example" ? aioWithMovies : undefined);
  const inspected = await h.request("/api/inspect", {
    method: "POST",
    headers: { origin: "http://localhost:8787", "content-type": "application/json" },
    body: JSON.stringify(publicInput),
  });
  assert.equal(inspected.status, 200);
  const inspectBody = await inspected.json();
  assert.equal(inspectBody.providers.primary.version, "4.2.3");
  assert.ok(inspectBody.catalogs.some((c) => c.id === "ani.anime.combined_watching" && c.watchlist === true));
  assert.equal(JSON.stringify(inspectBody).includes("primary-profile"), false);

  const created = await setup(h, {
    ...publicInput,
    prefs: {
      watchlists: true,
      searchRank: false,
      aioAnime: true,
      disabled: ["aio.series.search.series"],
      order: ["ani.anime.combined_watching", "aio.movie.tmdb.trending"],
      labels: { "ani.anime.combined_watching": "My AniList Queue" },
    },
  });
  assert.equal(created.status, 201);
  const { manifestPath } = await created.json();
  const m = await (await h.request(manifestPath)).json();
  assert.deepEqual(m.catalogs.map(({ id, name }) => [id, name]), [
    ["aio.movie.tmdb.trending", "TMDB Trending"],
    ["aio.series.search.series", "Series search"],
    ["ani.anime.anisync_search_series", "Search - Anime Series"],
    ["ani.anime.anisync_search_movies", "Search - Anime Movies"],
    ["ani.anime.combined_watching", "Watchlist"],
  ]);
});

test("supports open public BYO origins while blocking SSRF targets and loopback recursion", async () => {
  const openAio = {
    ...aio,
    catalogs: [{ type: "movie", id: "search.movie", name: "Movie Search", extra: [{ name: "search", isRequired: true }] }],
  };
  const h = publicHarness((url) => {
    if (url.hostname === "public-aio.org") return openAio;
    if (url.hostname === "backup-aio.net") return openAio;
    if (url.hostname === "anisync.org") return ani;
    return undefined;
  }, {
    PUBLIC_AIO_ORIGINS: "",
    PUBLIC_ANI_ORIGINS: "",
  });

  const validOpen = await setup(h, {
    primary: "https://public-aio.org/stremio/user-profile-1/compressed123/manifest.json",
    backup: "https://backup-aio.net/stremio/user-profile-2/manifest.json",
    anime: "https://anisync.org/anime-user-99/manifest.json",
  });
  assert.equal(validOpen.status, 201);

  for (const badUrl of [
    "https://127.0.0.1/stremio/profile123/manifest.json",
    "https://169.254.169.254/stremio/profile123/manifest.json",
    "https://localhost/stremio/profile123/manifest.json",
    "https://aio.internal/stremio/profile123/manifest.json",
    "https://public-aio.org:8443/stremio/profile123/manifest.json",
    "https://public-aio.org/stremio/profile123/../secret/manifest.json",
    "http://public-aio.org/stremio/profile123/manifest.json",
  ]) {
    const res = await setup(h, {
      primary: badUrl,
      backup: "https://backup-aio.net/stremio/user-profile-2/manifest.json",
      anime: "https://anisync.org/anime-user-99/manifest.json",
    });
    assert.equal(res.status, 400, badUrl);
  }
});

test("ranks exact title matches first on page 1 when searchRank is enabled and leaves skip offsets untouched", async () => {
  const items = [
    { id: "kitsu:11785", type: "series", name: "Onigiri" },
    { id: "kitsu:45249", type: "series", name: "Demon Slayer: Mugen Train Arc" },
    { id: "kitsu:41370", type: "series", name: "Demon Slayer" },
  ];
  const h = publicHarness((url) => url.pathname.includes("/catalog/") ? { metas: [...items, items[2]] } : undefined);
  const { manifestPath } = await (await setup(h, publicInput)).json();
  const page1 = await (await h.request(manifestPath.replace("manifest.json", "catalog/anime/ani.anime.anisync_search_series/search=Demon%20Slayer.json"))).json();
  assert.deepEqual(page1.metas.map(({ id }) => id), ["kitsu:41370", "kitsu:45249", "kitsu:11785"]);

  const page2 = await (await h.request(manifestPath.replace("manifest.json", "catalog/anime/ani.anime.anisync_search_series/search=Demon%20Slayer&skip=20.json"))).json();
  assert.deepEqual(page2.metas.map(({ id }) => id), ["kitsu:11785", "kitsu:45249", "kitsu:41370"]);
});

test("rejects duplicate normalized backup links and unapproved hosts before fetching", async () => {
  const h = publicHarness();
  const duplicate = await setup(h, { ...publicInput, backup: publicInput.primary.replace("aio.example", "AIO.EXAMPLE:443") });
  assert.equal(duplicate.status, 400);
  assert.equal((await duplicate.json()).field, "backup");
  const unapproved = await setup(h, { ...publicInput, anime: "https://unapproved.example/anime-profile/manifest.json" });
  assert.equal(unapproved.status, 400);
  assert.equal((await unapproved.json()).field, "anime");
  assert.equal(h.calls.length, 0);
});

test("rejects setup-only manifests and identifies the field without echoing a URL", async () => {
  const h = publicHarness((url) => url.hostname === "ani.example" ? {
    ...ani, catalogs: [], resources: ["subtitles"], behaviorHints: { configurationRequired: true },
  } : undefined);
  const result = await setup(h);
  assert.equal(result.status, 422);
  const body = await result.json();
  assert.equal(body.field, "anime");
  assert.equal(body.error, "manifest_needs_configuration");
  assert.equal(JSON.stringify(body).includes("anime-profile"), false);
});

test("blocks cross-origin setup and rate-limited setup before fetching", async () => {
  const h = publicHarness(undefined, { PUBLIC_SETUP_LIMIT: { limit: async () => ({ success: false }) } });
  assert.equal((await setup(h, publicInput, "https://other.example")).status, 403);
  assert.equal((await setup(h)).status, 429);
  assert.equal(h.calls.length, 0);
});

test("recovers an exact IMDb movie and movie catalog from backup when primary fails", async () => {
  const movie = { id: "tt1375666", type: "movie", name: "Inception" };
  const aioWithMovies = {
    ...aio,
    catalogs: [
      { type: "movie", id: "search.movie", name: "Movies", extra: [{ name: "search", isRequired: true }] },
      ...aio.catalogs,
    ],
  };
  const h = publicHarness((url) => {
    if (url.pathname.endsWith("/manifest.json")) return url.hostname === "aio.example" ? aioWithMovies : ani;
    if (url.pathname.includes("primary-profile")) return new Response(null, { status: 503 });
    if (url.pathname.includes("/catalog/")) return { metas: [movie] };
    return { meta: movie };
  });
  const { manifestPath } = await (await setup(h)).json();
  const response = await h.request(manifestPath.replace("manifest.json", "meta/movie/tt1375666.json"));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { meta: { ...movie, description: "[𝗧𝗶𝘁𝗹𝗲: 𝗜𝗻𝗰𝗲𝗽𝘁𝗶𝗼𝗻]" } });
  assert.deepEqual(h.calls.slice(3).map(({ url }) => url.pathname), [
    "/stremio/primary-profile/meta/movie/tt1375666.json",
    "/stremio/backup-profile/meta/movie/tt1375666.json",
  ]);

  const catalogRes = await h.request(manifestPath.replace("manifest.json", "catalog/movie/aio.movie.search.movie/search=Inception.json"));
  assert.equal(catalogRes.status, 200);
  assert.deepEqual(await catalogRes.json(), { metas: [movie] });
});

test("never substitutes unverified episode numbering or a different movie", async () => {
  const h = publicHarness((url) => {
    if (!url.pathname.includes("/meta/")) return;
    if (url.pathname.includes("primary-profile")) return new Response(null, { status: 503 });
    return { meta: { id: "tt0000001", type: "movie", name: "Wrong title" } };
  });
  const { manifestPath } = await (await setup(h)).json();
  const series = await h.request(manifestPath.replace("manifest.json", "meta/series/tt0434665.json"));
  assert.equal(series.status, 503);
  assert.equal(h.calls.filter(({ url }) => url.pathname.includes("backup-profile/meta/")).length, 0);
  const movie = await h.request(manifestPath.replace("manifest.json", "meta/movie/tt1375666.json"));
  assert.equal(movie.status, 503);
  assert.deepEqual(await movie.json(), { meta: {} });
});

test("processes a 1,410-episode anime payload quickly while preserving all exact video IDs", async () => {
  const videos = Array.from({ length: 1410 }, (_, idx) => ({
    id: `kitsu:12:${idx + 1}`,
    season: 1,
    episode: idx + 1,
    title: idx === 50 ? "[Filler] Episode 51" : `Episode ${idx + 1}`,
    thumbnail: `https://cdn.example/op/${idx + 1}.jpg`,
  }));
  const h = harness((url) => url.pathname.includes("/meta/") ? {
    meta: { id: "kitsu:12", type: "series", name: "One Piece", videos },
  } : undefined);
  await h.request(`/${key}/manifest.json`);
  const start = performance.now();
  const res = await h.request(`/${key}/meta/series/kitsu%3A12.json`);
  const elapsed = performance.now() - start;
  assert.equal(res.status, 200);
  const { meta } = await res.json();
  assert.equal(meta.videos.length, 1410);
  assert.equal(meta.videos[50].title, "[Filler] Episode 51");
  assert.equal(meta.videos.at(-1).id, "kitsu:12:1410");
  assert.ok(elapsed < 100, `Unexpectedly slow projection: ${elapsed.toFixed(2)}ms`);
});

test("accepts tmdb-only backup and anime-typed AniSync manifests during BYO setup", async () => {
  const tmdbBackup = {
    id: "com.aio.metadata",
    version: "4.2.3",
    resources: ["catalog", { name: "meta", types: ["movie"], idPrefixes: ["tmdb:"] }],
    types: ["movie"],
    catalogs: [{ type: "movie", id: "tmdb.trending", name: "Trending" }],
  };
  const animeOnlyAni = {
    id: "com.anisync.stremio",
    version: "1.5.3",
    resources: ["catalog", { name: "meta", types: ["anime"], idPrefixes: ["kitsu:"] }],
    types: ["anime"],
    catalogs: [{ type: "anime", id: "anisync_search", name: "Anime Search", extra: [{ name: "search", isRequired: true }] }],
  };
  const h = publicHarness((url) => {
    if (url.pathname.includes("backup-profile")) return tmdbBackup;
    if (url.hostname === "ani.example") return animeOnlyAni;
    return undefined;
  });
  const res = await setup(h);
  assert.equal(res.status, 201);
  const { manifestPath } = await res.json();
  const manifest = await h.request(manifestPath);
  assert.equal(manifest.status, 200);
});

test("routes long compressed manifest configs and rejects tampered or oversized install tokens", async () => {
  const randomSeg = (len) => {
    const bytes = new Uint8Array(Math.ceil((len * 3) / 4));
    crypto.getRandomValues(bytes);
    return Buffer.from(bytes).toString("base64url").slice(0, len);
  };
  const h = publicHarness((url) => url.hostname.includes("ani") ? ani : aio, {
    PUBLIC_AIO_ORIGINS: "*",
    PUBLIC_ANI_ORIGINS: "*",
  });
  const primarySeg = `${randomSeg(700)}/${randomSeg(700)}`;
  const res = await setup(h, {
    primary: `https://public-aio.org/stremio/${primarySeg}/manifest.json`,
    backup: `https://backup-aio.net/stremio/${randomSeg(700)}/${randomSeg(700)}/manifest.json`,
    anime: `https://anisync.org/${randomSeg(980)}/manifest.json`,
    prefs: { watchlists: true },
  });
  assert.equal(res.status, 201);
  const { manifestPath } = await res.json();
  assert.ok(manifestPath.length > 3600 && manifestPath.length < 7700, `Unexpected token length ${manifestPath.length}`);
  assert.equal((await h.request(manifestPath)).status, 200);

  // Flip both an interior GCM tag character and the trailing char to reject any tampered or non-canonical token
  const token = manifestPath.split("/")[1];
  const tagIdx = token.length - 6;
  const flippedTagChar = token[tagIdx] === "A" ? "B" : "A";
  const tamperedTag = `/${token.slice(0, tagIdx)}${flippedTagChar}${token.slice(tagIdx + 1)}/manifest.json`;
  const tamperedEndChar = token.at(-1) === "A" ? "B" : "A";
  const tamperedEnd = `/${token.slice(0, -1)}${tamperedEndChar}/manifest.json`;
  for (const tampered of [tamperedTag, tamperedEnd]) {
    const tamperedRes = await h.request(tampered);
    assert.equal(tamperedRes.status, 404);
    const body = await tamperedRes.text();
    assert.equal(body.includes("primary-uuid"), false);
    assert.equal(body.includes(primarySeg.slice(0, 24)), false);
  }
});

test("deduplicates AIOMetadata catalogs, keeps AIOMetadata before AniSync, and ranks single-tenant exact search titles first", async () => {
  const dupAio = {
    ...aio,
    catalogs: [
      { type: "movie", id: "tmdb.trending", name: "Trending" },
      { type: "movie", id: "tmdb.trending.dup", name: "Trending" },
      { type: "series", id: "tmdb.trending", name: "Trending" },
      { type: "series", id: "search.series", name: "TVDB Search", extra: [{ name: "search", isRequired: true }] },
    ],
  };
  const orderAni = {
    ...ani,
    catalogs: [
      { type: "anime", id: "combined_watching", name: "Watchlist" },
      { type: "anime", id: "anisync_search", name: "Anime Search", extra: [{ name: "search", isRequired: true }] },
      { type: "anime", id: "anisync_schedule", name: "Schedule" },
    ],
  };
  const h = harness((url) => {
    if (url.hostname === "aio.example" && url.pathname.endsWith("/manifest.json")) return dupAio;
    if (url.hostname === "ani.example" && url.pathname.endsWith("/manifest.json")) return orderAni;
    if (url.pathname.includes("/catalog/")) {
      return {
        metas: [
          { id: "tt11737520", type: "series", name: "ONE PIECE (2023)" },
          { id: "tvdb:466748", type: "series", name: "One Piece: Heroines" },
          { id: "tt0388629", type: "series", name: "One Piece" },
        ],
      };
    }
    return undefined;
  }, { ANISYNC_WATCHLIST_CATALOGS: "combined_watching" });

  const manifest = await (await h.request(`/${key}/manifest.json`)).json();
  assert.deepEqual(manifest.catalogs.map(({ id }) => id), [
    "aio.movie.tmdb.trending",
    "aio.series.tmdb.trending",
    "aio.series.search.series",
    "ani.anime.anisync_search_series",
    "ani.anime.anisync_search_movies",
    "ani.anime.anisync_schedule",
    "ani.anime.combined_watching",
  ]);
  const search = await (await h.request(`/${key}/catalog/series/aio.series.search.series/search=One%20Piece.json`)).json();
  assert.equal(search.metas[0].id, "tt0388629");
});

test("trims unannounced far-future anime placeholder episodes to total released plus 1 upcoming/TBA slot", async () => {
  const day = 24 * 3600_000;
  const nowMs = Date.parse("2026-12-12T10:00:00Z");
  const realVideos = Array.from({ length: 20 }, (_, i) => ({
    id: `kitsu:210:${i + 1}`,
    season: 1,
    episode: i + 1,
    title: `Case ${i + 1}`,
    released: new Date(nowMs - (25 - i) * day).toISOString(),
  }));
  // Multiple future episodes (21 & 22 named/announced) + generic unannounced placeholders beyond
  const upcomingAnnounced = [
    {
      id: "kitsu:210:21",
      season: 1,
      episode: 21,
      title: "Murder on Misohito Island",
      released: new Date(nowMs + 7 * day).toISOString(),
    },
    {
      id: "kitsu:210:22",
      season: 1,
      episode: 22,
      title: "Part Three - Resolution",
      released: new Date(nowMs + 14 * day).toISOString(),
    },
  ];
  const futurePlaceholders = Array.from({ length: 30 }, (_, i) => ({
    id: `kitsu:210:${23 + i}`,
    season: 1,
    episode: 23 + i,
    title: `Episode ${23 + i}`,
    released: null,
  }));
  const fullVideos = [...realVideos, ...upcomingAnnounced, ...futurePlaceholders];

  const h = createGateway((url) => Promise.resolve(Response.json(
    url.pathname.endsWith("/manifest.json")
      ? (url.hostname === "ani.example" ? ani : aio)
      : { meta: { id: "kitsu:210", type: "series", name: "Detective Conan", status: "current", videos: fullVideos } },
  )), () => undefined, () => nowMs);

  const res = await h.fetch(new Request(`http://localhost:8787/${key}/meta/series/kitsu%3A210.json`), env);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("cache-control") ?? "", /^private, max-age=\d+, stale-while-revalidate=\d+$/);
  const { meta } = await res.json();
  // Keeps exactly 20 aired + 1 next upcoming/TBA slot = 21 (blocks leaking 22 & 23..52)
  assert.equal(meta.videos.length, 21);
  assert.equal(meta.videos.at(-2).id, "kitsu:210:20");
  assert.equal(meta.videos.at(-1).id, "kitsu:210:21");
});

test("trims short-cour (<25 ep) ongoing anime placeholders to total released + 1 TBA", async () => {
  const day = 24 * 3600_000;
  const nowMs = Date.parse("2026-12-12T10:00:00Z");
  const videos = [
    ...Array.from({ length: 10 }, (_, i) => ({
      id: `kitsu:50990:${i + 1}`,
      season: 1,
      episode: i + 1,
      title: `Released Ep ${i + 1}`,
      overview: "Real aired episode.",
      released: new Date(nowMs - (10 - i) * 7 * day).toISOString(),
    })),
    ...Array.from({ length: 13 }, (_, i) => ({
      id: `kitsu:50990:${11 + i}`,
      season: 1,
      episode: 11 + i,
      title: `Episode ${11 + i}`,
      released: i < 2 ? new Date(nowMs + (2 + i * 7) * day).toISOString() : null,
    })),
  ];

  const h = createGateway((url) => Promise.resolve(Response.json(
    url.pathname.endsWith("/manifest.json")
      ? (url.hostname === "ani.example" ? ani : aio)
      : { meta: { id: "kitsu:50990", type: "series", name: "I'm Dating a Dark Summoner", status: "current", videos } },
  )), () => undefined, () => nowMs);

  const res = await h.fetch(new Request(`http://localhost:8787/${key}/meta/anime/kitsu%3A50990.json`), env);
  assert.equal(res.status, 200);
  const { meta } = await res.json();
  assert.equal(meta.videos.length, 11);
  assert.equal(meta.videos.at(-1).id, "kitsu:50990:11");
});

test("keeps detailed announced episodes and prunes generic future placeholders uniformly for anime and series", () => {
  const date = Date.parse("2026-12-12T10:00:00Z");
  const fixture = (id) => ({
    id, type: "series", name: "Fixture series",
    videos: [
      { id: `${id}:1`, title: "Aired", released: "2026-12-10" },
      { id: `${id}:2`, title: "First announcement", released: "2026-12-19", overview: "A real synopsis" },
      { id: `${id}:3`, title: "Second announcement", released: "2026-12-26", overview: "Another synopsis" },
      { id: `${id}:4`, title: "Episode 4", released: "2027-01-02" },
      { id: `${id}:5`, title: "Episode 5", released: "2027-01-09", isFiller: true },
    ],
  });
  const project = (id) => titleEntry(fixture(id), () => true, true, date).videos.map((v) => v.id);
  assert.deepEqual(project("kitsu:42"), ["kitsu:42:1", "kitsu:42:2", "kitsu:42:3"]);
  assert.deepEqual(project("tt1234567"), ["tt1234567:1", "tt1234567:2", "tt1234567:3"]);
});

test("trims UTC-shifted future TV series placeholders to aired + 1 TBA, strips placeholder thumbnails, and preserves completed series", () => {
  const nowMs = Date.parse("2026-12-16T08:50:00.000Z");
  // Ongoing TV series whose IST-midnight releases shift into 18:30:00.000Z on the prior UTC date
  // plus AIOMetadata placeholder episode thumbnails.
  const ongoingSeries = {
    id: "tt41496092",
    type: "series",
    name: "Ongoing UTC-Shifted Series",
    videos: [
      ...Array.from({ length: 12 }, (_, i) => ({
        id: `tt41496092:1:${i + 1}`,
        season: 1,
        episode: i + 1,
        title: `Real Ep ${i + 1}`,
        released: `2026-12-${String(4 + i).padStart(2, "0")}T18:30:00.000Z`,
        thumbnail: "https://aiometadata.stremio.ru/missing_thumbnail.png",
      })),
      ...Array.from({ length: 4 }, (_, i) => ({
        id: `tt41496092:1:${13 + i}`,
        season: 1,
        episode: 13 + i,
        title: `Episode ${13 + i}`,
        released: "2026-12-16T18:30:00.000Z",
        thumbnail: "https://image.tmdb.org/t/p/original/missing_thumbnail.png",
      })),
    ],
  };
  const projectedOngoing = titleEntry(ongoingSeries, () => true, true, nowMs);
  assert.equal(projectedOngoing.videos.length, 13);
  assert.equal(projectedOngoing.videos.at(-1).id, "tt41496092:1:13");
  assert.equal(projectedOngoing.videos.every((v) => v.thumbnail === undefined), true);

  // Completed series (no upcoming or trailing placeholders) never invents a TBA slot and keeps real thumbnails
  const completedSeries = {
    id: "tt7654321",
    type: "series",
    name: "Completed Series",
    videos: Array.from({ length: 8 }, (_, i) => ({
      id: `tt7654321:1:${i + 1}`,
      season: 1,
      episode: i + 1,
      title: `Episode ${i + 1}`,
      released: `2025-11-${String(1 + i).padStart(2, "0")}T18:30:00.000Z`,
      thumbnail: `https://image.tmdb.org/t/p/original/still-${i + 1}.jpg`,
    })),
  };
  const projectedCompleted = titleEntry(completedSeries, () => true, true, nowMs);
  assert.equal(projectedCompleted.videos.length, 8);
  assert.equal(projectedCompleted.videos[0].thumbnail, "https://image.tmdb.org/t/p/w500/still-1.jpg");

  // Old (>365 days) completed series with undated trailing episodes is preserved without false pruning
  const oldSeries = {
    id: "tt1112223",
    type: "series",
    name: "Old Completed Series",
    videos: [
      ...Array.from({ length: 6 }, (_, i) => ({
        id: `tt1112223:1:${i + 1}`,
        season: 1,
        episode: i + 1,
        title: `Chapter ${i + 1}`,
        released: `2020-05-0${i + 1}`,
      })),
      ...Array.from({ length: 5 }, (_, i) => ({
        id: `tt1112223:1:${7 + i}`,
        season: 1,
        episode: 7 + i,
        title: `Episode ${7 + i}`,
        released: null,
      })),
    ],
  };
  assert.equal(titleEntry(oldSeries, () => true, true, nowMs).videos.length, 11);
});

test("only positively matched episodes can override annotations and native anime aliases agree", () => {
  const projected = titleEntry({
    id: "kitsu:42", type: "series", name: "Fixture anime", kitsuId: 99, _kitsuId: 42, ids: { kitsu: 101 },
    videos: [
      { id: "kitsu:42:1", title: "Native episode" },
      { id: "kitsu:42:1", title: "Native episode", isFiller: true },
    ],
  }, () => true, true);
  assert.equal(projected.kitsuId, undefined);
  assert.equal(projected.ids.kitsu, 42);
  assert.equal(applyKitsuAnnotations(projected.videos, "kitsu:42:", { "kitsu:42:99": "Mixed" }, true), false);
  assert.equal(projected.videos[0].title, "[Filler] Native episode");
  assert.equal(applyKitsuAnnotations(projected.videos, "kitsu:42:", { "kitsu:42:1": "Mixed" }, true), true);
  assert.equal(projected.videos[0].title, "[Mixed] Native episode");
});

test("never caches empty pre-midnight search misses and refreshes across UTC midnight rollover with SWR waitUntil", async () => {
  let clock = Date.parse("2026-12-07T23:59:30Z");
  let upstreamCount = 0;
  let releasedAtMidnight = false;
  const waited = [];
  const ctx = { waitUntil(p) { waited.push(p); }, passThroughOnException() {} };

  const h = createGateway((url) => {
    if (url.pathname.endsWith("/manifest.json")) {
      return Promise.resolve(Response.json(url.hostname === "ani.example" ? ani : aio));
    }
    upstreamCount++;
    const catalogHit = url.pathname.includes("search=MidnightMovie")
      ? (releasedAtMidnight ? [{ id: "tt9999999", type: "series", name: "MidnightMovie" }] : [])
      : [{ id: "tt1375666", type: "series", name: "Inception" }];
    return Promise.resolve(Response.json({ metas: catalogHit }));
  }, () => undefined, () => clock);

  const searchPath = `http://localhost:8787/${key}/catalog/series/aio.series.search.series/search=MidnightMovie.json`;
  const miss = await h.fetch(new Request(searchPath), env, ctx);
  assert.equal(miss.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await miss.json(), { metas: [] });
  const callsAfterMiss = upstreamCount;

  // At 00:00:01Z after midnight, empty miss was NOT cached so live search finds the new movie
  clock = Date.parse("2026-12-08T00:00:01Z");
  releasedAtMidnight = true;
  const hit = await h.fetch(new Request(searchPath), env, ctx);
  assert.equal(upstreamCount, callsAfterMiss + 1);
  assert.match(hit.headers.get("cache-control") ?? "", /^private, max-age=30/);
  assert.equal((await hit.json()).metas[0].id, "tt9999999");

  // Repeat at 00:00:15Z hits isolate cache with 0 extra upstream fetches
  clock = Date.parse("2026-12-08T00:00:15Z");
  await h.fetch(new Request(searchPath), env, ctx);
  assert.equal(upstreamCount, callsAfterMiss + 1);

  // Stale window at 00:01:20Z serves fast + queues background ctx.waitUntil refresh
  clock = Date.parse("2026-12-08T00:01:20Z");
  await h.fetch(new Request(searchPath), env, ctx);
  assert.equal(waited.length > 0, true);
  await Promise.all(waited);
  assert.equal(upstreamCount, callsAfterMiss + 2);

  // Next UTC midnight rollover invalidates stale entries immediately even inside stale window
  clock = Date.parse("2026-12-09T00:00:01Z");
  await h.fetch(new Request(searchPath), env, ctx);
  assert.equal(upstreamCount, callsAfterMiss + 3);
});

test("uses AIOMETADATA_BACKUP_ORIGIN for cross-host single-tenant movie failover while locking series", async () => {
  const movie = { id: "tt1375666", type: "movie", name: "Inception" };
  const aioMovieManifest = {
    ...aio,
    catalogs: [{ type: "movie", id: "search.movie", name: "Movies", extra: [{ name: "search", isRequired: true }] }, ...aio.catalogs],
  };
  const backupCalls = [];
  const h = createGateway((url) => {
    if (url.hostname === "backup-aio.example") {
      backupCalls.push(url.pathname);
      if (url.pathname.endsWith("/manifest.json")) return Promise.resolve(Response.json(aioMovieManifest));
      if (url.pathname.includes("/meta/movie/tt1375666.json")) return Promise.resolve(Response.json({ meta: movie }));
      if (url.pathname.includes("/catalog/movie/")) return Promise.resolve(Response.json({ metas: [movie] }));
    }
    if (url.hostname === "aio.example") return Promise.resolve(new Response(null, { status: 503 }));
    return Promise.resolve(Response.json(ani));
  }, () => undefined);

  const singleTenantEnv = {
    ...env,
    AIOMETADATA_BACKUP_MANIFEST_URL: "https://backup-aio.example/stremio/backup-profile/manifest.json",
    AIOMETADATA_BACKUP_ORIGIN: "https://backup-aio.example",
  };

  // Primary fails completely while AniSync delivers anime -> manifest injects Backup movie catalogs + meta prefixes
  const manifestRes = await h.fetch(new Request(`http://localhost:8787/${key}/manifest.json`), singleTenantEnv);
  assert.equal(manifestRes.status, 200);
  const manifestJson = await manifestRes.json();
  assert.equal(manifestJson.catalogs[0].id, "aio.movie.search.movie");
  assert.equal(manifestJson.catalogs.some((c) => c.id === "ani.anime.anisync_search_movies"), true);
  assert.equal(manifestJson.catalogs.some((c) => c.id === "ani.anime.anisync_search_series"), true);
  assert.equal(manifestJson.meta, undefined);

  // Movie meta & movie catalog recover from backup-aio.example; series meta refuses backup mixing
  const movieMetaRes = await h.fetch(new Request(`http://localhost:8787/${key}/meta/movie/tt1375666.json`), singleTenantEnv);
  assert.equal(movieMetaRes.status, 200);
  assert.deepEqual(await movieMetaRes.json(), { meta: { ...movie, description: "[𝗧𝗶𝘁𝗹𝗲: 𝗜𝗻𝗰𝗲𝗽𝘁𝗶𝗼𝗻]" } });

  const seriesMetaRes = await h.fetch(new Request(`http://localhost:8787/${key}/meta/series/tt0434665.json`), singleTenantEnv);
  assert.equal(seriesMetaRes.status, 503);
  assert.equal(backupCalls.some((p) => p.includes("/meta/series/")), false);

  // Mismatched backup origin is strictly rejected
  const blockedRes = await h.fetch(new Request(`http://localhost:8787/${key}/meta/movie/tt1375666.json`), {
    ...singleTenantEnv,
    AIOMETADATA_BACKUP_ORIGIN: "https://different-host.example",
  });
  assert.equal(blockedRes.status, 503);
});

test("recovers Tomodachi Game on outage only with the exact verified season and episode IDs", { timeout: 12_000 }, async () => {
  const title = { id: "tt15830678", type: "series", name: "Tomodachi Game" };
  const videos = Array.from({ length: 12 }, (_, index) => ({
    id: `kitsu:45401:${index + 1}`, season: 1, episode: index + 1, title: `Episode ${index + 1}`,
  }));
  const fixtureEnv = {
    ...env,
    AIOMETADATA_BACKUP_MANIFEST_URL: "https://backup-aio.example/stremio/backup-profile/manifest.json",
    AIOMETADATA_BACKUP_ORIGIN: "https://backup-aio.example",
  };
  const path = `/${key}/meta/series/${title.id}.json`;
  for (const candidate of [
    { ...title, videos },
    { ...title, videos: videos.slice(0, -1) },
    { ...title, videos: [{ ...videos[0], season: 2 }, ...videos.slice(1)] },
    { ...title, videos: [{ ...videos[0], id: "kitsu:99:1" }, ...videos.slice(1)] },
    { ...title, id: "kitsu:45401", imdb_id: title.id, videos },
  ]) {
    const h = harness((url) => {
      if (url.pathname.endsWith("/manifest.json")) return aio;
      return url.hostname === "aio.example" ? new Response(null, { status: 503 }) : { meta: candidate };
    }, fixtureEnv);
    const response = await h.request(path);
    assert.equal(response.status, candidate.videos === videos && candidate.id === title.id ? 200 : 503);
    if (response.status === 200) {
      assert.deepEqual((await response.json()).meta.videos, videos);
      assert.equal(response.headers.get("cache-control"), "private, max-age=30, stale-while-revalidate=90");
    }
  }
  for (const primaryResult of [{ ...title, videos }, {}]) {
    const h = harness((url) => url.pathname.endsWith("/manifest.json") ? aio : { meta: primaryResult }, fixtureEnv);
    assert.equal((await h.request(path)).status, 200);
    assert.equal(h.calls.some(({url}) => url.hostname === "backup-aio.example"), false);
  }

  const background = [];
  const gateway = createGateway(async (url, { signal }) => {
    if (url.pathname.endsWith("/manifest.json")) return Response.json(aio);
    if (url.hostname === "aio.example") {
      await new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    }
    return Response.json({ meta: { ...title, videos } });
  }, () => undefined);
  const request = () => gateway.fetch(new Request(`https://gw.test${path}`), fixtureEnv, {
    waitUntil: (work) => background.push(work),
  });
  const keepAlive = setInterval(() => {}, 1000);
  try {
    const first = await request();
    assert.ok(first.status === 200 || first.status === 503);
    await Promise.all(background);
    const retry = await request();
    assert.equal(retry.status, 200);
    assert.deepEqual((await retry.json()).meta.videos, videos);
  } finally {
    clearInterval(keepAlive);
  }
});

test("fast-fails to Backup during Primary 429 cooldown, fails over matching catalogs, and recovers when Primary heals", async () => {
  let clock = Date.parse("2026-12-07T18:00:00Z");
  let primaryStatus = 200;
  const aioFull = {
    ...aio,
    catalogs: [
      { type: "movie", id: "search.movie", name: "Movies", extra: [{ name: "search", isRequired: true }] },
      { type: "series", id: "search.series", name: "Series", extra: [{ name: "search", isRequired: true }] },
    ],
  };
  let primaryCalls = 0;
  let backupCalls = 0;
  const diagnostics = [];
  const h = createGateway((url) => {
    if (url.hostname === "aio.example") {
      if (url.pathname.endsWith("/manifest.json")) return Promise.resolve(Response.json(aioFull));
      primaryCalls++;
      if (primaryStatus === 429) {
        return Promise.resolve(new Response(null, { status: 429, headers: { "retry-after": "30" } }));
      }
      if (url.pathname.includes("/meta/movie/tt1375666.json")) {
        return Promise.resolve(Response.json({ meta: { id: "tt1375666", type: "movie", name: "Inception (Primary)" } }));
      }
      return Promise.resolve(Response.json({ metas: [{ id: "tt0903747", type: "series", name: "Breaking Bad" }] }));
    }
    if (url.hostname === "backup-aio.example") {
      backupCalls++;
      if (url.pathname.endsWith("/manifest.json")) return Promise.resolve(Response.json(aioFull));
      if (url.pathname.includes("/meta/movie/tt1375666.json")) {
        return Promise.resolve(Response.json({ meta: { id: "tt1375666", type: "movie", name: "Inception (Backup)" } }));
      }
      if (url.pathname.includes("/catalog/movie/")) {
        return Promise.resolve(Response.json({ metas: [{ id: "tt1375666", type: "movie", name: "Inception" }] }));
      }
      if (url.pathname.includes("/catalog/series/")) {
        return Promise.resolve(Response.json({ metas: [{ id: "tt0903747", type: "series", name: "Breaking Bad" }] }));
      }
    }
    return Promise.resolve(Response.json(ani));
  }, (event) => diagnostics.push(event), () => clock);

  const testEnv = {
    ...env,
    AIOMETADATA_BACKUP_MANIFEST_URL: "https://backup-aio.example/stremio/backup-profile/manifest.json",
    AIOMETADATA_BACKUP_ORIGIN: "https://backup-aio.example",
  };

  // Warm Primary manifest capabilities before rate limit starts
  assert.equal((await h.fetch(new Request(`http://localhost:8787/${key}/manifest.json`), testEnv)).status, 200);

  // Primary starts returning 429 Retry-After: 30
  primaryStatus = 429;
  const movieRes = await h.fetch(new Request(`http://localhost:8787/${key}/meta/movie/tt1375666.json`), testEnv);
  assert.equal(movieRes.status, 200);
  assert.equal((await movieRes.json()).meta.name, "Inception (Backup)");
  assert.equal(movieRes.headers.get("cache-control"), "private, max-age=30, stale-while-revalidate=90");
  const primaryCallsAtCooldown = primaryCalls;

  // During 30s cooldown, movie & series catalogs fast-failover to Backup with 0 extra hits against rate-limited Primary
  const catMovie = await h.fetch(new Request(`http://localhost:8787/${key}/catalog/movie/aio.movie.search.movie/search=Inception.json`), testEnv);
  const catSeries = await h.fetch(new Request(`http://localhost:8787/${key}/catalog/series/aio.series.search.series/search=Breaking.json`), testEnv);
  assert.equal(catMovie.status, 200);
  assert.equal(catSeries.status, 200);
  assert.equal((await catSeries.json()).metas[0].id, "tt0903747");
  assert.equal(primaryCalls, primaryCallsAtCooldown);
  assert.equal(backupCalls >= 3, true);
  assert.ok(diagnostics.some((d) => d.provider === "aio" && d.reason === "rate_limited"));

  // After 30s cooldown & 90s failover stale window expire, Primary recovers and serves again
  primaryStatus = 200;
  clock += 95_000;
  const recovered = await h.fetch(new Request(`http://localhost:8787/${key}/meta/movie/tt1375666.json`), testEnv);
  assert.equal(recovered.status, 200);
  assert.equal((await recovered.json()).meta.name, "Inception (Primary)");
  assert.equal(primaryCalls, primaryCallsAtCooldown + 1);
});

test("reports AIOMetadata setup parity cleanly without leaking URLs and hardens API security headers", async () => {
  const identical = publicHarness();
  const okRes = await setup(identical);
  assert.equal(okRes.status, 201);
  assert.equal(okRes.headers.get("x-frame-options"), "DENY");
  assert.equal(okRes.headers.get("x-content-type-options"), "nosniff");
  assert.equal(okRes.headers.get("referrer-policy"), "no-referrer");
  assert.equal(okRes.headers.get("access-control-allow-origin"), null);
  const okBody = await okRes.json();
  assert.deepEqual(okBody.summary.aioParity, {
    exactMatch: true,
    primaryCatalogs: 1,
    backupCatalogs: 1,
    matchedCatalogs: 1,
    missingCatalogs: 0,
    missingMoviePrefixes: [],
    extraMoviePrefixes: [],
  });

  const mismatchedBackup = {
    id: "com.aio.metadata",
    version: "4.2.3",
    resources: ["catalog", { name: "meta", types: ["movie"], idPrefixes: ["tmdb:"] }],
    types: ["movie"],
    catalogs: [{ type: "movie", id: "different.list", name: "Secret Custom Name" }],
  };
  const mismatch = publicHarness((url) => url.pathname.includes("backup-profile") ? mismatchedBackup : undefined);
  const mismatchRes = await setup(mismatch);
  assert.equal(mismatchRes.status, 201);
  const mismatchText = await mismatchRes.text();
  assert.equal(mismatchText.includes("Secret Custom Name"), false);
  assert.equal(mismatchText.includes("backup-profile"), false);
  const mismatchBody = JSON.parse(mismatchText);
  assert.equal(mismatchBody.summary.aioParity.exactMatch, false);
  assert.equal(mismatchBody.summary.aioParity.matchedCatalogs, 0);
  assert.equal(mismatchBody.summary.aioParity.missingCatalogs, 1);
  assert.deepEqual(mismatchBody.summary.aioParity.missingMoviePrefixes, ["tt", "tvdb:"]);
});

test("skips speculative anime mapping after the validated metadata supplies the TMDB ID", async () => {
  const calls = [];
  const meta = { ...native, releaseInfo: "2004-2012", tmdbId: 30984 };
  const gateway = createGateway(async (input) => {
    const url = new URL(input);
    calls.push(url.pathname);
    if (url.pathname.endsWith("/manifest.json")) return Response.json(url.hostname === "ani.example" ? ani : aio);
    if (url.hostname === "ani.example" && url.pathname.endsWith("/kitsu%3A244.json")) {
      return Response.json({ meta });
    }
    if (url.hostname === "kitsu.app" && url.pathname === "/api/edge/anime/244") {
      // AniSync's native response can arrive while Kitsu's mapping request is still running.
      await new Promise((resolve) => setTimeout(resolve, 30));
      return Response.json({
        data: { attributes: { subtype: "tv", startDate: "2004-10-05", episodeLength: 24 } },
        included: [{ type: "mappings", attributes: { externalSite: "thetvdb/series", externalId: "74796" } }],
      });
    }
    if (url.pathname === "/3/find/74796") return Response.json({ tv_results: [{ id: 30984 }] });
    if (url.pathname === "/3/tv/30984") {
      return Response.json({
        id: 30984,
        first_air_date: "2004-10-05",
        episode_run_time: [24],
        origin_country: ["JP"],
        original_language: "ja",
        external_ids: { imdb_id: "tt0434665", tvdb_id: 74796 },
      });
    }
    return Response.json({}, { status: 404 });
  });
  const request = new Request(`https://gw.test/${key}/meta/series/kitsu%3A244.json`);
  const response = await gateway.fetch(request, { ...env, TMDB_API_KEY: "tmdb-test-key" });
  assert.equal(response.status, 200);
  const result = (await response.json()).meta;
  assert.deepEqual(result.videos.map((video) => video.id), meta.videos.map((video) => video.id));
  assert.equal(result.imdb_id, "tt0434665");
  assert.equal(result.runtime, "24min");
  assert.equal(result.poster, meta.poster);
  assert.equal(calls.filter((path) => path === "/api/edge/anime/244").length, 1);
  assert.equal(calls.filter((path) => path === "/3/tv/30984").length, 1);
  assert.ok(!calls.includes("/3/find/74796"));
});

test("enriches verified Kitsu titles for Nuvio Mobile/TV/Desktop/Web while blocking split-cour mismatches and key leaks", async () => {
  const sampleTmdbKey = "tmdb-secret-value-xyz";
  const sampleMdbKey = "mdblist-secret-value-xyz";
  const tybw = {
    id: "kitsu:43078",
    type: "series",
    name: "BLEACH: Thousand-Year Blood War",
    poster: "https://media.kitsu.app/tybw-poster.jpg",
    background: "https://media.kitsu.app/tybw-bg.jpg",
    logo: "https://media.kitsu.app/tybw-logo.png",
    releaseInfo: "2022",
    videos: [{ id: "kitsu:43078:1", season: 1, episode: 1, title: "The Blood Warfare", released: "2022-10-10T00:00:00Z" }],
  };
  const h = harness((url) => {
    if (url.hostname === "ani.example" && url.pathname.includes("kitsu%3A244")) {
      return { meta: { ...native, releaseInfo: "2004-2012" } };
    }
    if (url.hostname === "ani.example" && url.pathname.includes("kitsu%3A43078")) return { meta: tybw };
    if (url.hostname === "ani.example" && url.pathname.includes("kitsu%3A684")) {
      return {
        meta: {
          id: "kitsu:684",
          type: "series",
          name: "Bleach: Memories in the Rain",
          poster: "https://media.kitsu.app/ova684.jpg",
          releaseInfo: "2005",
          videos: [{ id: "kitsu:684:1", season: 1, episode: 1, title: "Episode 1", released: "2005-06-12T00:00:00Z" }],
        },
      };
    }
    if (url.hostname === "aio.example" && url.pathname.includes("tt0434665")) {
      return {
        meta: {
          ...imdb,
          _tmdbId: "30984",
          app_extras: { certification: "PG" },
        },
      };
    }
    if (url.hostname === "kitsu.app" && url.pathname === "/api/edge/anime/244") {
      return {
        data: {
          attributes: { subtype: "tv", startDate: "2004-10-05", episodeLength: 24, status: "finished", ageRating: "PG" },
        },
        included: [
          { type: "mappings", attributes: { externalSite: "myanimelist/anime", externalId: "269" } },
          { type: "mappings", attributes: { externalSite: "thetvdb/series", externalId: "74796" } },
          { type: "mappings", attributes: { externalSite: "anilist/anime", externalId: "269" } },
        ],
      };
    }
    if (url.hostname === "kitsu.app" && url.pathname === "/api/edge/anime/43078") {
      return {
        data: {
          attributes: { subtype: "tv", startDate: "2022-10-10", episodeLength: 24, status: "finished", ageRating: "R", youtubeVideoId: "fzR82oXbjnY" },
        },
        included: [
          { type: "mappings", attributes: { externalSite: "myanimelist/anime", externalId: "41467" } },
          { type: "mappings", attributes: { externalSite: "anilist/anime", externalId: "116674" } },
        ],
      };
    }
    if (url.hostname === "kitsu.app" && url.pathname === "/api/edge/anime/684") {
      return {
        data: {
          attributes: { subtype: "special", startDate: "2005-06-12", episodeLength: 29, status: "finished", ageRating: "PG" },
        },
        included: [
          { type: "mappings", attributes: { externalSite: "myanimelist/anime", externalId: "762" } },
        ],
      };
    }
    if (url.hostname === "kitsu.app" && url.pathname === "/api/edge/anime/684/media-relationships") {
      return {
        data: [
          {
            type: "mediaRelationships",
            attributes: { role: "parent_story" },
            relationships: { destination: { data: { type: "anime", id: "244" } } },
          },
        ],
      };
    }
    if (url.hostname === "api.mdblist.com" && url.pathname === "/mal/show/269") {
      return { ids: { imdb: "tt0434665", tmdb: 30984, tvdb: 74796 } };
    }
    if (url.hostname === "api.mdblist.com" && url.pathname === "/mal/show/41467") {
      return { ids: { imdb: "tt0434665", tmdb: 30984, tvdb: 74796 } };
    }
    if (url.hostname === "api.themoviedb.org" && url.pathname === "/3/tv/30984") {
      return {
        id: 30984,
        first_air_date: "2004-10-05",
        episode_run_time: [24],
        status: "Ended",
        origin_country: ["JP"],
        original_language: "ja",
        vote_average: 8.4,
        external_ids: { imdb_id: "tt0434665", tvdb_id: 74796 },
        content_ratings: { results: [{ iso_3166_1: "US", rating: "TV-MA" }] },
        seasons: [
          { season_number: 0, air_date: "2004-12-18" },
          { season_number: 1, air_date: "2004-10-05" },
          { season_number: 2, air_date: "2022-10-11" },
        ],
        videos: { results: [{ site: "YouTube", type: "Trailer", official: true, key: "oZ67d9XSjFs" }] },
        credits: {
          cast: [{ id: 81856, name: "Masakazu Morita", character: "Ichigo Kurosaki (voice)", profile_path: "/morita.jpg" }],
          crew: [{ id: 1001, name: "Noriyuki Abe", job: "Director" }, { id: 1002, name: "Masashi Sogo", department: "Writing", job: "Series Composition" }],
        },
      };
    }
    if (url.hostname === "api.themoviedb.org" && url.pathname === "/3/tv/30984/season/2") {
      return {
        credits: {
          cast: [{ id: 81856, name: "Masakazu Morita", character: "Ichigo Kurosaki (voice)", profile_path: "/morita-s2.jpg" }],
          crew: [{ id: 1003, name: "Tomohisa Taguchi", job: "Director" }],
        },
        videos: { results: [{ site: "YouTube", type: "Trailer", official: true, key: "s2fallback99" }] },
      };
    }
    if (url.hostname === "api.themoviedb.org" && url.pathname === "/3/tv/30984/season/0") {
      return {
        credits: {
          cast: [{ id: 81857, name: "Fumiko Orikasa", character: "Rukia Kuchiki (voice)", profile_path: "/orikasa.jpg" }],
          crew: [],
        },
      };
    }
    return undefined;
  }, {
    TMDB_API_KEY: sampleTmdbKey,
    MDBLIST_API_KEY: sampleMdbKey,
  });

  // 1. Kitsu 244 (Bleach 2004) gets verified IMDb/TMDB cross-IDs + fallback Nuvio metadata while keeping Kitsu artwork & fillers
  const kitsuRes = await h.request(`/${key}/meta/series/kitsu%3A244.json`);
  assert.equal(kitsuRes.status, 200);
  const kitsuText = await kitsuRes.text();
  assert.equal(kitsuText.includes(sampleTmdbKey), false);
  assert.equal(kitsuText.includes(sampleMdbKey), false);
  const kitsuMeta = JSON.parse(kitsuText).meta;
  assert.equal(kitsuMeta.id, "kitsu:244");
  assert.equal(kitsuMeta.imdb_id, "tt0434665");
  assert.equal(kitsuMeta.tmdbId, 30984);
  assert.equal(kitsuMeta.malId, 269);
  assert.equal(kitsuMeta.ids.imdb, "tt0434665");
  assert.equal(kitsuMeta.ids.tmdb, 30984);
  assert.equal(kitsuMeta.poster, native.poster);
  assert.equal(kitsuMeta.background, native.background);
  assert.equal(kitsuMeta.runtime, "24min");
  assert.equal(kitsuMeta.status, "Ended");
  assert.equal(kitsuMeta.country, "JP");
  assert.equal(kitsuMeta.language, "ja");
  assert.equal(kitsuMeta.app_extras.certification, "TV-MA");
  assert.equal(kitsuMeta.app_extras.cast[0].name, "Masakazu Morita");
  assert.equal(kitsuMeta.app_extras.cast[0].photo, "https://image.tmdb.org/t/p/w500/morita.jpg");
  assert.deepEqual(kitsuMeta.writer, ["Masashi Sogo"]);
  assert.deepEqual(kitsuMeta.trailers, [{ source: "oZ67d9XSjFs", type: "Trailer" }]);
  assert.equal(kitsuMeta.videos[0].id, "kitsu:244:64");
  assert.equal(kitsuMeta.videos[0].title, "[Filler] Example label");

  // 2. Kitsu 43078 (TYBW 2022) blocks parent tt0434665 / tmdb:30984 collision while supplying non-colliding display metadata
  const tybwRes = await h.request(`/${key}/meta/series/kitsu%3A43078.json`);
  assert.equal(tybwRes.status, 200);
  const tybwMeta = (await tybwRes.json()).meta;
  assert.equal(tybwMeta.id, "kitsu:43078");
  assert.equal(tybwMeta.imdb_id, undefined);
  assert.equal(tybwMeta.tmdbId, undefined);
  assert.equal(tybwMeta.malId, 41467);
  assert.equal(tybwMeta.ids.kitsu, 43078);
  assert.equal(tybwMeta.ids.anilist, 116674);
  assert.equal(tybwMeta.poster, tybw.poster);
  assert.equal(tybwMeta.runtime, "24min");
  assert.equal(tybwMeta.status, "Ended");
  assert.equal(tybwMeta.country, "JP");
  assert.equal(tybwMeta.language, "ja");
  assert.equal(tybwMeta.app_extras.certification, "R");
  assert.equal(tybwMeta.app_extras.cast[0].name, "Masakazu Morita");
  assert.equal(tybwMeta.app_extras.cast[0].photo, "https://image.tmdb.org/t/p/w500/morita-s2.jpg");
  assert.deepEqual(tybwMeta.director, ["Tomohisa Taguchi"]);
  assert.deepEqual(tybwMeta.trailers, [{ source: "fzR82oXbjnY", type: "Trailer" }]);

  // 2b. Kitsu 684 (OVA special) walks parent_story without leaking parent tt0434665 / tmdb:30984
  const ovaRes = await h.request(`/${key}/meta/series/kitsu%3A684.json`);
  assert.equal(ovaRes.status, 200);
  const ovaMeta = (await ovaRes.json()).meta;
  assert.equal(ovaMeta.id, "kitsu:684");
  assert.equal(ovaMeta.imdb_id, undefined);
  assert.equal(ovaMeta.tmdbId, undefined);
  assert.equal(ovaMeta.malId, 762);
  assert.equal(ovaMeta.runtime, "29min");
  assert.equal(ovaMeta.status, "Ended");
  assert.equal(ovaMeta.country, "JP");
  assert.equal(ovaMeta.language, "ja");
  assert.equal(ovaMeta.app_extras.certification, "PG");
  assert.equal(ovaMeta.app_extras.cast[0].name, "Fumiko Orikasa");
  assert.equal(ovaMeta.app_extras.cast[0].photo, "https://image.tmdb.org/t/p/w500/orikasa.jpg");

  // 3. Case 1 AIOMetadata (tt0434665) enriches missing voice-cast photos, country, language & trailers while preserving PG cert
  const imdbRes = await h.request(`/${key}/meta/series/tt0434665.json`);
  assert.equal(imdbRes.status, 200);
  const imdbMeta = (await imdbRes.json()).meta;
  assert.equal(imdbMeta.id, "tt0434665");
  assert.equal(imdbMeta.app_extras.certification, "PG");
  assert.equal(imdbMeta.app_extras.cast[0].name, "Masakazu Morita");
  assert.equal(imdbMeta.app_extras.cast[0].photo, "https://image.tmdb.org/t/p/w500/morita.jpg");
  assert.equal(imdbMeta.country, "JP");
  assert.equal(imdbMeta.language, "ja");
  assert.deepEqual(imdbMeta.trailers, [{ source: "oZ67d9XSjFs", type: "Trailer" }]);

  // 4. External enrichment failure never breaks base AniSync metadata response or CORS headers
  const brokenEnrich = harness((url) => {
    if (url.hostname === "ani.example" && url.pathname.includes("kitsu%3A43078")) return { meta: tybw };
    if (url.hostname === "kitsu.app") throw new Error("kitsu network down");
    return undefined;
  }, {
    TMDB_API_KEY: sampleTmdbKey,
    MDBLIST_API_KEY: sampleMdbKey,
  });
  const fallbackRes = await brokenEnrich.request(`/${key}/meta/series/kitsu%3A43078.json`);
  assert.equal(fallbackRes.status, 200);
  assert.equal(fallbackRes.headers.get("access-control-allow-origin"), "*");
  assert.equal((await fallbackRes.json()).meta.id, "kitsu:43078");
});

test("uses aggregate_credits for sparse TV anime cast and movie fallback for OVA films without ID collision", async () => {
  const sampleTmdbKey = "tmdb-secret-value-xyz";
  const sampleMdbKey = "mdblist-secret-value-xyz";
  const h = harness((url) => {
    if (url.hostname === "ani.example" && url.pathname.includes("kitsu%3A42765")) {
      return {
        meta: {
          id: "kitsu:42765",
          type: "series",
          name: "Jujutsu Kaisen",
          poster: "https://media.kitsu.app/jjk.jpg",
          releaseInfo: "2020-2021",
          videos: [{ id: "kitsu:42765:1", season: 1, episode: 1, title: "Ryomen Sukuna", released: "2020-10-03T00:00:00Z" }],
        },
      };
    }
    if (url.hostname === "ani.example" && url.pathname.includes("kitsu%3A785")) {
      return {
        meta: {
          id: "kitsu:785",
          type: "series",
          name: "Angel's Egg",
          poster: "https://media.kitsu.app/egg.jpg",
          releaseInfo: "1985",
          videos: [{ id: "kitsu:785:1", season: 1, episode: 1, title: "Episode 1", released: "1985-12-15T00:00:00Z" }],
        },
      };
    }
    if (url.hostname === "kitsu.app" && url.pathname === "/api/edge/anime/42765") {
      return {
        data: { attributes: { subtype: "tv", startDate: "2020-10-03", episodeLength: 24, status: "current", ageRating: "R" } },
        included: [{ type: "mappings", attributes: { externalSite: "myanimelist/anime", externalId: "40748" } }],
      };
    }
    if (url.hostname === "kitsu.app" && url.pathname === "/api/edge/anime/785") {
      return {
        data: { attributes: { subtype: "ova", startDate: "1985-12-15", episodeLength: 71, status: "finished", ageRating: "PG" } },
        included: [{ type: "mappings", attributes: { externalSite: "myanimelist/anime", externalId: "885" } }],
      };
    }
    if (url.hostname === "kitsu.app" && url.pathname === "/api/edge/anime/785/media-relationships") {
      return { data: [] };
    }
    if (url.hostname === "api.mdblist.com" && url.pathname === "/mal/show/40748") {
      return { ids: { imdb: "tt12343534", tmdb: 95479 } };
    }
    if (url.hostname === "api.mdblist.com" && url.pathname === "/mal/movie/885") {
      return { ids: { imdb: "tt0208502", tmdb: 15916 } };
    }
    if (url.hostname === "api.themoviedb.org" && url.pathname === "/3/tv/95479") {
      return {
        id: 95479,
        first_air_date: "2020-10-03",
        episode_run_time: [24],
        status: "Returning Series",
        origin_country: ["JP"],
        original_language: "ja",
        external_ids: { imdb_id: "tt12343534" },
        credits: { cast: [], crew: [] },
      };
    }
    if (url.hostname === "api.themoviedb.org" && url.pathname === "/3/tv/95479/aggregate_credits") {
      return {
        cast: [
          { id: 1606164, name: "Junya Enoki", profile_path: "/enoki.jpg", roles: [{ character: "Yuji Itadori (voice)" }] },
          { id: 1606165, name: "Yuma Uchida", profile_path: "/uchida.jpg", roles: [{ character: "Megumi Fushiguro (voice)" }] },
        ],
      };
    }
    if (url.hostname === "api.themoviedb.org" && url.pathname === "/3/movie/15916") {
      return {
        id: 15916,
        release_date: "1985-12-15",
        runtime: 71,
        status: "Released",
        origin_country: ["JP"],
        original_language: "ja",
        external_ids: { imdb_id: "tt0208502" },
        videos: { results: [{ site: "YouTube", type: "Trailer", official: true, key: "eggTrailer9" }] },
        credits: {
          cast: [{ id: 1201, name: "Mako Hyodo", character: "Girl (voice)", profile_path: "/hyodo.jpg" }],
          crew: [{ id: 1202, name: "Mamoru Oshii", job: "Director" }],
        },
      };
    }
    return undefined;
  }, {
    TMDB_API_KEY: sampleTmdbKey,
    MDBLIST_API_KEY: sampleMdbKey,
  });

  const jjk = (await (await h.request(`/${key}/meta/series/kitsu%3A42765.json`)).json()).meta;
  assert.equal(jjk.imdb_id, "tt12343534");
  assert.equal(jjk.tmdbId, 95479);
  assert.equal(jjk.app_extras.cast.length, 2);
  assert.equal(jjk.app_extras.cast[0].name, "Junya Enoki");
  assert.equal(jjk.app_extras.cast[0].character, "Yuji Itadori (voice)");
  assert.equal(jjk.app_extras.cast[0].photo, "https://image.tmdb.org/t/p/w500/enoki.jpg");

  const egg = (await (await h.request(`/${key}/meta/series/kitsu%3A785.json`)).json()).meta;
  assert.equal(egg.imdb_id, undefined);
  assert.equal(egg.tmdbId, undefined);
  assert.equal(egg.runtime, "71min");
  assert.equal(egg.country, "JP");
  assert.equal(egg.language, "ja");
  assert.equal(egg.app_extras.cast[0].name, "Mako Hyodo");
  assert.equal(egg.app_extras.cast[0].photo, "https://image.tmdb.org/t/p/w500/hyodo.jpg");
  assert.deepEqual(egg.trailers, [{ source: "eggTrailer9", type: "Trailer" }]);
  assert.equal(h.calls.filter(({ url }) => url.hostname === "api.mdblist.com" && url.pathname === "/mal/show/40748").length, 1);

  // Orphan 0-cast TMDB stub on split sequel rescues real parent cast via tvdb_id while keeping imdb_id/tmdbId omitted
  const orphan = harness((url) => {
    if (url.hostname === "ani.example" && url.pathname.includes("kitsu%3A42422")) {
      return {
        meta: {
          id: "kitsu:42422",
          type: "series",
          name: "Attack on Titan Final Season",
          poster: "https://media.kitsu.app/aot.jpg",
          releaseInfo: "2020-2021",
          videos: [{ id: "kitsu:42422:1", season: 1, episode: 1, title: "The Other Side of the Sea", released: "2020-12-07T00:00:00Z" }],
        },
      };
    }
    if (url.hostname === "kitsu.app" && url.pathname === "/api/edge/anime/42422") {
      return {
        data: { attributes: { subtype: "tv", startDate: "2020-12-07", episodeLength: 23, status: "finished", ageRating: "R" } },
        included: [
          { type: "mappings", attributes: { externalSite: "myanimelist/anime", externalId: "40028" } },
          { type: "mappings", attributes: { externalSite: "thetvdb/series", externalId: "267440" } },
        ],
      };
    }
    if (url.hostname === "api.mdblist.com" && url.pathname === "/mal/show/40028") {
      return { ids: { imdb: "tt2560140", tmdb: 313024 } };
    }
    if (url.hostname === "api.themoviedb.org" && url.pathname === "/3/tv/313024") {
      return { id: 313024, first_air_date: "2023-03-04", origin_country: ["JP"], original_language: "ja", seasons: [{ season_number: 1, air_date: "2023-03-04" }], credits: { cast: [], crew: [] } };
    }
    if (url.hostname === "api.themoviedb.org" && url.pathname === "/3/tv/313024/aggregate_credits") {
      return { cast: [] };
    }
    if (url.hostname === "api.themoviedb.org" && url.pathname === "/3/find/267440") {
      return { tv_results: [{ id: 1429 }] };
    }
    if (url.hostname === "api.themoviedb.org" && url.pathname === "/3/tv/1429") {
      return {
        id: 1429,
        first_air_date: "2013-04-07",
        origin_country: ["JP"],
        original_language: "ja",
        seasons: [{ season_number: 1, air_date: "2013-04-07" }, { season_number: 4, air_date: "2020-12-07" }],
        credits: { cast: [{ id: 1, name: "Yuki Kaji", character: "Eren Yeager (voice)", profile_path: "/kaji.jpg" }], crew: [] },
      };
    }
    if (url.hostname === "api.themoviedb.org" && url.pathname === "/3/tv/1429/season/4") {
      return {
        credits: { cast: [{ id: 1, name: "Yuki Kaji", character: "Eren Yeager (voice)", profile_path: "/kaji-s4.jpg" }], crew: [] },
      };
    }
    return undefined;
  }, { TMDB_API_KEY: sampleTmdbKey, MDBLIST_API_KEY: sampleMdbKey });

  const aot = (await (await orphan.request(`/${key}/meta/series/kitsu%3A42422.json`)).json()).meta;
  assert.equal(aot.imdb_id, undefined);
  assert.equal(aot.tmdbId, undefined);
  assert.equal(aot.runtime, "23min");
  assert.equal(aot.country, "JP");
  assert.equal(aot.app_extras.cast[0].name, "Yuki Kaji");
  assert.equal(aot.app_extras.cast[0].photo, "https://image.tmdb.org/t/p/w500/kaji-s4.jpg");
});

test("arms Primary cooldown on raw network or timeout rejections and fast-fails subsequent requests to Backup", async () => {
  let clock = Date.parse("2026-12-08T08:00:00Z");
  let primaryCalls = 0;
  let backupCalls = 0;
  const h = createGateway((url) => {
    if (url.hostname === "aio.example") {
      if (url.pathname.endsWith("/manifest.json")) return Promise.resolve(Response.json(aio));
      primaryCalls++;
      return Promise.reject(new TypeError("network down"));
    }
    if (url.hostname === "backup-aio.example") {
      backupCalls++;
      if (url.pathname.endsWith("/manifest.json")) return Promise.resolve(Response.json(aio));
      return Promise.resolve(Response.json({
        meta: { id: url.pathname.includes("tt1375666") ? "tt1375666" : "tt0816692", type: "movie", name: "Backup Movie" },
      }));
    }
    return Promise.resolve(Response.json(ani));
  }, () => undefined, () => clock);

  const testEnv = {
    ...env,
    AIOMETADATA_BACKUP_MANIFEST_URL: "https://backup-aio.example/stremio/backup-profile/manifest.json",
    AIOMETADATA_BACKUP_ORIGIN: "https://backup-aio.example",
  };

  assert.equal((await h.fetch(new Request(`http://localhost:8787/${key}/manifest.json`), testEnv)).status, 200);
  const first = await h.fetch(new Request(`http://localhost:8787/${key}/meta/movie/tt1375666.json`), testEnv);
  assert.equal(first.status, 200);
  assert.equal(primaryCalls, 1);

  clock += 5_000;
  const second = await h.fetch(new Request(`http://localhost:8787/${key}/meta/movie/tt0816692.json`), testEnv);
  assert.equal(second.status, 200);
  assert.equal(primaryCalls, 1);
  assert.equal(backupCalls >= 3, true);
});

test("preserves catalogs with optional unknown extras and filters single unsupported catalog items without failing the page", async () => {
  const customAio = {
    ...aio,
    catalogs: [
      { type: "movie", id: "tmdb.popular", name: "Popular", extra: [{ name: "skip" }, { name: "sort" }] },
      { type: "movie", id: "tmdb.strict", name: "Strict Unknown", extra: [{ name: "sort", isRequired: true }] },
    ],
  };
  let mode = "mixed";
  const h = harness((url) => {
    if (url.hostname === "aio.example" && url.pathname.endsWith("/manifest.json")) return customAio;
    if (url.pathname.includes("/catalog/movie/tmdb.popular")) {
      return mode === "mixed"
        ? {
            metas: [
              { id: "tt1375666", type: "movie", name: "Inception" },
              { id: "mal:99999", type: "movie", name: "Unsupported Prefix" },
            ],
          }
        : { metas: [{ id: "mal:99999", type: "movie", name: "Only Invalid" }] };
    }
    return undefined;
  });

  const manifestRes = await h.request(`/${key}/manifest.json`);
  assert.equal(manifestRes.status, 200);
  const manifest = await manifestRes.json();
  assert.ok(manifest.catalogs.some((c) => c.id === "aio.movie.tmdb.popular"));
  assert.equal(manifest.catalogs.some((c) => c.id === "aio.movie.tmdb.strict"), false);

  const mixedRes = await h.request(`/${key}/catalog/movie/aio.movie.tmdb.popular.json`);
  assert.equal(mixedRes.status, 200);
  const mixedJson = await mixedRes.json();
  assert.deepEqual(mixedJson.metas.map(({ id }) => id), ["tt1375666"]);

  mode = "all_invalid";
  const bypassCacheRes = await h.request(`/${key}/catalog/movie/aio.movie.tmdb.popular/skip=20.json`);
  assert.equal(bypassCacheRes.status, 502);
});

test("reserves AniSync discovery and search catalogs even when AIOMetadata declares over 150 catalogs", async () => {
  const manyAio = {
    ...aio,
    catalogs: Array.from({ length: 155 }, (_, i) => ({
      type: i % 2 === 0 ? "movie" : "series",
      id: `custom.list.${i}`,
      name: `Custom List ${i}`,
    })),
  };
  const h = harness((url) => url.hostname === "aio.example" ? manyAio : undefined);
  const res = await h.request(`/${key}/manifest.json`);
  assert.equal(res.status, 200);
  const manifest = await res.json();
  assert.equal(manifest.catalogs.length, 150);
  assert.ok(manifest.catalogs.some((c) => c.id === "ani.anime.anisync_search_series"));
  assert.ok(manifest.catalogs.some((c) => c.id === "ani.anime.anisync_search_movies"));
  assert.equal(manifest.catalogs.at(-2).id, "ani.anime.anisync_search_series");
  assert.equal(manifest.catalogs.at(-1).id, "ani.anime.anisync_search_movies");
});

test("reconciles anime [Filler] and [Mixed] annotations consistently across IMDb and Kitsu routes", async () => {
  const kitsuDn = {
    id: "kitsu:1376",
    type: "series",
    name: "Death Note",
    releaseInfo: "2006-2007",
    videos: [
      { id: "kitsu:1376:1", season: 1, episode: 1, title: "Rebirth", released: "2006-10-04T00:00:00Z" },
      { id: "kitsu:1376:2", season: 1, episode: 2, title: "Confrontation", released: "2006-10-11T00:00:00Z" },
    ],
  };
  const imdbDn = {
    id: "tt0877057",
    type: "series",
    name: "Death Note",
    releaseInfo: "2006-2007",
    tmdbId: 13916,
    videos: [
      { id: "kitsu:1376:1", season: 1, episode: 1, title: "[Mixed] Rebirth", released: "2006-10-04T00:00:00Z" },
      { id: "kitsu:1376:2", season: 1, episode: 2, title: "Confrontation", released: "2006-10-11T00:00:00Z" },
    ],
  };
  const h = harness((url) => {
    if (url.hostname === "ani.example" && url.pathname.includes("kitsu%3A1376")) return { meta: kitsuDn };
    if (url.hostname === "aio.example" && url.pathname.includes("tt0877057")) return { meta: imdbDn };
    if (url.hostname === "kitsu.app" && url.pathname === "/api/edge/anime/1376") {
      return {
        data: { attributes: { subtype: "tv", startDate: "2006-10-04", episodeLength: 23, status: "finished" } },
        included: [{ type: "mappings", attributes: { externalSite: "myanimelist/anime", externalId: "1535" } }],
      };
    }
    if (url.hostname === "api.mdblist.com" && url.pathname === "/mal/show/1535") {
      return { ids: { imdb: "tt0877057", tmdb: 13916 } };
    }
    if (url.hostname === "api.themoviedb.org" && url.pathname === "/3/tv/13916") {
      return {
        id: 13916,
        first_air_date: "2006-10-04",
        external_ids: { imdb_id: "tt0877057" },
        credits: { cast: [{ id: 1, name: "Mamoru Miyano", character: "Light Yagami" }], crew: [] },
      };
    }
    return undefined;
  }, { TMDB_API_KEY: "fixture-tmdb", MDBLIST_API_KEY: "fixture-mdb" });

  const kitsuRes = await h.request(`/${key}/meta/series/kitsu%3A1376.json`);
  assert.equal(kitsuRes.status, 200);
  const kitsuMeta = (await kitsuRes.json()).meta;
  assert.equal(kitsuMeta.videos[0].title, "[Mixed] Rebirth");
  assert.equal(kitsuMeta.videos[1].title, "Confrontation");
});

test("serves expired last-known-good response instead of 503 when upstream subsequently fails", async () => {
  let clock = Date.parse("2026-12-12T08:00:00Z");
  let upstreamOk = true;
  const film = { id: "tt0482571", type: "movie", name: "The Prestige", description: "Cached overview", poster: "https://cdn.example/p.jpg" };
  const h = createGateway(async (url) => {
    if (url.pathname.endsWith("/manifest.json")) return Response.json(aio);
    if (!upstreamOk) return new Response(null, { status: 503 });
    return Response.json({ meta: film });
  }, () => {}, () => clock);

  const first = await h.fetch(new Request(`http://localhost:8787/${key}/meta/movie/${film.id}.json`), env);
  assert.equal(first.status, 200);

  upstreamOk = false;
  clock += 4_000_000;
  const fallback = await h.fetch(new Request(`http://localhost:8787/${key}/meta/movie/${film.id}.json`), env);
  assert.equal(fallback.status, 200);
  assert.equal(fallback.headers.get("cache-control"), "private, no-store");
  assert.deepEqual((await fallback.json()).meta, { ...film, description: "[𝗧𝗶𝘁𝗹𝗲: 𝗧𝗵𝗲 𝗣𝗿𝗲𝘀𝘁𝗶𝗴𝗲]\n\nCached overview" });

  clock += 24 * 3600_000;
  const expired = await h.fetch(new Request(`http://localhost:8787/${key}/meta/movie/${film.id}.json`), env);
  assert.equal(expired.status, 503);
  assert.deepEqual(await expired.json(), { meta: {} });
});

test("does not promote undated sparse search stubs ahead of dated feature results", async () => {
  const items = [
    { id: "tt35682998", type: "movie", name: "The Wailing of the Maghrib 2", releaseInfo: "2025", imdbRating: "5.9" },
    { id: "tt25872924", type: "movie", name: "The Wailing of the Maghrib", releaseInfo: "2023", imdbRating: "5.8" },
    { id: "tmdb:1153344", type: "movie", name: "Waktu Maghrib", poster: "https://cdn.example/stub.jpg" },
  ];
  const aioSearch = {
    ...aio,
    catalogs: [{ type: "movie", id: "search.movie", name: "Search", extra: [{ name: "search", isRequired: true }] }],
  };
  const h = harness((url) => {
    if (url.hostname === "aio.example" && url.pathname.endsWith("/manifest.json")) return aioSearch;
    if (url.pathname.includes("/catalog/")) return { metas: items };
    return undefined;
  });
  const res = await h.request(`/${key}/catalog/movie/aio.movie.search.movie/search=Waktu%20Maghrib.json`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.metas.map(({ id }) => id), ["tt35682998", "tt25872924", "tmdb:1153344"]);
});

test("recovers missing core movie fields from verified Backup when Primary returns sparse HTTP 200", async () => {
  const sparsePrimary = { id: "tt0482571", type: "movie", name: "The Prestige" };
  const richBackup = {
    id: "tt0482571",
    type: "movie",
    name: "The Prestige",
    description: "Recovered overview",
    poster: "https://cdn.example/poster.jpg",
    background: "https://cdn.example/bg.jpg",
    runtime: "130min",
    releaseInfo: "2006",
  };
  const h = createGateway(async (url) => {
    if (url.pathname.endsWith("/manifest.json")) return Response.json(aio);
    if (url.hostname === "backup.example") return Response.json({ meta: richBackup });
    return Response.json({ meta: sparsePrimary });
  });
  const res = await h.fetch(new Request(`http://localhost:8787/${key}/meta/movie/tt0482571.json`), {
    ...env,
    AIOMETADATA_BACKUP_ORIGIN: "https://backup.example",
    AIOMETADATA_BACKUP_MANIFEST_URL: "https://backup.example/stremio/fixture-backup/manifest.json",
  });
  assert.equal(res.status, 200);
  const { meta } = await res.json();
  assert.equal(meta.description, "[𝗧𝗶𝘁𝗹𝗲: 𝗧𝗵𝗲 𝗣𝗿𝗲𝘀𝘁𝗶𝗴𝗲]\n\nRecovered overview");
  assert.equal(meta.poster, richBackup.poster);
  assert.equal(meta.background, richBackup.background);
  assert.equal(meta.runtime, richBackup.runtime);
});

test("hedges slow Primary discovery catalogs without aborting Primary and shares L2 Edge Cache across cold isolates", async () => {
  const edgeStore = new Map();
  const prevCaches = globalThis.caches;
  globalThis.caches = {
    default: {
      async match(req) {
        const hit = edgeStore.get(req.url);
        return hit ? hit.clone() : undefined;
      },
      async put(req, res) {
        edgeStore.set(req.url, res.clone());
      },
    },
  };
  try {
    const aioDisc = {
      ...aio,
      catalogs: [{ type: "movie", id: "tmdb.trending", name: "Trending" }],
    };
    const gwEnv = {
      ...env,
      AIOMETADATA_BACKUP_ORIGIN: "https://backup.example",
      AIOMETADATA_BACKUP_MANIFEST_URL: "https://backup.example/stremio/fixture-backup/manifest.json",
    };
    let upstreamCalls = 0;
    const fetchMock = async (url) => {
      upstreamCalls++;
      if (url.pathname.endsWith("/manifest.json")) return Response.json(aioDisc);
      return Response.json({ metas: [{ id: "tt1375666", type: "movie", name: "Inception", releaseInfo: "2010" }] });
    };
    const pendingBg = [];
    const ctx = { waitUntil: (p) => pendingBg.push(p) };
    const isolate1 = createGateway(fetchMock);
    const first = await isolate1.fetch(new Request(`http://localhost:8787/${key}/catalog/movie/aio.movie.tmdb.trending.json`), gwEnv, ctx);
    assert.equal(first.status, 200);
    await Promise.all(pendingBg);
    assert.ok(edgeStore.size >= 1);
    for (const cacheUrl of edgeStore.keys()) {
      assert.equal(cacheUrl.includes(key), false);
      assert.equal(cacheUrl.includes("fixture-profile"), false);
    }

    const callsBeforeIsolate2 = upstreamCalls;
    const isolate2 = createGateway(fetchMock);
    const second = await isolate2.fetch(new Request(`http://localhost:8787/${key}/catalog/movie/aio.movie.tmdb.trending.json`), gwEnv, ctx);
    assert.equal(second.status, 200);
    assert.equal((await second.json()).metas[0].id, "tt1375666");
    assert.equal(upstreamCalls, callsBeforeIsolate2);
  } finally {
    if (prevCaches === undefined) delete globalThis.caches;
    else globalThis.caches = prevCaches;
  }
});

test("catalog hedge starts Backup once and a late Backup cannot replace Primary", async () => {
  for (const scenario of ["primary-first", "primary-fails", "backup-first"]) {
    const providerManifest = { ...aio, catalogs: [{ type: "movie", id: "trending", name: "Trending" }] };
    const fixtureEnv = {
      ...env,
      AIOMETADATA_BACKUP_ORIGIN: "https://backup.example",
      AIOMETADATA_BACKUP_MANIFEST_URL: "https://backup.example/stremio/fixture-backup/manifest.json",
    };
    const primary = Promise.withResolvers();
    const backupStarted = Promise.withResolvers();
    const backup = Promise.withResolvers();
    const film = (id) => ({ metas: [{ id, type: "movie", name: "Fixture", year: 2020 }] });
    const primaryFilm = film("tt1111111");
    const backupFilm = film("tt2222222");
    let backupCalls = 0;
    let primaryCalls = 0;
    const gateway = createGateway(async (url) => {
      if (url.pathname.endsWith("/manifest.json")) return Response.json(providerManifest);
      if (url.hostname !== "backup.example") {
        primaryCalls++;
        return primary.promise;
      }
      backupCalls++;
      backupStarted.resolve();
      return backup.promise.then((response) => response.clone());
    });
    const pending = [];
    const ctx = { waitUntil: (work) => pending.push(work) };
    const request = () => gateway.fetch(new Request(`https://gw.test/${key}/catalog/movie/aio.movie.trending.json`), fixtureEnv, ctx);
    const first = request();
    await backupStarted.promise;
    const rejects = scenario === "primary-fails";
    if (scenario === "backup-first") {
      backup.resolve(Response.json(backupFilm));
      assert.deepEqual(await (await first).json(), backupFilm);
      assert.deepEqual(await (await request()).json(), backupFilm);
    }
    primary.resolve(rejects ? new Response(null, { status: 503 }) : Response.json(primaryFilm));
    if (scenario === "primary-first") assert.deepEqual(await (await first).json(), primaryFilm);
    await new Promise((resolve) => setImmediate(resolve));
    backup.resolve(Response.json(backupFilm));
    if (rejects) assert.deepEqual(await (await first).json(), backupFilm);
    await Promise.all(pending);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(await (await request()).json(), rejects ? backupFilm : primaryFilm);
    assert.equal(backupCalls, 1);
    assert.equal(primaryCalls, 1);
  }
});

test("manifest discovery filters credential values from catalog IDs and provider versions", async () => {
  const privateProfile = "fixture-private-aio";
  const h = harness((url) => url.hostname === "aio.example" ? {
    ...aio, version: privateProfile,
    catalogs: [...aio.catalogs, { type: "series", id: privateProfile, name: "Credential-shaped ID" }],
  } : undefined, { AIOMETADATA_MANIFEST_URL: `https://aio.example/stremio/${privateProfile}/manifest.json` });
  const response = await h.request(`/${key}/manifest.json`);
  assert.equal(response.status, 200);
  const body = await response.text();
  assert.equal(body.includes(privateProfile), false);
  assert.ok(body.includes("aio.series.search.series"));
});

test("admits >512 KB AIOMetadata series catalogs and tvdbc: collection IDs cleanly", async () => {
  const customAio = {
    ...aio,
    idPrefixes: ["tt", "tmdb:", "tvdb:", "tvdbc:"],
    resources: ["catalog", { name: "meta", types: ["movie", "series"], idPrefixes: ["tt", "tmdb:", "tvdb:", "tvdbc:"] }],
    catalogs: [
      { type: "series", id: "streaming.nfx_series", name: "Netflix" },
      { type: "movie", id: "tvdb.collections", name: "TVDB Collections" },
    ],
  };
  const paddedSeries = Array.from({ length: 20 }, (_, idx) => ({
    id: `tt02032${59 + idx}`,
    type: "series",
    name: `Series ${idx}`,
    description: "x".repeat(32_000),
  }));
  const h = harness((url) => {
    if (url.hostname === "aio.example" && url.pathname.endsWith("/manifest.json")) return customAio;
    if (url.pathname.includes("streaming.nfx_series")) return { metas: paddedSeries };
    if (url.pathname.includes("tvdb.collections")) return { metas: [{ id: "tvdbc:1", type: "movie", name: "Scooby-Doo" }] };
    return undefined;
  });

  const nfx = await h.request(`/${key}/catalog/series/aio.series.streaming.nfx_series.json`);
  assert.equal(nfx.status, 200);
  assert.equal((await nfx.json()).metas.length, 20);

  const col = await h.request(`/${key}/catalog/movie/aio.movie.tvdb.collections.json`);
  assert.equal(col.status, 200);
  assert.equal((await col.json()).metas[0].id, "tvdbc:1");
});

test("normalizes oversized TMDB original raster artwork and preserves certifications and trailerStreams", async () => {
  const customAio = {
    ...aio,
    catalogs: [...aio.catalogs, { type: "movie", id: "popular", name: "Popular Movies" }],
  };
  const h = harness((url) => {
    if (url.hostname === "aio.example" && url.pathname.endsWith("/manifest.json")) return customAio;
    if (url.pathname.endsWith("/catalog/movie/popular.json")) {
      return {
        metas: [
          {
            id: "tt40415766",
            type: "movie",
            name: "Dalimb",
            poster: "https://image.tmdb.org/t/p/original/dalimb-poster.jpg",
            background: "https://image.tmdb.org/t/p/original/dalimb-bg.jpg",
            logo: "https://image.tmdb.org/t/p/original/dalimb-logo.png",
          },
          {
            id: "tt40415767",
            type: "movie",
            name: "Vector Logo Film",
            logo: "https://image.tmdb.org/t/p/original/vector.svg",
          },
        ],
      };
    }
    if (url.pathname.endsWith("/meta/movie/tt40415766.json")) {
      return {
        meta: {
          id: "tt40415766",
          type: "movie",
          name: "Dalimb",
          country: "India",
          countries: ["India"],
          runtime: "2h3min",
          imdbRating: "7.1",
          poster: "https://image.tmdb.org/t/p/w600_and_h900_bestv2/su4Wx.jpg",
          background: "https://image.tmdb.org/t/p/original/uINjs.jpg",
          logo: `https://aio.example/${profile}/img?url=${encodeURIComponent("https://image.tmdb.org/t/p/original/jqoVw.png")}`,
          trailerStreams: [
            { title: "Dalimb | Official Trailer", ytId: "hrJ6pXLE4Ro" },
            { title: "Bad", ytId: "not valid!" },
          ],
          app_extras: {
            certificationLocal: null,
            certifications: { IN: "A", US: "R", BAD: "N/A" },
            cast: [{ name: "Jitendra Kumar", photo: "https://image.tmdb.org/t/p/w276_and_h350_face/jk.jpg" }],
          },
        },
      };
    }
    return undefined;
  });

  const catRes = await h.request(`/${key}/catalog/movie/aio.movie.popular.json`);
  assert.equal(catRes.status, 200);
  const cat = await catRes.json();
  assert.equal(cat.metas[0].poster, "https://image.tmdb.org/t/p/w500/dalimb-poster.jpg");
  assert.equal(cat.metas[0].background, "https://image.tmdb.org/t/p/w1280/dalimb-bg.jpg");
  assert.equal(cat.metas[0].logo, "https://image.tmdb.org/t/p/w500/dalimb-logo.png");
  assert.equal(cat.metas[1].logo, "https://image.tmdb.org/t/p/original/vector.svg");

  const metaRes = await h.request(`/${key}/meta/movie/tt40415766.json`);
  assert.equal(metaRes.status, 200);
  const { meta } = await metaRes.json();
  assert.equal(meta.poster, "https://image.tmdb.org/t/p/w500/su4Wx.jpg");
  assert.equal(meta.background, "https://image.tmdb.org/t/p/w1280/uINjs.jpg");
  assert.equal(meta.logo, "https://image.tmdb.org/t/p/w500/jqoVw.png");
  assert.equal(meta.certification, "A");
  assert.equal(meta.app_extras.certification, "A");
  assert.equal(meta.app_extras.certificationLocal, "A");
  assert.deepEqual(meta.app_extras.certifications, { IN: "A", US: "R" });
  assert.deepEqual(meta.trailerStreams, [{ title: "Dalimb | Official Trailer", ytId: "hrJ6pXLE4Ro" }]);
  assert.equal(meta.app_extras.cast[0].photo, "https://image.tmdb.org/t/p/w276_and_h350_face/jk.jpg");
});

test("enrichment falls back to production country certification when US rating is absent", async () => {
  const sampleTmdbKey = "tmdb_test_key_123456";
  const h = harness((url) => {
    if (url.hostname === "aio.example" && url.pathname.endsWith("/manifest.json")) return aio;
    if (url.pathname.endsWith("/meta/movie/tt9988776.json")) {
      return {
        meta: {
          id: "tt9988776",
          type: "movie",
          name: "Regional Film",
          tmdbId: 556677,
        },
      };
    }
    if (url.hostname === "api.themoviedb.org" && url.pathname === "/3/movie/556677") {
      return {
        id: 556677,
        release_date: "2026-12-04",
        runtime: 123,
        original_language: "hi",
        external_ids: { imdb_id: "tt9988776" },
        production_countries: [{ iso_3166_1: "IN" }],
        release_dates: {
          results: [
            { iso_3166_1: "IN", release_dates: [{ type: 3, certification: "UA" }] },
          ],
        },
        credits: { cast: [{ id: 1, name: "Lead Actor" }], crew: [] },
      };
    }
    return undefined;
  }, { TMDB_API_KEY: sampleTmdbKey });

  const res = await h.request(`/${key}/meta/movie/tt9988776.json`);
  assert.equal(res.status, 200);
  const { meta } = await res.json();
  assert.equal(meta.language, "hi");
  assert.equal(meta.country, "IN");
  assert.equal(meta.certification, "UA");
  assert.equal(meta.app_extras.certification, "UA");
});

test("caches large >1.2 MB anime series meta in L2 Edge Cache and downsizes w780 card posters to w500", async () => {
  const edgeStore = new Map();
  const prevCaches = globalThis.caches;
  globalThis.caches = {
    default: {
      async match(req) {
        const hit = edgeStore.get(req.url);
        return hit ? hit.clone() : undefined;
      },
      async put(req, res) {
        edgeStore.set(req.url, res.clone());
      },
    },
  };
  try {
    let metaCalls = 0;
    let clock = Date.parse("2026-12-12T08:00:00Z");
    const waited = [];
    const ctx = { waitUntil(p) { waited.push(p); }, passThroughOnException() {} };
    const largeVideos = Array.from({ length: 1200 }, (_, i) => ({
      id: `tvdb:81797:1:${i + 1}`,
      season: 1,
      episode: i + 1,
      title: `Episode ${i + 1}`,
      overview: "Long adventure recap ".repeat(48),
      released: "2020-01-01",
      thumbnail: "https://image.tmdb.org/t/p/w780/ep-thumb.jpg",
    }));
    const customAio = {
      ...aio,
      catalogs: [{ type: "series", id: "popular", name: "Popular" }],
    };
    const upstream = (input) => {
      const url = new URL(input);
      if (url.hostname === "aio.example" && url.pathname.endsWith("/manifest.json")) return Response.json(customAio);
      if (url.hostname === "ani.example" && url.pathname.endsWith("/manifest.json")) return Response.json(ani);
      if (url.pathname.endsWith("/catalog/series/popular.json")) {
        return Response.json({
          metas: [{
            id: "tt0388629",
            type: "series",
            name: "One Piece",
            poster: "https://image.tmdb.org/t/p/w780/op-poster.jpg",
            background: "https://image.tmdb.org/t/p/w1280/op-bg.jpg",
          }],
        });
      }
      if (url.pathname.endsWith("/meta/series/tt0388629.json")) {
        metaCalls += 1;
        return Response.json({
          meta: {
            id: "tt0388629",
            type: "series",
            name: "One Piece",
            videos: metaCalls === 1 ? largeVideos : largeVideos.slice(0, -1),
          },
        });
      }
      return Response.json({}, { status: 404 });
    };

    const makeGateway = () => createGateway(async (u) => upstream(u), () => undefined, () => clock);
    const g1 = makeGateway();
    const catRes = await g1.fetch(new Request(`https://gw.test/${key}/catalog/series/aio.series.popular.json`), env, ctx);
    assert.equal(catRes.status, 200);
    const cat = await catRes.json();
    assert.equal(cat.metas[0].poster, "https://image.tmdb.org/t/p/w500/op-poster.jpg");
    assert.equal(cat.metas[0].background, "https://image.tmdb.org/t/p/w1280/op-bg.jpg");

    const firstMeta = await g1.fetch(new Request(`https://gw.test/${key}/meta/series/tt0388629.json`), env, ctx);
    assert.equal(firstMeta.status, 200);
    const firstPayload = await firstMeta.json();
    assert.equal(firstPayload.meta.videos.length, 1200);
    assert.equal(firstPayload.meta.videos[0].thumbnail, "https://image.tmdb.org/t/p/w500/ep-thumb.jpg");
    await Promise.all(waited);
    assert.equal(metaCalls, 1);
    // These keys were published under v0.6.0 and must remain reachable after release bumps.
    const largeSnapshot = [...edgeStore.entries()].find(([, response]) => {
      const entry = JSON.parse(response.headers.get("x-um-meta") ?? "null");
      return entry?.metaDescriptionFormatted === true;
    });
    assert.ok(largeSnapshot);
    assert.match(largeSnapshot[0], /^https:\/\/cache\.unifiedmeta\.internal\/v4\/0\.6\.0\/[0-9a-f]{64}$/);

    const g2 = makeGateway();
    const parse = JSON.parse;
    const stringify = JSON.stringify;
    let rosterParses = 0;
    let rosterSerializations = 0;
    JSON.parse = function (input, ...rest) {
      if (typeof input === "string" && input.length > 1_000_000 && input.includes("tvdb:81797:1:1200")) rosterParses++;
      return parse(input, ...rest);
    };
    JSON.stringify = function (value, ...rest) {
      if (value?.meta?.videos?.length === 1200) rosterSerializations++;
      return stringify(value, ...rest);
    };
    let secondMeta;
    try {
      secondMeta = await g2.fetch(new Request(`https://gw.test/${key}/meta/series/tt0388629.json`), env, ctx);
    } finally {
      JSON.parse = parse;
      JSON.stringify = stringify;
    }
    assert.equal(secondMeta.status, 200);
    assert.equal(rosterParses, 0);
    assert.equal(rosterSerializations, 0);
    assert.deepEqual(await secondMeta.json(), firstPayload);
    assert.equal(metaCalls, 1);

    // Legacy L2 metadata above the L1 admission limit can still be served without a provider call.
    const legacyHeaders = new Headers(largeSnapshot[1].headers);
    const legacyMetadata = JSON.parse(legacyHeaders.get("x-um-meta"));
    delete legacyMetadata.metaDescriptionFormatted;
    legacyHeaders.set("x-um-meta", JSON.stringify(legacyMetadata));
    const { description, ...legacyMeta } = firstPayload.meta;
    assert.ok(description.startsWith("["));
    edgeStore.set(largeSnapshot[0], Response.json({ meta: legacyMeta }, { headers: legacyHeaders }));
    const legacy = await makeGateway().fetch(new Request(`https://gw.test/${key}/meta/series/tt0388629.json`), env, ctx);
    assert.deepEqual(await legacy.json(), firstPayload);
    assert.equal(metaCalls, 1);
    edgeStore.set(largeSnapshot[0], largeSnapshot[1]);

    clock += 16 * 60_000;
    const stale = await g2.fetch(new Request(`https://gw.test/${key}/meta/series/tt0388629.json`), env, ctx);
    assert.equal((await stale.json()).meta.videos.length, 1200);
    await Promise.all(waited);
    assert.equal(metaCalls, 2);
    const g3 = makeGateway();
    const retained = await g3.fetch(new Request(`https://gw.test/${key}/meta/series/tt0388629.json`), env);
    assert.deepEqual((await retained.json()).meta.videos, firstPayload.meta.videos);
  } finally {
    if (prevCaches === undefined) delete globalThis.caches;
    else globalThis.caches = prevCaches;
  }
});

test("transient enrichment failures do not poison negative cache and L2 shares annotations across midnight", async () => {
  const prevCaches = globalThis.caches;
  const edgeStore = new Map();
  globalThis.caches = {
    default: {
      async match(req) { return edgeStore.get(typeof req === "string" ? req : req.url)?.clone(); },
      async put(req, res) { edgeStore.set(typeof req === "string" ? req : req.url, res.clone()); },
    },
  };
  const waited = [];
  const ctx = { waitUntil(p) { waited.push(p); }, passThroughOnException() {} };
  let clock = Date.parse("2026-12-12T23:55:00Z");
  let mdblistFail = true;
  let imdbAnnotationFetches = 0;

  try {
    const upstream = (input) => {
      const url = new URL(input);
      if (url.hostname === "aio.example" && url.pathname.endsWith("/manifest.json")) return Response.json(aio);
      if (url.hostname === "ani.example" && url.pathname.endsWith("/manifest.json")) return Response.json(ani);
      if (url.hostname === "ani.example" && url.pathname.includes("kitsu%3A1376")) {
        return Response.json({
          meta: {
            id: "kitsu:1376",
            type: "series",
            name: "Death Note",
            imdb_id: "tt0877057",
            releaseInfo: "2006-2007",
            status: "Ended",
            videos: [{ id: "kitsu:1376:1", title: "Rebirth", episode: 1, season: 1, released: "2006-10-04T00:00:00Z" }],
          },
        });
      }
      if (url.pathname.endsWith("/meta/series/tt0877057.json")) {
        imdbAnnotationFetches += 1;
        return Response.json({
          meta: {
            id: "tt0877057",
            type: "series",
            name: "Death Note",
            videos: [{ id: "kitsu:1376:1", title: "[Mixed] Rebirth", episode: 1, season: 1 }],
          },
        });
      }
      if (url.hostname === "kitsu.app" && url.pathname === "/api/edge/anime/1376") {
        return Response.json({
          data: { id: "1376", attributes: { episodeLength: 23, status: "finished" } },
          included: [{ type: "mappings", attributes: { externalSite: "myanimelist/anime", externalId: "1535" } }],
        });
      }
      if (url.hostname === "api.mdblist.com") {
        if (mdblistFail) return new Response(null, { status: 503 });
        return Response.json({ ids: { tmdb: 13916, imdb: "tt0877057" } });
      }
      if (url.hostname === "api.themoviedb.org" && url.pathname === "/3/tv/13916") {
        return Response.json({
          id: 13916,
          first_air_date: "2006-10-04",
          external_ids: { imdb_id: "tt0877057" },
          credits: { cast: [{ id: 1, name: "Mamoru Miyano", character: "Light Yagami" }], crew: [] },
        });
      }
      return Response.json({}, { status: 404 });
    };

    const g1 = createGateway(async (u) => upstream(u), () => undefined, () => clock);
    const enrichEnv = { ...env, TMDB_API_KEY: "fixture-tmdb", MDBLIST_API_KEY: "fixture-mdb" };
    const first = await g1.fetch(new Request(`https://gw.test/${key}/meta/series/kitsu%3A1376.json`), enrichEnv, ctx);
    const firstBody = await first.json();
    assert.equal(firstBody.meta.videos[0].title, "[Mixed] Rebirth");
    assert.equal(firstBody.meta.cast, undefined);
    await Promise.all(waited);
    assert.equal(imdbAnnotationFetches, 1);

    // Completed static metadata remains valid across UTC midnight rollover inside its 15m fresh window.
    clock = Date.parse("2026-12-13T00:02:00Z");
    const g2 = createGateway(async (u) => upstream(u), () => undefined, () => clock);
    const warmAfterMidnight = await g2.fetch(new Request(`https://gw.test/${key}/meta/series/kitsu%3A1376.json`), enrichEnv, ctx);
    assert.equal((await warmAfterMidnight.json()).meta.videos[0].title, "[Mixed] Rebirth");
    assert.equal(imdbAnnotationFetches, 1);

    // Once upstream MDBList recovers 2 minutes later (inside 15m negativeTTL), same isolate g1 retries cleanly without negative poisoning.
    mdblistFail = false;
    clock += 10_000;
    const animeRouteRecovered = await g1.fetch(new Request(`https://gw.test/${key}/meta/anime/kitsu%3A1376.json`), enrichEnv, ctx);
    assert.equal((await animeRouteRecovered.json()).meta.cast[0], "Mamoru Miyano");
    await Promise.all(waited);
    assert.equal(imdbAnnotationFetches, 1);

    // Fresh isolate g3 with empty L1/L2 metadata still reuses L2 annotationCache without re-fetching tt0877057.
    for (const [cacheUrl, res] of edgeStore.entries()) {
      if (res.headers.get("x-um-meta")) edgeStore.delete(cacheUrl);
    }
    const g3 = createGateway(async (u) => upstream(u), () => undefined, () => clock);
    const recoveredFromL2Ann = await g3.fetch(new Request(`https://gw.test/${key}/meta/series/kitsu%3A1376.json`), enrichEnv, ctx);
    assert.equal((await recoveredFromL2Ann.json()).meta.videos[0].title, "[Mixed] Rebirth");
    assert.equal(imdbAnnotationFetches, 1);
  } finally {
    if (prevCaches === undefined) delete globalThis.caches;
    else globalThis.caches = prevCaches;
  }
});

test("hijacked 1-episode OVA anime series recovers verified Season 1 and Season 2 from AniSync while failing closed on ambiguous series", async () => {
  const testEnv = { ...env, TMDB_API_KEY: "fixture-tmdb" };
  let ambiguousRequested = false;

  const gateway = createGateway(async (url) => {
    const u = new URL(String(url));
    if (u.origin === "https://aio.example" && u.pathname.endsWith("/manifest.json")) {
      return Response.json(aio);
    }
    if (u.origin === "https://ani.example" && u.pathname.endsWith("/manifest.json")) {
      return Response.json(ani);
    }
    if (u.origin === "https://aio.example" && u.pathname.endsWith("/meta/series/tt7441658.json")) {
      return Response.json({
        meta: {
          id: "tt7441658",
          type: "series",
          name: "Black Clover: Jump Festa 2016 Special",
          releaseInfo: "2016",
          status: "finished",
          poster: "https://s4.anilist.co/file/ova-poster.png",
          background: "https://assets.fanart.tv/fanart/black-clover-bg.jpg",
          logo: "https://artworks.thetvdb.com/banners/v4/series/331753/clearlogo/logo.png",
          imdbRating: "8.3",
          imdb_id: "tt7441658",
          _tvdbId: "331753",
          _tmdbId: "73223",
          _kitsuId: "12625",
          videos: [{ id: "kitsu:12625:1", title: "Episode 1", season: 1, episode: 1 }],
        },
      });
    }
    if (u.origin === "https://aio.example" && u.pathname.endsWith("/meta/series/tt9999999.json")) {
      ambiguousRequested = true;
      return Response.json({
        meta: {
          id: "tt9999999",
          type: "series",
          name: "Legit Short OVA",
          releaseInfo: "2020",
          imdb_id: "tt9999999",
          _tvdbId: "888888",
          videos: [{ id: "kitsu:77777:1", title: "Episode 1", season: 1, episode: 1 }],
        },
      });
    }
    if (u.hostname === "kitsu.app" && u.pathname === "/api/edge/anime/12625") {
      return Response.json({
        data: { id: "12625", attributes: { subtype: "special", episodeCount: 1, startDate: "2016-11-27" } },
        included: [{ type: "mappings", attributes: { externalSite: "myanimelist/anime", externalId: "33950" } }],
      });
    }
    if (u.hostname === "kitsu.app" && u.pathname === "/api/edge/anime/77777") {
      return Response.json({
        data: { id: "77777", attributes: { subtype: "OVA", episodeCount: 1, startDate: "2020-01-01" } },
        included: [{ type: "mappings", attributes: { externalSite: "thetvdb", externalId: "888888/1" } }],
      });
    }
    if (u.hostname === "kitsu.app" && u.pathname === "/api/edge/mappings") {
      const extId = u.searchParams.get("filter[externalId]");
      if (extId === "331753/1") {
        return Response.json({
          data: [{ id: "m1", type: "mappings" }],
          included: [{ type: "anime", id: "13209", attributes: { subtype: "TV", episodeCount: 170, startDate: "2017-10-03" } }],
        });
      }
      return Response.json({ data: [], included: [] });
    }
    if (u.hostname === "kitsu.app" && u.pathname === "/api/edge/anime/13209") {
      return Response.json({
        data: { id: "13209", attributes: { subtype: "TV", episodeCount: 170, startDate: "2017-10-03" } },
        included: [
          { type: "mappings", attributes: { externalSite: "myanimelist/anime", externalId: "34572" } },
          { type: "mappings", attributes: { externalSite: "anilist/anime", externalId: "97940" } },
        ],
      });
    }
    if (u.hostname === "api.themoviedb.org" && u.pathname === "/3/tv/73223") {
      return Response.json({
        id: 73223,
        name: "Black Clover",
        overview: "Asta and Yuno strive to become the Wizard King.",
        poster_path: "/tv-poster.jpg",
        first_air_date: "2017-10-03",
        status: "Returning Series",
        in_production: true,
        episode_run_time: [24],
        external_ids: { imdb_id: "tt7441658", tvdb_id: 331753 },
        seasons: [
          { season_number: 1, air_date: "2017-10-03", episode_count: 170 },
          { season_number: 2, air_date: "2026-10-03", episode_count: 26 },
        ],
        credits: { cast: [{ id: 1, name: "Gakuto Kajiwara", character: "Asta" }], crew: [] },
      });
    }
    if (u.origin === "https://ani.example" && u.pathname.endsWith("/meta/series/kitsu%3A13209.json")) {
      return Response.json({
        meta: {
          id: "kitsu:13209",
          type: "series",
          name: "Black Clover",
          releaseInfo: "2017-2021",
          description: "Asta and Yuno strive to become the Wizard King.",
          poster: "https://media.kitsu.app/anime/poster_images/13209/original.png",
          videos: [
            { id: "kitsu:13209:1", title: "Asta and Yuno", episode: 1, season: 1, released: "2017-10-03T00:00:00Z" },
            { id: "kitsu:13209:2", title: "Ep 2", episode: 2, season: 1, released: "2017-10-10T00:00:00Z" },
            { id: "kitsu:13209:3", title: "[Filler] Royal Capital", episode: 3, season: 1, released: "2017-10-17T00:00:00Z" },
            { id: "kitsu:13209:4", title: "Ep 4", episode: 4, season: 1, released: "2017-10-24T00:00:00Z" },
            { id: "kitsu:13209:5", title: "Ep 5", episode: 5, season: 1, released: "2017-10-31T00:00:00Z" },
            { id: "kitsu:13209:6", title: "Ep 6", episode: 6, season: 1, released: "2017-11-07T00:00:00Z" },
          ],
        },
      });
    }
    if (u.origin === "https://ani.example" && u.pathname.includes("/catalog/anime/anisync_search/")) {
      return Response.json({
        metas: [
          { id: "kitsu:13209", type: "anime", name: "Black Clover", releaseInfo: "2017" },
          { id: "kitsu:50024", type: "anime", name: "Black Clover Season 2", releaseInfo: "2026-" },
        ],
      });
    }
    if (u.origin === "https://ani.example" && u.pathname.endsWith("/meta/series/kitsu%3A50024.json")) {
      return Response.json({
        meta: {
          id: "kitsu:50024",
          type: "series",
          name: "Black Clover Season 2",
          releaseInfo: "2026-",
          videos: [
            { id: "kitsu:50024:1", title: "The Battle Begins", episode: 1, season: 1, released: "2026-10-03T00:00:00Z" },
            { id: "kitsu:50024:2", title: "Partner", episode: 2, season: 1, released: "2026-10-10T00:00:00Z" },
            { id: "kitsu:50024:3", title: "The King of the Devils", episode: 3, season: 1, released: "2099-01-01T00:00:00Z" },
            { id: "kitsu:50024:4", title: "Episode 4", episode: 4, season: 1, released: null },
            { id: "kitsu:50024:5", title: "Episode 5", episode: 5, season: 1, released: null },
          ],
        },
      });
    }
    return Response.json({}, { status: 404 });
  }, () => undefined, () => Date.parse("2026-12-13T00:00:00Z"));

  const res = await gateway.fetch(new Request(`https://gw.test/${key}/meta/series/tt7441658.json`), testEnv);
  assert.equal(res.status, 200);
  const { meta } = await res.json();
  assert.equal(meta.id, "tt7441658");
  assert.equal(meta.name, "Black Clover");
  assert.equal(meta.releaseInfo, "2017-");
  assert.equal(meta.status, "Returning Series");
  assert.equal(meta.poster, "https://image.tmdb.org/t/p/w500/tv-poster.jpg");
  assert.equal(meta.ids.kitsu, 13209);
  assert.equal(meta.ids.mal, 34572);
  assert.equal(meta.videos.length, 9);
  assert.deepEqual(
    meta.videos.filter((v) => v.season === 1).map((v) => v.id),
    ["kitsu:13209:1", "kitsu:13209:2", "kitsu:13209:3", "kitsu:13209:4", "kitsu:13209:5", "kitsu:13209:6"],
  );
  assert.equal(meta.videos[2].title, "[Filler] Royal Capital");
  assert.deepEqual(
    meta.videos.filter((v) => v.season === 2).map((v) => `${v.episode}:${v.id}`),
    ["1:kitsu:50024:1", "2:kitsu:50024:2", "3:kitsu:50024:3"],
  );

  // Ambiguous short OVA that legitimately maps to its TVDB ID must remain untouched.
  const legitRes = await gateway.fetch(new Request(`https://gw.test/${key}/meta/series/tt9999999.json`), testEnv);
  assert.equal(ambiguousRequested, true);
  assert.equal(legitRes.status, 200);
  const legitBody = await legitRes.json();
  assert.equal(legitBody.meta.name, "Legit Short OVA");
  assert.equal(legitBody.meta.videos.length, 1);
});

test("anime recovery uses manual redirects on kitsu.app, supports ongoing null episodeCount, and verifies sequel graph edges without duplicate video IDs", async () => {
  const testEnv = { ...env, TMDB_API_KEY: "fixture-tmdb" };
  let sawUnsupportedRedirectError = false;

  const gateway = createGateway(async (url, init) => {
    if (init?.redirect === "error") {
      sawUnsupportedRedirectError = true;
      throw new TypeError("redirect error is unsupported in workerd");
    }
    const u = new URL(String(url));
    if (u.origin === "https://aio.example" && u.pathname.endsWith("/manifest.json")) return Response.json(aio);
    if (u.origin === "https://ani.example" && u.pathname.endsWith("/manifest.json")) return Response.json(ani);

    if (u.origin === "https://aio.example" && u.pathname.endsWith("/meta/series/tt5555555.json")) {
      return Response.json({
        meta: {
          id: "tt5555555",
          type: "series",
          name: "Crimson Knight OVA Pack",
          releaseInfo: "2020",
          imdb_id: "tt5555555",
          _tvdbId: "555555",
          _tmdbId: "555555",
          videos: [
            { id: "kitsu:9001:1", title: "OVA 1", season: 1, episode: 1 },
            { id: "kitsu:9001:2", title: "OVA 2", season: 1, episode: 2 },
            { id: "kitsu:9001:3", title: "OVA 3", season: 1, episode: 3 },
          ],
        },
      });
    }
    if (u.hostname === "kitsu.app" && u.pathname === "/api/edge/anime/9001") {
      return Response.json({
        data: { id: "9001", attributes: { subtype: "OVA", episodeCount: 3, startDate: "2020-01-10" } },
        included: [],
      });
    }
    if (u.hostname === "kitsu.app" && u.pathname === "/api/edge/mappings") {
      if (u.searchParams.get("filter[externalId]") === "555555/1") {
        return Response.json({
          data: [{ id: "m1", type: "mappings" }],
          // Ongoing series on Kitsu often report episodeCount: null
          included: [{ type: "anime", id: "9100", attributes: { subtype: "TV", episodeCount: null, startDate: "2022-04-02" } }],
        });
      }
      return Response.json({ data: [], included: [] });
    }
    if (u.hostname === "kitsu.app" && u.pathname === "/api/edge/anime/9100") {
      return Response.json({
        data: { id: "9100", attributes: { subtype: "TV", episodeCount: null, startDate: "2022-04-02" } },
        included: [{ type: "mappings", attributes: { externalSite: "myanimelist/anime", externalId: "91000" } }],
      });
    }
    if (u.hostname === "kitsu.app" && u.pathname === "/api/edge/anime/9100/media-relationships") {
      return Response.json({
        data: [
          { attributes: { role: "sequel" }, relationships: { destination: { data: { type: "anime", id: "9101" } } } },
          { attributes: { role: "sequel" }, relationships: { destination: { data: { type: "anime", id: "9102" } } } },
        ],
        included: [
          { type: "anime", id: "9101", attributes: { subtype: "movie", episodeCount: 1, startDate: "2023-07-01" } },
          { type: "anime", id: "9102", attributes: { subtype: "TV", episodeCount: 12, startDate: "2024-10-05" } },
        ],
      });
    }
    if (u.hostname === "api.themoviedb.org" && u.pathname === "/3/tv/555555") {
      return Response.json({
        id: 555555,
        name: "Crimson Knight",
        overview: "Verified TV series.",
        poster_path: "/ck-tv.jpg",
        first_air_date: "2022-04-02",
        status: "Returning Series",
        in_production: true,
        external_ids: { imdb_id: "tt5555555", tvdb_id: 555555 },
        seasons: [
          { season_number: 1, air_date: "2022-04-02", episode_count: 12 },
          // Subtitle sequel (no "Season 2" text) plus overlapping TMDB Season 3 pointing to same Kitsu cour
          { season_number: 2, air_date: "2024-10-05", episode_count: 12 },
          { season_number: 3, air_date: "2024-10-05", episode_count: 12 },
        ],
      });
    }
    if (u.origin === "https://ani.example" && u.pathname.endsWith("/meta/series/kitsu%3A9100.json")) {
      return Response.json({
        meta: {
          id: "kitsu:9100",
          type: "series",
          name: "Crimson Knight",
          releaseInfo: "2022-",
          videos: [1, 2, 3, 4, 5, 6].map((ep) => ({
            id: `kitsu:9100:${ep}`,
            title: `Episode ${ep}`,
            episode: ep,
            season: 1,
            released: "2022-04-02T00:00:00Z",
          })),
        },
      });
    }
    if (u.origin === "https://ani.example" && u.pathname.endsWith("/meta/series/kitsu%3A9102.json")) {
      return Response.json({
        meta: {
          id: "kitsu:9102",
          type: "series",
          name: "Crimson Knight: Eclipse Arc",
          releaseInfo: "2024",
          videos: [
            { id: "kitsu:9102:1", title: "Eclipse Begins", episode: 1, season: 1, released: "2024-10-05T00:00:00Z" },
            { id: "kitsu:9102:2", title: "Eclipse Burns", episode: 2, season: 1, released: "2024-10-12T00:00:00Z" },
          ],
        },
      });
    }
    if (u.origin === "https://ani.example" && u.pathname.includes("/catalog/anime/anisync_search/")) {
      // Unrelated spin-off on the exact same air date must not be attached without title relevance.
      return Response.json({
        metas: [{ id: "kitsu:9998", type: "anime", name: "Totally Unrelated Comedy", releaseInfo: "2024" }],
      });
    }
    return Response.json({}, { status: 404 });
  }, () => undefined, () => Date.parse("2026-12-13T00:00:00Z"));

  const res = await gateway.fetch(new Request(`https://gw.test/${key}/meta/series/tt5555555.json`), testEnv);
  assert.equal(sawUnsupportedRedirectError, false);
  assert.equal(res.status, 200);
  const { meta } = await res.json();
  assert.equal(meta.name, "Crimson Knight");
  assert.equal(meta.videos.filter((v) => v.season === 1).length, 6);
  assert.deepEqual(
    meta.videos.filter((v) => v.season === 2).map((v) => v.id),
    ["kitsu:9102:1", "kitsu:9102:2"],
  );
  // Movie sequel (9101) rejected and overlapping season 3 cannot emit duplicate video IDs.
  assert.equal(meta.videos.filter((v) => v.season === 3).length, 0);
});

test("release-aware caching refreshes delayed new episodes even when optional fields drop transiently and shortens empty annotation cache", async () => {
  let clock = Date.parse("2026-12-12T12:00:00Z");
  let seriesStep = 0;
  let annAttempt = 0;

  const gateway = createGateway(async (url) => {
    const u = new URL(String(url));
    if (u.origin === "https://aio.example" && u.pathname.endsWith("/manifest.json")) return Response.json(aio);
    if (u.origin === "https://ani.example" && u.pathname.endsWith("/manifest.json")) return Response.json(ani);

    if (u.origin === "https://aio.example" && u.pathname.endsWith("/meta/series/tt6666666.json")) {
      seriesStep += 1;
      if (seriesStep === 1) {
        return Response.json({
          meta: {
            id: "tt6666666",
            type: "series",
            name: "Ongoing Delay Show",
            description: "Synopsis.",
            poster: "https://cdn.example/p.jpg",
            background: "https://cdn.example/b.jpg",
            logo: "https://cdn.example/l.png",
            runtime: "24min",
            imdbRating: "8.1",
            releaseInfo: "2026-",
            status: "Continuing",
            videos: [{ id: "kitsu:6601:1", title: "Ep 1", season: 1, episode: 1, released: "2026-12-05T00:00:00Z" }],
          },
        });
      }
      // Episode 2 publishes slightly delayed, while logo and imdbRating transiently drop.
      return Response.json({
        meta: {
          id: "tt6666666",
          type: "series",
          name: "Ongoing Delay Show",
          description: "Synopsis.",
          poster: "https://cdn.example/p.jpg",
          background: "https://cdn.example/b.jpg",
          releaseInfo: "2026-",
          status: "Continuing",
          videos: [
            { id: "kitsu:6601:1", title: "Ep 1", season: 1, episode: 1, released: "2026-12-05T00:00:00Z" },
            { id: "kitsu:6601:2", title: "Ep 2", season: 1, episode: 2, released: "2026-12-12T12:15:00Z" },
          ],
        },
      });
    }
    if (u.origin === "https://ani.example" && u.pathname.endsWith("/meta/series/kitsu%3A6601.json")) {
      annAttempt += 1;
      if (annAttempt === 1) {
        // First call transiently returns empty annotations.
        return Response.json({
          meta: {
            id: "kitsu:6601",
            type: "series",
            name: "Ongoing Delay Show",
            videos: [{ id: "kitsu:6601:1", title: "Ep 1", season: 1, episode: 1 }],
          },
        });
      }
      return Response.json({
        meta: {
          id: "kitsu:6601",
          type: "series",
          name: "Ongoing Delay Show",
          videos: [
            { id: "kitsu:6601:1", title: "[Filler] Ep 1", season: 1, episode: 1 },
            { id: "kitsu:6601:2", title: "Ep 2", season: 1, episode: 2 },
          ],
        },
      });
    }
    return Response.json({}, { status: 404 });
  }, () => undefined, () => clock);

  const background = [];
  const ctx = { waitUntil(p) { background.push(p); }, passThroughOnException() {} };
  const r1 = await gateway.fetch(new Request(`https://gw.test/${key}/meta/series/tt6666666.json`), env, ctx);
  await Promise.all(background.splice(0));
  assert.equal(r1.status, 200);
  const b1 = await r1.json();
  assert.equal(b1.meta.videos.length, 1);

  // Advance 5 minutes (inside 2m..10m SWR window): background refresh picks up Ep 2 and heals logo/imdbRating.
  clock += 5 * 60_000;
  await gateway.fetch(new Request(`https://gw.test/${key}/meta/series/tt6666666.json`), env, ctx);
  await Promise.all(background.splice(0));
  const afterSWR = await gateway.fetch(new Request(`https://gw.test/${key}/meta/series/tt6666666.json`), env, ctx);
  const b2 = await afterSWR.json();
  assert.equal(b2.meta.videos.length, 2);
  assert.equal(b2.meta.logo, "https://cdn.example/l.png");
  assert.equal(b2.meta.imdbRating, "8.1");

  // Advance another 11 minutes (past 10m empty annotation grace + 10m staleUntil): picks up newly published [Filler] tag.
  clock += 11 * 60_000;
  const afterAnnGrace = await gateway.fetch(new Request(`https://gw.test/${key}/meta/series/tt6666666.json`), env, ctx);
  await Promise.all(background.splice(0));
  assert.equal(afterAnnGrace.status, 200);
  const b3 = await afterAnnGrace.json();
  assert.equal(b3.meta.videos[0].title, "[Filler] Ep 1");
});

test("IMDb anime series with partial annotations still syncs missing filler badges from AniSync", async () => {
  const gateway = createGateway(async (url) => {
    const u = new URL(String(url));
    if (u.origin === "https://aio.example" && u.pathname.endsWith("/manifest.json")) return Response.json(aio);
    if (u.origin === "https://ani.example" && u.pathname.endsWith("/manifest.json")) return Response.json(ani);
    if (u.origin === "https://aio.example" && u.pathname.endsWith("/meta/series/tt3936000.json")) {
      return Response.json({
        meta: {
          id: "tt3936000",
          type: "series",
          name: "Partial Tag Series",
          videos: [
            { id: "kitsu:39360:1", title: "Premiering Now", season: 1, episode: 1 },
            { id: "kitsu:39360:27", title: "[Recap] Halfway Clip", season: 1, episode: 2 },
          ],
        },
      });
    }
    if (u.origin === "https://ani.example" && u.pathname.endsWith("/meta/series/kitsu%3A39360.json")) {
      return Response.json({
        meta: {
          id: "kitsu:39360",
          type: "series",
          name: "Partial Tag Series",
          videos: [
            { id: "kitsu:39360:1", title: "[Filler] Premiering Now", season: 1, episode: 1 },
            { id: "kitsu:39360:27", title: "[Recap] Halfway Clip", season: 1, episode: 2 },
          ],
        },
      });
    }
    return Response.json({}, { status: 404 });
  });

  const res = await gateway.fetch(new Request(`https://gw.test/${key}/meta/series/tt3936000.json`), env);
  assert.equal(res.status, 200);
  const { meta } = await res.json();
  assert.equal(meta.videos[0].title, "[Filler] Premiering Now");
  assert.equal(meta.videos[1].title, "[Recap] Halfway Clip");
});

test("anime recovery supports ongoing/completed ONA main series when hijacked by an OVA while still blocking non-series subtypes", async () => {
  const gateway = createGateway(async (url) => {
    const u = typeof url === "string" ? new URL(url) : url instanceof Request ? new URL(url.url) : url;
    if (u.origin === "https://aio.example" && u.pathname.endsWith("/manifest.json")) {
      return Response.json(aio);
    }
    if (u.origin === "https://ani.example" && u.pathname.endsWith("/manifest.json")) {
      return Response.json(ani);
    }
    if (u.origin === "https://aio.example" && u.pathname.endsWith("/meta/series/tt4444444.json")) {
      return Response.json({
        meta: {
          id: "tt4444444",
          type: "series",
          name: "ONA Special",
          tvdbId: 444444,
          videos: [{ id: "kitsu:88881:1", title: "OVA Special", season: 1, episode: 1 }],
        },
      });
    }
    if (u.origin === "https://kitsu.app" && u.pathname === "/api/edge/anime/88881") {
      return Response.json({
        data: { id: "88881", type: "anime", attributes: { subtype: "ova", episodeCount: 1, startDate: "2022-01-01" } },
        included: [],
      });
    }
    if (u.origin === "https://kitsu.app" && u.pathname === "/api/edge/mappings" &&
        u.searchParams.get("filter[externalId]") === "444444/1") {
      return Response.json({
        data: [{ id: "m1", type: "mappings" }],
        included: [{ id: "88882", type: "anime", attributes: { subtype: "ona", episodeCount: 10, startDate: "2022-09-13" } }],
      });
    }
    if (u.origin === "https://kitsu.app" && u.pathname === "/api/edge/anime/88882") {
      return Response.json({
        data: { id: "88882", type: "anime", attributes: { subtype: "ona", episodeCount: 10, startDate: "2022-09-13" } },
        included: [],
      });
    }
    if (u.origin === "https://kitsu.app" && u.pathname === "/api/edge/anime/88882/media-relationships") {
      return Response.json({ data: [], included: [] });
    }
    if (u.origin === "https://ani.example" && u.pathname.endsWith("/meta/series/kitsu%3A88882.json")) {
      return Response.json({
        meta: {
          id: "kitsu:88882",
          type: "series",
          name: "Main ONA Series",
          videos: Array.from({ length: 10 }, (_, idx) => ({
            id: `kitsu:88882:${idx + 1}`,
            title: `Episode ${idx + 1}`,
            season: 1,
            episode: idx + 1,
            released: `2022-09-${String(idx + 13).padStart(2, "0")}T00:00:00.000Z`,
          })),
        },
      });
    }
    return Response.json({}, { status: 404 });
  });

  const res = await gateway.fetch(new Request(`https://gw.test/${key}/meta/series/tt4444444.json`), env);
  assert.equal(res.status, 200);
  const { meta } = await res.json();
  assert.equal(meta.videos.length, 10);
  assert.equal(meta.videos[0].id, "kitsu:88882:1");
});

test("formats meta.description with Unicode sans-serif bold Title and normalized Next Airing across all edge cases", () => {
  // Missing or blank meta.name leaves description unchanged.
  assert.equal(formatMetaDescription(undefined, "Original synopsis"), "Original synopsis");
  assert.equal(formatMetaDescription("   \n\t ", "Original synopsis"), "Original synopsis");
  assert.equal(formatMetaDescription("", undefined), undefined);

  // Missing or empty description -> title only, no trailing blank lines.
  assert.equal(formatMetaDescription("Inception", undefined), "[𝗧𝗶𝘁𝗹𝗲: 𝗜𝗻𝗰𝗲𝗽𝘁𝗶𝗼𝗻]");
  assert.equal(formatMetaDescription("Inception", "  \r\n\r\n "), "[𝗧𝗶𝘁𝗹𝗲: 𝗜𝗻𝗰𝗲𝗽𝘁𝗶𝗼𝗻]");

  // Only airing line -> title + airing line, no trailing blank lines.
  assert.equal(
    formatMetaDescription("Black Clover Season 2", "  \r\n[Next Airing: Episode 12 releases in 6d]\r\n\r\n  "),
    "[𝗧𝗶𝘁𝗹𝗲: 𝗕𝗹𝗮𝗰𝗸 𝗖𝗹𝗼𝘃𝗲𝗿 𝗦𝗲𝗮𝘀𝗼𝗻 𝟮]\n[Next Airing: Episode 12 releases in 6d]",
  );

  // Airing line in middle and duplicated -> moved to line 2 once, synopsis paragraph break preserved.
  assert.equal(
    formatMetaDescription(
      "Black Clover Season 2",
      "First paragraph.\r\n\r\n[Next Airing: Episode 12 releases in 6d]\r\n\r\nSecond [Next Airing: Episode 12 releases in 6d] paragraph.",
    ),
    "[𝗧𝗶𝘁𝗹𝗲: 𝗕𝗹𝗮𝗰𝗸 𝗖𝗹𝗼𝘃𝗲𝗿 𝗦𝗲𝗮𝘀𝗼𝗻 𝟮]\n[Next Airing: Episode 12 releases in 6d]\n\nFirst paragraph.\r\n\r\nSecond paragraph.",
  );

  // Airing line at end with CRLF and leading spaces around header -> moved to line 2, no trailing blank line.
  assert.equal(
    formatMetaDescription("One Piece", "  \r\n\r\n  Luffy sets sail.\r\nTwo lines.\r\n[Next Airing: Ep 1182 in 3d]\r\n\r\n"),
    "[𝗧𝗶𝘁𝗹𝗲: 𝗢𝗻𝗲 𝗣𝗶𝗲𝗰𝗲]\n[Next Airing: Ep 1182 in 3d]\n\nLuffy sets sail.\r\nTwo lines.",
  );

  // Running twice produces identical output across all variants (and upgrades unbracketed header cleanly).
  const samples = [
    ["Cruella", undefined],
    ["Black Clover Season 2", "[Next Airing: Ep 12 in 6d]"],
    ["Black Clover Season 2", "[Next Airing: Ep 12 in 6d]\n\nAs tyranny engulfs the Clover Kingdom..."],
    ["The Prestige", "Cached overview\n\nSecond para."],
  ];
  for (const [n, d] of samples) {
    const once = formatMetaDescription(n, d);
    const twice = formatMetaDescription(n, once);
    assert.equal(twice, once);
  }
  assert.equal(
    formatMetaDescription("One Piece", "𝗧𝗶𝘁𝗹𝗲: 𝗢𝗻𝗲 𝗣𝗶𝗲𝗰𝗲\n\nLuffy sets sail."),
    "[𝗧𝗶𝘁𝗹𝗲: 𝗢𝗻𝗲 𝗣𝗶𝗲𝗰𝗲]\n\nLuffy sets sail.",
  );

  // Newlines / double spaces in meta.name collapse to one space.
  assert.equal(
    formatMetaDescription("Re:ZERO  \n  Starting\t\tLife   09", "Subaru wakes up."),
    "[𝗧𝗶𝘁𝗹𝗲: 𝗥𝗲:𝗭𝗘𝗥𝗢 𝗦𝘁𝗮𝗿𝘁𝗶𝗻𝗴 𝗟𝗶𝗳𝗲 𝟬𝟵]\n\nSubaru wakes up.",
  );

  // Accented letters: normalize only title to NFD before bolding, keep synopsis accents untouched (NFC).
  assert.equal(
    formatMetaDescription("Pokémon Amélie", "Pokémon Amélie résumé"),
    "[𝗧𝗶𝘁𝗹𝗲: 𝗣𝗼𝗸𝗲́𝗺𝗼𝗻 𝗔𝗺𝗲́𝗹𝗶𝗲]\n\nPokémon Amélie résumé",
  );

  // Japanese, non-Latin, punctuation, inner brackets, and symbols kept intact; Latin/digits bolded.
  assert.equal(
    formatMetaDescription("進撃の巨人: The Final Season! ★ [2024]", "Final arc."),
    "[𝗧𝗶𝘁𝗹𝗲: 進撃の巨人: 𝗧𝗵𝗲 𝗙𝗶𝗻𝗮𝗹 𝗦𝗲𝗮𝘀𝗼𝗻! ★ [𝟮𝟬𝟮𝟰]]\n\nFinal arc.",
  );

  // Very long title not truncated; no season number guessed when missing.
  const longName = "WorldEnd: What Do You Do at the End of the World? Are You Busy? Will You Save Us? Extended Title Edition 2026";
  const expectedLongBold =
    "[𝗧𝗶𝘁𝗹𝗲: 𝗪𝗼𝗿𝗹𝗱𝗘𝗻𝗱: 𝗪𝗵𝗮𝘁 𝗗𝗼 𝗬𝗼𝘂 𝗗𝗼 𝗮𝘁 𝘁𝗵𝗲 𝗘𝗻𝗱 𝗼𝗳 𝘁𝗵𝗲 𝗪𝗼𝗿𝗹𝗱? 𝗔𝗿𝗲 𝗬𝗼𝘂 𝗕𝘂𝘀𝘆? 𝗪𝗶𝗹𝗹 𝗬𝗼𝘂 𝗦𝗮𝘃𝗲 𝗨𝘀? 𝗘𝘅𝘁𝗲𝗻𝗱𝗲𝗱 𝗧𝗶𝘁𝗹𝗲 𝗘𝗱𝗶𝘁𝗶𝗼𝗻 𝟮𝟬𝟮𝟲]";
  assert.equal(formatMetaDescription(longName, "Overview."), `${expectedLongBold}\n\nOverview.`);
  assert.equal(formatMetaDescription("Frieren", "An elf mage travels."), "[𝗧𝗶𝘁𝗹𝗲: 𝗙𝗿𝗶𝗲𝗿𝗲𝗻]\n\nAn elf mage travels.");
});

test("serves metadata formatted once at publication across old u2 tokens, without changing episodes or catalogs", async () => {
  const edgeStore = new Map();
  const prevCaches = globalThis.caches;
  globalThis.caches = {
    default: {
      async match(req) {
        const stored = edgeStore.get(typeof req === "string" ? req : req.url);
        return stored ? stored.clone() : undefined;
      },
      async put(req, res) {
        edgeStore.set(typeof req === "string" ? req : req.url, res.clone());
      },
    },
  };

  try {
    const rawSynopsis = "[Next Airing: Episode 12 releases in 6d]\n\nAs tyranny engulfs the Clover Kingdom...";
    const rawCatalogDesc = "Catalog raw summary unchanged";
    const setupKeys = await setupKey("b".repeat(64));
    const { token: oldU2Token } = await newInstall(
      {
        primary: `https://aio.example/stremio/${profile}/manifest.json`,
        backup: `https://aio.example/stremio/backup-profile/manifest.json`,
        anime: `https://ani.example/${profile}/manifest.json`,
      },
      setupKeys,
      { watchlists: false },
    );

    const mockFetch = async (url) => {
      const u = typeof url === "string" ? new URL(url) : url instanceof Request ? new URL(url.url) : url;
      if (u.origin === "https://aio.example" && u.pathname.endsWith("/manifest.json")) {
        return Response.json({
          ...aio,
          catalogs: [{ type: "movie", id: "popular", name: "Popular" }, ...aio.catalogs],
        });
      }
      if (u.origin === "https://ani.example" && u.pathname.endsWith("/manifest.json")) return Response.json(ani);
      if (u.origin === "https://aio.example" && u.pathname.includes("/catalog/movie/popular")) {
        return Response.json({
          metas: [{
            id: "tt3228774",
            type: "movie",
            name: "Cruella",
            description: rawCatalogDesc,
            poster: "https://cdn.example/p.jpg",
          }],
        });
      }
      if (u.origin === "https://ani.example" && u.pathname.endsWith("/meta/series/kitsu%3A50024.json")) {
        return Response.json({
          meta: {
            id: "kitsu:50024",
            type: "series",
            name: "Black Clover Season 2",
            logo: "https://artworks.thetvdb.com/banners/v4/series/331753/clearlogo/611c1ac05c2.png",
            description: rawSynopsis,
            videos: [{ id: "kitsu:50024:1", title: "Ep 1", overview: "Original episode overview.", season: 1, episode: 1 }],
          },
        });
      }
      return Response.json({}, { status: 404 });
    };

    const pubEnv = {
      PUBLIC_SETUP_KEY: "b".repeat(64),
      PUBLIC_AIO_ORIGINS: "https://aio.example",
      PUBLIC_ANI_ORIGINS: "https://ani.example",
    };
    const gw1 = createGateway(mockFetch);
    const background = [];
    const ctx = { waitUntil(p) { background.push(p); }, passThroughOnException() {} };

    // 1. Old u2 token receives formatted meta.description while meta.name, logo, and episode overviews stay raw.
    const res1 = await gw1.fetch(new Request(`https://gw.test/${oldU2Token}/meta/series/kitsu%3A50024.json`), pubEnv, ctx);
    await Promise.all(background.splice(0));
    assert.equal(res1.status, 200);
    const { meta: meta1 } = await res1.json();
    assert.equal(meta1.name, "Black Clover Season 2");
    assert.equal(meta1.logo, "https://artworks.thetvdb.com/banners/v4/series/331753/clearlogo/611c1ac05c2.png");
    assert.equal(meta1.videos[0].overview, "Original episode overview.");
    assert.equal(
      meta1.description,
      "[𝗧𝗶𝘁𝗹𝗲: 𝗕𝗹𝗮𝗰𝗸 𝗖𝗹𝗼𝘃𝗲𝗿 𝗦𝗲𝗮𝘀𝗼𝗻 𝟮]\n[Next Airing: Episode 12 releases in 6d]\n\nAs tyranny engulfs the Clover Kingdom...",
    );

    // 2. Verify L2 cached payload published formatted description once without leaking raw unformatted payload.
    const cachedPair = [...edgeStore].find(([, r]) => r.headers.get("x-um-meta")?.includes("metaDescriptionFormatted"));
    const cachedMetaEntry = cachedPair?.[1];
    assert.ok(cachedMetaEntry);
    const published = await cachedMetaEntry.clone().text();
    assert.equal(JSON.parse(published).meta.description, meta1.description);

    // 3. Second gateway instance (empty L1 RAM) hitting L2 Edge Cache streams exact formatted bytes with zero re-serialization.
    const gw2 = createGateway(async () => new Response(null, { status: 500 }));
    const res2 = await gw2.fetch(new Request(`https://gw.test/${oldU2Token}/meta/series/kitsu%3A50024.json`), pubEnv, ctx);
    assert.equal(res2.status, 200);
    assert.equal(await res2.text(), published);

    // 4. Subsequent L1 hit & HEAD both succeed cleanly with formatted output and untouched cache, and legacy unformatted L2 snapshots upgrade cleanly.
    const l1Res = await gw2.fetch(new Request(`https://gw.test/${oldU2Token}/meta/series/kitsu%3A50024.json`), pubEnv, ctx);
    assert.equal(l1Res.status, 200);
    assert.equal((await l1Res.json()).meta.description, meta1.description);
    const headRes = await gw2.fetch(new Request(`https://gw.test/${oldU2Token}/meta/series/kitsu%3A50024.json`, { method: "HEAD" }), pubEnv, ctx);
    assert.equal(headRes.status, 200);
    assert.equal(await headRes.text(), "");

    const legacyHeaders = new Headers(cachedMetaEntry.headers);
    const legacyMetadata = JSON.parse(legacyHeaders.get("x-um-meta"));
    delete legacyMetadata.metaDescriptionFormatted;
    legacyHeaders.set("x-um-meta", JSON.stringify(legacyMetadata));
    edgeStore.set(cachedPair[0], new Response(JSON.stringify({ meta: { ...meta1, description: rawSynopsis } }), { headers: legacyHeaders }));
    const legacyGateway = createGateway(async () => { throw new Error("Legacy conversion must not use upstream"); });
    const legacy = await legacyGateway.fetch(new Request(`https://gw.test/${oldU2Token}/meta/series/kitsu%3A50024.json`), pubEnv, ctx);
    assert.equal(await legacy.text(), published);

    // 5. Catalog responses remain completely unchanged.
    const catRes = await gw1.fetch(new Request(`https://gw.test/${oldU2Token}/catalog/movie/aio.movie.popular.json`), pubEnv, ctx);
    assert.equal(catRes.status, 200);
    const { metas } = await catRes.json();
    assert.equal(metas[0].description, rawCatalogDesc);
  } finally {
    globalThis.caches = prevCaches;
  }
});

test("heals hijacked anime OVA catalog cards (Black Clover Jump Festa) with zero impact on healthy cards, genuine specials, or Backup hedge", async () => {
  const prevCaches = globalThis.caches;
  const edgeStore = new Map();
  globalThis.caches = {
    default: {
      async match(req) {
        const stored = edgeStore.get(typeof req === "string" ? req : req.url);
        return stored ? stored.clone() : undefined;
      },
      async put(req, res) {
        edgeStore.set(typeof req === "string" ? req : req.url, res.clone());
      },
    },
  };

  let tmdbCalls = 0;
  let kitsuCalls = 0;
  let backupCalls = 0;

  try {
    const trendingManifest = {
      ...aio,
      catalogs: [
        { type: "series", id: "trakt_trending", name: "Trending Global" },
        { type: "series", id: "tmdb.trending", name: "TMDB Trending" },
        { type: "movie", id: "tmdb.trending", name: "TMDB Trending Movies" },
      ],
    };

    const makeGw = () => createGateway(async (url) => {
      const u = typeof url === "string" ? new URL(url) : url instanceof Request ? new URL(url.url) : url;
      if (u.origin === "https://backup.example") {
        backupCalls++;
        if (u.pathname.endsWith("/manifest.json")) return Response.json(trendingManifest);
        return Response.json({ metas: [] });
      }
      if (u.origin === "https://aio.example" && u.pathname.endsWith("/manifest.json")) return Response.json(trendingManifest);
      if (u.origin === "https://ani.example" && u.pathname.endsWith("/manifest.json")) return Response.json(ani);

      if (u.origin === "https://aio.example" && u.pathname.endsWith("/catalog/series/trakt_trending.json")) {
        return Response.json({
          metas: [
            {
              id: "tt7441658",
              type: "series",
              name: "Black Clover: Jump Festa 2016 Special",
              releaseInfo: "2016",
              poster: "https://s4.anilist.co/file/anilistcdn/media/anime/cover/medium/bx87528.png",
            },
            {
              id: "tt11000001",
              type: "series",
              name: "Special Ops: Lioness",
              releaseInfo: "2023",
              poster: "https://image.tmdb.org/t/p/w500/lioness.jpg",
            },
            {
              id: "tt0455275",
              type: "series",
              name: "Prison Break",
              releaseInfo: "2005",
              poster: "https://image.tmdb.org/t/p/w500/pb.jpg",
            },
          ],
        });
      }
      if (u.origin === "https://aio.example" && u.pathname.endsWith("/catalog/series/tmdb.trending.json")) {
        return Response.json({
          metas: [
            {
              id: "tmdb:73223",
              type: "series",
              name: "Black Clover: Jump Festa 2016 Special",
              releaseInfo: "2016",
              poster: "https://s4.anilist.co/file/anilistcdn/media/anime/cover/medium/bx87528.png",
            },
          ],
        });
      }
      if (u.origin === "https://aio.example" && u.pathname.endsWith("/catalog/movie/tmdb.trending.json")) {
        return Response.json({
          metas: [{ id: "tt1375666", type: "movie", name: "Inception", releaseInfo: "2010", poster: "https://image.tmdb.org/t/p/w500/inc.jpg" }],
        });
      }

      if (u.origin === "https://api.themoviedb.org") {
        tmdbCalls++;
        if (u.pathname === "/3/find/tt7441658") {
          return Response.json({ tv_results: [{ id: 73223 }] });
        }
        if (u.pathname === "/3/tv/73223") {
          return Response.json({
            id: 73223,
            name: "Black Clover",
            poster_path: "/black-clover-tv.jpg",
            first_air_date: "2017-10-03",
            status: "Returning Series",
            in_production: true,
            external_ids: { imdb_id: "tt7441658", tvdb_id: 331753 },
            seasons: [{ season_number: 1, air_date: "2017-10-03", episode_count: 170 }],
          });
        }
        if (u.pathname === "/3/find/tt11000001") {
          return Response.json({ tv_results: [{ id: 110001 }] });
        }
        if (u.pathname === "/3/tv/110001") {
          return Response.json({
            id: 110001,
            name: "Special Ops: Lioness",
            poster_path: "/lioness.jpg",
            first_air_date: "2023-07-23",
            external_ids: { imdb_id: "tt11000001", tvdb_id: 420001 },
            seasons: [],
          });
        }
      }

      if (u.origin === "https://kitsu.app") {
        kitsuCalls++;
        if (u.searchParams.get("filter[externalId]") === "331753/1") {
          return Response.json({
            included: [{ id: "13209", type: "anime", attributes: { subtype: "tv", episodeCount: 170, startDate: "2017-10-03" } }],
          });
        }
        return Response.json({ included: [] });
      }
      return Response.json({}, { status: 404 });
    });

    const catEnv = {
      ...env,
      AIOMETADATA_BACKUP_MANIFEST_URL: `https://backup.example/stremio/${profile}/manifest.json`,
      AIOMETADATA_BACKUP_ORIGIN: "https://backup.example",
      TMDB_API_KEY: "test-tmdb-key",
    };
    const waited = [];
    const ctx = { waitUntil(p) { waited.push(p); }, passThroughOnException() {} };

    // 1. Healthy movie catalog triggers 0 TMDB/Kitsu lookups.
    const gw1 = makeGw();
    const movieCat = await gw1.fetch(new Request(`https://gw.test/${key}/catalog/movie/aio.movie.tmdb.trending.json`), catEnv, ctx);
    assert.equal(movieCat.status, 200);
    assert.equal(tmdbCalls, 0);
    assert.equal(kitsuCalls, 0);

    // 2. Trending Global heals Black Clover card (tt7441658) while preserving Special Ops: Lioness & Prison Break and not triggering Backup.
    const seriesCat = await gw1.fetch(new Request(`https://gw.test/${key}/catalog/series/aio.series.trakt_trending.json`), catEnv, ctx);
    await Promise.all(waited.splice(0));
    assert.equal(seriesCat.status, 200);
    const body = await seriesCat.json();
    assert.equal(body.metas[0].id, "tt7441658");
    assert.equal(body.metas[0].name, "Black Clover");
    assert.equal(body.metas[0].releaseInfo, "2017-");
    assert.equal(body.metas[0].poster, "https://image.tmdb.org/t/p/w500/black-clover-tv.jpg");
    assert.equal(body.metas[1].name, "Special Ops: Lioness");
    assert.equal(body.metas[1].poster, "https://image.tmdb.org/t/p/w500/lioness.jpg");
    assert.equal(body.metas[2].name, "Prison Break");
    assert.equal(backupCalls, 0);

    // 3. Cold isolate reading TMDB Trending (tmdb:73223) uses L2 alias heal:v1:tmdb:73223 with 0 extra TMDB/Kitsu calls.
    const callsBefore = tmdbCalls + kitsuCalls;
    const gw2 = makeGw();
    const tmdbSeriesCat = await gw2.fetch(new Request(`https://gw.test/${key}/catalog/series/aio.series.tmdb.trending.json`), catEnv, ctx);
    await Promise.all(waited.splice(0));
    assert.equal(tmdbSeriesCat.status, 200);
    const tmdbBody = await tmdbSeriesCat.json();
    assert.equal(tmdbBody.metas[0].id, "tmdb:73223");
    assert.equal(tmdbBody.metas[0].name, "Black Clover");
    assert.equal(tmdbBody.metas[0].releaseInfo, "2017-");
    assert.equal(tmdbBody.metas[0].poster, "https://image.tmdb.org/t/p/w500/black-clover-tv.jpg");
    assert.equal(tmdbCalls + kitsuCalls, callsBefore);

    // 4. If cold catalog card healing exceeds the 950ms foreground budget, return HTTP 200 immediately without caching
    //    the unhealed snapshot, finish in background, and serve healed Black Clover on the next request.
    let slowRelease;
    const slowGate = new Promise((r) => { slowRelease = r; });
    const slowGw = createGateway(async (url) => {
      const u = typeof url === "string" ? new URL(url) : url instanceof Request ? new URL(url.url) : url;
      if (u.origin === "https://aio.example" && u.pathname.endsWith("/manifest.json")) return Response.json(trendingManifest);
      if (u.origin === "https://ani.example" && u.pathname.endsWith("/manifest.json")) return Response.json(ani);
      if (u.origin === "https://aio.example" && u.pathname.endsWith("/catalog/series/trakt_trending.json")) {
        return Response.json({
          metas: [{ id: "tt7441658", type: "series", name: "Black Clover: Jump Festa 2016 Special", releaseInfo: "2016", poster: "https://s4.anilist.co/file/anilistcdn/media/anime/cover/medium/bx87528.png" }],
        });
      }
      if (u.origin === "https://api.themoviedb.org") {
        await slowGate;
        if (u.pathname === "/3/find/tt7441658") return Response.json({ tv_results: [{ id: 73223 }] });
        if (u.pathname === "/3/tv/73223") {
          return Response.json({
            id: 73223, name: "Black Clover", poster_path: "/black-clover-tv.jpg", first_air_date: "2017-10-03",
            status: "Returning Series", in_production: true, external_ids: { imdb_id: "tt7441658", tvdb_id: 331753 },
            seasons: [{ season_number: 1, air_date: "2017-10-03", episode_count: 170 }],
          });
        }
      }
      if (u.origin === "https://kitsu.app" && u.searchParams.get("filter[externalId]") === "331753/1") {
        return Response.json({
          included: [{ id: "13209", type: "anime", attributes: { subtype: "tv", episodeCount: 170, startDate: "2017-10-03" } }],
        });
      }
      return Response.json({}, { status: 404 });
    });
    const prevEdge = globalThis.caches;
    globalThis.caches = undefined;
    try {
      const slowCtxWaits = [];
      const slowCtx = { waitUntil(p) { slowCtxWaits.push(p); }, passThroughOnException() {} };
      const fastFallback = await slowGw.fetch(new Request(`https://gw.test/${key}/catalog/series/aio.series.trakt_trending.json`), catEnv, slowCtx);
      assert.equal(fastFallback.status, 200);
      assert.equal(fastFallback.headers.get("cache-control"), "private, no-store");
      slowRelease();
      await Promise.all(slowCtxWaits);
      const nextRead = await slowGw.fetch(new Request(`https://gw.test/${key}/catalog/series/aio.series.trakt_trending.json`), catEnv, slowCtx);
      assert.equal(nextRead.status, 200);
      assert.notEqual(nextRead.headers.get("cache-control"), "private, no-store");
      assert.equal((await nextRead.json()).metas[0].name, "Black Clover");
    } finally {
      globalThis.caches = prevEdge;
    }
  } finally {
    globalThis.caches = prevCaches;
  }
});

const testPosterTemplate = "https://postersplus.gateway.cc/poster?tmdb_id={tmdb_id?}&imdb_id={imdb_id?}&stremio_id={id}&type={type}&shape={shape}&pc=stremio_tv_nuvio&fbs=photoreal";
const rasterPosterFixture = Uint8Array.from(Buffer.from("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA", "base64"));

test("custom poster template prefers signed /poster URL, strips secrets, maps anime->series, and skips unsupported IDs/square shape", async () => {
  const seenPosterUrls = [];
  const h = harness((url) => {
    if (url.hostname === "postersplus.slokker.cc") {
      seenPosterUrls.push(url.href);
      return new Response(rasterPosterFixture, {
        status: 200,
        headers: { "content-type": "image/webp" },
      });
    }
    if (url.pathname.includes("/catalog/anime/anisync_search")) {
      return {
        metas: [
          { id: "kitsu:12", type: "anime", name: "One Piece", poster: "https://media.kitsu.app/one-piece.png" },
          { id: "kitsu:785", type: "movie", name: "Angel's Egg", poster: "https://media.kitsu.app/egg.jpg" },
        ],
      };
    }
    if (url.pathname.includes("/catalog/series/search.series")) {
      return {
        metas: [
          { id: "tt0903747", type: "series", name: "Breaking Bad", tmdbId: 1396, poster: "https://image.tmdb.org/t/p/w500/bb.jpg" },
          { id: "tvmaze:169", type: "series", name: "TVMaze Show", poster: "https://cdn.example/tvmaze.jpg" },
          { id: "tvdbc:10", type: "series", name: "Collection", poster: "https://cdn.example/tvdbc.jpg", posterShape: "square" },
        ],
      };
    }
    if (url.pathname.includes("/meta/series/kitsu%3A244")) {
      return { meta: { ...native, imdb_id: "tt0434665", tmdbId: 30984 } };
    }
  }, {
    POSTER_URL_TEMPLATE: testPosterTemplate.replace("postersplus.gateway.cc", "postersplus.slokker.cc"),
    TMDB_API_KEY: "secret-tmdb-val",
    MDBLIST_API_KEY: "secret-mdb-val",
  });

  // 1. Anime search catalog maps type=anime -> type=series and keeps movie as movie
  const aniCat = await h.request(`/${key}/catalog/anime/ani.anime.anisync_search_series/search=One.json`);
  assert.equal(aniCat.status, 200);
  const aniBody = await aniCat.json();
  assert.equal(aniBody.metas.length, 1);
  assert.ok(aniBody.metas[0].poster.startsWith("http://localhost:8787/poster?"));
  assert.equal(aniBody.metas[0].poster.includes("secret-tmdb-val"), false);
  assert.equal(aniBody.metas[0].poster.includes("secret-mdb-val"), false);
  const aniPosterUrl = new URL(aniBody.metas[0].poster);
  assert.equal(aniPosterUrl.searchParams.get("id"), "kitsu:12");
  assert.equal(aniPosterUrl.searchParams.get("type"), "series");
  assert.equal(aniPosterUrl.searchParams.get("shape"), "landscape");
  assert.equal(aniPosterUrl.searchParams.get("fb"), "https://media.kitsu.app/one-piece.png");

  // 2. Series catalog preserves unsupported tvmaze: without im/tmdb and square posterShape
  const serCat = await h.request(`/${key}/catalog/series/aio.series.search.series/search=Breaking.json`);
  assert.equal(serCat.status, 200);
  const serBody = await serCat.json();
  const bb = serBody.metas.find((m) => m.id === "tt0903747");
  const tvmaze = serBody.metas.find((m) => m.id === "tvmaze:169");
  const tvdbc = serBody.metas.find((m) => m.id === "tvdbc:10");
  assert.ok(bb.poster.startsWith("http://localhost:8787/poster?"));
  assert.equal(new URL(bb.poster).searchParams.get("tmdb_id"), "1396");
  assert.equal(new URL(bb.poster).searchParams.get("imdb_id"), "tt0903747");
  assert.equal(tvmaze.poster, "https://cdn.example/tvmaze.jpg");
  assert.equal(tvdbc.poster, "https://cdn.example/tvdbc.jpg");

  // 3. Meta detail uses custom /poster while keeping background, videos, and IDs intact
  const metaRes = await h.request(`/${key}/meta/series/${encodeURIComponent("kitsu:244")}.json`);
  assert.equal(metaRes.status, 200);
  const metaBody = await metaRes.json();
  assert.equal(metaBody.meta.id, "kitsu:244");
  assert.equal(metaBody.meta.background, "https://cdn.example/bleach-background.jpg");
  assert.equal(metaBody.meta.videos[0].thumbnail, "https://cdn.example/64.jpg");
  const metaPosterUrl = new URL(metaBody.meta.poster);
  assert.equal(metaPosterUrl.pathname, "/poster");
  assert.equal(metaPosterUrl.searchParams.get("id"), "kitsu:244");
  assert.equal(metaPosterUrl.searchParams.get("imdb_id"), "tt0434665");
  assert.equal(metaPosterUrl.searchParams.get("tmdb_id"), "30984");

  // 4. Fetching the signed /poster URL serves WebP from upstream and injects server keys only upstream
  const imgRes = await h.request(metaPosterUrl.pathname + metaPosterUrl.search);
  assert.equal(imgRes.status, 200);
  assert.equal(imgRes.headers.get("content-type"), "image/webp");
  assert.equal(imgRes.headers.get("access-control-allow-origin"), "*");
  assert.match(imgRes.headers.get("cache-control") ?? "", /^private, max-age=86400/);
  assert.equal(seenPosterUrls.length, 1);
  const upstreamCall = new URL(seenPosterUrls[0]);
  assert.equal(upstreamCall.searchParams.get("stremio_id"), "kitsu:244");
  assert.equal(upstreamCall.searchParams.get("tmdb_id"), "30984");
  assert.equal(upstreamCall.searchParams.get("imdb_id"), "tt0434665");
  assert.equal(upstreamCall.searchParams.get("tmdb_key"), "secret-tmdb-val");
  assert.equal(upstreamCall.searchParams.get("mdblist_key"), "secret-mdb-val");
});

test("/poster falls back cleanly to backup AIO/AniSync poster on Unknown Title placeholder, HTTP errors, and timeouts without leaking SSRF", async () => {
  // Tampered signature must fail closed with 403 before any upstream request
  let upstreamCount = 0;
  const hTamper = harness(() => { upstreamCount++; return new Response("nope", { status: 500 }); }, {
    POSTER_URL_TEMPLATE: testPosterTemplate,
  });
  const forged = await hTamper.request("/poster?id=tt1375666&type=movie&shape=poster&fb=https%3A%2F%2Fevil.example%2Fx.jpg&sig=bad");
  assert.equal(forged.status, 403);
  assert.equal(upstreamCount, 0);

  let mode = "error503";
  const hFallback = harness((url) => {
    if (url.hostname === "postersplus.gateway.cc") {
      if (mode === "error503") return new Response("down", { status: 503 });
      if (mode === "error400") return Response.json({ detail: "Invalid" }, { status: 400 });
      if (mode === "notImage") return new Response("<html>oops</html>", { status: 200, headers: { "content-type": "text/html" } });
    }
    if (url.pathname.includes("/catalog/movie/")) {
      return {
        metas: [
          { id: "tt1375666", type: "movie", name: "Inception", poster: "https://image.tmdb.org/t/p/w500/inception.jpg" },
          { id: "tt0482571", type: "movie", name: "No Backup Movie" },
        ],
      };
    }
  }, {
    POSTER_URL_TEMPLATE: testPosterTemplate,
    AIOMETADATA_MANIFEST_URL: `https://aio.example/stremio/${profile}/manifest.json`,
  });
  // Override aio manifest to include movie catalog
  const movieAio = {
    ...aio,
    catalogs: [{ type: "movie", id: "tmdb.trending", name: "Trending" }],
  };
  const edgeStore = new Map();
  const prevCaches = globalThis.caches;
  globalThis.caches = {
    default: {
      async match(req) { const r = edgeStore.get(req.url); return r ? r.clone() : undefined; },
      async put(req, res) { edgeStore.set(req.url, res.clone()); },
    },
  };
  try {
    const gw = createGateway(async (url) => {
      const u = typeof url === "string" ? new URL(url) : url instanceof Request ? new URL(url.url) : url;
      if (u.hostname === "aio.example" && u.pathname.endsWith("/manifest.json")) return Response.json(movieAio);
      if (u.hostname === "ani.example" && u.pathname.endsWith("/manifest.json")) return Response.json(ani);
      if (u.hostname === "aio.example" && u.pathname.includes("/catalog/movie/")) {
        return Response.json({
          metas: [
            { id: "tt1375666", type: "movie", name: "Inception", poster: "https://image.tmdb.org/t/p/w500/inception.jpg" },
            { id: "tt0482571", type: "movie", name: "No Backup Movie" },
          ],
        });
      }
      if (u.hostname === "postersplus.gateway.cc") {
        if (mode === "error503") return new Response("down", { status: 503 });
        if (mode === "error400") return Response.json({ detail: "Invalid" }, { status: 400 });
        const body = mode === "invalidImage" ? "invalid raster" : rasterPosterFixture;
        return new Response(body, { status: 200, headers: { "content-type": "image/webp" } });
      }
      return Response.json({}, { status: 404 });
    });
    const testEnv = { ...env, POSTER_URL_TEMPLATE: testPosterTemplate };
    const waited = [];
    const ctx = { waitUntil(p) { waited.push(p); }, passThroughOnException() {} };
    const catRes = await gw.fetch(new Request(`https://gw.test/${key}/catalog/movie/aio.movie.tmdb.trending.json`), testEnv, ctx);
    const catBody = await catRes.json();
    const withBackup = new URL(catBody.metas[0].poster);
    const noBackup = new URL(catBody.metas[1].poster);

    const posterCacheCount = () => [...edgeStore.keys()].filter((k) => k.includes("/poster/v2/")).length;

    // 503 transient failure -> 302 to backup, NOT cached in L2 so recovery works on retry
    mode = "error503";
    const r503 = await gw.fetch(new Request(withBackup), testEnv, ctx);
    await Promise.all(waited.splice(0));
    assert.equal(r503.status, 302);
    assert.equal(r503.headers.get("location"), "https://image.tmdb.org/t/p/w500/inception.jpg");
    assert.equal(r503.headers.get("cache-control"), "private, no-store");
    assert.equal(posterCacheCount(), 0);

    // Recovery succeeds -> 200 WebP cached in L2 Edge Cache
    mode = "ok";
    const rOk = await gw.fetch(new Request(withBackup), testEnv, ctx);
    await Promise.all(waited.splice(0));
    assert.equal(rOk.status, 200);
    assert.equal(rOk.headers.get("content-type"), "image/webp");
    assert.equal(posterCacheCount(), 1);

    // Subsequent fetch hits L2 Edge Cache even if upstream would fail
    mode = "error503";
    const rCached = await gw.fetch(new Request(withBackup), testEnv, ctx);
    assert.equal(rCached.status, 200);
    assert.equal(rCached.headers.get("content-type"), "image/webp");

    mode = "invalidImage";
    assert.equal((await gw.fetch(new Request(noBackup), testEnv)).status, 404);

    // 400 permanent error with no backup -> 404 (not 500 or placeholder)
    mode = "error400";
    const rNoBackup = await gw.fetch(new Request(noBackup), testEnv, ctx);
    assert.equal(rNoBackup.status, 404);
  } finally {
    globalThis.caches = prevCaches;
  }
  void hFallback;
});

test("/poster supports OPTIONS/HEAD, landscape shape, u2 public installs without rate-limit hits, and rejects Unknown Title placeholder bytes", async () => {
  const setupSecret = "a".repeat(64);
  const keys = await setupKey(setupSecret);
  const { token: u2Token } = await newInstall({
    primary: `https://aio.example/stremio/${profile}/manifest.json`,
    backup: `https://backup.example/stremio/${profile}/manifest.json`,
    anime: `https://ani.example/${profile}/manifest.json`,
    poster: testPosterTemplate,
  }, keys, { watchlists: true });

  let limitCalls = 0;
  let upstreamPosterCalls = 0;
  const h = harness((url) => {
    if (url.hostname === "postersplus.gateway.cc") {
      upstreamPosterCalls++;
      return new Response(rasterPosterFixture, {
        status: 200,
        headers: { "content-type": "image/webp" },
      });
    }
    if (url.pathname.endsWith("/manifest.json")) {
      if (url.hostname === "ani.example") return ani;
      return {
        ...aio,
        catalogs: [
          { type: "series", id: "landscape.list", name: "Landscape", posterShape: "landscape" },
        ],
      };
    }
    if (url.pathname.includes("/catalog/series/landscape.list")) {
      return {
        metas: [{ id: "tt0903747", type: "series", name: "Breaking Bad", poster: "https://cdn.example/bb-wide.jpg" }],
      };
    }
  }, {
    PUBLIC_SETUP_KEY: setupSecret,
    PUBLIC_AIO_ORIGINS: "https://aio.example,https://backup.example",
    PUBLIC_ANI_ORIGINS: "https://ani.example",
    POSTER_URL_TEMPLATE: testPosterTemplate,
    PUBLIC_INSTALL_LIMIT: {
      async limit() {
        limitCalls++;
        return { success: limitCalls <= 1 };
      },
    },
  });

  // 1. u2 catalog consumes 1 install rate-limit call and emits shape=landscape
  const catRes = await h.request(`/${u2Token}/catalog/series/aio.series.landscape.list.json`);
  assert.equal(catRes.status, 200);
  const catBody = await catRes.json();
  const posterUrl = new URL(catBody.metas[0].poster);
  assert.equal(posterUrl.searchParams.get("shape"), "landscape");
  assert.equal(limitCalls, 1);

  // 2. /poster OPTIONS + HEAD + GET do NOT touch PUBLIC_INSTALL_LIMIT (even though next install call would be blocked!)
  const optRes = await h.request(posterUrl.pathname + posterUrl.search, { method: "OPTIONS" });
  assert.equal(optRes.status, 204);
  const headRes = await h.request(posterUrl.pathname + posterUrl.search, { method: "HEAD" });
  assert.equal(headRes.status, 200);
  assert.equal(await headRes.text(), "");
  const getRes = await h.request(posterUrl.pathname + posterUrl.search);
  assert.equal(getRes.status, 200);
  assert.equal(limitCalls, 1);
  assert.equal(upstreamPosterCalls, 2);

  // 3. Unsafe POSTER_URL_TEMPLATE (http:// or loopback) is ignored cleanly and preserves upstream posters
  const unsafeH = harness((url) => {
    if (url.pathname.includes("/meta/series/")) return { meta: imdb };
  }, {
    POSTER_URL_TEMPLATE: "http://127.0.0.1:9999/poster?stremio_id={id}",
  });
  const unsafeMeta = await unsafeH.request(`/${key}/meta/series/${imdb.id}.json`);
  assert.equal(unsafeMeta.status, 200);
});

test("handlePosterRequest rejects Unknown Title placeholder HTTP 200 images and caches backup 302 fallback", async () => {
  assert.ok(unknownPosterPlaceholderDigests.has("c0306e06c9ea97c575c4a46ad9428221cb3479fb6337a412c22d5ccfab5f94c5"));
  assert.ok(unknownPosterPlaceholderDigests.has("775e725d28bb519740beb87649cf9e605aec46e2017e9f927dde55ccf82fa8cf"));

  const placeholderBytes = rasterPosterFixture;
  const placeholderDigest = await sha256Hex(placeholderBytes);
  const signingKey = await derivePosterSigningKey("b".repeat(64));
  const config = await parsePosterTemplate(testPosterTemplate, "https://gw.test", () => true);
  assert.ok(signingKey && config);

  const signed = await signPosterFields(signingKey, {
    id: "tt99999999",
    type: "movie",
    shape: "poster",
    fb: "https://cdn.example/real-backup.jpg",
    v: config.digest,
  });

  const edgeStore = new Map();
  const prevCaches = globalThis.caches;
  globalThis.caches = {
    default: {
      async match(req) { const r = edgeStore.get(req.url); return r ? r.clone() : undefined; },
      async put(req, res) { edgeStore.set(req.url, res.clone()); },
    },
  };
  let upstreamCalls = 0;
  try {
    const waited = [];
    const ctx = { waitUntil(p) { waited.push(p); }, passThroughOnException() {} };
    const reqUrl = new URL(`https://gw.test/poster?${signed.toString()}`);
    const res1 = await handlePosterRequest(new Request(reqUrl), reqUrl, {
      config,
      signingKey,
      keys: {},
      fetchUpstream: async () => {
        upstreamCalls++;
        return new Response(placeholderBytes, { status: 200, headers: { "content-type": "image/webp" } });
      },
      isAllowedHost: () => true,
      selfOrigin: "https://gw.test",
      ctx,
      unknownDigests: new Set([placeholderDigest]),
    });
    await Promise.all(waited.splice(0));
    assert.equal(res1.status, 302);
    assert.equal(res1.headers.get("location"), "https://cdn.example/real-backup.jpg");
    assert.equal(res1.headers.get("cache-control"), "private, max-age=3600");
    assert.equal(upstreamCalls, 1);

    // Second call uses cached 302 decision without hitting upstream again
    const res2 = await handlePosterRequest(new Request(reqUrl), reqUrl, {
      config,
      signingKey,
      keys: {},
      fetchUpstream: async () => {
        upstreamCalls++;
        return new Response(placeholderBytes, { status: 200, headers: { "content-type": "image/webp" } });
      },
      isAllowedHost: () => true,
      selfOrigin: "https://gw.test",
      ctx,
      unknownDigests: new Set([placeholderDigest]),
    });
    assert.equal(res2.status, 302);
    assert.equal(res2.headers.get("location"), "https://cdn.example/real-backup.jpg");
    assert.equal(upstreamCalls, 1);
  } finally {
    globalThis.caches = prevCaches;
  }
});

test("setup seals optional custom poster URL in u2 token, validates templates, and uses default posters when omitted", async () => {
  const setupSecret = "c".repeat(64);
  const setupEnv = {
    PUBLIC_SETUP_KEY: setupSecret,
    PUBLIC_AIO_ORIGINS: "https://aio.example,https://backup.example",
    PUBLIC_ANI_ORIGINS: "https://ani.example",
    // Even if operator env sets POSTER_URL_TEMPLATE, public u2 installs without poster opt-in keep default provider posters.
    POSTER_URL_TEMPLATE: testPosterTemplate,
    PUBLIC_SETUP_LIMIT: { async limit() { return { success: true }; } },
  };
  let installLimitCalls = 0;
  const userPosterTemplate = "https://postersplus.gateway.cc/poster?tmdb_id={tmdb_id?}&imdb_id={imdb_id?}&stremio_id={id}&type={type}&shape={shape}&tmdb_key=user-tmdb-secret&mdblist_key=user-mdb-secret&label=one%26two%2Bthree%23four&theme=Inception";
  const rpdbTemplate = "https://rpdb.gateway.cc/user-rpdb-secret/imdb/poster-default/{imdb_id}.jpg";
  const seenUpstream = [];
  const gw = createGateway(async (url) => {
    const u = typeof url === "string" ? new URL(url) : url instanceof Request ? new URL(url.url) : url;
    seenUpstream.push(u.href);
    if (u.hostname === "aio.example" && u.pathname.endsWith("/manifest.json")) {
      return Response.json({
        ...aio,
        catalogs: [{ type: "movie", id: "tmdb.trending", name: "Trending" }],
      });
    }
    if (u.hostname === "backup.example" && u.pathname.endsWith("/manifest.json")) {
      return Response.json({
        ...aio,
        catalogs: [{ type: "movie", id: "tmdb.trending", name: "Trending" }],
      });
    }
    if (u.hostname === "ani.example" && u.pathname.endsWith("/manifest.json")) return Response.json(ani);
    if (u.hostname === "aio.example" && u.pathname.includes("/catalog/movie/")) {
      return Response.json({
        metas: [{ id: "tt1375666", type: "movie", name: "Inception", tmdbId: 27205, poster: "https://image.tmdb.org/t/p/w500/inception.jpg" }],
      });
    }
    if (u.hostname === "ani.example" && u.pathname.includes("/meta/series/kitsu%3A43078")) {
      return Response.json({
        meta: { id: "kitsu:43078", type: "series", name: "Bleach TYBW", poster: "https://media.kitsu.app/tybw.jpg", videos: [{ id: "kitsu:43078:1", season: 1, episode: 1, title: "Ep 1" }] },
      });
    }
    if (u.hostname === "postersplus.gateway.cc") {
      return new Response(rasterPosterFixture, { status: 200, headers: { "content-type": "image/webp" } });
    }
    if (u.hostname === "rpdb.gateway.cc") {
      return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), { status: 200, headers: { "content-type": "image/jpeg" } });
    }
    return Response.json({}, { status: 404 });
  });

  const postSetup = (body) => gw.fetch(new Request("https://gw.test/api/setup", {
    method: "POST",
    headers: { origin: "https://gw.test", "content-type": "application/json" },
    body: JSON.stringify({
      primary: `https://aio.example/stremio/${profile}/manifest.json`,
      backup: `https://backup.example/stremio/${profile}/manifest.json`,
      anime: `https://ani.example/${profile}/manifest.json`,
      prefs: { watchlists: true },
      ...body,
    }),
  }), setupEnv);

  // 1. Invalid poster template (missing placeholder or unsafe URL) returns 400 invalid_poster_template
  const badRes1 = await postSetup({ poster: "https://postersplus.gateway.cc/poster?foo=bar" });
  assert.equal(badRes1.status, 400);
  assert.deepEqual(await badRes1.json(), { error: "invalid_poster_template", field: "poster" });

  const badRes2 = await postSetup({ poster: "http://127.0.0.1:8080/poster?id={id}" });
  assert.equal(badRes2.status, 400);
  assert.deepEqual(await badRes2.json(), { error: "invalid_poster_template", field: "poster" });

  // 2. Omitting poster -> summary.posterService=false and catalog uses default provider poster
  const defaultSetup = await postSetup({});
  assert.equal(defaultSetup.status, 201);
  const defaultJson = await defaultSetup.json();
  assert.equal(defaultJson.summary.posterService, false);
  const defaultToken = defaultJson.manifestPath.split("/")[1];
  const defaultCat = await gw.fetch(new Request(`https://gw.test/${defaultToken}/catalog/movie/aio.movie.tmdb.trending.json`), setupEnv);
  assert.equal(defaultCat.status, 200);
  assert.equal((await defaultCat.json()).metas[0].poster, "https://image.tmdb.org/t/p/w500/inception.jpg");

  // 3. Providing user custom poster URL seals it into u2, strips secrets from catalog JSON, and injects user keys upstream
  const customSetup = await postSetup({ poster: userPosterTemplate });
  assert.equal(customSetup.status, 201);
  const customJson = await customSetup.json();
  assert.equal(customJson.summary.posterService, true);
  const customToken = customJson.manifestPath.split("/")[1];
  const runtimeEnv = {
    ...setupEnv,
    PUBLIC_INSTALL_LIMIT: {
      async limit() {
        installLimitCalls++;
        return { success: installLimitCalls <= 1 };
      },
    },
  };
  const customCat = await gw.fetch(new Request(`https://gw.test/${customToken}/catalog/movie/aio.movie.tmdb.trending.json`), runtimeEnv);
  assert.equal(customCat.status, 200);
  const customCard = (await customCat.json()).metas[0];
  assert.equal(customCard.name, "Inception");
  const customPoster = customCard.poster;
  assert.ok(customPoster.startsWith(`https://gw.test/${customToken}/poster?`));
  assert.equal(customPoster.includes("user-tmdb-secret"), false);
  assert.equal(customPoster.includes("user-mdb-secret"), false);

  // Fetching /{u2}/poster skips install rate limit and passes user's sealed keys upstream
  const imgRes = await gw.fetch(new Request(customPoster), runtimeEnv);
  assert.equal(imgRes.status, 200);
  assert.equal(imgRes.headers.get("content-type"), "image/webp");
  assert.equal(installLimitCalls, 1);
  const hit = seenUpstream.find((u) => u.startsWith("https://postersplus.gateway.cc/"));
  assert.ok(hit);
  assert.equal(new URL(hit).searchParams.get("label"), "one&two+three#four");
  assert.ok(hit.includes("tmdb_key=user-tmdb-secret") && hit.includes("mdblist_key=user-mdb-secret"));

  const otherSetup = await postSetup({ poster: userPosterTemplate });
  const otherToken = (await otherSetup.json()).manifestPath.split("/")[1];
  const otherCat = await gw.fetch(new Request(`https://gw.test/${otherToken}/catalog/movie/aio.movie.tmdb.trending.json`), setupEnv);
  const otherPoster = new URL((await otherCat.json()).metas[0].poster);
  assert.notEqual(otherPoster.searchParams.get("v"), new URL(customPoster).searchParams.get("v"));

  const upstreamCount = seenUpstream.length;
  const limited = await gw.fetch(new Request(customPoster), {
    ...runtimeEnv,
    PUBLIC_POSTER_LIMIT: { limit: async () => ({ success: false }) },
  });
  assert.equal(limited.status, 302);
  assert.equal(limited.headers.get("location"), "https://image.tmdb.org/t/p/w500/inception.jpg");
  assert.equal(limited.headers.get("cache-control"), "private, no-store");
  assert.equal(seenUpstream.length, upstreamCount);

  // 4. Path-placeholder template (RPDB /{imdb_id}.jpg) works when imdb_id exists and keeps default poster when missing
  const rpdbSetup = await postSetup({ poster: rpdbTemplate });
  assert.equal(rpdbSetup.status, 201);
  const rpdbToken = (await rpdbSetup.json()).manifestPath.split("/")[1];
  const rpdbCat = await gw.fetch(new Request(`https://gw.test/${rpdbToken}/catalog/movie/aio.movie.tmdb.trending.json`), setupEnv);
  const rpdbPoster = (await rpdbCat.json()).metas[0].poster;
  assert.ok(rpdbPoster.startsWith(`https://gw.test/${rpdbToken}/poster?`));
  const rpdbImg = await gw.fetch(new Request(rpdbPoster), setupEnv);
  assert.equal(rpdbImg.status, 200);
  assert.ok(seenUpstream.includes("https://rpdb.gateway.cc/user-rpdb-secret/imdb/poster-default/tt1375666.jpg"));

  const kitsuNoImdb = await gw.fetch(new Request(`https://gw.test/${rpdbToken}/meta/series/${encodeURIComponent("kitsu:43078")}.json`), setupEnv);
  assert.equal((await kitsuNoImdb.json()).meta.poster, "https://media.kitsu.app/tybw.jpg");
});

test("cold slow AniSync manifest fails closed with 503 retry-after while warming in background and uses grace cache", { timeout: 7500 }, async () => {
  let clock = Date.parse("2026-12-14T10:00:00Z");
  const release = Promise.withResolvers();
  const background = [];
  let aniCalls = 0;
  let aniSignal;
  const ctx = { waitUntil: (promise) => background.push(promise) };
  const gateway = createGateway(async (url, { signal }) => {
    if (url.hostname === "aio.example") return Response.json(aio);
    aniCalls++;
    aniSignal = signal;
    await Promise.race([release.promise, new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    })]);
    return Response.json(ani);
  }, () => {}, () => clock);

  const keepAlive = setInterval(() => {}, 1000);
  try {
    const first = await gateway.fetch(new Request(`http://localhost:8787/${key}/manifest.json`), env, ctx);
    assert.equal(first.status, 503);
    assert.equal(first.headers.get("retry-after"), "1");
    assert.equal(aniSignal.aborted, false);
    assert.ok(background.length >= 1);

    release.resolve();
    await Promise.all(background.splice(0));

    const second = await gateway.fetch(new Request(`http://localhost:8787/${key}/manifest.json`), env, ctx);
    assert.equal(second.status, 200);
    const secondBody = await second.json();
    assert.ok(secondBody.catalogs.some((c) => c.id === "ani.anime.anisync_search_series"));
    assert.equal(aniCalls, 1);

    // Within 15-minute anime grace window (> 5 min capabilityTTL), manifest reuses cached AniSync immediately
    clock += 301_000;
    const graced = await gateway.fetch(new Request(`http://localhost:8787/${key}/manifest.json`), env, ctx);
    assert.equal(graced.status, 200);
    const gracedBody = await graced.json();
    assert.ok(gracedBody.catalogs.some((c) => c.id === "ani.anime.anisync_search_series"));
    await Promise.all(background.splice(0));
    assert.equal(aniCalls, 2);
  } finally {
    release.resolve();
    clearInterval(keepAlive);
  }
});

test("backfills missing kitsu episode thumbnails from sibling provider without overwriting existing valid stills", async () => {
  const gw = createGateway(async (url) => {
    if (url.hostname === "aio.example" && url.pathname.endsWith("/manifest.json")) {
      return Response.json(aio);
    }
    if (url.hostname === "ani.example" && url.pathname.endsWith("/manifest.json")) {
      return Response.json(ani);
    }
    if (url.hostname === "aio.example" && url.pathname.endsWith("/meta/series/tt0434665.json")) {
      return Response.json({
        meta: {
          id: "tt0434665",
          type: "series",
          name: "Bleach",
          videos: [
            { id: "kitsu:244:1", season: 1, episode: 1, title: "Ep 1", thumbnail: "https://image.tmdb.org/t/p/w500/keep-existing.jpg" },
            { id: "kitsu:244:2", season: 1, episode: 2, title: "Ep 2", thumbnail: "https://aiometadata.stremio.ru/missing_thumbnail.png" },
            { id: "kitsu:244:3", season: 1, episode: 3, title: "Ep 3" },
          ],
        },
      });
    }
    if (url.hostname === "ani.example" && url.pathname.endsWith("/meta/series/kitsu%3A244.json")) {
      return Response.json({
        meta: {
          id: "kitsu:244",
          type: "series",
          name: "Bleach",
          videos: [
            { id: "kitsu:244:1", season: 1, episode: 1, title: "Ep 1", thumbnail: "https://media.kitsu.app/ep1-other.jpg" },
            { id: "kitsu:244:2", season: 1, episode: 2, title: "Ep 2", thumbnail: "https://media.kitsu.app/ep2-still.jpg" },
            { id: "kitsu:244:3", season: 1, episode: 3, title: "Ep 3", thumbnail: "https://artworks.thetvdb.com/banners/images/missing/episode.jpg" },
          ],
        },
      });
    }
    return new Response("not found", { status: 404 });
  });

  const res = await gw.fetch(new Request(`http://localhost:8787/${key}/meta/series/tt0434665.json`), env);
  assert.equal(res.status, 200);
  const { meta } = await res.json();
  assert.equal(meta.videos[0].thumbnail, "https://image.tmdb.org/t/p/w500/keep-existing.jpg");
  assert.equal(meta.videos[1].thumbnail, "https://media.kitsu.app/ep2-still.jpg");
  assert.equal(meta.videos[2].thumbnail, undefined);
});
