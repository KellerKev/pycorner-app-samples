// Records: a small database app. records.json describes the tables and their fields; each table
// keeps its rows where records.json says (shared, in this browser, or in the app's files).
//
// Pages (the part after # in the address):
//   #/t/<table>              the list of rows (search, filters, sort, views)
//   #/t/<table>/r/<id>       one row: its form and the rows that link to it
//   #/t/<table>/new          a new row
//   #/t/<table>/report       a printable report of the current view
//   #/dashboard              figures and charts over the tables
//   #/findings               what the import found in the file this app was made from (editors)
//   #/check                  check the app against the old file it replaced (editors of an imported app)
//   #/design                 design mode (editors)

import { loadSdk } from "./lib/sdk-loader.js";
import { applyBrand } from "./lib/brand.js";
import { esc, toast, showError, formatDate } from "./lib/ui.js";
import { icon, typeIcon } from "./icons.js";
import {
  setFormats, currencySymbol, displayText, cellHtml, pillHtml, validate, sortKey, compareKeys, matches, isActive,
  describe, toNumber, toDate, toDateTime, toBool, isEmpty, normalizeUrl, formatMoney, formatNumber, NUMERIC,
} from "./fields.js";
import { loadDefinition, normalize, createStore, loadRules, Links, valueOf, seedSources, useCalculator, calcOf, readAppFile } from "./store.js";
import { renderDashboard } from "./dashboard.js";
import { renderCheck } from "./check.js";
import { FINDING_GROUPS, findingText, findingFormula } from "./findings.js";
import { exportRows, importDialog, searchText } from "./transfer.js";
import { renderDesign, designDirty, forgetDraft, saveView } from "./design.js";
import { confirmDialog, promptDialog, popover, closePopover } from "./widgets.js";

// ─── texts (app.config.json "texts" overrides any of these) ────────────────

const TEXTS = {
  new_row: "New row",
  search: "Search",
  all_rows: "All rows",
  empty_table: "No rows yet.",
  empty_filtered: "No rows match the search and filters.",
  import: "Import",
  export: "Export",
  report: "Report",
  design: "Design",
  save: "Save",
  saved: "Saved.",
  deleted: "Row deleted.",
  no_tables: "There are no tables yet.",
};

// ─── start ──────────────────────────────────────────────────────────────────

const sdk = await loadSdk();
const settings = await sdk.settings();
const config = settings.config || {};
const T = { ...TEXTS, ...(config.texts || {}) };
aboutFooter(T.about);
const PAGE_SIZE = Math.max(10, Number(config.page_size) || 50);
applyBrand(settings);
setFormats(config);

const app = {
  sdk,
  demo: !!sdk.demo,
  def: null,
  from: "app",               // "browser" when demo mode keeps a changed design
  stores: new Map(),         // table name -> store
  loading: new Map(),        // table name -> promise of its first load
  rules: {},                 // tables.json
  editor: null,              // true / false / null (not known)
  fileWriteRefused: false,
  findings: null,            // findings.json: what the import found, or null
  onSaved,
};
app.links = new Links(app);
useCalculator(app);
const viewState = new Map(); // table name -> {view, search, filters, sort, columns, page}
const main = document.getElementById("main");
const side = document.getElementById("side");

async function start() {
  try {
    const { def, from } = await loadDefinition(sdk);
    app.def = def;
    app.from = from;
    app.rules = await loadRules(sdk);
    app.editor = await detectEditor();
    app.findings = await loadFindings();
    buildStores();
    renderChrome();
    window.addEventListener("hashchange", route);
    route();
  } catch (err) {
    main.innerHTML = `<div class="card empty">${icon("info", "big")}<h2>This app can't start</h2><p>${esc(err.message || err)}</p></div>`;
    showError(err);
  }
}

/** Who is looking: an editor of the app, a visitor, or not known (the platform didn't say). */
async function detectEditor() {
  if (typeof sdk.canEdit === "boolean") return sdk.canEdit;      // the platform says (and the demo SDK)
  if (typeof settings.editor === "boolean") return settings.editor;
  if (typeof sdk.files?.canWrite === "function") {
    try { return !!(await sdk.files.canWrite()); } catch { /* not known */ }
  }
  // a shared table tells: editors may read and change everything
  const shared = app.def.tables.find((t) => t.storage === "shared");
  if (shared) {
    try { const info = await sdk.table(shared.name).info(); return !!(info.can?.read && info.can?.change); } catch { /* not known */ }
  }
  return null;
}
const canDesign = () => app.editor !== false;

/** findings.json, written by the import that made this app (null when there is none). */
async function loadFindings() {
  try {
    const f = JSON.parse((await readAppFile(sdk, "findings.json")) || "null");
    return f && Array.isArray(f.items) ? f : null;
  } catch { return null; }
}
const canWriteFiles = () => !app.demo && app.editor !== false && !app.fileWriteRefused;

/** One store per table. keep: reuse the loaded rows of tables whose storage didn't change. */
function buildStores(keep = false) {
  const old = keep ? new Map(app.stores) : new Map();
  const oldLoading = keep ? new Map(app.loading) : new Map();
  app.stores.clear();
  app.loading.clear();
  app.links.cache.clear();
  const env = { sdk, editor: app.editor, rules: app.rules, onChange: () => updateCounts() };
  for (const t of app.def.tables) {
    const prev = old.get(t.name);
    if (prev && prev.table.storage === t.storage) {
      prev.table = t;
      prev.env.rules = app.rules;
      prev.version++;
      app.stores.set(t.name, prev);
      if (oldLoading.has(t.name)) app.loading.set(t.name, oldLoading.get(t.name));
    } else {
      app.stores.set(t.name, createStore(t, env));
    }
  }
}

/** Loads a table's rows once (and the tables its link fields point at). */
async function ensure(name, withLinks = true) {
  const store = app.stores.get(name);
  if (!store) return null;
  if (!app.loading.has(name)) app.loading.set(name, store.load().catch((err) => { store.error = err; app.loading.delete(name); throw err; }));
  await app.loading.get(name);
  if (withLinks) {
    const targets = linkTargets(store.table);
    await Promise.all(targets.map((n) => ensure(n, false).catch(() => null)));
  }
  return store;
}
const tableDef = (name) => app.def.tables.find((t) => t.name === name) || null;
const linkTargets = (t) => [...new Set(t.fields.filter((f) => f.type === "link" && f.table && f.table !== t.name).map((f) => f.table))];
const titleField = (t) => t.fields.find((f) => f.name === t.title_field) || t.fields[0];
const titleOf = (t, row) => app.links.title(t, row) || "Untitled";
const rowHref = (t, row) => `#/t/${encodeURIComponent(t.name)}/r/${encodeURIComponent(row.id)}`;

// ─── the frame: header and the list of tables ───────────────────────────────

function renderChrome() {
  document.getElementById("db-title").textContent = app.def.title || "";
  const designBtn = document.getElementById("design-btn");
  designBtn.hidden = !canDesign();
  designBtn.querySelector("span").textContent = T.design;
  const found = app.findings && canDesign() ? app.findings.items.filter((x) => findingText(x)).length : 0;
  side.innerHTML = `
    ${app.def.tables.length ? `<ul class="side-tables side-pages"><li><a href="#/dashboard" data-page="dashboard">${icon("chart")}<span class="nm">Dashboard</span></a></li>
      ${found ? `<li><a href="#/findings" data-page="findings">${icon("info")}<span class="nm">What we found</span><span class="cnt">${found}</span></a></li>` : ""}
      ${app.findings && canDesign() ? `<li><a href="#/check" data-page="check">${icon("check")}<span class="nm">Old file check</span></a></li>` : ""}</ul>` : ""}
    <div class="side-label">Tables</div>
    <nav aria-label="Tables"><ul class="side-tables">${app.def.tables.map((t) => `
      <li><a href="#/t/${esc(encodeURIComponent(t.name))}" data-table="${esc(t.name)}">${icon("table")}<span class="nm">${esc(t.label)}</span><span class="cnt" data-count="${esc(t.name)}"></span></a></li>`).join("")}
    </ul></nav>
    ${app.def.tables.length ? "" : `<p class="muted small">${esc(T.no_tables)}</p>`}`;
  updateCounts();
}

function updateCounts() {
  for (const el of side.querySelectorAll("[data-count]")) {
    const s = app.stores.get(el.dataset.count);
    el.textContent = s?.loaded && !s.cantRead ? s.rows.length.toLocaleString() : "";
  }
}

