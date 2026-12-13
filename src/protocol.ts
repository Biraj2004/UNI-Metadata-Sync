export type ObjectValue = Record<string, unknown>;

export function object(value: unknown): ObjectValue | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as ObjectValue : undefined;
}

const titlePattern = /^(?:tt[0-9]{1,12}|(?:kitsu|tmdb|tvdb|tvdbc|tvmaze):[1-9][0-9]{0,11})$/;
const videoPattern = /^[A-Za-z0-9][A-Za-z0-9:_.-]{0,159}$/;
const titleTypes = new Set(["movie", "series", "anime"]);
const artFields = [
  "poster", "background", "logo", "thumbnail", "portrait_poster",
  "landscape_poster", "landscapePoster", "seasonPoster", "poster_path",
] as const;
const textFields = [
  "description", "overview", "title", "releaseInfo", "released", "firstAired", "runtime",
  "imdbRating", "year", "posterShape", "language", "certification", "certificationLocal",
  "contentRating", "tagline", "status", "slug", "country",
] as const;
const numericTextFields = new Set(["imdbRating", "runtime", "year", "releaseInfo"]);
const peopleFields = ["cast", "director", "writer", "writers", "genres", "genre", "country", "countries", "studios"];
const idFields = ["imdbId", "imdb_id", "_imdbId", "tmdbId", "_tmdbId", "tvdbId", "_tvdbId", "kitsuId", "_kitsuId", "malId", "_malId", "_anilistId"];
const routeAliases = [
  { key: "imdb", prefix: "tt", fields: ["imdbId", "imdb_id", "_imdbId"] },
  { key: "tmdb", prefix: "tmdb:", fields: ["tmdbId", "_tmdbId"] },
  { key: "tvdb", prefix: "tvdb:", fields: ["tvdbId", "_tvdbId"] },
] as const;
const outputAliases = [
  ...routeAliases,
  { key: "kitsu", prefix: "kitsu:", fields: ["kitsuId", "_kitsuId"] },
  { key: "mal", prefix: "mal:", fields: ["malId", "_malId"] },
  { key: "anilist", prefix: "anilist:", fields: ["_anilistId"] },
] as const;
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
  const active = secrets.filter(Boolean);
  if (!active.length) return () => true;
  return (value: string) => {
    for (const secret of active) {
      if (value.includes(secret)) return false;
    }
    if (!value.includes("%")) return true;
    const decoded = decode(value);
    if (decoded === undefined) return true;
    for (const secret of active) {
      if (decoded.includes(secret)) return false;
    }
    return true;
  };
}

export type Safe = (value: string) => boolean;

export function text(value: unknown, safe: Safe): value is string {
  return typeof value === "string" && value.length <= 16_384 && safe(value);
}

function parseSafeHttpsUrl(value: string, safe: Safe): URL | undefined {
  if (value.length > 4096 || !safe(value)) return undefined;
  const url = URL.parse(value);
  if (
    url?.protocol !== "https:" ||
    url.username ||
    url.password ||
    credentialQuery.test(decode(url.search) ?? url.search)
  ) {
    return undefined;
  }
  return url;
}

