import "./setup-page.css";

const fields = ["primary", "backup", "anime"] as const;
type Field = typeof fields[number];

interface DiscoveredCatalog {
  id: string;
  type: string;
  name: string;
  provider: "primary" | "anime";
  watchlist?: boolean;
  recommended: boolean;
}

interface CatalogRowState extends DiscoveredCatalog {
  enabled: boolean;
  customName: string;
}

interface InspectResponse {
  providers: {
    primary: { version: string | null; catalogs: number };
    backup: { version: string | null; catalogs: number; movieFallback: boolean };
    anime: { version: string | null; catalogs: number };
  };
  catalogs: DiscoveredCatalog[];
}

interface SetupResponse {
  manifestPath: string;
  expires: number;
  summary?: {
    totalCatalogs: number;
    primaryVersion: string | null;
    backupVersion: string | null;
    animeVersion: string | null;
  };
}

const form = document.querySelector<HTMLFormElement>("#setup-form")!;
const submitBtn = document.querySelector<HTMLButtonElement>("#create-link")!;
const inspectBtn = document.querySelector<HTMLButtonElement>("#inspect-catalogs")!;
const applyCustomBtn = document.querySelector<HTMLButtonElement>("#apply-custom")!;
const showBtn = document.querySelector<HTMLButtonElement>("#show-links")!;
const showBtnText = document.querySelector<HTMLElement>("#show-links-text")!;
const showBtnIcon = document.querySelector<SVGSVGElement>("#show-links-icon")!;
const copyBtn = document.querySelector<HTMLButtonElement>("#copy-link")!;
const copyBtnIcon = document.querySelector<SVGSVGElement>("#copy-link-icon")!;
const inputs = fields.map((field) => document.querySelector<HTMLInputElement>(`#${field}`)!);
const statusEl = document.querySelector<HTMLElement>("#setup-status")!;
const resultEl = document.querySelector<HTMLElement>("#install-result")!;
const resultSummaryEl = document.querySelector<HTMLElement>("#result-summary")!;
const installInput = document.querySelector<HTMLInputElement>("#install-url")!;
const expiryEl = document.querySelector<HTMLElement>("#expiry")!;
const stremioLink = document.querySelector<HTMLAnchorElement>("#open-stremio")!;
const copyStatusEl = document.querySelector<HTMLElement>("#copy-status")!;
const editCustomBtn = document.querySelector<HTMLButtonElement>("#edit-custom")!;

const catalogPanel = document.querySelector<HTMLElement>("#catalog-panel")!;
const providerVersionsEl = document.querySelector<HTMLElement>("#provider-versions")!;
const optWatchlists = document.querySelector<HTMLInputElement>("#opt-watchlists")!;
const optSearchRank = document.querySelector<HTMLInputElement>("#opt-search-rank")!;
const optAioAnime = document.querySelector<HTMLInputElement>("#opt-aio-anime")!;
const watchlistHintEl = document.querySelector<HTMLElement>("#watchlist-hint")!;
const filterInput = document.querySelector<HTMLInputElement>("#catalog-filter")!;
const enableVisibleBtn = document.querySelector<HTMLButtonElement>("#enable-visible")!;
const disableVisibleBtn = document.querySelector<HTMLButtonElement>("#disable-visible")!;
const resetCatalogsBtn = document.querySelector<HTMLButtonElement>("#reset-catalogs")!;
const catalogListEl = document.querySelector<HTMLElement>("#catalog-list")!;
const catalogCountEl = document.querySelector<HTMLElement>("#catalog-count")!;

let discoveredRows: CatalogRowState[] = [];
let initialSnapshot: CatalogRowState[] = [];
let hasCustomized = false;

const messages: Record<string, string> = {
  invalid_manifest_link: "Use a valid HTTPS (or stremio://) configured installation link ending in /manifest.json.",
  duplicate_backup: "Backup AIOMetadata must be a different installation link from your Primary.",
  manifest_needs_configuration: "Finish configuring this addon on its own site first, then copy its new installation link.",
  manifest_unreachable: "The provider could not deliver a configured manifest. Check the link and try again.",
  setup_unavailable: "Public setup is unavailable on this deployment right now.",
  setup_rate_limited: "Too many setup attempts. Wait a minute, then try again.",
  invalid_origin: "Requests must come from the setup page directly.",
  token_too_large: "Custom catalog overrides plus manifest URLs exceeded URL limits. Reset unused renames and try again.",
};

function fieldError(field: Field, message: string) {
  const index = fields.indexOf(field);
  const error = document.querySelector<HTMLElement>(`#${field}-error`)!;
  error.textContent = message;
  error.hidden = !message;
  inputs[index].setAttribute("aria-invalid", String(Boolean(message)));
}

