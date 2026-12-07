export type ObjectValue = Record<string, unknown>;

export function object(value: unknown): ObjectValue | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as ObjectValue : undefined;
}

const titlePattern = /^(?:tt[0-9]{1,12}|(?:kitsu|tmdb|tvdb|tvmaze):[1-9][0-9]{0,11})$/;
const videoPattern = /^[A-Za-z0-9][A-Za-z0-9:_.-]{0,159}$/;
const titleTypes = new Set(["movie", "series", "anime"]);
const artFields = ["poster", "background", "logo", "thumbnail", "portrait_poster", "landscape_poster", "seasonPoster", "poster_path"] as const;
const textFields = [
  "description", "overview", "title", "releaseInfo", "released", "runtime", "imdbRating",
  "year", "posterShape", "language", "certification",
];
const peopleFields = ["cast", "director", "writer", "genres", "genre", "country"];
const credentialQuery = /[?&](?:api[_-]?key|access[_-]?token|key|token|secret|password|authorization|signature|sig)=/i;

export function titleId(value: string) {
  return titlePattern.test(value);
}

export function decode(value: string): string | undefined {
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
}

export function privacyFilter(secrets: readonly string[]) {
  return (value: string) => {
    if (secrets.some((secret) => value.includes(secret))) return false;
    if (!value.includes("%")) return true;
    const decoded = decode(value);
    return decoded === undefined || !secrets.some((secret) => decoded.includes(secret));
  };
}

type Safe = (value: string) => boolean;

export function text(value: unknown, safe: Safe): value is string {
  return typeof value === "string" && value.length <= 16_384 && safe(value);
}

function artwork(value: unknown, safe: Safe): value is string {
  if (!text(value, safe) || value.length > 4096) return false;
  const url = URL.parse(value);
  return Boolean(url?.protocol === "https:" && !url.username && !url.password &&
    !credentialQuery.test(decode(url.search) ?? url.search));
}

function number(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function displayFields(input: ObjectValue, safe: Safe): ObjectValue {
  const output: ObjectValue = {};
  for (const field of textFields) {
    const value = input[field];
    if (text(value, safe) || (["imdbRating", "runtime", "year", "releaseInfo"].includes(field) && number(value))) {
      output[field] = value;
    }
  }
  for (const field of artFields) {
    const value = input[field];
    if (artwork(value, safe)) output[field] = value;
  }
  return output;
}

function videoEntry(value: unknown, safe: Safe) {
  const entry = object(value);
  if (!entry || typeof entry.id !== "string" || !videoPattern.test(entry.id) || !safe(entry.id)) return;
  const video: ObjectValue = { id: entry.id, ...displayFields(entry, safe) };
  if (text(entry.name, safe)) video.name = entry.name;
  for (const field of ["season", "episode"]) {
    const position = entry[field];
    if (position === undefined || position === null) continue;
    if (!(number(position) && Number.isInteger(position) && position >= 0) &&
        !(typeof position === "string" && /^[0-9]{1,8}$/.test(position))) return;
    video[field] = position;
  }
  return video;
}

export function titleEntry(value: unknown, safe: Safe, details: boolean) {
  const entry = object(value);
  if (!entry || typeof entry.id !== "string" || !titleId(entry.id) || !safe(entry.id) ||
      typeof entry.type !== "string" || !titleTypes.has(entry.type) ||
      !text(entry.name, safe) || !entry.name.trim()) return;

  const result: ObjectValue = { id: entry.id, type: entry.type, name: entry.name, ...displayFields(entry, safe) };
  for (const key of peopleFields) {
    const value = entry[key];
    if (Array.isArray(value)) result[key] = value.filter((item) => text(item, safe));
    else if (text(value, safe)) result[key] = value;
  }
  for (const key of ["imdbId", "imdb_id", "tmdbId", "tvdbId", "kitsuId"]) {
    const value = entry[key];
    if (number(value) || (text(value, safe) && /^(?:tt)?[0-9]{1,12}$/.test(value))) result[key] = value;
  }
  const ids = object(entry.ids);
  if (ids) {
    const knownIds: ObjectValue = {};
    for (const key of ["imdb", "tmdb", "tvdb", "kitsu", "mal", "anilist"]) {
      const value = ids[key];
      if (number(value) || (text(value, safe) && /^(?:tt)?[0-9]{1,12}$/.test(value))) knownIds[key] = value;
    }
    if (Object.keys(knownIds).length) result.ids = knownIds;
  }
  if (!details) return result;

  const videos = new Set<unknown>();
  if (entry.videos !== undefined && entry.videos !== null) {
    if (!Array.isArray(entry.videos)) return;
    const accepted: ObjectValue[] = [];
    for (const value of entry.videos) {
      const video = videoEntry(value, safe);
      if (!video || videos.has(video.id)) return;
      videos.add(video.id);
      accepted.push(video);
    }
    result.videos = accepted;
  }
  const defaultVideoId = object(entry.behaviorHints)?.defaultVideoId;
  if (typeof defaultVideoId === "string" && (defaultVideoId === entry.id || videos.has(defaultVideoId))) {
    result.behaviorHints = { defaultVideoId };
  }
  if (Array.isArray(entry.seasons)) {
    result.seasons = entry.seasons.flatMap((value) => {
      const season = object(value);
      if (!season) return [];
      const positionKey = ["season", "season_number", "number"].find((key) => number(season[key]));
      if (!positionKey) return [];
      const item = { [positionKey]: season[positionKey], ...displayFields(season, safe) };
      if (text(season.name, safe)) item.name = season.name;
      return [item];
    });
  }
  return result;
}
