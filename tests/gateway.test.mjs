import assert from "node:assert/strict";
import test from "node:test";
import { createGateway } from "../src/index.ts";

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

function harness(respond, overrides = {}) {
  const calls = [];
  const diagnostics = [];
  const gateway = createGateway(async (input, options) => {
    const url = new URL(input);
    calls.push({ url, options });
    const response = respond?.(url);
    if (response !== undefined) return response instanceof Response ? response : Response.json(response);
    if (url.pathname.endsWith("/manifest.json")) return Response.json(url.hostname === "aio.example" ? aio : ani);
    throw new Error("Unexpected fixture request");
  }, (event) => diagnostics.push(event));
  return {
    calls,
    diagnostics,
    request: (path, options) => gateway.fetch(new Request(`http://localhost:8787${path}`, options), { ...env, ...overrides }),
  };
}

test("authenticates before any upstream request", async () => {
  const h = harness();
  assert.equal((await h.request("/bad/manifest.json")).status, 404);
  assert.equal((await h.request(`/${key}/manifest.json`, { method: "POST" })).status, 405);
  assert.equal(h.calls.length, 0);
});

test("publishes only implemented resources and known catalogs", async () => {
  const h = harness();
  const response = await h.request(`/${key}/manifest.json`);
  assert.equal(response.status, 200);
  const m = await response.json();
  assert.deepEqual(m.catalogs.map(({ id }) => id), ["aio.series.search.series", "ani.anime.anisync_search"]);
  assert.equal(m.catalogs[1].posterShape, "landscape");
  assert.deepEqual(m.catalogs[1].extraRequired, ["search"]);
  assert.deepEqual(new Set(m.resources.map((resource) => typeof resource === "string" ? resource : resource.name)), new Set(["catalog", "meta"]));
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal(h.calls.length, 2);
  assert.equal(JSON.stringify(m).includes(profile), false);
});

test("preserves search escaping, offset, order and mixed anime card types", async () => {
  const items = [{ id: "kitsu:42586", type: "movie", name: "Mugen Train" }, native];
  const h = harness((url) => url.pathname.includes("/catalog/") ? { metas: items, cacheMaxAge: 3600 } : undefined);
  const extra = "search=%E9%AC%BC%E6%BB%85%20%26%20A%2BB%3DC%2FD%2520&skip=20";
  await h.request(`/${key}/manifest.json`);
  const response = await h.request(`/${key}/catalog/anime/ani.anime.anisync_search/${extra}.json`);
  assert.equal(response.status, 200);
  const { metas, cacheMaxAge } = await response.json();
  assert.deepEqual(metas.map(({ id, type }) => [id, type]), [["kitsu:42586", "movie"], ["kitsu:244", "series"]]);
  assert.equal(cacheMaxAge, undefined);
  assert.equal(h.calls.length, 3);
  assert.equal(h.calls[2].url.pathname, `/${profile}/catalog/anime/anisync_search/${extra}.json`);
});

test("routes both Bleach identities independently and retains exact videos", async () => {
  const h = harness((url) => url.pathname.includes("/meta/") ? { meta: url.hostname === "ani.example" ? native : imdb } : undefined);
  await h.request(`/${key}/manifest.json`);
  for (const expected of [native, imdb]) {
    const result = await h.request(`/${key}/meta/series/${encodeURIComponent(expected.id)}.json`);
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), { meta: expected });
  }
  assert.deepEqual(h.calls.slice(2).map(({ url }) => url.hostname), ["ani.example", "aio.example"]);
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

test("sanitizes private artwork and embedded playback data", async () => {
  const h = harness((url) => url.pathname.includes("/meta/") ? {
    meta: {
      ...native, poster: `https://ani.example/${profile}/poster/test.jpg?badge=new`,
      description: `Link https://ani.example/${profile}/manifest.json`,
      background: "https://cdn.example/back.jpg",
      behaviorHints: { defaultVideoId: native.videos[0].id },
      videos: [{ ...native.videos[0], streams: [{ url: "https://media.example/test" }] }],
    },
  } : undefined);
  const result = await h.request(`/${key}/meta/series/kitsu:244.json`);
  const payload = await result.json();
  assert.equal(payload.meta.poster, undefined);
  assert.equal(payload.meta.description, undefined);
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