function markCurrent(name, design, page = "") {
  for (const a of side.querySelectorAll("a[data-table]")) a.toggleAttribute("aria-current", a.dataset.table === name && !design);
  for (const a of side.querySelectorAll("a[data-page]")) a.toggleAttribute("aria-current", a.dataset.page === page);
  document.getElementById("design-btn").classList.toggle("on", !!design);
  side.querySelector("a[aria-current]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

// ─── routing ────────────────────────────────────────────────────────────────

let lastHash = "";
async function route() {
  closePopover();
  let hash = location.hash || "";
  if (lastHash.startsWith("#/design") && !hash.startsWith("#/design") && designDirty()) {
    if (!(await confirmDialog("You have design changes that aren't saved. Leave without saving them?", { yes: "Leave", danger: true }))) {
      history.replaceState(null, "", lastHash);
      return;
    }
    forgetDraft();
  }
  lastHash = hash;
  const [path, query = ""] = hash.replace(/^#\/?/, "").split("?");
  const parts = path.split("/").map(decodeURIComponent);
  const params = new URLSearchParams(query);
  window.scrollTo(0, 0);

  if (parts[0] === "design") {
    if (!canDesign()) { location.hash = ""; return; }
    markCurrent(null, true);
    renderDesign(main, app, parts[1]);
    return;
  }
  if (parts[0] === "dashboard" && app.def.tables.length) {
    markCurrent(null, false, "dashboard");
    renderDashboard(main, { app, ensure, canDesign }).catch((err) => { main.innerHTML = `<div class="card empty">${icon("info", "big")}<h2>The dashboard can't be shown</h2><p>${esc(plainError(err))}</p></div>`; });
    return;
  }
  if (parts[0] === "check" && app.findings && canDesign() && app.def.tables.length) {
    markCurrent(null, false, "check");
    renderCheck(main, { app, ensure, sdk }).catch((err) => { main.innerHTML = `<div class="card empty">${icon("info", "big")}<h2>The check can't be shown</h2><p>${esc(plainError(err))}</p></div>`; });
    return;
  }
  if (parts[0] === "findings" && app.findings && canDesign()) {
    markCurrent(null, false, "findings");
    renderFindings();
    return;
  }
  let t = parts[0] === "t" ? tableDef(parts[1]) : null;
  if (!t) {
    t = app.def.tables[0];
    if (!t) { main.innerHTML = `<div class="card empty"><p>${esc(T.no_tables)}</p>${canDesign() ? `<a class="btn primary" href="#/design">${icon("design")} ${esc(T.design)}</a>` : ""}</div>`; return; }
    history.replaceState(null, "", `#/t/${encodeURIComponent(t.name)}`);
    hash = lastHash = location.hash;
  }
  markCurrent(t.name, false);
  main.innerHTML = `<div class="loading" aria-busy="true"><span class="spinner"></span> Loading ${esc(t.label)}…</div>`;
  try {
    if (parts[2] === "r" || parts[2] === "new") {
      await ensure(t.name);
      await Promise.all(referrers(t).map(({ table }) => ensure(table.name).catch(() => null)));
      if (location.hash !== hash) return;
      renderRow(t, parts[2] === "new" ? null : parts[3], params);
    } else {
      await ensure(t.name);
      if (location.hash !== hash) return;
      if (parts[2] === "report") renderReport(t);
      else renderList(t);
    }
  } catch (err) {
    if (location.hash !== hash) return;
    main.innerHTML = `<div class="card empty">${icon("info", "big")}<h2>${esc(t.label)} can't be opened</h2><p>${esc(plainError(err))}</p>
      <button type="button" class="btn" onclick="location.reload()">${icon("refresh")} Try again</button></div>`;
  }
}

function plainError(err) {
  if (err?.status === 404 && /tables\.json/.test(err.message || "")) return "This shared table isn't declared in tables.json yet. Save the design on the platform to add it.";
  return { 401: "Please sign in first.", 403: "You aren't allowed to see this table." }[err?.status] || err?.message || "Something went wrong.";
}

// ─── the list of rows ───────────────────────────────────────────────────────

function stateOf(t) {
  if (!viewState.has(t.name)) viewState.set(t.name, { view: -1, search: "", filters: {}, sort: [], columns: null, page: 0, changed: false });
  return viewState.get(t.name);
}

function applyView(t, index) {
  const v = t.views[index];
  viewState.set(t.name, {
    view: v ? index : -1, search: v?.search || "", filters: structuredClone(v?.filter || {}),
    sort: [].concat(v?.sort || []).filter(Boolean), columns: Array.isArray(v?.fields) ? [...v.fields] : null, page: 0, changed: false,
  });
}

/** The fields shown as columns: the title field first, then the rest in design order. */
function columnsOf(t) {
  const st = stateOf(t);
  const tf = titleField(t);
  const rest = t.fields.filter((f) => f !== tf && (!st.columns || st.columns.includes(f.name)));
  return tf ? [tf, ...rest] : rest;
}

const haystacks = new Map();   // table name -> {version, map}
function haystack(t, store, row) {
  let h = haystacks.get(t.name);
  if (!h || h.version !== store.version) { h = { version: store.version, map: new Map() }; haystacks.set(t.name, h); }
  let s = h.map.get(row.id);
  if (s === undefined) { s = searchText(t, row, app.links); h.map.set(row.id, s); }
  return s;
}

/** The rows of the current view: searched, filtered and sorted. */
function currentRows(t) {
  const store = app.stores.get(t.name);
  const st = stateOf(t);
  let rows = store.rows;
  const words = st.search.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length) rows = rows.filter((r) => { const h = haystack(t, store, r); return words.every((w) => h.includes(w)); });
  for (const [name, cond] of Object.entries(st.filters)) {
    const f = t.fields.find((x) => x.name === name);
    if (f && isActive(cond)) rows = rows.filter((r) => matches(f, valueOf(r, f), cond, app.links));
  }
  const sorts = st.sort.map((s) => ({ f: t.fields.find((x) => x.name === s.replace(/^-/, "")), desc: s.startsWith("-") })).filter((s) => s.f);
  if (sorts.length) {
    rows = rows.map((r, i) => ({ r, i, k: sorts.map((s) => sortKey(s.f, valueOf(r, s.f), app.links)) }))
      .sort((a, b) => {
        for (let j = 0; j < sorts.length; j++) {
          const ka = a.k[j], kb = b.k[j];
          if (ka == null || kb == null) { if (ka !== kb) return ka == null ? 1 : -1; continue; }   // empty last either way
          const c = compareKeys(ka, kb);
          if (c) return sorts[j].desc ? -c : c;
        }
        return a.i - b.i;
      }).map((x) => x.r);
  }
  return rows;
}

const STORAGE_BADGE = { shared: ["Shared", "Everybody who opens the app sees these rows."], local: ["In this browser", "These rows are kept in this browser only."], file: ["In the app", "These rows are part of the app's files."] };

function renderList(t) {
  const store = app.stores.get(t.name);
  const st = stateOf(t);
  const [badge, badgeHint] = STORAGE_BADGE[t.storage];
  main.innerHTML = `
    <section class="list" aria-labelledby="list-title">
      <div class="list-head">
        <div class="lh-title">
          <h1 id="list-title">${esc(t.label)}</h1>
          <button type="button" class="badge store-badge" id="store-btn" title="${esc(badgeHint)}">${icon(t.storage === "shared" ? "eye" : t.storage === "file" ? "lock" : "db")} ${esc(badge)}</button>
        </div>
        <div class="lh-actions">
          ${t.storage === "shared" ? `<button type="button" class="btn ghost icon-btn" id="refresh-btn" title="Load the newest rows" aria-label="Refresh">${icon("refresh")}</button>` : ""}
          ${store.can.add ? `<button type="button" class="btn" id="import-btn" title="${esc(T.import)}" aria-label="${esc(T.import)}">${icon("upload")}<span class="hide-sm">${esc(T.import)}</span></button>` : ""}
          ${store.cantRead ? "" : `<button type="button" class="btn" id="export-btn" title="${esc(T.export)}" aria-label="${esc(T.export)}" aria-haspopup="true">${icon("download")}<span class="hide-sm">${esc(T.export)}</span></button>
          <a class="btn" href="#/t/${esc(encodeURIComponent(t.name))}/report" title="${esc(T.report)}" aria-label="${esc(T.report)}">${icon("print")}<span class="hide-sm">${esc(T.report)}</span></a>`}
          ${store.can.add ? `<a class="btn primary" href="#/t/${esc(encodeURIComponent(t.name))}/new">${icon("plus")}<span>${esc(T.new_row)}</span></a>` : ""}
        </div>
      </div>
      <div id="list-notes"></div>
      ${store.cantRead ? "" : `
      <div class="views" role="tablist" aria-label="Views">
        <button type="button" role="tab" data-view="-1" aria-selected="${st.view === -1}">${esc(T.all_rows)}</button>
        ${t.views.map((v, i) => `<button type="button" role="tab" data-view="${i}" aria-selected="${st.view === i}">${esc(v.name)}</button>`).join("")}
        <span class="views-end">${canDesign() ? `<button type="button" class="btn ghost small" id="save-view"${st.changed || st.view === -1 && hasState(st) ? "" : " hidden"}>${icon("save")} Save view</button>` : ""}</span>
      </div>
      <div class="toolbar">
        <label class="search">${icon("search")}<span class="sr">${esc(T.search)}</span>
          <input type="search" id="search" placeholder="${esc(T.search)} ${esc(t.label.toLowerCase())}…" value="${esc(st.search)}" autocomplete="off"></label>
        <button type="button" class="btn" id="filter-btn" aria-haspopup="true">${icon("filter")}<span>Filter &amp; sort</span><span class="n" id="filter-n"></span></button>
        <button type="button" class="btn hide-sm" id="cols-btn" aria-haspopup="true">${icon("columns")}<span>Fields</span></button>
        <span class="count" id="count" aria-live="polite"></span>
      </div>
      <div class="chips" id="chips"></div>
      <div id="grid"></div>
      <div class="pager" id="pager"></div>`}
    </section>`;

  renderNotes(t);
  if (!store.cantRead) refreshGrid(t);
  wireList(t);
}

const hasState = (st) => !!st.search || st.sort.length > 0 || Object.values(st.filters).some(isActive) || !!st.columns;

/** Notes above the list: rules, unsaved changes of an app-file table, filling an empty shared table. */
async function renderNotes(t) {
  const box = document.getElementById("list-notes");
  const store = app.stores.get(t.name);
  const notes = [];
  if (store.notice) notes.push(`<div class="banner">${icon("info")}<div>${esc(store.notice)}</div></div>`);
  if (t.storage === "file" && store.dirty) {
    notes.push(`<div class="banner warn">${icon("save")}<div><strong>You changed rows of this table.</strong>
      ${canWriteFiles() ? " Save them into the app so everybody sees them (a new version of the app)."
        : app.demo ? " Saving into the app works in the editor on the platform; until then your changes are kept in this browser."
        : " Only the app's editors can save them into the app; until then they are kept in this browser."}
      <div class="row banner-actions">${canWriteFiles() ? `<button type="button" class="btn primary small" id="save-file">${icon("save")} Save changes into the app</button>` : ""}
      <button type="button" class="btn small" id="discard-file">Discard my changes</button></div></div></div>`);
  }
  box.innerHTML = notes.join("");
  box.querySelector("#save-file")?.addEventListener("click", async (e) => {
    e.target.disabled = true;
    try { await store.saveIntoApp(); toast("Saved into the app."); renderNotes(t); }
    catch (err) {
      if (err.status === 403) { app.fileWriteRefused = true; toast("Only the app's editors can save into the app.", "bad"); renderNotes(t); }
      else { e.target.disabled = false; showError(err); }
    }
  });
  box.querySelector("#discard-file")?.addEventListener("click", async () => {
    if (!(await confirmDialog("Throw away your changes to this table and go back to the rows in the app?", { yes: "Discard", danger: true }))) return;
    await store.discardDraft();
    renderList(t);
  });
  // an empty shared table can be filled from the app's data file or this browser's copy
  if (t.storage === "shared" && store.can.add && !store.cantRead && store.rows.length === 0) {
    const sources = await seedSources(sdk, t);
    if (!sources.length || !document.body.contains(box)) return;
    const card = document.createElement("div");
    card.className = "banner accent";
    card.innerHTML = `${icon("upload")}<div><strong>This shared table is still empty.</strong> Copy the starting rows in:
      <div class="row banner-actions">${sources.map((s, i) => `<button type="button" class="btn small" data-src="${i}">From ${esc(s.label)} (${s.rows.length})</button>`).join("")}</div>
      <div class="imp-progress" hidden><div class="bar"><span></span></div><div class="small muted"></div></div></div>`;
    box.append(card);
    card.addEventListener("click", async (e) => {
      const b = e.target.closest("[data-src]");
      if (!b) return;
      const src = sources[Number(b.dataset.src)];
      for (const x of card.querySelectorAll("button")) x.disabled = true;
      const prog = card.querySelector(".imp-progress");
      prog.hidden = false;
      const show = (n, total) => { prog.querySelector("span").style.width = `${Math.round((n / total) * 100)}%`; prog.querySelector("div.small").textContent = `Copied ${n} of ${total}…`; };
      try {
        // the row's own "id" stays in its data, so links from other tables still find it
        await store.addMany(src.rows.map((o) => ({ ...o })), { onProgress: show });
        toast(`Copied ${src.rows.length} rows.`);
        renderList(t);
      } catch (err) {
        prog.querySelector("div.small").textContent = `Stopped after ${err.done || 0} rows: ${plainError(err)}`;
        refreshGrid(t);
      }
    });
  }
}

function refreshGrid(t) {
  const store = app.stores.get(t.name);
  const st = stateOf(t);
  const rows = currentRows(t);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  st.page = Math.min(st.page, pages - 1);
  const start = st.page * PAGE_SIZE;
  const shown = rows.slice(start, start + PAGE_SIZE);
  const cols = columnsOf(t);
  const tf = titleField(t);

  const total = store.rows.length;
  document.getElementById("count").textContent = rows.length === total ? `${total.toLocaleString()} row${total === 1 ? "" : "s"}` : `${rows.length.toLocaleString()} of ${total.toLocaleString()} rows`;
  const active = Object.entries(st.filters).filter(([, c]) => isActive(c));
  document.getElementById("filter-n").textContent = active.length + (st.sort.length ? 1 : 0) || "";
  document.getElementById("chips").innerHTML = [
    ...active.map(([name, cond]) => {
      const f = t.fields.find((x) => x.name === name);
      return f ? `<span class="fchip">${esc(describe(f, cond, app.links))}<button type="button" data-unfilter="${esc(name)}" aria-label="Remove this filter">${icon("x")}</button></span>` : "";
    }),
    ...st.sort.map((s) => {
      const f = t.fields.find((x) => x.name === s.replace(/^-/, ""));
      return f ? `<span class="fchip sortchip">${icon("sort")} ${esc(f.label)} ${s.startsWith("-") ? "↓" : "↑"}<button type="button" data-unsort="${esc(s)}" aria-label="Stop sorting by ${esc(f.label)}">${icon("x")}</button></span>` : "";
    }),
  ].join("");
  const saveBtn = document.getElementById("save-view");
  if (saveBtn) saveBtn.hidden = !(st.changed || (st.view === -1 && hasState(st)));

  const grid = document.getElementById("grid");
  if (!rows.length) {
    const filtered = total > 0;
    grid.innerHTML = `<div class="empty card flat">${icon(filtered ? "search" : "table", "big")}<p>${esc(filtered ? T.empty_filtered : T.empty_table)}</p>
      ${filtered ? `<button type="button" class="btn" id="clear-all">Clear search and filters</button>` : store.can.add ? `<a class="btn primary" href="#/t/${esc(encodeURIComponent(t.name))}/new">${icon("plus")} ${esc(T.new_row)}</a>` : ""}</div>`;
    grid.querySelector("#clear-all")?.addEventListener("click", () => { Object.assign(st, { search: "", filters: {}, page: 0, changed: st.view >= 0 }); document.getElementById("search").value = ""; refreshGrid(t); });
    document.getElementById("pager").innerHTML = "";
    return;
  }
  const sortOf = (f) => st.sort.length === 1 && st.sort[0].replace(/^-/, "") === f.name ? (st.sort[0].startsWith("-") ? "descending" : "ascending") : "none";
  grid.innerHTML = `
    <div class="grid-wrap"><table class="rtable">
      <thead><tr><th class="rn" scope="col"><span class="sr">Row</span></th>${cols.map((f) => `
        <th scope="col" class="${NUMERIC.has(f.type) ? "num" : ""}${f === tf ? " tcol" : ""}" aria-sort="${sortOf(f)}">
          <button type="button" data-sort="${esc(f.name)}" title="Sort by ${esc(f.label)}">${typeIcon(f.type)}<span>${esc(f.label)}</span>
          <span class="sort-ind">${sortOf(f) === "ascending" ? "↑" : sortOf(f) === "descending" ? "↓" : ""}</span></button></th>`).join("")}</tr></thead>
      <tbody>${shown.map((r, i) => `<tr data-href="${esc(rowHref(t, r))}">
        <td class="rn">${start + i + 1}</td>${cols.map((f) => f === tf
          ? `<td class="tcol"><a href="${esc(rowHref(t, r))}">${f.type === "link" || f.type === "select" ? cellHtml(f, valueOf(r, f), app.links) : esc(titleOf(t, r))}</a></td>`
          : `<td class="${NUMERIC.has(f.type) ? "num" : ""} t-${esc(f.type)}">${cellOf(f, r)}</td>`).join("")}</tr>`).join("")}
      </tbody></table></div>
    <ul class="cards">${shown.map((r) => `<li><a href="${esc(rowHref(t, r))}">
      <div class="c-main"><div class="c-title">${esc(titleOf(t, r))}</div>
      <div class="c-meta">${cols.filter((f) => f !== tf && !isEmpty(valueOf(r, f)) && f.type !== "longtext").slice(0, 3).map((f) =>
        f.type === "select" ? pillHtml(f, String(valueOf(r, f))) : f.type === "bool" ? (toBool(valueOf(r, f)) ? `<span>${esc(f.label)} ✓</span>` : "")
        : `<span>${esc(displayText(f, valueOf(r, f), app.links))}</span>`).join("")}</div></div>
      ${icon("chevron")}</a></li>`).join("")}</ul>`;
  document.getElementById("pager").innerHTML = pages > 1 ? `
    <button type="button" class="btn small" data-page="${st.page - 1}"${st.page === 0 ? " disabled" : ""} aria-label="Previous page">${icon("back")}</button>
    <span>${(start + 1).toLocaleString()}–${(start + shown.length).toLocaleString()} of ${rows.length.toLocaleString()}</span>
    <button type="button" class="btn small" data-page="${st.page + 1}"${st.page >= pages - 1 ? " disabled" : ""} aria-label="Next page"><span class="flip">${icon("back")}</span></button>` : "";
}

function wireList(t) {
  const store = app.stores.get(t.name);
  const st = stateOf(t);
  const section = main.querySelector(".list");
  const changed = () => { st.page = 0; if (st.view >= 0) st.changed = true; refreshGrid(t); };
  let timer = null;
  section.querySelector("#search")?.addEventListener("input", (e) => {
    clearTimeout(timer);
    timer = setTimeout(() => { st.search = e.target.value.trim(); changed(); }, 120);
  });
  section.addEventListener("click", async (e) => {
    const el = e.target.closest("button, a, tr[data-href]");
    if (!el) return;
    if (el.dataset.view !== undefined) {
      applyView(t, Number(el.dataset.view));
      renderList(t);
    } else if (el.dataset.sort) {
      const cur = st.sort.length === 1 ? st.sort[0] : "";
      st.sort = cur === el.dataset.sort ? [`-${el.dataset.sort}`] : cur === `-${el.dataset.sort}` ? [] : [el.dataset.sort];
      changed();
    } else if (el.dataset.unfilter) {
      delete st.filters[el.dataset.unfilter];
      changed();
    } else if (el.dataset.unsort) {
      st.sort = st.sort.filter((s) => s !== el.dataset.unsort);
      changed();
    } else if (el.dataset.page) {
      st.page = Number(el.dataset.page);
      refreshGrid(t);
      section.querySelector(".toolbar")?.scrollIntoView({ block: "nearest" });
    } else if (el.matches("tr[data-href]")) {
      if (e.target.closest("[data-stop], a")) return;
      location.hash = el.dataset.href;
    } else switch (el.id) {
      case "filter-btn": popover(el, (panel, close) => filterPanel(panel, t, changed, close), { className: "filter-pop" }); break;
      case "cols-btn": popover(el, (panel) => columnsPanel(panel, t, changed)); break;
      case "export-btn": popover(el, (panel, close) => exportPanel(panel, t, close)); break;
      case "import-btn": importDialog({ store, links: app.links, onDone: (n) => { if (n) { toast(`${n} rows added.`); refreshGrid(t); } } }); break;
      case "refresh-btn": app.loading.delete(t.name); await ensure(t.name); renderList(t); toast("Up to date."); break;
      case "store-btn": popover(el, (panel, close) => storagePanel(panel, t, close)); break;
      case "save-view": await saveCurrentView(t); break;
    }
  });
}

/** Filters (one control per field) and the sort, applied as you change them. */
function filterPanel(panel, t, changed, close) {
  const st = stateOf(t);
  const sortName = st.sort[0] || "";
  const ctl = (f) => {
    const c = st.filters[f.name];
    const id = `flt-${f.name}`;
    switch (f.type) {
      case "select": return `<div class="choices">${(f.options || []).map((o) => `<label class="choice small"><input type="checkbox" data-fsel="${esc(f.name)}" value="${esc(o)}"${[].concat(c ?? []).includes(o) ? " checked" : ""}>${esc(o)}</label>`).join("")}</div>`;
      case "bool": return `<div class="seg">${[["", "Any"], ["true", "Yes"], ["false", "No"]].map(([v, l]) => `<label><input type="radio" name="${esc(id)}" data-fbool="${esc(f.name)}" value="${v}"${String(c ?? "") === v ? " checked" : ""}><span>${l}</span></label>`).join("")}</div>`;
      case "date": case "datetime": return `<div class="range"><input type="date" aria-label="${esc(f.label)} from" data-frange="${esc(f.name)}:from" value="${esc(c?.from || "")}"><span>–</span><input type="date" aria-label="${esc(f.label)} to" data-frange="${esc(f.name)}:to" value="${esc(c?.to || "")}"></div>`;
      case "number": case "money": return `<div class="range"><input type="number" step="any" placeholder="min" aria-label="${esc(f.label)} at least" data-frange="${esc(f.name)}:min" value="${esc(c?.min ?? "")}"><span>–</span><input type="number" step="any" placeholder="max" aria-label="${esc(f.label)} at most" data-frange="${esc(f.name)}:max" value="${esc(c?.max ?? "")}"></div>`;
      default: return `<input type="text" id="${esc(id)}" placeholder="contains…" data-fcontains="${esc(f.name)}" value="${esc(c?.contains ?? (typeof c === "string" ? c : ""))}">`;
    }
  };
  panel.innerHTML = `
    <div class="pop-head"><strong>Filter &amp; sort</strong><span class="row nowrap"><button type="button" class="btn ghost small" data-clear>Clear all</button>
      <button type="button" class="btn small primary" data-done>Done</button></span></div>
    <div class="pop-body">
      <div class="flt sortrow"><label for="flt-sort">Sort by</label>
        <div class="row nowrap"><select id="flt-sort"><option value="">Order added</option>${t.fields.map((f) => `<option value="${esc(f.name)}"${sortName.replace(/^-/, "") === f.name ? " selected" : ""}>${esc(f.label)}</option>`).join("")}</select>
        <select id="flt-dir" aria-label="Direction"><option value="">Ascending</option><option value="-"${sortName.startsWith("-") ? " selected" : ""}>Descending</option></select></div></div>
      ${t.fields.filter((f) => f.type !== "longtext").map((f) => `<div class="flt"><label for="flt-${esc(f.name)}">${typeIcon(f.type)} ${esc(f.label)}</label>${ctl(f)}</div>`).join("")}
    </div>`;
  const set = (name, cond) => { if (isActive(cond)) st.filters[name] = cond; else delete st.filters[name]; changed(); };
  panel.oninput = (e) => {
    const el = e.target;
    if (el.dataset.fcontains) set(el.dataset.fcontains, { contains: el.value.trim() });
    else if (el.dataset.frange) {
      const [name, end] = el.dataset.frange.split(":");
      const cur = typeof st.filters[name] === "object" && !Array.isArray(st.filters[name]) ? { ...st.filters[name] } : {};
      if (el.value === "") delete cur[end]; else cur[end] = el.type === "number" ? Number(el.value) : el.value;
      set(name, cur);
    }
  };
  panel.onchange = (e) => {
    const el = e.target;
    if (el.dataset.fsel) set(el.dataset.fsel, [...panel.querySelectorAll(`[data-fsel="${CSS.escape(el.dataset.fsel)}"]:checked`)].map((x) => x.value));
    else if (el.dataset.fbool) set(el.dataset.fbool, el.value === "" ? null : el.value === "true");
    else if (el.id === "flt-sort" || el.id === "flt-dir") {
      const name = panel.querySelector("#flt-sort").value;
      st.sort = name ? [`${panel.querySelector("#flt-dir").value}${name}`] : [];
      changed();
    }
  };
  panel.querySelector("[data-done]").addEventListener("click", () => close());
  panel.querySelector("[data-clear]").addEventListener("click", () => {
    st.filters = {};
    st.sort = [];
    changed();
    filterPanel(panel, t, changed, close);
  });
}

function columnsPanel(panel, t, changed) {
  const st = stateOf(t);
  const tf = titleField(t);
  panel.innerHTML = `<div class="pop-head"><strong>Fields shown</strong><button type="button" class="btn ghost small" data-all>Show all</button></div>
    <div class="pop-body">${t.fields.map((f) => `<label class="checkline"><input type="checkbox" value="${esc(f.name)}"${f === tf ? " checked disabled" : !st.columns || st.columns.includes(f.name) ? " checked" : ""}> ${typeIcon(f.type)} ${esc(f.label)}</label>`).join("")}</div>`;
  panel.onchange = () => {
    const on = [...panel.querySelectorAll("input:checked")].map((x) => x.value);
    st.columns = on.length >= t.fields.length ? null : on;
    changed();
  };
  panel.querySelector("[data-all]").addEventListener("click", () => { st.columns = null; changed(); columnsPanel(panel, t, changed); });
}

function exportPanel(panel, t, close) {
  const st = stateOf(t);
  const store = app.stores.get(t.name);
  const viewName = st.view >= 0 ? t.views[st.view].name : "";
  const filtered = currentRows(t).length !== store.rows.length || st.columns;
  panel.innerHTML = `<div class="pop-head"><strong>${esc(T.export)}</strong></div><div class="pop-body menu">
    ${filtered || viewName ? `<div class="menu-label">This view (${currentRows(t).length} rows${st.columns ? ", shown fields" : ""})</div>
      <button type="button" data-x="view:csv">${icon("download")} CSV</button>
      <button type="button" data-x="view:xlsx">${icon("download")} Excel (.xlsx)</button>` : ""}
    <div class="menu-label">The whole table (${store.rows.length} rows)</div>
    <button type="button" data-x="all:csv">${icon("download")} CSV</button>
    <button type="button" data-x="all:xlsx">${icon("download")} Excel (.xlsx)</button>
    <button type="button" data-x="all:json">${icon("download")} JSON <span class="faint small">a data file, also a backup</span></button></div>`;
  panel.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-x]");
    if (!b) return;
    const [scope, format] = b.dataset.x.split(":");
    close();
    try {
      await exportRows({
        table: t, links: app.links, format,
        rows: scope === "view" ? currentRows(t) : store.rows,
        fields: scope === "view" ? columnsOf(t) : t.fields,
        name: scope === "view" && viewName ? `${t.label} ${viewName}` : t.label,
      });
    } catch (err) { showError(err); }
  });
}

