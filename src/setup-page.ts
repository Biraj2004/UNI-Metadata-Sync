import "./setup-page.css";

const fields = ["primary", "backup", "anime"] as const;
type Field = typeof fields[number];
type FormField = Field | "poster";
const allFields: readonly FormField[] = [...fields, "poster"];

interface SetupResponse {
  manifestPath: string;
  expires: number;
  summary?: {
    totalCatalogs: number;
    primaryVersion: string | null;
    backupVersion: string | null;
    animeVersion: string | null;
    posterService?: boolean;
    aioParity?: {
      exactMatch: boolean;
      primaryCatalogs: number;
      backupCatalogs: number;
      matchedCatalogs: number;
      missingCatalogs: number;
      missingMoviePrefixes: string[];
      extraMoviePrefixes: string[];
    };
  };
}

const form = document.querySelector<HTMLFormElement>("#setup-form")!;
const submitBtn = document.querySelector<HTMLButtonElement>("#create-link")!;
const showBtn = document.querySelector<HTMLButtonElement>("#show-links")!;
const showBtnText = document.querySelector<HTMLElement>("#show-links-text")!;
const showBtnIcon = document.querySelector<SVGSVGElement>("#show-links-icon")!;
const copyBtn = document.querySelector<HTMLButtonElement>("#copy-link")!;
const copyBtnIcon = document.querySelector<SVGSVGElement>("#copy-link-icon")!;
const optWatchlists = document.querySelector<HTMLInputElement>("#opt-watchlists")!;
const inputs = fields.map((field) => document.querySelector<HTMLInputElement>(`#${field}`)!);
const posterInput = document.querySelector<HTMLInputElement>("#poster")!;
const posterBadge = document.querySelector<HTMLElement>("#poster-badge")!;
const allInputs = [...inputs, posterInput];
const statusEl = document.querySelector<HTMLElement>("#setup-status")!;
const resultEl = document.querySelector<HTMLElement>("#install-result")!;
const resultSummaryEl = document.querySelector<HTMLElement>("#result-summary")!;
const parityStatusEl = document.querySelector<HTMLElement>("#parity-status")!;
const installInput = document.querySelector<HTMLInputElement>("#install-url")!;
const expiryEl = document.querySelector<HTMLElement>("#expiry")!;
const stremioLink = document.querySelector<HTMLAnchorElement>("#open-stremio")!;
const copyStatusEl = document.querySelector<HTMLElement>("#copy-status")!;
const healthPillEl = document.querySelector<HTMLElement>("#health-pill")!;
const badges = fields.map((field) => document.querySelector<HTMLElement>(`#${field}-badge`)!);
const defaultBadgeLabels: Record<Field, string> = {
  primary: "Movies & TV",
  backup: "Outage & 429 Failover",
  anime: "Kitsu Anime & Search Split",
};

const messages: Record<string, string> = {
  invalid_manifest_link: "Use a valid HTTPS (or stremio://) configured installation link ending in /manifest.json.",
  invalid_poster_template: "Use a valid HTTPS poster URL template containing {id}, {imdb_id?}, or {tmdb_id?} (or leave blank for defaults).",
  duplicate_backup: "Backup AIOMetadata must be a different installation link from your Primary.",
  manifest_needs_configuration: "Finish configuring this addon on its own site first, then copy its new installation link.",
  manifest_unreachable: "The provider could not deliver a configured manifest. Check the link and try again.",
  setup_unavailable: "Public setup is unavailable on this deployment right now.",
  setup_rate_limited: "Too many setup attempts. Wait a minute, then try again.",
  invalid_origin: "Requests must come from the setup page directly.",
  token_too_large: "Your manifest and poster URLs exceeded the encrypted URL length limit.",
};

const badgeClassBase = "min-w-0 max-w-full sm:max-w-[56%] truncate text-left sm:text-right font-mono text-[11px] leading-4 min-h-[1rem]";

function fieldError(field: FormField, message: string) {
  const index = allFields.indexOf(field);
  const error = document.querySelector<HTMLElement>(`#${field}-error`)!;
  error.textContent = message;
  error.hidden = !message;
  allInputs[index].setAttribute("aria-invalid", String(Boolean(message)));
  if (message) {
    const badge = field === "poster" ? posterBadge : badges[index];
    badge.textContent = field === "backup" && message === messages.duplicate_backup
      ? "Same as Primary"
      : field === "poster" ? "Invalid template" : "Invalid link";
    badge.title = badge.textContent;
    badge.className = `${badgeClassBase} font-semibold text-danger`;
  }
}