function canonicalLink(value: string) {
  const normalized = value.trim().replace(/^stremio:\/\//i, "https://");
  const url = URL.parse(normalized);
  return url?.protocol === "https:" && url.pathname.endsWith("/manifest.json") &&
    !url.hash && !url.search && !url.username && !url.password && !url.port ? url.href : undefined;
}

function validateInputs() {
  statusEl.textContent = "";
  copyStatusEl.textContent = "";
  const values = inputs.map((input) => canonicalLink(input.value));
  for (const [index, field] of fields.entries()) {
    fieldError(field, values[index] ? "" : "Paste a configured HTTPS or stremio:// link ending in /manifest.json.");
  }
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
  return { primary, backup, anime };
}

function setBusy(busy: boolean, active?: "setup" | "inspect" | "custom") {
  const buttons: [HTMLButtonElement, "setup" | "inspect" | "custom"][] = [
    [submitBtn, "setup"],
    [inspectBtn, "inspect"],
    [applyCustomBtn, "custom"],
  ];
  for (const [btn, kind] of buttons) {
    btn.disabled = busy;
    if (busy && active === kind) {
      btn.dataset.loading = "true";
      btn.setAttribute("aria-busy", "true");
    } else {
      delete btn.dataset.loading;
      btn.removeAttribute("aria-busy");
    }
  }
  for (const input of inputs) input.readOnly = busy;
  if (busy) form.setAttribute("aria-busy", "true");
  else form.removeAttribute("aria-busy");
}

function createChevronSvg(direction: "up" | "down"): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("class", "btn-icon");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", direction === "up" ? "M6 15l6-6 6 6" : "M6 9l6 6 6-6");
  svg.append(path);
  return svg;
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
  stremioLink.hidden = true;
  stremioLink.removeAttribute("href");
}

function isRowVisibleInConfig(row: CatalogRowState) {
  if (row.watchlist && !optWatchlists.checked) return false;
  if (row.provider === "primary" && row.type === "anime" && !optAioAnime.checked) return false;
  return true;
}

function visibleFilteredRows() {
  const q = filterInput.value.trim().toLowerCase();
  return discoveredRows.filter((row) => {
    if (!isRowVisibleInConfig(row)) return false;
    if (!q) return true;
    return row.customName.toLowerCase().includes(q) ||
      row.name.toLowerCase().includes(q) ||
      row.type.toLowerCase().includes(q) ||
      row.id.toLowerCase().includes(q);
  });
}

function updateCatalogCount() {
  const available = discoveredRows.filter(isRowVisibleInConfig);
  const activeCount = available.filter((row) => row.enabled).length;
  catalogCountEl.textContent = `${activeCount} of ${available.length} eligible catalogs enabled`;
}

function renderCatalogList() {
  const rows = visibleFilteredRows();
  catalogListEl.replaceChildren();
  if (!rows.length) {
    const empty = document.createElement("p");
    empty.className = "rounded-lg border border-rule bg-surface p-4 text-center text-xs text-muted";
    empty.textContent = "No catalogs match the current filters or toggles.";
    catalogListEl.append(empty);
    updateCatalogCount();
    return;
  }

  const fragment = document.createDocumentFragment();
  for (const row of rows) {
    const idx = discoveredRows.indexOf(row);
    const prevIdx = findAdjacentVisibleIndex(idx, -1);
    const nextIdx = findAdjacentVisibleIndex(idx, 1);

    const item = document.createElement("div");
    item.className = "flex flex-wrap items-center gap-2 rounded-lg border border-rule bg-surface px-3 py-2 text-xs sm:flex-nowrap";

    const checkWrap = document.createElement("label");
    checkWrap.className = "inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = row.enabled;
    checkbox.className = "size-4 accent-accent rounded";
    checkbox.setAttribute("aria-label", `Enable ${row.customName}`);
    checkbox.addEventListener("change", () => {
      row.enabled = checkbox.checked;
      hasCustomized = true;
      updateCatalogCount();
    });
    checkWrap.append(checkbox);

    const badge = document.createElement("span");
    badge.className = "shrink-0 rounded border border-rule bg-paper px-2 py-0.5 font-mono text-[11px] font-semibold uppercase text-muted";
    badge.textContent = row.watchlist ? "watchlist" : row.type;

    const nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.value = row.customName;
    nameInput.maxLength = 80;
    nameInput.setAttribute("aria-label", `Display label for ${row.name}`);
    nameInput.className = "h-11 min-w-[140px] flex-1 rounded border border-transparent bg-paper px-2.5 text-xs font-medium text-ink focus:border-input-border";
    nameInput.addEventListener("input", () => {
      row.customName = nameInput.value;
      hasCustomized = true;
    });

    const controls = document.createElement("div");
    controls.className = "flex shrink-0 items-center gap-2.5";

    const upBtn = document.createElement("button");
    upBtn.type = "button";
    upBtn.disabled = prevIdx < 0;
    upBtn.setAttribute("aria-label", `Move ${row.customName} up`);
    upBtn.className = "btn btn--secondary btn--pill btn--icon-only btn--compact";
    upBtn.append(createChevronSvg("up"));
    upBtn.addEventListener("click", () => {
      if (prevIdx >= 0) {
        [discoveredRows[idx], discoveredRows[prevIdx]] = [discoveredRows[prevIdx], discoveredRows[idx]];
        hasCustomized = true;
        renderCatalogList();
      }
    });

    const downBtn = document.createElement("button");
    downBtn.type = "button";
    downBtn.disabled = nextIdx < 0;
    downBtn.setAttribute("aria-label", `Move ${row.customName} down`);
    downBtn.className = "btn btn--secondary btn--pill btn--icon-only btn--compact";
    downBtn.append(createChevronSvg("down"));
    downBtn.addEventListener("click", () => {
      if (nextIdx >= 0) {
        [discoveredRows[idx], discoveredRows[nextIdx]] = [discoveredRows[nextIdx], discoveredRows[idx]];
        hasCustomized = true;
        renderCatalogList();
      }
    });

    controls.append(upBtn, downBtn);
    item.append(checkWrap, badge, nameInput, controls);
    fragment.append(item);
  }
  catalogListEl.append(fragment);
  updateCatalogCount();
}