function storagePanel(panel, t, close) {
  const store = app.stores.get(t.name);
  const text = {
    shared: "Rows are kept in the app's shared table: everybody who opens the app works on the same rows, following the rules in tables.json.",
    local: "Rows are kept in this browser on this device only. Nobody else sees them. Clearing the browser's data removes them, so download a backup now and then.",
    file: "Rows are part of the app's files (data/" + t.name + ".json). Visitors see them; editors change them and save them into the app.",
  }[t.storage];
  panel.innerHTML = `<div class="pop-head"><strong>${esc(STORAGE_BADGE[t.storage][0])}</strong></div><div class="pop-body">
    <p class="small">${esc(text)}</p>
    ${t.storage === "local" ? `<div class="menu">
      <button type="button" data-a="backup">${icon("download")} Download a backup (JSON)</button>
      <button type="button" data-a="persist">${icon("lock")} Ask the browser to keep the rows</button>
      <button type="button" data-a="reset" class="danger">${icon("refresh")} Start again from the app's rows</button></div>` : ""}
    ${canDesign() ? `<p class="small muted">Change this in <a href="#/design/${esc(encodeURIComponent(t.name))}">${esc(T.design)}</a>.</p>` : ""}</div>`;
  panel.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-a]");
    if (!b) return;
    close();
    if (b.dataset.a === "backup") exportRows({ table: t, rows: store.rows, fields: t.fields, links: app.links, format: "json" });
    if (b.dataset.a === "persist") toast((await sdk.local.persist()) ? "The browser will keep these rows." : "The browser didn't promise to keep them; download a backup to be safe.");
    if (b.dataset.a === "reset" && await confirmDialog(`Delete the ${store.rows.length} rows kept in this browser and start again from the rows that came with the app?`, { yes: "Start again", danger: true })) {
      await store.reset();
      renderList(t);
    }
  });
}

async function saveCurrentView(t) {
  const st = stateOf(t);
  const name = await promptDialog("Name of the view", { title: "Save view", value: st.view >= 0 ? t.views[st.view].name : "", ok: "Save view",
    hint: "Saves the search, filters, sort and shown fields. A view with the same name is replaced." });
  if (!name) return;
  const view = { name };
  const filter = Object.fromEntries(Object.entries(st.filters).filter(([, c]) => isActive(c)));
  if (Object.keys(filter).length) view.filter = filter;
  if (st.sort.length) view.sort = st.sort.length === 1 ? st.sort[0] : [...st.sort];
  if (st.search) view.search = st.search;
  if (st.columns) view.fields = [...st.columns];
  try {
    const where = await saveView(app, t.name, view);
    const nt = tableDef(t.name);
    applyView(nt, nt.views.findIndex((v) => v.name === name));
    renderList(nt);
    toast(where === "browser" ? `View “${name}” saved in this browser (demo mode).` : `View “${name}” saved into the app.`);
  } catch (err) { showError(err); }
}

// ─── one row: the form, and the rows that link to it ────────────────────────

/** Tables with link fields pointing at table t: [{table, field}]. */
function referrers(t) {
  const out = [];
  for (const other of app.def.tables) for (const f of other.fields) if (f.type === "link" && f.table === t.name) out.push({ table: other, field: f });
  return out;
}

function renderRow(t, id, params) {
  const store = app.stores.get(t.name);
  const row = id ? store.find(id) : null;
  const listHref = `#/t/${encodeURIComponent(t.name)}`;
  const back = params.get("back") || listHref;
  if (id && !row) {
    main.innerHTML = `<div class="card empty">${icon("search", "big")}<h2>This row isn't there</h2><p>It may have been deleted.</p><a class="btn" href="${esc(listHref)}">${icon("back")} ${esc(t.label)}</a></div>`;
    return;
  }
  const editable = row ? store.canEdit(row) : store.can.add;
  if (!row && !editable) { location.hash = listHref; return; }
  const prefill = {};
  if (!row) for (const [k, v] of params) if (k !== "back" && t.fields.some((f) => f.name === k && f.formula === undefined)) prefill[k] = v;
  const title = row ? titleOf(t, row) : `${T.new_row} · ${t.label}`;
  const refs = row ? referrers(t).filter(({ table }) => !app.stores.get(table.name)?.cantRead) : [];

  main.innerHTML = `
    <section class="rowpage">
      <div class="crumbs"><a href="${esc(back)}" class="btn ghost small">${icon("back")} ${esc(back === listHref ? t.label : "Back")}</a></div>
      <div class="page-head">
        <h1>${esc(title)}</h1>
        <div class="row">
          ${row && editable ? `<button type="button" class="btn danger" id="del-btn" aria-label="Delete this row">${icon("trash")}<span class="hide-sm">Delete</span></button>` : ""}
        </div>
      </div>
      <div class="row-cols${refs.length ? "" : " single"}">
        <div class="card row-card">
          ${editable ? formHtml(t, row, prefill) : readHtml(t, row)}
          ${row ? metaHtml(row) : ""}
        </div>
        ${refs.length ? `<div class="related">${refs.map((r) => relatedHtml(t, row, r)).join("")}</div>` : ""}
      </div>
    </section>`;
  if (editable) wireForm(t, row, back);
  main.querySelector("#del-btn")?.addEventListener("click", () => deleteRow(t, row));
  if (!row) main.querySelector("input:not([type=hidden]), select, textarea")?.focus();
}