function canonicalPosterTemplate(value: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2048 || /[\s\\]/.test(trimmed)) return undefined;
  const url = URL.parse(trimmed);
  if (!url || url.protocol !== "https:" || url.port || url.username || url.password || url.hash) return undefined;
  let decoded = trimmed;
  try {
    decoded = decodeURIComponent(url.href);
  } catch {
    decoded = url.href;
  }
  const hasToken = ["{id}", "{stremio_id}", "{imdb_id}", "{imdb_id?}", "{tmdb_id}", "{tmdb_id?}"]
    .some((token) => decoded.includes(token));
  return hasToken ? url.href : undefined;
}

function canonicalLink(value: string) {
  const normalized = value.trim().replace(/^stremio:\/\//i, "https://");
  const url = URL.parse(normalized);
  return url?.protocol === "https:" && url.pathname.endsWith("/manifest.json") &&
    !url.hash && !url.search && !url.username && !url.password && !url.port ? url.href : undefined;
}

function updateFieldBadges() {
  const baseBadge = badgeClassBase;
  const canonicals = inputs.map((input) => canonicalLink(input.value));
  for (const [index, field] of fields.entries()) {
    const raw = inputs[index].value.trim();
    const parsed = canonicals[index];
    const badge = badges[index];
    if (!raw) {
      badge.textContent = defaultBadgeLabels[field];
      badge.title = badge.textContent;
      badge.className = `${baseBadge} font-medium text-muted`;
      continue;
    }
    if (!parsed) {
      badge.textContent = "Needs https://…/manifest.json";
      badge.title = badge.textContent;
      badge.className = `${baseBadge} font-semibold text-danger`;
      continue;
    }
    const host = new URL(parsed).hostname;
    if (field === "backup" && canonicals[0] && parsed === canonicals[0]) {
      badge.textContent = "Same as Primary";
      badge.title = badge.textContent;
      badge.className = `${baseBadge} font-semibold text-danger`;
      continue;
    }
    badge.textContent = field === "backup" ? `✓ Distinct · ${host}` : `✓ ${host}`;
    badge.title = badge.textContent;
    badge.className = `${baseBadge} font-semibold text-ok-ink`;
  }
  const rawPoster = posterInput.value.trim();
  if (!rawPoster) {
    posterBadge.textContent = "Optional · Default";
    posterBadge.title = posterBadge.textContent;
    posterBadge.className = `${baseBadge} font-medium text-muted`;
  } else {
    const parsedPoster = canonicalPosterTemplate(rawPoster);
    if (!parsedPoster) {
      posterBadge.textContent = "Needs https://… with {id}";
      posterBadge.title = posterBadge.textContent;
      posterBadge.className = `${baseBadge} font-semibold text-danger`;
    } else {
      const host = new URL(parsedPoster).hostname;
      posterBadge.textContent = `✓ Custom · ${host}`;
      posterBadge.title = posterBadge.textContent;
      posterBadge.className = `${baseBadge} font-semibold text-ok-ink`;
    }
  }
}

void (async () => {
  const pillBase = "inline-flex min-h-[28px] min-w-[9.75rem] items-center justify-center gap-1.5 whitespace-nowrap shrink-0 rounded-full border px-2.5 py-1 font-mono text-[11px] font-semibold tabular-nums";
  try {
    const res = await fetch("/api/health", { signal: AbortSignal.timeout(4_000) });
    if (!res.ok) throw new Error("unhealthy");
    const data = await res.json() as { ok?: boolean; setupReady?: boolean; version?: string };
    if (data.ok && data.setupReady) {
      healthPillEl.textContent = `Ready · v${data.version ?? "0.6.0"}`;
      healthPillEl.className = `${pillBase} border-accent/25 bg-ok-bg text-ok-ink`;
    } else if (data.ok) {
      healthPillEl.textContent = "Secret Key Pending";
      healthPillEl.className = `${pillBase} border-warn-border bg-warn-bg text-warn-ink`;
    }
  } catch {
    healthPillEl.textContent = "Status unavailable";
  }
})();

function validateInputs() {
  statusEl.textContent = "";
  copyStatusEl.textContent = "";
  const values = inputs.map((input) => canonicalLink(input.value));
  for (const [index, field] of fields.entries()) {
    fieldError(field, values[index] ? "" : "Paste a configured HTTPS or stremio:// link ending in /manifest.json.");
  }
  const rawPoster = posterInput.value.trim();
  const poster = rawPoster ? canonicalPosterTemplate(rawPoster) : undefined;
  fieldError("poster", rawPoster && !poster ? messages.invalid_poster_template : "");
  const invalid = values.findIndex((value) => !value);
  if (invalid >= 0) {
    inputs[invalid].focus();
    return undefined;
  }
  const [primary, backup, anime] = values as [string, string, string];
  if (primary === backup) {
    fieldError("backup", messages.duplicate_backup);
    inputs[1].focus();
    return undefined;
  }
  if (rawPoster && !poster) {
    posterInput.focus();
    return undefined;
  }
  return { primary, backup, anime, ...(poster ? { poster } : {}) };
}

function setBusy(busy: boolean) {
  submitBtn.disabled = busy;
  if (busy) {
    submitBtn.dataset.loading = "true";
    submitBtn.setAttribute("aria-busy", "true");
    form.setAttribute("aria-busy", "true");
  } else {
    delete submitBtn.dataset.loading;
    submitBtn.removeAttribute("aria-busy");
    form.removeAttribute("aria-busy");
  }
  for (const input of allInputs) input.readOnly = busy;
  optWatchlists.disabled = busy;
}

function setSvgPaths(svg: SVGSVGElement, dList: string[]) {
  const ns = "http://www.w3.org/2000/svg";
  svg.replaceChildren(...dList.map((d) => {
    if (d.startsWith("circle:")) {
      const [, cx, cy, r] = d.split(":");
      const c = document.createElementNS(ns, "circle");
      c.setAttribute("cx", cx);
      c.setAttribute("cy", cy);
      c.setAttribute("r", r);
      return c;
    }
    if (d.startsWith("rect:")) {
      const [, x, y, w, h, rx] = d.split(":");
      const rEl = document.createElementNS(ns, "rect");
      rEl.setAttribute("x", x);
      rEl.setAttribute("y", y);
      rEl.setAttribute("width", w);
      rEl.setAttribute("height", h);
      rEl.setAttribute("rx", rx);
      return rEl;
    }
    const p = document.createElementNS(ns, "path");
    p.setAttribute("d", d);
    return p;
  }));
}

function resetResult() {
  resultEl.hidden = true;
  installInput.value = "";
  resultSummaryEl.textContent = "";
  parityStatusEl.hidden = true;
  parityStatusEl.textContent = "";
  stremioLink.hidden = true;
  stremioLink.removeAttribute("href");
}

function handleApiError(data: { error?: string; field?: string } | undefined) {
  const key = data?.error ?? "";
  const message = Object.hasOwn(messages, key)
    ? messages[key]
    : "Setup could not be completed. Check your links and try again.";
  const field = allFields.find((candidate) => candidate === data?.field);
  if (field) {
    fieldError(field, message);
    allInputs[allFields.indexOf(field)].focus();
  } else {
    statusEl.textContent = message;
  }
}

async function runSetup(links: { primary: string; backup: string; anime: string; poster?: string }) {
  resetResult();
  setBusy(true);
  try {
    const response = await fetch("/api/setup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...links, prefs: { watchlists: optWatchlists.checked } }),
      signal: AbortSignal.timeout(18_000),
    });
    const data = await response.json();
    if (!response.ok) {
      handleApiError(data);
      return;
    }
    const setupData = data as SetupResponse;
    if (typeof setupData?.manifestPath !== "string" ||
        !/^\/u[12]\.[A-Za-z0-9_-]+\/manifest\.json$/.test(setupData.manifestPath) ||
        typeof setupData.expires !== "number") {
      throw new Error("Invalid setup response");
    }
    installInput.value = new URL(setupData.manifestPath, location.origin).href;
    if (location.protocol === "https:") {
      stremioLink.href = "stremio://" + location.host + setupData.manifestPath;
      stremioLink.hidden = false;
    }
    const total = setupData.summary?.totalCatalogs;
    const pVer = setupData.summary?.primaryVersion ? `Primary v${setupData.summary.primaryVersion}` : "Primary ready";
    const bVer = setupData.summary?.backupVersion ? `Backup v${setupData.summary.backupVersion}` : "Backup ready";
    const aVer = setupData.summary?.animeVersion ? `AniSync v${setupData.summary.animeVersion}` : "AniSync ready";
    const posterLabel = setupData.summary?.posterService ? "Custom poster URL + backup" : "Default provider posters";
    resultSummaryEl.textContent = total !== undefined
      ? `${total} catalogs (AIOMetadata first · AniSync second) · ${pVer} · ${bVer} · ${aVer} · ${posterLabel} · Outage & 429 failover ready`
      : `${pVer} · ${bVer} · ${aVer} · ${posterLabel} · Outage & 429 failover ready`;
    const parity = setupData.summary?.aioParity;
    if (parity) {
      if (parity.exactMatch) {
        parityStatusEl.textContent = `✓ Primary & Backup AIOMetadata setups match identically (${parity.matchedCatalogs}/${parity.primaryCatalogs} catalogs & movie ID prefixes verified).`;
        parityStatusEl.className = "mt-3 rounded-lg border border-accent/25 bg-paper px-3 py-2 text-xs font-medium text-ok-ink";
      } else {
        const gaps: string[] = [];
        if (parity.missingCatalogs > 0 || parity.backupCatalogs !== parity.primaryCatalogs) {
          gaps.push(`${parity.matchedCatalogs}/${parity.primaryCatalogs} catalogs matched`);
        }
        if (parity.missingMoviePrefixes.length) {
          gaps.push(`Backup missing movie IDs: ${parity.missingMoviePrefixes.join(", ")}`);
        }
        parityStatusEl.textContent = `AIOMetadata parity notice (${gaps.join(" · ") || "catalog/ID difference"}): Export and import the exact same AIOMetadata settings across Primary and Backup so there is zero ID or catalog mismatch during failover.`;
        parityStatusEl.className = "mt-3 rounded-lg border border-warn-border bg-warn-bg px-3 py-2 text-xs font-medium text-warn-ink";
      }
      parityStatusEl.hidden = false;
    }
    expiryEl.textContent = "Expires " + new Intl.DateTimeFormat(undefined, { dateStyle: "long" }).format(new Date(setupData.expires * 1000)) + ".";
    resultEl.hidden = false;
    document.querySelector<HTMLElement>("#install-heading")!.focus();
  } catch {
    statusEl.textContent = "The setup request did not finish. Please try again.";
  } finally {
    setBusy(false);
  }
}