const tmdbOriginalRasterPattern = /^\/t\/p\/original\/([^?#]+\.(?:jpe?g|png|webp))$/i;
const tmdbOversizePosterPattern = /^\/t\/p\/(?:original|w780|w600_and_h900_bestv2)\/([^?#]+\.(?:jpe?g|png|webp))$/i;

function tmdbTargetSize(field?: string): "w500" | "w1280" {
  if (field === "background" || field === "landscapePoster" || field === "landscape_poster") return "w1280";
  return "w500";
}

function optimizeParsedArtworkUrl(value: string, parsed: URL, field?: string): string {
  if (parsed.hostname !== "image.tmdb.org" || parsed.search) return value;
  const target = tmdbTargetSize(field);
  const match = target === "w500"
    ? tmdbOversizePosterPattern.exec(parsed.pathname)
    : tmdbOriginalRasterPattern.exec(parsed.pathname);
  return match ? `https://image.tmdb.org/t/p/${target}/${match[1]}` : value;
}

function isSafeHttpsUrl(value: string, safe: Safe): boolean {
  return Boolean(parseSafeHttpsUrl(value, safe));
}

export function safeArtworkUrl(value: unknown, safe: Safe, field?: string): string | undefined {
  if (typeof value !== "string" || value.length > 4096) return undefined;
  const direct = parseSafeHttpsUrl(value, safe);
  if (direct) return optimizeParsedArtworkUrl(value, direct, field);
  const parsed = URL.parse(value);
  if (parsed?.protocol !== "https:") return undefined;
  for (const param of ["url", "fallback"]) {
    const candidate = parsed.searchParams.get(param);
    if (!candidate) continue;
    const safeCandidate = parseSafeHttpsUrl(candidate, safe);
    if (safeCandidate) return optimizeParsedArtworkUrl(candidate, safeCandidate, field);
  }
  return undefined;
}

const placeholderTitlePattern = /^(?:episode|ep\.?)\s*\d+$|^(?:tba|to be announced|tbd|upcoming|untitled)$/i;
export type EpisodeAnnotation = "Filler" | "Mixed" | "Recap";
const annotationPrefixPattern = /^\s*\[(filler|mixed|recap)\]\s*/i;

export function detectEpisodeAnnotation(video: ObjectValue): EpisodeAnnotation | undefined {
  for (const label of [video.title, video.name]) {
    if (typeof label === "string") {
      const match = annotationPrefixPattern.exec(label);
      if (match) {
        const tag = match[1].toLowerCase();
        if (tag === "mixed") return "Mixed";
        if (tag === "filler") return "Filler";
        if (tag === "recap") return "Recap";
      }
    }
  }
  if (video.isMixedFiller === true) return "Mixed";
  if (video.isFiller === true) return "Filler";
  if (video.isRecap === true) return "Recap";
  return undefined;
}

export function extractKitsuAnnotations(videos: unknown, kitsuPrefix: string): Record<string, EpisodeAnnotation> {
  if (!Array.isArray(videos)) return {};
  const tags: Record<string, EpisodeAnnotation> = {};
  for (const raw of videos) {
    const video = object(raw);
    if (!video || typeof video.id !== "string" || !video.id.startsWith(kitsuPrefix)) continue;
    const tag = detectEpisodeAnnotation(video);
    if (tag) tags[video.id] = tag;
  }
  return tags;
}

export function applyKitsuAnnotations(
  videos: unknown,
  kitsuPrefix: string,
  tags: Record<string, EpisodeAnnotation>,
  authoritative = false,
): boolean {
  if (!Array.isArray(videos) || !Object.keys(tags).length) return false;
  let changed = false;
  for (const raw of videos) {
    const video = object(raw);
    if (!video || typeof video.id !== "string" || !video.id.startsWith(kitsuPrefix)) continue;
    const expected = tags[video.id];
    if (!expected) continue;
    const current = detectEpisodeAnnotation(video);
    if (expected === current) continue;
    if (!authoritative && current && expected !== "Mixed") continue;
    const applyLabel = (label: unknown) => {
      if (typeof label !== "string" || !label.trim()) return label;
      const stripped = label.replace(annotationPrefixPattern, "").trimStart();
      return `[${expected}] ${stripped}`;
    };
    if (typeof video.title === "string") video.title = applyLabel(video.title);
    if (typeof video.name === "string") video.name = applyLabel(video.name);
    changed = true;
  }
  return changed;
}

function isPlaceholderTitle(value: unknown): boolean {
  if (typeof value !== "string") return true;
  const label = value.trim().replace(annotationPrefixPattern, "").trim();
  return !label || placeholderTitlePattern.test(label);
}

export function episodeReleaseMs(video: ObjectValue): number | undefined {
  const raw = typeof video.released === "string" ? video.released : typeof video.firstAired === "string" ? video.firstAired : undefined;
  if (!raw) return undefined;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : undefined;
}

// Trim ongoing anime trailing unreleased entries down to total released episodes + 1 upcoming/TBA slot
// (preserving completed seasons/shows that lack trailing unannounced placeholders).
export function pruneUnreleasedPlaceholders(videos: ObjectValue[], nowMs = Date.now()): ObjectValue[] {
  if (videos.length < 3) return videos;
  const airedCutoff = nowMs + 24 * 3600_000;
  const recentAnchorMs = nowMs - 365 * 24 * 3600_000;

  let realPrefixCount = 0;
  let lastAiredIndex = -1;
  let lastDetailedAnnouncement = -1;
  for (let i = 0; i < videos.length; i++) {
    const video = videos[i];
    const title = typeof video.title === "string" ? video.title : video.name;
    const ms = episodeReleaseMs(video);
    const hasOverview = (typeof video.overview === "string" && video.overview.trim().length > 0) ||
      (typeof video.description === "string" && video.description.trim().length > 0);
    if (ms !== undefined && ms <= airedCutoff) lastAiredIndex = i;
    if (ms !== undefined && ms > airedCutoff && !isPlaceholderTitle(title) && hasOverview) lastDetailedAnnouncement = i;
    if ((ms !== undefined && ms <= airedCutoff) || !isPlaceholderTitle(title) || hasOverview) {
      realPrefixCount++;
    }
  }
  if (realPrefixCount < 1) return videos;

  let lastAnchor = videos.length - 1;
  let tailHasFutureDate = false;
  while (lastAnchor >= 0) {
    const v = videos[lastAnchor];
    const title = typeof v.title === "string" ? v.title : v.name;
    const ms = episodeReleaseMs(v);
    const hasOverview = (typeof v.overview === "string" && v.overview.trim().length > 0) ||
      (typeof v.description === "string" && v.description.trim().length > 0);
    const generic = isPlaceholderTitle(title);
    const tailPlaceholder = generic && !hasOverview && (ms === undefined || ms > airedCutoff);
    if (!tailPlaceholder) break;
    if (ms !== undefined && ms > airedCutoff) tailHasFutureDate = true;
    lastAnchor--;
  }

  const tailCount = (videos.length - 1) - lastAnchor;
  if (lastAnchor < 0 || tailCount < 2) return videos;
  if (lastAiredIndex < 0 && realPrefixCount < 2) return videos;
  const anchorMs = episodeReleaseMs(videos[lastAnchor]);
  const lastAiredMs = lastAiredIndex >= 0 ? episodeReleaseMs(videos[lastAiredIndex]) : undefined;
  const effectiveMs = lastAiredMs ?? anchorMs;
  const isOngoingTail = tailHasFutureDate || tailCount >= 5 || (effectiveMs !== undefined && effectiveMs >= recentAnchorMs);
  if (!isOngoingTail) return videos;

  const anchor = lastAiredIndex >= 0 ? lastAiredIndex : lastAnchor;
  return videos.slice(0, Math.max(anchor + 2, lastDetailedAnnouncement + 1));
}

function number(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

const textFieldSet = new Set<string>(textFields);
const artFieldSet = new Set<string>(artFields);

function displayFields(input: ObjectValue, safe: Safe): ObjectValue {
  const output: ObjectValue = {};
  for (const field of Object.keys(input)) {
    const value = input[field];
    if (textFieldSet.has(field)) {
      if (text(value, safe) || (numericTextFields.has(field) && number(value))) {
        output[field] = value;
      }
    } else if (artFieldSet.has(field)) {
      const safeUrl = safeArtworkUrl(value, safe, field);
      if (safeUrl) output[field] = safeUrl;
    }
  }
  return output;
}

const videoFileExtension = /\.(?:mkv|mp4|avi|m4v|webm|ts|mov|m2ts|flv|wmv|iso)(?=$|[\s[\](){},;])/i;
const releaseLabel = /\b(?:s\d{1,3}e\d{1,4}|ep?\.?\s*\d{1,4})\b/i;
const encodeLabel = /\b(?:\d{3,4}p|blu[ .-]?ray|web[ .-]?(?:dl|rip)|x26[45]|h\.?26[45]|hevc|av1|aac|ddp|flac|remux)\b/i;
const leadingReleaseGroupPattern = /^\s*\[[^\]]{2,40}[[\]]\s*.+?(?:\b(?:\d{3,4}p|hevc|x26[45]|h\.?26[45]|web[ .-]?(?:dl|rip)|blu[ .-]?ray)\b|\s-\s*\d{1,4}(?:v\d)?$)/i;
const dotDelimitedReleasePattern = /^[^\s]+\.[^\s]+\..*\b(?:\d{3,4}p|hevc|x26[45]|h\.?26[45]|web[ .-]?(?:dl|rip)|blu[ .-]?ray|remux)\b/i;

function isFilenameOrReleaseTitle(value: string): boolean {
  const trimmed = value.trim();
  const normalized = trimmed.replaceAll("_", " ");
  return videoFileExtension.test(trimmed) ||
    leadingReleaseGroupPattern.test(normalized) ||
    dotDelimitedReleasePattern.test(trimmed) ||
    (releaseLabel.test(normalized) && encodeLabel.test(normalized));
}

function episodeLabel(value: unknown, safe: Safe): string | undefined {
  if (!text(value, safe) || !value.trim()) return undefined;
  if (isFilenameOrReleaseTitle(value)) return undefined;
  return value;
}

function videoEntry(value: unknown, safe: Safe) {
  const entry = object(value);
  if (!entry || typeof entry.id !== "string" || !videoPattern.test(entry.id) || !safe(entry.id)) return;
  const video: ObjectValue = { id: entry.id, ...displayFields(entry, safe) };
  for (const field of ["overview", "description"] as const) {
    if (typeof video[field] === "string" && isFilenameOrReleaseTitle(video[field])) {
      delete video[field];
    }
  }
  const title = episodeLabel(entry.title, safe);
  const name = episodeLabel(entry.name, safe);
  if (title) video.title = title;
  else if (name) video.title = name;
  else delete video.title;
  if (name) video.name = name;
  else if (title && typeof entry.name === "string") video.name = title;
  for (const field of ["season", "episode", "number"]) {
    const position = entry[field];
    if (position === undefined || position === null) continue;
    if (number(position) && Number.isInteger(position) && position >= 0) {
      video[field] = position;
    } else if (typeof position === "string" && /^[0-9]{1,8}$/.test(position)) {
      video[field] = Number.parseInt(position, 10);
    } else {
      return;
    }
  }
  return video;
}

function safeLinks(value: unknown, safe: Safe) {
  if (!Array.isArray(value)) return undefined;
  const links: ObjectValue[] = [];
  for (const raw of value) {
    if (links.length >= 40) break;
    const item = object(raw);
    if (!item || !text(item.name, safe) || !text(item.category, safe) || typeof item.url !== "string") continue;
    const url = item.url;
    const allowed = url.length <= 1024 && safe(url) &&
      (url.startsWith("stremio:///") || isSafeHttpsUrl(url, safe));
    if (allowed) links.push({ name: item.name, category: item.category, url });
  }
  return links.length ? links : undefined;
}

function safeTrailers(value: unknown, safe: Safe) {
  if (!Array.isArray(value)) return undefined;
  const trailers: ObjectValue[] = [];
  for (const raw of value) {
    if (trailers.length >= 10) break;
    const item = object(raw);
    if (!item || !text(item.source, safe) || item.source.length > 64 || !text(item.type, safe) || item.type.length > 32) continue;
    trailers.push({ source: item.source, type: item.type });
  }
  return trailers.length ? trailers : undefined;
}

const ytIdPattern = /^[A-Za-z0-9_-]{6,32}$/;

function safeTrailerStreams(value: unknown, safe: Safe) {
  if (!Array.isArray(value)) return undefined;
  const streams: ObjectValue[] = [];
  for (const raw of value) {
    if (streams.length >= 10) break;
    const item = object(raw);
    if (!item || typeof item.ytId !== "string" || !ytIdPattern.test(item.ytId) || !safe(item.ytId)) continue;
    const entry: ObjectValue = { ytId: item.ytId };
    if (text(item.title, safe) && item.title.trim() && item.title.length <= 200) entry.title = item.title.trim();
    streams.push(entry);
  }
  return streams.length ? streams : undefined;
}

const countryNameToCode: Record<string, string> = {
  india: "IN",
  "united states": "US",
  usa: "US",
  "united kingdom": "GB",
  uk: "GB",
  japan: "JP",
  "south korea": "KR",
  korea: "KR",
  france: "FR",
  germany: "DE",
  spain: "ES",
  italy: "IT",
  canada: "CA",
  australia: "AU",
};
const placeholderCertificationPattern = /^(?:n\/?a|unknown|not available|none|-)$/i;

function resolveCountryCode(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (/^[A-Z]{2}$/i.test(trimmed)) return trimmed.toUpperCase();
  return countryNameToCode[trimmed.toLowerCase()];
}

function safeCertifications(value: unknown, safe: Safe): Record<string, string> | undefined {
  const raw = object(value);
  if (!raw) return undefined;
  const output: Record<string, string> = {};
  for (const [country, rating] of Object.entries(raw)) {
    if (Object.keys(output).length >= 24) break;
    if (!/^[A-Z]{2,3}$/i.test(country) || !text(rating, safe)) continue;
    const trimmed = rating.trim();
    if (!trimmed || trimmed.length > 24 || placeholderCertificationPattern.test(trimmed)) continue;
    output[country.toUpperCase()] = trimmed;
  }
  return Object.keys(output).length ? output : undefined;
}

function resolveCertificationFromMap(
  certifications: Record<string, string>,
  country: unknown,
  countries: unknown,
): string | undefined {
  const candidates: string[] = [];
  if (Array.isArray(countries)) {
    for (const entry of countries) {
      const code = resolveCountryCode(entry);
      if (code) candidates.push(code);
    }
  }
  const single = resolveCountryCode(country);
  if (single) candidates.push(single);
  for (const code of candidates) {
    if (certifications[code]) return certifications[code];
  }
  const values = Object.values(certifications);
  return values.length === 1 ? values[0] : undefined;
}

function safeAppPeople(value: unknown, safe: Safe): ObjectValue[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const people: ObjectValue[] = [];
  for (const raw of value) {
    if (people.length >= 25) break;
    const person = object(raw);
    if (!person || !text(person.name, safe) || !person.name.trim()) continue;
    const item: ObjectValue = { name: person.name };
    if (text(person.character, safe) && person.character.length <= 160) item.character = person.character;
    const photo = safeArtworkUrl(person.photo, safe, "photo");
    if (photo) item.photo = photo;
    const profilePath = safeArtworkUrl(person.profile_path, safe, "profile_path");
    if (profilePath) item.profile_path = profilePath;
    if (number(person.tmdbId) && Number.isInteger(person.tmdbId) && person.tmdbId > 0) item.tmdbId = person.tmdbId;
    people.push(item);
  }
  return people.length ? people : undefined;
}

function safeAppExtras(value: unknown, safe: Safe) {
  const extras = object(value);
  if (!extras) return undefined;
  const output: ObjectValue = {};
  for (const key of ["certification", "certificationLocal"] as const) {
    if (text(extras[key], safe) && extras[key].length <= 32) output[key] = extras[key];
  }
  const certifications = safeCertifications(extras.certifications, safe);
  if (certifications) output.certifications = certifications;
  for (const key of ["cast", "directors", "writers"] as const) {
    const people = safeAppPeople(extras[key], safe);
    if (people) output[key] = people;
  }
  return Object.keys(output).length ? output : undefined;
}

export function matchesRequestedId(meta: ObjectValue, requestedId: string): boolean {
  if (meta.id === requestedId) return true;
  const alias = routeAliases.find(({ prefix }) => requestedId.startsWith(prefix));
  if (!alias || (typeof meta.id === "string" && meta.id.startsWith(alias.prefix))) return false;
  const target = alias.key === "imdb" ? requestedId : requestedId.slice(alias.prefix.length);
  const claims = [...alias.fields.map((field) => meta[field]), object(meta.ids)?.[alias.key]]
    .filter((value) => typeof value === "number" || (typeof value === "string" && value.trim()));
  return claims.length > 0 && claims.every((value) => String(value) === target);
}

function toBoldSans(value: string): string {
  let out = "";
  for (const ch of value.normalize("NFD")) {
    const cp = ch.codePointAt(0)!;
    if (cp >= 0x41 && cp <= 0x5a) out += String.fromCodePoint(0x1d5d4 + (cp - 0x41));
    else if (cp >= 0x61 && cp <= 0x7a) out += String.fromCodePoint(0x1d5ee + (cp - 0x61));
    else if (cp >= 0x30 && cp <= 0x39) out += String.fromCodePoint(0x1d7ec + (cp - 0x30));
    else out += ch;
  }
  return out;
}

function stripAiringAndPreserveSynopsis(input: string): { airing?: string; synopsis: string } {
  const airingPattern = /\[Next Airing:[^\r\n\]]*\]/gi;
  let airing: string | undefined;

  const lineParts = input.split(/(\r?\n)/);
  const keptLines: { text: string; sepAfter: string; removedAiringLine: boolean }[] = [];

  for (let i = 0; i < lineParts.length; i += 2) {
    const line = lineParts[i] ?? "";
    const sepAfter = lineParts[i + 1] ?? "";
    const matches = line.match(airingPattern);
    if (matches) {
      if (!airing) airing = matches[0].trim();
      const cleaned = line
        .replace(/([ \t]*)\[Next Airing:[^\r\n\]]*\]([ \t]*)/gi, (fullMatch, pre, post, offset, src) =>
          offset > 0 && offset + fullMatch.length < src.length && (pre || post) ? " " : "")
        .replace(/[ \t]+$/, "");
      if (!cleaned.trim()) {
        // Record that this line was an airing-only line so surrounding separator gaps collapse cleanly.
        if (keptLines.length > 0 && keptLines[keptLines.length - 1].sepAfter === "") {
          keptLines[keptLines.length - 1].sepAfter = sepAfter;
        }
        keptLines.push({ text: "", sepAfter, removedAiringLine: true });
        continue;
      }
      keptLines.push({ text: cleaned, sepAfter, removedAiringLine: false });
      continue;
    }
    keptLines.push({ text: line, sepAfter, removedAiringLine: false });
  }

  // Collapse blank gaps caused solely by removing an airing-only line, keeping original synopsis line breaks intact.
  const filtered: { text: string; sepAfter: string }[] = [];
  for (let i = 0; i < keptLines.length; i++) {
    const entry = keptLines[i];
    if (entry.removedAiringLine) {
      // Drop leading blank lines right after a removed airing line when we are at the start or following an empty line.
      if (filtered.length === 0) {
        while (i + 1 < keptLines.length && !keptLines[i + 1].removedAiringLine && !keptLines[i + 1].text.trim()) {
          i++;
        }
      } else {
        // If followed by blank line(s) right at a removal site, drop one redundant blank line before resuming synopsis.
        if (i + 1 < keptLines.length && !keptLines[i + 1].removedAiringLine && !keptLines[i + 1].text.trim()) {
          const prevIsBlank = !filtered[filtered.length - 1].text.trim();
          const hasContentBefore = filtered.some((x) => x.text.trim().length > 0);
          if (prevIsBlank || !hasContentBefore) {
            while (i + 1 < keptLines.length && !keptLines[i + 1].removedAiringLine && !keptLines[i + 1].text.trim()) {
              i++;
            }
          } else {
            // Preserve one paragraph break if the airing line stood between paragraphs; drop duplicate blank line before it if any.
            i++;
          }
        }
        // If at the end after removing an airing-only line, drop trailing blank/newline separators introduced before it.
        const anyLaterContent = keptLines.slice(i + 1).some((x) => !x.removedAiringLine && x.text.trim().length > 0);
        if (!anyLaterContent) {
          while (filtered.length > 0 && !filtered[filtered.length - 1].text.trim()) {
            filtered.pop();
          }
          if (filtered.length > 0) filtered[filtered.length - 1].sepAfter = "";
          break;
        }
      }
      continue;
    }
    filtered.push({ text: entry.text, sepAfter: entry.sepAfter });
  }

  // Trim only leading horizontal/vertical whitespace at the header boundary.
  let synopsis = filtered.map((x) => x.text + x.sepAfter).join("");
  synopsis = synopsis.replace(/^(?:[ \t]*\r?\n)+/, "").replace(/^[ \t]+/, "");
  if (!synopsis.trim()) synopsis = "";
  return { airing, synopsis };
}

export function formatMetaDescription(name: unknown, description: unknown): string | undefined {
  if (typeof name !== "string" || !name.trim()) {
    return typeof description === "string" ? description : undefined;
  }
  const cleanName = name.trim().replace(/\s+/g, " ");
  const bareHeader = toBoldSans(`Title: ${cleanName}`);
  const headerLine = `[${bareHeader}]`;

  let raw = typeof description === "string" ? description : "";
  for (const prefix of [headerLine, bareHeader]) {
    if (raw === prefix) {
      raw = "";
      break;
    }
    if (raw.startsWith(`${prefix}\r\n`)) {
      raw = raw.slice(prefix.length + 2);
      break;
    }
    if (raw.startsWith(`${prefix}\n`)) {
      raw = raw.slice(prefix.length + 1);
      break;
    }
  }

  const { airing, synopsis } = stripAiringAndPreserveSynopsis(raw);
  const head = airing ? `${headerLine}\n${airing}` : headerLine;
  return synopsis ? `${head}\n\n${synopsis}` : head;
}

export function titleEntry(value: unknown, safe: Safe, details: boolean, nowMs = Date.now(), onMalformedVideo?: () => void) {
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
  for (const key of idFields) {
    const value = entry[key];
    if (number(value) || (text(value, safe) && /^(?:tt)?[0-9]{1,12}$/.test(value))) result[key] = value;
  }
  const knownIds: ObjectValue = {};
  const ids = object(entry.ids);
  if (ids) {
    for (const key of ["imdb", "tmdb", "tvdb", "kitsu", "mal", "anilist"]) {
      const value = ids[key];
      if (number(value) || (text(value, safe) && /^(?:tt)?[0-9]{1,12}$/.test(value))) knownIds[key] = value;
    }
  }
  for (const { key, prefix, fields } of outputAliases) {
    const nativeValue = entry.id.startsWith(prefix) ? (key === "imdb" ? entry.id : entry.id.slice(prefix.length)) : undefined;
    const claims = new Set([...fields.map((field) => result[field]), knownIds[key]]
      .filter((value) => value !== undefined).map(String));
    const agreed = nativeValue ?? (claims.size === 1 ? claims.values().next().value : undefined);
    for (const field of fields) {
      if (result[field] !== undefined && String(result[field]) !== agreed) delete result[field];
    }
    if (knownIds[key] !== undefined && String(knownIds[key]) !== agreed) delete knownIds[key];
  }
  if (details) {
    const promoted: [string, unknown][] = [
      ["imdb", result.imdb_id ?? result.imdbId ?? result._imdbId],
      ["tmdb", result.tmdbId ?? result._tmdbId],
      ["tvdb", result.tvdbId ?? result._tvdbId],
      ["kitsu", result.kitsuId ?? result._kitsuId],
      ["mal", result.malId ?? result._malId],
      ["anilist", result._anilistId],
    ];
    for (const [key, value] of promoted) {
      if (knownIds[key] === undefined && value !== undefined) knownIds[key] = value;
    }
    if (result.imdb_id === undefined && typeof knownIds.imdb === "string" && /^tt[0-9]{1,12}$/.test(knownIds.imdb)) {
      result.imdb_id = knownIds.imdb;
    }
  }
  if (Object.keys(knownIds).length) result.ids = knownIds;
  if (!details) return result;

  const links = safeLinks(entry.links, safe);
  if (links) result.links = links;
  const trailers = safeTrailers(entry.trailers, safe);
  if (trailers) result.trailers = trailers;
  const trailerStreams = safeTrailerStreams(entry.trailerStreams, safe);
  if (trailerStreams) result.trailerStreams = trailerStreams;
  const appExtras = safeAppExtras(entry.app_extras, safe);
  if (appExtras) {
    const certMap = object(appExtras.certifications) as Record<string, string> | undefined;
    if (certMap && !result.certification && !result.certificationLocal &&
        !appExtras.certification && !appExtras.certificationLocal) {
      const resolvedCert = resolveCertificationFromMap(certMap, result.country, result.countries);
      if (resolvedCert) {
        result.certification = resolvedCert;
        appExtras.certification = resolvedCert;
        appExtras.certificationLocal = resolvedCert;
      }
    }
    result.app_extras = appExtras;
  }

  if (entry.videos !== undefined && entry.videos !== null) {
    if (!Array.isArray(entry.videos)) return;
    const videos = new Map<unknown, ObjectValue>();
    const positionToId = new Map<string, string>();
    const flags = new Map<unknown, EpisodeAnnotation | null>();
    const normalizeLabelForPosition = (item: ObjectValue) => {
      const rawLabel = typeof item.title === "string" ? item.title : typeof item.name === "string" ? item.name : "";
      return rawLabel.replace(annotationPrefixPattern, "").replace(/[`’']/g, "'").replace(/\s+/g, " ").trim().toLowerCase();
    };
    const isRichLabel = (label: string) => Boolean(label && !placeholderTitlePattern.test(label));
    const parentId = String(entry.id);
    const nativeVideoId = (item: ObjectValue) => {
      const id = String(item.id);
      return id === `${parentId}:${item.season}:${item.episode}` ||
        (parentId.startsWith("kitsu:") && id === `${parentId}:${item.episode}`);
    };
    for (const value of entry.videos) {
      const video = videoEntry(value, safe);
      if (!video) {
        onMalformedVideo?.();
        continue;
      }
      const raw = object(value);
      const flag = raw?.isMixedFiller === true ? "Mixed" : raw?.isFiller === true ? "Filler" : raw?.isRecap === true ? "Recap" : undefined;
      if (flag) {
        const previousFlag = flags.get(video.id);
        flags.set(video.id, previousFlag === undefined || previousFlag === flag ? flag : null);
      }
      const previous = videos.get(video.id);
      if (previous) {
        if (JSON.stringify(previous) !== JSON.stringify(video)) return;
        continue;
      }
      if (typeof video.season === "number" && typeof video.episode === "number" && video.episode > 0) {
        const posKey = `${video.season}:${video.episode}`;
        const existingId = positionToId.get(posKey);
        if (existingId && existingId !== String(video.id)) {
          const existing = videos.get(existingId)!;
          const prevLabel = normalizeLabelForPosition(existing);
          const nextLabel = normalizeLabelForPosition(video);
          if (isRichLabel(prevLabel) && isRichLabel(nextLabel) && prevLabel !== nextLabel) {
            // Incompatible episode identities claiming the exact same (season, episode) coordinate.
            return;
          }
          const previousNative = nativeVideoId(existing);
          const nextNative = nativeVideoId(video);
          if (previousNative === nextNative) return;
          onMalformedVideo?.();
          if (nextNative) {
            videos.delete(existingId);
            positionToId.set(posKey, String(video.id));
            videos.set(video.id, video);
          }
          continue;
        }
        positionToId.set(posKey, String(video.id));
      }
      videos.set(video.id, video);
    }
    if (entry.videos.length && !videos.size) return;
    const roster = [...videos.values()];
    const genres = Array.isArray(result.genres) ? result.genres : [result.genres];
    const anime = entry.type === "anime" || entry.id.startsWith("kitsu:") || genres.some((genre) => genre === "Anime") ||
      knownIds.kitsu !== undefined || knownIds.mal !== undefined || knownIds.anilist !== undefined ||
      roster.some((video) => String(video.id).startsWith("kitsu:"));
    const kept = anime ? pruneUnreleasedPlaceholders(roster, nowMs) : roster;
    if (flags.size) for (const video of kept) {
      const flag = flags.get(video.id);
      if (!flag || detectEpisodeAnnotation(video)) continue;
      if (typeof video.title === "string") video.title = `[${flag}] ${video.title}`;
      if (typeof video.name === "string") video.name = `[${flag}] ${video.name}`;
    }
    result.videos = kept;
  }
  const keptVideoIds = new Set(Array.isArray(result.videos) ? result.videos.map((v) => object(v)?.id) : []);
  const rawHints = object(entry.behaviorHints);
  if (rawHints) {
    const hints: ObjectValue = {};
    const defaultVideoId = rawHints.defaultVideoId;
    if (typeof defaultVideoId === "string" && (defaultVideoId === entry.id || keptVideoIds.has(defaultVideoId))) {
      hints.defaultVideoId = defaultVideoId;
    }
    if (typeof rawHints.hasScheduledVideos === "boolean") hints.hasScheduledVideos = rawHints.hasScheduledVideos;
    if (Object.keys(hints).length) result.behaviorHints = hints;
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