function metaHtml(row) {
  const bits = [];
  if (row.created) bits.push(`Added ${esc(formatDate(row.created, true))}${row.author ? ` by ${esc(row.author)}` : ""}`);
  if (row.updated && row.updated !== row.created) bits.push(`changed ${esc(formatDate(row.updated, true))}`);
  return bits.length ? `<p class="meta small faint">${bits.join(" · ")}</p>` : "";
}

/** A cell's HTML: a calculated field that can't be worked out shows its error, as a spreadsheet does. */
function cellOf(f, row, words = false) {
  if (f.formula === undefined) return cellHtml(f, valueOf(row, f), app.links);
  const { value, error } = calcOf(row, f);
  if (error) return `<span class="calc-err" title="${esc(error.why || "This can't be worked out.")}">${esc(error.code)}</span>`;
  if (words && f.type === "bool") return value === null ? "" : value ? "Yes" : "No";
  return cellHtml(f, value, app.links);
}

/** A formula with the fields' labels in place of their short names: [Unit price] * [Qty]. */
function formulaText(t, f) {
  return f.formula.replace(/\[([A-Za-z_]\w*)(?:\.([A-Za-z_]\w*))?\]/g, (m, name, sub) => {
    const a = t.fields.find((x) => x.name === name);
    if (!a) return m;
    const b = sub && a.type === "link" ? tableDef(a.table)?.fields.find((x) => x.name === sub) : null;
    return `[${a.label}${sub ? `.${b ? b.label : sub}` : ""}]`;
  });
}