function findAdjacentVisibleIndex(start: number, step: -1 | 1): number {
  const q = filterInput.value.trim().toLowerCase();
  for (let i = start + step; i >= 0 && i < discoveredRows.length; i += step) {
    const row = discoveredRows[i];
    if (!isRowVisibleInConfig(row)) continue;
    if (!q || row.customName.toLowerCase().includes(q) || row.name.toLowerCase().includes(q) || row.type.toLowerCase().includes(q)) {
      return i;
    }
  }
  return -1;
}

function buildPrefsPayload() {
  if (!discoveredRows.length && !hasCustomized) {
    return { searchRank: true };
  }
  const available = discoveredRows.filter(isRowVisibleInConfig);
  const disabled = available.filter((row) => !row.enabled).map((row) => row.id);
  const labels: Record<string, string> = {};
  for (const row of available) {
    const trimmed = row.customName.trim();
    if (trimmed && trimmed !== row.name) labels[row.id] = trimmed;
  }
  const orderChanged = available.some((row, index) => {
    const initial = initialSnapshot.filter(isRowVisibleInConfig)[index];
    return initial?.id !== row.id;
  });
  return {
    watchlists: optWatchlists.checked,
    aioAnime: optAioAnime.checked,
    searchRank: optSearchRank.checked,
    ...(disabled.length ? { disabled } : {}),
    ...(orderChanged ? { order: available.filter((r) => r.enabled).map((r) => r.id) } : {}),
    ...(Object.keys(labels).length ? { labels } : {}),
  };
}

function handleApiError(data: { error?: string; field?: string } | undefined) {
  const key = data?.error ?? "";
  const message = Object.hasOwn(messages, key)
    ? messages[key]
    : "Setup could not be completed. Check your links and try again.";
  const field = fields.find((candidate) => candidate === data?.field);
  if (field) {
    fieldError(field, message);
    inputs[fields.indexOf(field)].focus();
  } else {
    statusEl.textContent = message;
  }
}

async function runInspect(links: { primary: string; backup: string; anime: string }) {
  setBusy(true, "inspect");
  try {
    const response = await fetch("/api/inspect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(links),
      signal: AbortSignal.timeout(18_000),
    });
    const data = await response.json();
    if (!response.ok) {
      handleApiError(data);
      return false;
    }
    const info = data as InspectResponse;
    const pVer = info.providers.primary.version ? `v${info.providers.primary.version}` : "ready";
    const bVer = info.providers.backup.version ? `v${info.providers.backup.version}` : "ready";
    const aVer = info.providers.anime.version ? `v${info.providers.anime.version}` : "ready";
    providerVersionsEl.textContent = `Primary AIOMetadata ${pVer} (${info.providers.primary.catalogs} catalogs) · Backup ${bVer} · AniSync ${aVer} (${info.providers.anime.catalogs} catalogs)`;

    const watchlistCount = info.catalogs.filter((c) => c.watchlist).length;
    watchlistHintEl.textContent = watchlistCount
      ? `${watchlistCount} AniSync watchlist catalog${watchlistCount === 1 ? "" : "s"} detected in your manifest. Opt in to expose them.`
      : "No personal watchlists detected in your current AniSync manifest.";

    discoveredRows = info.catalogs.map((c) => ({
      ...c,
      enabled: c.recommended || Boolean(c.watchlist),
      customName: c.name,
    }));
    initialSnapshot = discoveredRows.map((c) => ({ ...c }));
    optWatchlists.checked = false;
    optAioAnime.checked = false;
    optSearchRank.checked = true;
    hasCustomized = true;
    catalogPanel.hidden = false;
    submitBtn.classList.remove("btn--primary");
    submitBtn.classList.add("btn--secondary");
    renderCatalogList();
    catalogPanel.scrollIntoView({ behavior: "smooth", block: "nearest" });
    return true;
  } catch {
    statusEl.textContent = "Could not inspect manifests right now. Please try again.";
    return false;
  } finally {
    setBusy(false);
  }
}