showBtn.addEventListener("click", () => {
  const visible = showBtn.getAttribute("aria-pressed") === "true";
  for (const input of allInputs) input.type = visible ? "password" : "text";
  showBtn.setAttribute("aria-pressed", String(!visible));
  showBtnText.textContent = visible ? "Show links" : "Hide links";
  setSvgPaths(
    showBtnIcon,
    visible
      ? ["M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6z", "circle:12:12:2.5"]
      : ["M3 3l18 18", "M10.6 10.6a2.5 2.5 0 0 0 3.4 3.4", "M9.9 5.1A10.7 10.7 0 0 1 12 5c6.5 0 10 7 10 7a16.8 16.8 0 0 1-3.2 4.3", "M6.2 6.2A16.7 16.7 0 0 0 2 12s3.5 7 10 7a10.4 10.4 0 0 0 4.3-.9"],
  );
});

for (const [index, input] of allInputs.entries()) {
  input.addEventListener("input", () => {
    fieldError(allFields[index], "");
    if (index === 0) fieldError("backup", "");
    const p = canonicalLink(inputs[0].value);
    const b = canonicalLink(inputs[1].value);
    if (p && b && p === b) fieldError("backup", messages.duplicate_backup);
    updateFieldBadges();
    statusEl.textContent = "";
    resetResult();
  });
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (submitBtn.disabled) return;
  const links = validateInputs();
  if (!links) return;
  await runSetup(links);
});

let copyFeedbackTimer: ReturnType<typeof setTimeout> | undefined;

copyBtn.addEventListener("click", async () => {
  if (!installInput.value) return;
  try {
    await navigator.clipboard.writeText(installInput.value);
    copyStatusEl.textContent = "Private install link copied to clipboard.";
    setSvgPaths(copyBtnIcon, ["M20 6L9 17l-5-5"]);
    if (copyFeedbackTimer) clearTimeout(copyFeedbackTimer);
    copyFeedbackTimer = setTimeout(() => {
      setSvgPaths(copyBtnIcon, ["rect:9:9:11:11:2", "M5 15V6a2 2 0 0 1 2-2h9"]);
    }, 2000);
  } catch {
    installInput.select();
    copyStatusEl.textContent = "Link selected. Copy it with Ctrl+C or your device copy menu.";
  }
});