/** A row as read-only text (for people who may look but not change). */
function readHtml(t, row) {
  return `<dl class="readonly">${t.fields.map((f) => {
    const v = valueOf(row, f);
    let html = cellOf(f, row);
    if (f.type === "link") { const target = app.links.resolve(f.table, v); if (target) html = `<a class="chip" href="${esc(rowHref(tableDef(f.table), target))}">${esc(app.links.titleOfValue(f.table, v))}</a>`; }
    if (f.type === "longtext" && !isEmpty(v)) html = `<div class="longtext">${esc(v)}</div>`;
    if (f.type === "bool" && !calcOf(row, f).error) html = toBool(v) ? "Yes" : "No";
    return `<div><dt>${esc(f.label)}${f.formula !== undefined ? ` <span class="badge calc-badge" title="= ${esc(formulaText(t, f))}">Calculated</span>` : ""}</dt><dd>${html || '<span class="faint">—</span>'}</dd></div>`;
  }).join("")}</dl>`;
}

function formHtml(t, row, prefill) {
  return `<form id="row-form" novalidate>${t.fields.map((f) => {
    const id = `f-${f.name}`;
    if (f.formula !== undefined) {
      return `<div class="field ft-calc" data-calc="${esc(f.name)}">
        <span class="calc-label">${esc(f.label)} <span class="badge calc-badge">Calculated</span></span>
        <output class="calc-out" id="${esc(id)}" aria-live="polite">${cellOf(f, row || { data: prefill }, true)}</output>
        <div class="hint">= ${esc(formulaText(t, f))}</div>
      </div>`;
    }
    const v = row ? valueOf(row, f) : prefill[f.name];
    const lockedId = f.name === "id" && row && t.storage !== "shared";
    return `<div class="field ft-${esc(f.type)}" data-fname="${esc(f.name)}">
      ${f.type === "bool" ? "" : `<label for="${esc(id)}">${esc(f.label)}${f.required ? ' <span class="req" aria-hidden="true">*</span>' : ""}</label>`}
      ${lockedId ? `<input type="text" id="${esc(id)}" value="${esc(v ?? "")}" readonly class="mono">` : inputHtml(f, v, id)}
      ${f.hint ? `<div class="hint">${esc(f.hint)}</div>` : ""}
      <div class="err" id="${esc(id)}-err" role="alert"></div>
    </div>`;
  }).join("")}
    <div class="form-actions"><button type="submit" class="btn primary">${icon("check")} ${esc(row ? T.save : T.new_row.replace(/^New\b/, "Add"))}</button>
      <a class="btn" href="${esc(row ? `#/t/${encodeURIComponent(t.name)}` : (new URLSearchParams(location.hash.split("?")[1] || "").get("back") || `#/t/${encodeURIComponent(t.name)}`))}">Cancel</a></div>
  </form>`;
}

/** The right input for a field type (values are escaped). */
function inputHtml(f, v, id) {
  const req = f.required ? " required" : "";
  const desc = ` aria-describedby="${esc(id)}-err"`;
  const val = isEmpty(v) ? "" : String(v);
  switch (f.type) {
    case "longtext": return `<textarea id="${esc(id)}" name="${esc(f.name)}"${req}${desc} rows="4">${esc(val)}</textarea>`;
    case "number": return `<input type="number" step="any" inputmode="decimal" id="${esc(id)}" name="${esc(f.name)}" value="${esc(toNumber(v) ?? "")}"${req}${desc}>`;
    case "money": return `<div class="money"><span class="cur" aria-hidden="true">${esc(currencySymbol())}</span><input type="number" step="0.01" inputmode="decimal" id="${esc(id)}" name="${esc(f.name)}" value="${esc(toNumber(v) ?? "")}"${req}${desc}></div>`;
    case "date": return `<input type="date" id="${esc(id)}" name="${esc(f.name)}" value="${esc(toDate(v) || "")}"${req}${desc}>`;
    case "datetime": return `<input type="datetime-local" id="${esc(id)}" name="${esc(f.name)}" value="${esc(toDateTime(v) || "")}"${req}${desc}>`;
    case "bool": return `<label class="switch" for="${esc(id)}"><input type="checkbox" role="switch" id="${esc(id)}" name="${esc(f.name)}"${toBool(v) ? " checked" : ""}><span class="track"></span><span>${esc(f.label)}</span></label>`;
    case "select": {
      const opts = [...(f.options || [])];
      if (val && !opts.includes(val)) opts.push(val);
      return `<select id="${esc(id)}" name="${esc(f.name)}"${req}${desc}><option value="">—</option>${opts.map((o) => `<option${o === val ? " selected" : ""}>${esc(o)}</option>`).join("")}</select>`;
    }
    case "email": return `<input type="email" id="${esc(id)}" name="${esc(f.name)}" value="${esc(val)}" autocomplete="email"${req}${desc}>`;
    case "url": return `<input type="url" id="${esc(id)}" name="${esc(f.name)}" value="${esc(val)}" placeholder="https://"${req}${desc}>`;
    case "phone": return `<input type="tel" id="${esc(id)}" name="${esc(f.name)}" value="${esc(val)}" autocomplete="tel"${req}${desc}>`;
    case "link": {
      const target = tableDef(f.table);
      const row = target && app.links.resolve(f.table, v);
      return `<div class="linkpick" data-link="${esc(f.name)}">
        <input type="hidden" name="${esc(f.name)}" value="${esc(row ? row.id : val)}">
        <div class="lp-current"${val ? "" : " hidden"}><span class="chip">${esc(row ? titleOf(target, row) : val)}</span>
          <button type="button" class="btn ghost small" data-lp-change>Change</button>
          <button type="button" class="btn ghost small icon-btn" data-lp-clear aria-label="Remove the link">${icon("x")}</button></div>
        <div class="lp-box"${val ? " hidden" : ""}><input type="text" id="${esc(id)}" class="lp-search" role="combobox" aria-expanded="false" aria-autocomplete="list" aria-controls="${esc(id)}-list"
          placeholder="${target ? `Search ${esc(target.label.toLowerCase())}…` : "This link's table is missing"}" autocomplete="off"${desc}${target ? "" : " disabled"}>
          <ul class="lp-list" id="${esc(id)}-list" role="listbox" hidden></ul></div>
      </div>`;
    }
    default: return `<input type="text" id="${esc(id)}" name="${esc(f.name)}" value="${esc(val)}"${req}${desc}>`;
  }
}

/** Reads one field's value from the form. */
function readField(form, f) {
  const el = form.elements.namedItem(f.name);   // namedItem: a field may be called "item" or "length"
  if (!el) return undefined;
  switch (f.type) {
    case "bool": return el.checked;
    case "number": case "money": return el.value === "" ? null : toNumber(el.value);
    case "url": return normalizeUrl(el.value) || null;
    case "longtext": return el.value.trim() ? el.value : null;
    default: return el.value.trim() || null;
  }
}

function wireForm(t, row, back) {
  const form = main.querySelector("#row-form");
  const store = app.stores.get(t.name);
  for (const box of form.querySelectorAll(".linkpick")) linkPicker(box, t.fields.find((f) => f.name === box.dataset.link));
  // check a field when leaving it (not when going to the buttons: saving checks everything, and
  // a message appearing then would move the button away from under the pointer)
  const check = (e, onlyClear) => {
    const wrap = e.target.closest("[data-fname]");
    if (!wrap || e.target.closest(".linkpick")) return;
    const f = t.fields.find((x) => x.name === wrap.dataset.fname);
    const value = readField(form, f);
    if (value === undefined) return;
    const problem = isEmpty(value) ? "" : validate(f, value);
    if (onlyClear) { if (wrap.classList.contains("invalid") && !problem && !isEmpty(value)) showFieldError(wrap, ""); return; }
    showFieldError(wrap, problem);
  };
  // calculated fields follow what is typed
  const outputs = [...form.querySelectorAll("[data-calc]")];
  const recalc = () => {
    if (!outputs.length) return;
    const data = { ...(row ? row.data : {}) };
    for (const f of t.fields) {
      if (f.formula !== undefined) continue;
      const v = readField(form, f);
      if (v !== undefined) data[f.name] = v;
    }
    for (const box of outputs) {
      const f = t.fields.find((x) => x.name === box.dataset.calc);
      if (f) box.querySelector("output").innerHTML = cellOf(f, { id: row?.id, data }, true);
    }
  };
  form.addEventListener("focusout", (e) => { if (!e.relatedTarget?.closest?.(".form-actions")) check(e, false); });
  form.addEventListener("input", (e) => { check(e, true); recalc(); });
  form.addEventListener("change", recalc);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const data = {};
    let firstBad = null;
    for (const f of t.fields) {
      if (f.formula !== undefined) continue;
      const value = readField(form, f);
      if (value === undefined) continue;
      const wrap = form.querySelector(`[data-fname="${CSS.escape(f.name)}"]`);
      const problem = validate(f, value);
      showFieldError(wrap, problem);
      if (problem && !firstBad) firstBad = wrap;
      data[f.name] = value;
    }
    if (firstBad) { firstBad.querySelector("input:not([type=hidden]), select, textarea")?.focus(); return; }
    const button = form.querySelector("[type=submit]");
    button.disabled = true;
    try {
      if (row) {
        await store.update(row.id, data);
        toast(T.saved);
        renderRow(t, row.id, new URLSearchParams(back === `#/t/${encodeURIComponent(t.name)}` ? "" : `back=${encodeURIComponent(back)}`));
      } else {
        const newId = t.storage !== "shared" && data.id ? data.id : undefined;
        const created = await store.add(data, newId);
        toast(T.saved);
        location.hash = back !== `#/t/${encodeURIComponent(t.name)}` ? back : rowHref(t, created);
      }
    } catch (err) {
      button.disabled = false;
      showError(err);
    }
  });
}