async function runSetup(links: { primary: string; backup: string; anime: string }, buttonMode: "setup" | "custom") {
  resetResult();
  setBusy(true, buttonMode);
  try {
    const prefs = buildPrefsPayload();
    const response = await fetch("/api/setup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...links, prefs }),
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
    const aVer = setupData.summary?.animeVersion ? `AniSync v${setupData.summary.animeVersion}` : "AniSync ready";
    resultSummaryEl.textContent = total !== undefined
      ? `${total} active catalogs · ${pVer} · ${aVer} · Backup movie fallback active`
      : `${pVer} · ${aVer} · Backup movie fallback active`;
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
  for (const input of inputs) input.type = visible ? "password" : "text";
  showBtn.setAttribute("aria-pressed", String(!visible));
  showBtnText.textContent = visible ? "Show links" : "Hide links";
  setSvgPaths(
    showBtnIcon,
    visible
      ? ["M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6z", "circle:12:12:2.5"]
      : ["M3 3l18 18", "M10.6 10.6a2.5 2.5 0 0 0 3.4 3.4", "M9.9 5.1A10.7 10.7 0 0 1 12 5c6.5 0 10 7 10 7a16.8 16.8 0 0 1-3.2 4.3", "M6.2 6.2A16.7 16.7 0 0 0 2 12s3.5 7 10 7a10.4 10.4 0 0 0 4.3-.9"],
  );
});

for (const [index, input] of inputs.entries()) {
  input.addEventListener("input", () => {
    fieldError(fields[index], "");
    if (index === 0) fieldError("backup", "");
    const p = canonicalLink(inputs[0].value);
    const b = canonicalLink(inputs[1].value);
    if (p && b && p === b) fieldError("backup", messages.duplicate_backup);
    statusEl.textContent = "";
    resetResult();
  });
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (submitBtn.disabled) return;
  const links = validateInputs();
  if (!links) return;
  await runSetup(links, "setup");
});

inspectBtn.addEventListener("click", async () => {
  if (inspectBtn.disabled) return;
  const links = validateInputs();
  if (!links) return;
  await runInspect(links);
});

editCustomBtn.addEventListener("click", async () => {
  if (!catalogPanel.hidden) {
    catalogPanel.scrollIntoView({ behavior: "smooth", block: "nearest" });
    filterInput.focus();
    return;
  }
  const links = validateInputs();
  if (!links) return;
  await runInspect(links);
});

applyCustomBtn.addEventListener("click", async () => {
  if (applyCustomBtn.disabled) return;
  const links = validateInputs();
  if (!links) return;
  await runSetup(links, "custom");
});

optWatchlists.addEventListener("change", () => {
  hasCustomized = true;
  if (optWatchlists.checked) {
    for (const row of discoveredRows) {
      if (row.watchlist) row.enabled = true;
    }
  }
  renderCatalogList();
});

optAioAnime.addEventListener("change", () => {
  hasCustomized = true;
  if (optAioAnime.checked) {
    for (const row of discoveredRows) {
      if (row.provider === "primary" && row.type === "anime") row.enabled = true;
    }
  }
  renderCatalogList();
});

optSearchRank.addEventListener("change", () => {
  hasCustomized = true;
});

filterInput.addEventListener("input", renderCatalogList);

enableVisibleBtn.addEventListener("click", () => {
  for (const row of visibleFilteredRows()) row.enabled = true;
  hasCustomized = true;
  renderCatalogList();
});

disableVisibleBtn.addEventListener("click", () => {
  for (const row of visibleFilteredRows()) row.enabled = false;
  hasCustomized = true;
  renderCatalogList();
});

resetCatalogsBtn.addEventListener("click", () => {
  discoveredRows = initialSnapshot.map((row) => ({ ...row }));
  optWatchlists.checked = false;
  optAioAnime.checked = false;
  optSearchRank.checked = true;
  filterInput.value = "";
  hasCustomized = true;
  renderCatalogList();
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