function showFieldError(wrap, message) {
  const err = wrap.querySelector(".err");
  err.textContent = message;
  wrap.classList.toggle("invalid", !!message);
  for (const el of wrap.querySelectorAll("input:not([type=hidden]), select, textarea")) el.toggleAttribute("aria-invalid", !!message);
}

/** A searchable picker for a link field: type, pick a row of the other table. */
function linkPicker(box, f) {
  const target = tableDef(f.table);
  if (!target) return;
  const store = app.stores.get(f.table);
  const hidden = box.querySelector("input[type=hidden]");
  const search = box.querySelector(".lp-search");
  const list = box.querySelector(".lp-list");
  const current = box.querySelector(".lp-current");
  const searchBox = box.querySelector(".lp-box");
  let items = [], active = -1;

  const show = () => {
    const q = search.value.trim().toLowerCase();
    const words = q.split(/\s+/).filter(Boolean);
    items = store.rows.filter((r) => { if (!words.length) return true; const h = `${titleOf(target, r).toLowerCase()} ${haystack(target, store, r)}`; return words.every((w) => h.includes(w)); }).slice(0, 40);
    active = items.length ? 0 : -1;
    const sub = target.fields.filter((x) => x.name !== target.title_field && ["select", "text", "email"].includes(x.type)).slice(0, 2);
    list.innerHTML = items.length ? items.map((r, i) => `<li role="option" id="${esc(search.id)}-o${i}" data-i="${i}" aria-selected="${i === active}">
        <span>${esc(titleOf(target, r))}</span><span class="faint small">${esc(sub.map((x) => displayText(x, valueOf(r, x), app.links)).filter(Boolean).join(" · "))}</span></li>`).join("")
      : `<li class="none faint">${store.rows.length ? "Nothing matches." : `${esc(target.label)} has no rows yet.`}</li>`;
    list.hidden = false;
    search.setAttribute("aria-expanded", "true");
    search.setAttribute("aria-activedescendant", active >= 0 ? `${search.id}-o${active}` : "");
  };
  const hide = () => { list.hidden = true; search.setAttribute("aria-expanded", "false"); };
  const pick = (r) => {
    hidden.value = r.id;
    hidden.dispatchEvent(new Event("change", { bubbles: true }));
    current.querySelector(".chip").textContent = titleOf(target, r);
    current.hidden = false;
    searchBox.hidden = true;
    search.value = "";
    hide();
    showFieldError(box.closest("[data-fname]"), "");
  };
  const mark = () => {
    list.querySelectorAll("[role=option]").forEach((li, i) => li.setAttribute("aria-selected", String(i === active)));
    search.setAttribute("aria-activedescendant", active >= 0 ? `${search.id}-o${active}` : "");
    list.querySelector(`[data-i="${active}"]`)?.scrollIntoView({ block: "nearest" });
  };
  search.addEventListener("click", show);              // not on focus: a new form focuses its first field
  search.addEventListener("input", show);
  search.addEventListener("blur", () => setTimeout(hide, 150));
  search.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); if (list.hidden) show(); else { active = Math.min(items.length - 1, active + 1); mark(); } }
    else if (e.key === "ArrowUp") { e.preventDefault(); active = Math.max(0, active - 1); mark(); }
    else if (e.key === "Enter") { if (!list.hidden && items[active]) { e.preventDefault(); pick(items[active]); } }
    else if (e.key === "Escape") { if (!list.hidden) { e.stopPropagation(); hide(); } }
  });
  list.addEventListener("mousedown", (e) => {
    const li = e.target.closest("[data-i]");
    if (li) { e.preventDefault(); pick(items[Number(li.dataset.i)]); }
  });
  box.querySelector("[data-lp-clear]").addEventListener("click", () => { hidden.value = ""; hidden.dispatchEvent(new Event("change", { bubbles: true })); current.hidden = true; searchBox.hidden = false; search.focus(); });
  box.querySelector("[data-lp-change]").addEventListener("click", () => { searchBox.hidden = false; search.focus(); });
}

/** "Loans of Laptop 14": the rows of another table whose link field points at this row. */
function relatedHtml(t, row, { table, field }) {
  const store = app.stores.get(table.name);
  if (!store?.loaded) return `<div class="card related-card"><h2>${esc(table.label)}</h2><p class="faint small">Can't be loaded.</p></div>`;
  const rows = store.rows.filter((r) => matches(field, valueOf(r, field), row.id, app.links));
  const several = referrers(t).filter((x) => x.table === table).length > 1;
  // when the other table is named by this very link ("Loans" named by their item), name its rows by the next field
  const others = table.fields.filter((f) => f !== field && f.name !== table.title_field && f.type !== "longtext");
  const nameField = table.title_field === field.name ? others.shift() : null;
  const cols = others.slice(0, 3);
  const nameOf = (r) => (nameField ? displayText(nameField, valueOf(r, nameField), app.links) || "Untitled" : titleOf(table, r));
  const backTo = encodeURIComponent(rowHref(t, row));
  const addHref = `#/t/${encodeURIComponent(table.name)}/new?${encodeURIComponent(field.name)}=${encodeURIComponent(row.id)}&back=${backTo}`;
  return `<div class="card related-card">
    <div class="rel-head"><h2>${esc(table.label)} of ${esc(titleOf(t, row))}${several ? ` <span class="faint">· ${esc(field.label)}</span>` : ""}</h2>
      <span class="badge">${rows.length}</span>
      ${store.can.add ? `<a class="btn small" href="${esc(addHref)}">${icon("plus")} Add</a>` : ""}</div>
    ${rows.length ? `<ul class="rel-list">${rows.slice(0, 100).map((r) => `<li><a href="${esc(rowHref(table, r))}?back=${esc(backTo)}">
        <span class="rel-title">${esc(nameOf(r))}</span>
        <span class="rel-meta">${cols.map((f) => { const v = valueOf(r, f); return f.type === "bool" ? (toBool(v) ? `<span>${esc(f.label)} ✓</span>` : "") : isEmpty(v) ? "" : f.type === "select" ? pillHtml(f, String(v)) : `<span>${esc(displayText(f, v, app.links))}</span>`; }).join("")}</span>
        ${icon("chevron")}</a></li>`).join("")}</ul>${rows.length > 100 ? `<p class="faint small">and ${rows.length - 100} more</p>` : ""}`
      : `<p class="faint small">None yet.</p>`}
  </div>`;
}

async function deleteRow(t, row) {
  const refs = referrers(t).map(({ table, field }) => {
    const s = app.stores.get(table.name);
    const n = s?.loaded ? s.rows.filter((r) => matches(field, valueOf(r, field), row.id, app.links)).length : 0;
    return n ? `${n} in ${table.label}` : "";
  }).filter(Boolean);
  const msg = `Delete “${titleOf(t, row)}”? This can't be undone.${refs.length ? ` Rows that link to it (${refs.join(", ")}) will show the link as missing.` : ""}`;
  if (!(await confirmDialog(msg, { yes: "Delete", danger: true, title: "Delete this row?" }))) return;
  try {
    await app.stores.get(t.name).remove(row.id);
    toast(T.deleted);
    location.hash = `#/t/${encodeURIComponent(t.name)}`;
  } catch (err) { showError(err); }
}

// ─── the report: the current view, ready to print ───────────────────────────

function renderReport(t) {
  const st = stateOf(t);
  const rows = currentRows(t);
  const cols = columnsOf(t);
  const tf = titleField(t);
  const filters = Object.entries(st.filters).filter(([, c]) => isActive(c)).map(([n, c]) => { const f = t.fields.find((x) => x.name === n); return f ? describe(f, c, app.links) : ""; }).filter(Boolean);
  if (st.search) filters.unshift(`Search: “${st.search}”`);
  const sorts = st.sort.map((s) => { const f = t.fields.find((x) => x.name === s.replace(/^-/, "")); return f ? `${f.label} ${s.startsWith("-") ? "↓" : "↑"}` : ""; }).filter(Boolean);
  const totals = cols.map((f) => (NUMERIC.has(f.type) ? rows.reduce((sum, r) => sum + (toNumber(valueOf(r, f)) || 0), 0) : null));
  main.innerHTML = `
    <section class="report">
      <div class="report-bar no-print">
        <a class="btn ghost" href="#/t/${esc(encodeURIComponent(t.name))}">${icon("back")} ${esc(t.label)}</a>
        <span class="muted small hide-sm">The report shows the current view: change the search, filters or view in the list.</span>
        <button type="button" class="btn primary" id="print-btn">${icon("print")} Print</button>
      </div>
      <article class="report-page">
        <header>
          <div class="faint small">${esc(app.def.title || "")}</div>
          <h1>${esc(t.label)}${st.view >= 0 ? ` <span class="muted">· ${esc(t.views[st.view].name)}</span>` : ""}</h1>
          <div class="report-meta small muted">
            <span>${rows.length.toLocaleString()} row${rows.length === 1 ? "" : "s"}</span>
            <span>${esc(new Date().toLocaleString(undefined, { dateStyle: "long", timeStyle: "short" }))}</span>
            ${filters.length ? `<span>${esc(filters.join(" · "))}</span>` : ""}
            ${sorts.length ? `<span>Sorted by ${esc(sorts.join(", "))}</span>` : ""}
          </div>
        </header>
        <table class="report-table">
          <thead><tr>${cols.map((f) => `<th class="${NUMERIC.has(f.type) ? "num" : ""}">${esc(f.label)}</th>`).join("")}</tr></thead>
          <tbody>${rows.map((r) => `<tr>${cols.map((f) => `<td class="${NUMERIC.has(f.type) ? "num" : ""}">${esc(f === tf ? titleOf(t, r) : f.type === "bool" ? (toBool(valueOf(r, f)) ? "✓" : "") : displayText(f, valueOf(r, f), app.links))}</td>`).join("")}</tr>`).join("")}</tbody>
          ${totals.some((x) => x != null) && rows.length ? `<tfoot><tr>${cols.map((f, i) => `<td class="${totals[i] != null ? "num" : ""}">${i === 0 ? "Total" : totals[i] == null ? "" : esc(f.type === "money" ? formatMoney(totals[i]) : formatNumber(totals[i]))}</td>`).join("")}</tr></tfoot>` : ""}
        </table>
        ${rows.length ? "" : `<p class="muted">${esc(T.empty_filtered)}</p>`}
      </article>
    </section>`;
  main.querySelector("#print-btn").addEventListener("click", () => window.print());
}

// ─── what the import found ──────────────────────────────────────────────────

function renderFindings() {
  const f = app.findings;
  const groups = FINDING_GROUPS.map(([key, label, kinds]) => [key, label, f.items.filter((x) => kinds.includes(x.kind) && findingText(x))]).filter(([, , items]) => items.length);
  main.innerHTML = `
    <section class="findings" aria-labelledby="find-title">
      <div class="list-head"><div class="lh-title"><h1 id="find-title">What we found</h1></div>
        <div class="lh-actions no-print"><button type="button" class="btn" id="print-btn">${icon("print")}<span class="hide-sm">Print</span></button></div></div>
      <p class="muted">When this app was made${f.file ? ` from ${esc(f.file)}` : ""}${f.made ? ` on ${esc(formatDate(f.made))}` : ""}. It names sheets, columns and counts, never the values in rows. Only the app's editors see this page.</p>
      ${groups.map(([key, label, items]) => `<div class="card find-group find-${esc(key)}"><h2>${esc(label)} <span class="badge">${items.length}</span></h2>
        <ul class="find-list">${items.map((x) => `<li>${esc(findingText(x))}${findingFormula(x) ? `<code class="find-formula">${esc(findingFormula(x))}</code>` : ""}</li>`).join("")}</ul></div>`).join("")}
    </section>`;
  main.querySelector("#print-btn").addEventListener("click", () => window.print());
}

// ─── after the design was saved ─────────────────────────────────────────────

async function onSaved(def, where, { quiet = false } = {}) {
  if (def) {
    app.def = normalize(def);
    app.from = where === "browser" ? "browser" : "app";
  } else {
    const loaded = await loadDefinition(sdk);
    app.def = loaded.def;
    app.from = loaded.from;
  }
  if (where === "app") app.rules = await loadRules(sdk);
  for (const name of [...viewState.keys()]) if (!tableDef(name)) viewState.delete(name);
  buildStores(true);
  renderChrome();
  if (!quiet) route();
}

// "/" jumps to the search box, as in many apps
document.addEventListener("keydown", (e) => {
  if (e.key === "/" && !e.target.closest("input, textarea, select, [contenteditable]") && document.getElementById("search")) {
    e.preventDefault();
    document.getElementById("search").focus();
  }
});

start();

// What the app does, as one quiet line at the foot of the page ("about" in the texts of
// app.config.json): for visitors and for search engines. An empty "about" shows nothing.
function aboutFooter(items) {
  const list = (Array.isArray(items) ? items : String(items || "").split("\n")).filter(Boolean);
  if (!list.length || document.querySelector(".about-foot")) return;
  const foot = document.createElement("footer");
  foot.className = "about-foot";
  foot.innerHTML = list.map((x) => `<span>${esc(x)}</span>`).join("");
  document.body.append(foot);
}
