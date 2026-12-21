// Inventory & assets: a shared stock list. Items with a location and a minimum quantity, check out /
// check in / receive / count with a history per item, low stock at a glance, CSV import and export,
// and a printable sheet of QR labels.
//
// Who may do what comes from tables.json:
//   items      editors add and change, everyone signed in reads
//   movements  everyone signed in adds and reads, editors change (they "book" what others record)
// Editors change the quantity directly; other people record a movement that stays "pending" until an
// editor books it on the "To book" screen.

import { loadSdk } from "./lib/sdk-loader.js";
import { applyBrand } from "./lib/brand.js";
import { esc, toast, showError, formatDate, download, toCsv } from "./lib/ui.js";

// ─── state ──────────────────────────────────────────────────────────────────

const main = document.getElementById("main");
const tabsBar = document.getElementById("tabs");
const dialog = document.getElementById("dialog");

let sdk = null;
let config = {};
let texts = {};

const state = {
  items: [],          // rows of the "items" table
  movements: [],      // rows of the "movements" table, newest first
  canRead: false,     // may see the items
  isEditor: false,    // may add and change items, books movements
  canMove: false,     // may record a movement
  canSeeMoves: false, // may see the history
  filters: { q: "", category: "", location: "", low: false, sort: "name" },
  importData: null,   // the CSV being imported
  labelWhich: "all",
  labelCols: 0,
};

// ─── small helpers ──────────────────────────────────────────────────────────

/** A text from app.config.json ("texts"), with {placeholders} filled in. */
function t(key, vars = {}) {
  const s = texts[key] ?? key;
  return String(s).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));
}

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const round = (n) => Math.round(n * 1000) / 1000;
const fmtNum = (v) => new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(num(v));
const signed = (n) => (n > 0 ? `+${fmtNum(n)}` : n < 0 ? `−${fmtNum(-n)}` : "±0");
const nowIso = () => new Date().toISOString();
const cmp = (a, b) => String(a ?? "").localeCompare(String(b ?? ""), undefined, { numeric: true, sensitivity: "base" });

/** A form's input by name (form.elements.item would be a method, not the "item" field). */
const control = (form, name) => form.querySelector(`[name="${CSS.escape(name)}"]`);

/** Remembers small things on this device (your name), per app. */
const prefs = {
  get(key) { try { return localStorage.getItem(`${location.pathname}:${key}`) || ""; } catch { return ""; } },
  set(key, value) { try { localStorage.setItem(`${location.pathname}:${key}`, value); } catch { /* private mode */ } },
};

/** An error in plain words (also used inside dialogs, where toasts would be hidden). */
function errText(err) {
  return (err?.status && texts[`err_${err.status}`]) || err?.message || t("err_generic");
}

/** Every row of a table (the SDK hands them out 100 at a time). */
async function listAll(table) {
  const rows = [];
  let after = null;
  do {
    const page = await table.list({ limit: 100, after });
    rows.push(...page.rows);
    after = page.next;
  } while (after);
  return rows;
}

const ICONS = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  upload: '<path d="M12 16V5m0 0-4 4m4-4 4 4M5 19h14"/>',
  download: '<path d="M12 4v11m0 0-4-4m4 4 4-4M5 19h14"/>',
  printer: '<path d="M7 9V4h10v5M7 17H5a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-2M7 14h10v6H7z"/>',
  back: '<path d="M15 6l-6 6 6 6"/>',
  box: '<path d="M3 7.5 12 3l9 4.5v9L12 21l-9-4.5zM3 7.5 12 12l9-4.5M12 12v9"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16zM14 6l4 4"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
  lock: '<path d="M6 11h12v9H6zM8 11V8a4 4 0 0 1 8 0v3"/>',
  search: '<path d="M11 18a7 7 0 1 1 0-14 7 7 0 0 1 0 14zM20 20l-4-4"/>',
};
const icon = (name) => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] || ""}</svg>`;

// ─── fields (from app.config.json) ──────────────────────────────────────────

const fields = () => config.fields || [];
const fieldOf = (name) => fields().find((f) => f.name === name);
const labelOf = (name) => fieldOf(name)?.label || name;

/** A select field's options: a list, or the name of a list in app.config.json ("categories"). */
function optionsOf(field) {
  const o = field?.options;
  if (Array.isArray(o)) return o;
  if (typeof o === "string" && Array.isArray(config[o])) return config[o];
  return [];
}

/** The options plus every value already used in the items, for the filters. */
function valuesOf(name) {
  const set = new Set(optionsOf(fieldOf(name)));
  for (const r of state.items) if (r.data[name]) set.add(String(r.data[name]));
  return [...set];
}

const moveDefs = () => config.movements || [];
const moveDef = (reason) => moveDefs().find((m) => m.reason === reason);

// ─── stock rules ────────────────────────────────────────────────────────────

const hasMin = (it) => it.min_quantity !== undefined && it.min_quantity !== null && it.min_quantity !== "";
const isOut = (it) => num(it.quantity) <= 0;
const isLow = (it) => isOut(it) || (hasMin(it) && num(it.quantity) <= num(it.min_quantity));
const pendingMoves = () => state.movements.filter((m) => m.data.status === "pending");

function stockBadge(it) {
  if (isOut(it)) return `<span class="badge bad">${esc(t("badge_out"))}</span>`;
  if (isLow(it)) return `<span class="badge warn">${esc(t("badge_low"))}</span>`;
  return "";
}

// ─── start ──────────────────────────────────────────────────────────────────

start().catch((err) => {
  main.innerHTML = `<div class="card empty">${esc(t("error_load"))}</div>`;
  showError(err);
});

async function start() {
  sdk = await loadSdk();
  const settings = await sdk.settings();
  config = settings.config || {};
  texts = config.texts || {};
  applyBrand(settings);
  if (window.qrcode) window.qrcode.stringToBytes = window.qrcode.stringToBytesFuncs["UTF-8"];

  const [itemsInfo, movesInfo] = await Promise.all([sdk.table("items").info(), sdk.table("movements").info()]);
  state.canRead = itemsInfo.can.read;
  state.isEditor = itemsInfo.can.read && itemsInfo.can.change;
  state.canMove = movesInfo.can.add;
  state.canSeeMoves = movesInfo.can.read;
  state.labelCols = Number(config.labels?.columns) || 3;
  if (state.canRead) await reload();

  main.addEventListener("click", onClick);
  main.addEventListener("input", onInput);
  main.addEventListener("change", onChange);
  window.addEventListener("hashchange", () => { route(); window.scrollTo(0, 0); });
  route();
}

async function reload() {
  state.items = await listAll(sdk.table("items"));
  state.movements = state.canSeeMoves ? await listAll(sdk.table("movements")) : [];
}

// ─── routing: #/ list, #/item/<id>, #/book, #/import, #/labels ──────────────

function route() {
  const [, view = "", id = ""] = location.hash.split("/");
  renderTabs(view);
  if (!state.canRead) return renderSignIn();
  if (view === "item") return renderItem(decodeURIComponent(id));
  if (view === "book" && state.isEditor) return renderBook();
  if (view === "import" && state.isEditor) return renderImport();
  if (view === "labels") return renderLabels();
  return renderList();
}

function renderTabs(view) {
  tabsBar.hidden = !state.canRead;
  if (!state.canRead) return;
  const open = pendingMoves().length;
  const tab = (href, key, active, extra = "") =>
    `<a href="${href}"${active ? ' aria-current="page"' : ""}>${esc(t(key))}${extra}</a>`;
  tabsBar.innerHTML = `<div class="tabs-inner">
    ${tab("#/", "tab_items", ["", "item", "import"].includes(view))}
    ${state.isEditor ? tab("#/book", "tab_book", view === "book", open ? ` <span class="count">${open}</span>` : "") : ""}
    ${tab("#/labels", "tab_labels", view === "labels")}
  </div>`;
}

// ─── screen: not signed in ──────────────────────────────────────────────────

// What the app does: the "about" texts as a short list, on the screen a visitor who isn't signed
// in sees (and a search engine, which sees only that screen).
function aboutList(items) {
  const list = (Array.isArray(items) ? items : String(items || "").split("\n")).filter(Boolean);
  return list.length ? `<ul class="about-list">${list.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : "";
}

function renderSignIn() {
  main.innerHTML = `<div class="card notice">
    <div class="notice-icon">${icon("lock")}</div>
    <h1>${esc(t("signin_title"))}</h1>
    <p class="muted">${esc(t("signin_text"))}</p>
    ${aboutList(texts.about)}
  </div>`;
}

// ─── screen: the item list ──────────────────────────────────────────────────

function renderList() {
  const all = state.items;
  if (!all.length) return renderEmpty();
  const units = all.reduce((s, r) => s + num(r.data.quantity), 0);
  const low = all.filter((r) => isLow(r.data)).length;
  const open = pendingMoves().length;
  const f = state.filters;
  const opt = (v, cur, text = v) => `<option value="${esc(v)}"${v === cur ? " selected" : ""}>${esc(text)}</option>`;
  const sorts = ["name", "sku", "low", "high", "category", "location", "updated"];

  main.innerHTML = `
    <div class="page-head">
      <h1>${esc(t("tab_items"))}</h1>
      <div class="row actions">
        ${state.isEditor ? `
          <button class="btn primary" data-action="new">${icon("plus")}${esc(t("add_item"))}</button>
          <a class="btn" href="#/import" aria-label="${esc(t("import_csv"))}">${icon("upload")}<span class="hide-sm">${esc(t("import_csv"))}</span></a>` : ""}
        <button class="btn" data-action="export" aria-label="${esc(t("export_csv"))}">${icon("download")}<span class="hide-sm">${esc(t("export_csv"))}</span></button>
      </div>
    </div>

    <div class="stats">
      <div class="stat"><div class="label">${esc(t("stat_items"))}</div><div class="value">${fmtNum(all.length)}</div></div>
      <div class="stat"><div class="label">${esc(t("stat_units"))}</div><div class="value">${fmtNum(units)}</div></div>
      <button class="stat clickable ${low ? "is-warn" : ""}" data-action="show-low" aria-pressed="${f.low}">
        <div class="label">${esc(t("stat_low"))}</div><div class="value">${fmtNum(low)}</div></button>
      ${state.isEditor ? `<a class="stat clickable ${open ? "is-accent" : ""}" href="#/book">
        <div class="label">${esc(t("stat_book"))}</div><div class="value">${fmtNum(open)}</div></a>` : ""}
    </div>

    <div class="filters">
      <div class="search">${icon("search")}
        <label class="sr-only" for="q">${esc(t("search"))}</label>
        <input type="search" id="q" placeholder="${esc(t("search"))}" value="${esc(f.q)}" autocomplete="off">
      </div>
      <label class="sr-only" for="f-category">${esc(labelOf("category"))}</label>
      <select id="f-category">${opt("", f.category, t("all_categories"))}${valuesOf("category").map((v) => opt(v, f.category)).join("")}</select>
      <label class="sr-only" for="f-location">${esc(labelOf("location"))}</label>
      <select id="f-location">${opt("", f.location, t("all_locations"))}${valuesOf("location").map((v) => opt(v, f.location)).join("")}</select>
      <label class="sr-only" for="f-sort">${esc(t("sort"))}</label>
      <select id="f-sort">${sorts.map((s) => opt(s, f.sort, `${t("sort")}: ${t(`sort_${s}`)}`)).join("")}</select>
      <label class="choice"><input type="checkbox" id="f-low"${f.low ? " checked" : ""}> ${esc(t("low_only"))}</label>
    </div>

    <p class="shown muted small" id="shown"></p>
    <div id="list"></div>`;
  renderRows();
}

function renderRows() {
  const rows = filtered();
  document.getElementById("shown").textContent = t("shown", { n: rows.length, total: state.items.length });
  const box = document.getElementById("list");
  if (!rows.length) {
    box.innerHTML = `<div class="card flat empty">${esc(t("nothing_found"))}
      <div><button class="btn small" data-action="clear">${esc(t("clear_filters"))}</button></div></div>`;
    return;
  }
  box.innerHTML = `<div class="item-list" role="list">
    <div class="item-row item-head" aria-hidden="true">
      <span>${esc(labelOf("name"))}</span><span>${esc(labelOf("category"))}</span>
      <span>${esc(labelOf("location"))}</span><span class="num">${esc(labelOf("quantity"))}</span>
    </div>
    ${rows.map(itemRow).join("")}
  </div>`;
}

function itemRow(r) {
  const it = r.data;
  const where = [it.category, it.location].filter(Boolean).map(esc).join(" · ");
  return `<a class="item-row" role="listitem" href="#/item/${encodeURIComponent(r.id)}">
    <span class="item-main">
      <span class="item-name">${esc(it.name)}</span>
      <span class="item-sub">${it.sku ? `<span class="mono">${esc(it.sku)}</span>` : ""}${where ? `<span class="sm-only">${where}</span>` : ""}</span>
    </span>
    <span class="lg-only muted">${esc(it.category || "")}</span>
    <span class="lg-only muted">${esc(it.location || "")}</span>
    <span class="item-qty">${stockBadge(it)}<span class="qty">${fmtNum(it.quantity)}<span class="unit">${esc(it.unit || "")}</span></span></span>
  </a>`;
}

function filtered() {
  const f = state.filters;
  const q = f.q.trim().toLowerCase();
  const text = (it) => fields().map((fd) => it[fd.name] ?? "").join(" ").toLowerCase();
  const rows = state.items.filter((r) => {
    const it = r.data;
    if (f.category && it.category !== f.category) return false;
    if (f.location && it.location !== f.location) return false;
    if (f.low && !isLow(it)) return false;
    return !q || text(it).includes(q);
  });
  const gap = (it) => num(it.quantity) - num(it.min_quantity);
  const by = {
    name: (a, b) => cmp(a.data.name, b.data.name),
    sku: (a, b) => cmp(a.data.sku, b.data.sku),
    low: (a, b) => gap(a.data) - gap(b.data) || cmp(a.data.name, b.data.name),
    high: (a, b) => num(b.data.quantity) - num(a.data.quantity) || cmp(a.data.name, b.data.name),
    category: (a, b) => cmp(a.data.category, b.data.category) || cmp(a.data.name, b.data.name),
    location: (a, b) => cmp(a.data.location, b.data.location) || cmp(a.data.name, b.data.name),
    updated: (a, b) => String(b.updated).localeCompare(String(a.updated)),
  };
  return rows.sort(by[f.sort] || by.name);
}

function renderEmpty() {
  main.innerHTML = `<div class="card notice">
    <div class="notice-icon">${icon("box")}</div>
    <h1>${esc(t("empty_title"))}</h1>
    <p class="muted">${esc(state.isEditor ? t("empty_editor") : t("empty_viewer"))}</p>
    ${state.isEditor ? `<div class="row center">
      <button class="btn primary" data-action="samples">${esc(t("load_samples"))}</button>
      <button class="btn" data-action="new">${icon("plus")}${esc(t("add_item"))}</button>
      <a class="btn" href="#/import">${icon("upload")}${esc(t("import_csv"))}</a>
    </div>` : ""}
  </div>`;
}

// ─── screen: one item and its history ───────────────────────────────────────

function renderItem(id) {
  const row = state.items.find((r) => r.id === id);
  if (!row) {
    main.innerHTML = `<a class="back" href="#/">${icon("back")}${esc(t("back"))}</a>
      <div class="card empty">${esc(t("item_gone"))}</div>`;
    return;
  }
  const it = row.data;
  const shownElsewhere = ["name", "sku", "quantity", "min_quantity", "unit"];
  const facts = fields().filter((f) => !shownElsewhere.includes(f.name) && it[f.name] !== undefined && it[f.name] !== "");
  const moves = state.movements.filter((m) => m.data.item_id === id);

  main.innerHTML = `
    <a class="back no-print" href="#/">${icon("back")}${esc(t("back"))}</a>
    <div class="detail">
      <section class="card">
        <div class="detail-head">
          <div class="detail-title">
            <h1>${esc(it.name)}</h1>
            ${it.sku ? `<div class="mono muted">${esc(it.sku)}</div>` : ""}
          </div>
          ${state.isEditor ? `<div class="row">
            <button class="btn small" data-action="edit" data-id="${esc(id)}">${icon("edit")}${esc(t("edit"))}</button>
            <button class="btn small danger" data-action="delete" data-id="${esc(id)}" aria-label="${esc(t("delete"))}">${icon("trash")}</button>
          </div>` : ""}
        </div>

        <div class="stock ${isLow(it) ? "is-low" : ""}">
          <div><span class="stock-qty">${fmtNum(it.quantity)}</span> <span class="muted">${esc(it.unit || "")} ${esc(t("in_stock"))}</span></div>
          <div class="row">${stockBadge(it)}${hasMin(it) ? `<span class="muted small">${esc(t("minimum", { n: fmtNum(it.min_quantity) }))}</span>` : ""}</div>
        </div>

        ${state.canMove ? `<div class="move-actions">
          ${moveDefs().map((m) => `<button class="btn ${m.sign > 0 ? "plus" : m.sign < 0 ? "minus" : ""}" data-move="${esc(m.reason)}" data-id="${esc(id)}">${esc(m.label)}</button>`).join("")}
        </div>
        ${state.isEditor ? "" : `<p class="hint">${esc(t("move_pending_hint"))}</p>`}`
        : `<p class="muted small">${esc(t("move_signin"))}</p>`}

        ${facts.length ? `<dl class="facts">${facts.map((f) => `<div><dt>${esc(f.label)}</dt><dd>${esc(it[f.name])}</dd></div>`).join("")}</dl>` : ""}
      </section>

      <section class="card">
        <h2>${esc(t("history"))}</h2>
        ${!state.canSeeMoves ? `<p class="muted">${esc(t("history_hidden"))}</p>`
          : moves.length ? `<ul class="moves">${moves.map((m) => moveEntry(m)).join("")}</ul>`
          : `<p class="muted">${esc(t("history_empty"))}</p>`}
      </section>
    </div>`;
}

/** One line of history: the change, what happened, who, when, the note. */
function moveEntry(m, { withItem = false, actions = false } = {}) {
  const d = m.data;
  const def = moveDef(d.reason);
  const counting = d.counted !== undefined && d.counted !== null;
  const chip = d.status === "pending" && counting ? `= ${fmtNum(d.counted)}` : signed(num(d.change));
  const tone = d.status === "pending" ? "pending" : num(d.change) > 0 ? "plus" : num(d.change) < 0 ? "minus" : "zero";
  const status = d.status === "pending" ? `<span class="badge warn">${esc(t("pending"))}</span>`
    : d.status === "rejected" ? `<span class="badge bad">${esc(t("rejected"))}</span>` : "";
  const name = def?.label || d.reason || "";
  const what = esc(counting && d.status !== "pending" ? t("counted_as", { label: name, n: fmtNum(d.counted) }) : name);
  const who = [d.who, formatDate(m.created, true)].filter(Boolean).map(esc);
  if (d.booked_by && d.booked_by !== d.who && d.status === "booked") who.push(esc(t("booked_by", { name: d.booked_by })));
  return `<li class="move ${d.status === "rejected" ? "is-rejected" : ""}">
    <span class="move-chip ${tone}">${esc(chip)}</span>
    <div class="move-body">
      ${withItem ? `<a class="move-item" href="#/item/${encodeURIComponent(d.item_id)}">${esc(d.item_name || "")}</a>` : ""}
      <div class="move-what"><strong>${what}</strong> ${status}</div>
      <div class="muted small">${who.join(" · ")}</div>
      ${d.note ? `<div class="move-note">${esc(d.note)}</div>` : ""}
    </div>
    ${actions ? `<div class="move-buttons">
      <button class="btn small primary" data-action="book" data-id="${esc(m.id)}">${icon("check")}${esc(t("book"))}</button>
      <button class="btn small" data-action="reject" data-id="${esc(m.id)}" aria-label="${esc(t("reject"))}">${icon("x")}<span class="hide-sm">${esc(t("reject"))}</span></button>
    </div>` : ""}
  </li>`;
}

// ─── recording a movement ───────────────────────────────────────────────────

async function openMove(itemId, reason) {
  const row = state.items.find((r) => r.id === itemId);
  const def = moveDef(reason);
  if (!row || !def) return;
  const it = row.data;
  const counting = def.sign === 0;
  const body = `
    <p class="muted">${esc(it.name)} · ${esc(t("in_stock"))}: <strong>${fmtNum(it.quantity)} ${esc(it.unit || "")}</strong></p>
    <div class="field">
      <label for="m-qty">${esc(counting ? t("move_counted") : t("move_quantity"))}</label>
      <div class="stepper">
        <button type="button" class="btn" data-step="-1" aria-label="−1">−</button>
        <input type="number" id="m-qty" name="qty" inputmode="decimal" step="any" min="${counting ? 0 : 0.001}" value="${counting ? num(it.quantity) : 1}" required>
        <button type="button" class="btn" data-step="1" aria-label="+1">+</button>
      </div>
    </div>
    <div class="field">
      <label for="m-note">${esc(t("move_note"))} <span class="hint">${esc(t("move_note_hint"))}</span></label>
      <input type="text" id="m-note" name="note" maxlength="300">
    </div>
    <div class="field">
      <label for="m-who">${esc(t("your_name"))}</label>
      <input type="text" id="m-who" name="who" required maxlength="80" autocomplete="name" value="${esc(prefs.get("name"))}">
    </div>
    ${state.isEditor ? "" : `<p class="hint">${esc(t("move_pending_hint"))}</p>`}`;

  await openDialog({
    title: def.label,
    body,
    submit: def.label,
    focus: "#m-qty",
    onSubmit: async (form) => {
      const n = Number(form.elements.qty.value);
      const who = form.elements.who.value.trim();
      if (form.elements.qty.value === "" || !Number.isFinite(n) || n < 0 || (!counting && n === 0)) {
        throw new Error(t("required", { field: counting ? t("move_counted") : t("move_quantity") }));
      }
      if (!who) throw new Error(t("required", { field: t("your_name") }));
      prefs.set("name", who);
      await recordMove(row, def, n, form.elements.note.value.trim(), who);
    },
  });
}

async function recordMove(row, def, n, note, who) {
  const items = sdk.table("items");
  const moves = sdk.table("movements");
  const base = { item_id: row.id, item_name: row.data.name, item_sku: row.data.sku || "", reason: def.reason, note, who };
  if (def.sign === 0) base.counted = n;

  if (!state.isEditor) {
    // Not allowed to change the item: record the movement, an editor books it later.
    const m = await moves.add({ ...base, change: def.sign * n, status: "pending" });
    state.movements.unshift(m);
    toast(t("move_pending"));
    route();
    return;
  }

  const fresh = await items.get(row.id);               // the latest quantity, somebody may have changed it
  const before = num(fresh.data.quantity);
  const after = round(def.sign === 0 ? n : before + def.sign * n);
  if (after < 0) throw new Error(t("not_enough", { n: fmtNum(before) }));
  const updated = await items.update(row.id, { quantity: after });
  const m = await moves.add({ ...base, change: round(after - before), status: "booked", booked_by: who, booked_at: nowIso() });
  replaceItem(updated);
  state.movements.unshift(m);
  toast(t("move_done", { n: fmtNum(after) }));
  route();
}

function replaceItem(row) {
  const i = state.items.findIndex((r) => r.id === row.id);
  if (i >= 0) state.items[i] = row; else state.items.push(row);
}

function replaceMove(row) {
  const i = state.movements.findIndex((r) => r.id === row.id);
  if (i >= 0) state.movements[i] = row;
}

// ─── screen: movements to book (editors) ────────────────────────────────────

function renderBook() {
  const open = pendingMoves();
  main.innerHTML = `
    <div class="page-head">
      <h1>${esc(t("book_title"))}</h1>
      ${open.length > 1 ? `<button class="btn primary" data-action="book-all">${icon("check")}${esc(t("book_all"))}</button>` : ""}
    </div>
    <p class="muted intro">${esc(t("book_intro"))}</p>
    <div class="card flat name-line">
      <label for="book-who">${esc(t("your_name"))}</label>
      <input type="text" id="book-who" maxlength="80" autocomplete="name" value="${esc(prefs.get("name"))}">
    </div>
    ${open.length ? `<ul class="moves card book-list">${open.map((m) => moveEntry(m, { withItem: true, actions: true })).join("")}</ul>`
      : `<div class="card notice small-notice"><div class="notice-icon ok">${icon("check")}</div><p class="muted">${esc(t("book_empty"))}</p></div>`}`;
}

function bookerName() {
  const input = document.getElementById("book-who");
  const who = (input?.value || prefs.get("name")).trim();
  if (!who) { input?.focus(); throw new Error(t("required", { field: t("your_name") })); }
  prefs.set("name", who);
  return who;
}

/** Apply one pending movement to its item. Returns false when the editor said no. */
async function bookMove(m, who) {
  const d = m.data;
  let fresh;
  try { fresh = await sdk.table("items").get(d.item_id); } catch (err) {
    if (err?.status === 404) throw new Error(`${d.item_name || ""}: ${t("item_gone")}`);
    throw err;
  }
  const before = num(fresh.data.quantity);
  const counting = d.counted !== undefined && d.counted !== null;
  const after = round(counting ? num(d.counted) : before + num(d.change));
  if (after < 0 && !confirm(t("below_zero", { name: fresh.data.name, n: fmtNum(after) }))) return false;
  replaceItem(await sdk.table("items").update(d.item_id, { quantity: after }));
  replaceMove(await sdk.table("movements").update(m.id, { status: "booked", change: round(after - before), booked_by: who, booked_at: nowIso() }));
  return true;
}

async function rejectMove(m, who) {
  replaceMove(await sdk.table("movements").update(m.id, { status: "rejected", booked_by: who, booked_at: nowIso() }));
}

// ─── adding, changing and deleting items (editors) ─────────────────────────

function fieldInput(f, value, { locked = false } = {}) {
  const id = `fld-${f.name}`;
  const v = value ?? "";
  const attrs = `id="${esc(id)}" name="${esc(f.name)}"${f.required ? " required" : ""}${locked ? " disabled" : ""}`;
  const hint = locked ? t("qty_by_movement") : f.hint || "";
  let input;
  if (f.type === "longtext") input = `<textarea ${attrs} rows="3">${esc(v)}</textarea>`;
  else if (f.type === "select") {
    const opts = optionsOf(f);
    const list = v !== "" && !opts.includes(v) ? [...opts, v] : opts;
    input = `<select ${attrs}><option value=""></option>${list.map((o) => `<option value="${esc(o)}"${o === v ? " selected" : ""}>${esc(o)}</option>`).join("")}</select>`;
  } else if (f.type === "number" || f.type === "money") input = `<input type="number" step="any" inputmode="decimal" ${attrs} value="${esc(v)}">`;
  else if (f.type === "bool") input = `<input type="checkbox" ${attrs}${v ? " checked" : ""}>`;
  else {
    const type = { date: "date", email: "email", url: "url", phone: "tel" }[f.type] || "text";
    input = `<input type="${type}" ${attrs} value="${esc(v)}" maxlength="300">`;
  }
  const wide = f.type === "longtext" || f.name === "name" ? " span-2" : "";
  return `<div class="field${wide}"><label for="${esc(id)}">${esc(f.label)}${f.required ? " *" : ""}${hint ? ` <span class="hint">${esc(hint)}</span>` : ""}</label>${input}</div>`;
}

function readFields(form) {
  const data = {};
  for (const f of fields()) {
    const el = control(form, f.name);
    if (!el || el.disabled) continue;
    let v = f.type === "bool" ? el.checked : el.value.trim();
    if ((f.type === "number" || f.type === "money") && v !== "") v = Number(v);
    data[f.name] = v;
  }
  return data;
}

function checkItem(data, selfId = null) {
  for (const f of fields()) {
    if (f.required && (data[f.name] === undefined || String(data[f.name]).trim() === "")) throw new Error(t("required", { field: f.label }));
  }
  const sku = String(data.sku || "").trim().toLowerCase();
  if (sku && state.items.some((r) => r.id !== selfId && String(r.data.sku || "").trim().toLowerCase() === sku)) {
    throw new Error(t("sku_taken", { sku: data.sku }));
  }
}

async function openItemForm(id = null) {
  const row = id ? state.items.find((r) => r.id === id) : null;
  const it = row?.data || {};
  const body = `<div class="form-grid">${fields().map((f) => fieldInput(f, it[f.name], { locked: !!row && f.name === "quantity" })).join("")}</div>`;
  await openDialog({
    title: row ? t("edit_item") : t("new_item"),
    body,
    submit: t("save"),
    wide: true,
    focus: "#fld-name",
    onSubmit: async (form) => {
      const data = readFields(form);
      checkItem(data, id);
      if (row) {
        replaceItem(await sdk.table("items").update(id, data));
        toast(t("saved"));
        route();
        return;
      }
      if (data.quantity === "" || data.quantity === undefined) data.quantity = 0;
      const added = await sdk.table("items").add(data);
      state.items.push(added);
      if (num(data.quantity) !== 0 && state.canMove) {
        // The first quantity goes into the history as a count, so the history adds up.
        const who = prefs.get("name");
        const m = await sdk.table("movements").add({ item_id: added.id, item_name: data.name, item_sku: data.sku || "", reason: "counted",
          counted: num(data.quantity), change: num(data.quantity), note: t("initial_count"), who, status: "booked", booked_by: who, booked_at: nowIso() });
        state.movements.unshift(m);
      }
      toast(t("saved"));
      location.hash = `#/item/${encodeURIComponent(added.id)}`;
    },
  });
}

async function deleteItem(id) {
  const row = state.items.find((r) => r.id === id);
  if (!row) return;
  await openDialog({
    title: t("delete"),
    body: `<p>${esc(t("delete_confirm", { name: row.data.name }))}</p>`,
    submit: t("delete"),
    danger: true,
    onSubmit: async () => {
      await sdk.table("items").remove(id);
      state.items = state.items.filter((r) => r.id !== id);
      toast(t("deleted"));
      location.hash = "#/";
    },
  });
}

async function loadSamples() {
  const r = await fetch(config.sample_items || "data/sample-items.json", { cache: "no-store" });
  if (!r.ok) throw new Error(t("error_load"));
  const rows = await r.json();
  const items = sdk.table("items");
  for (const data of rows) state.items.push(await items.add(data));
  toast(t("samples_loaded", { n: rows.length }));
  route();
}

// ─── CSV export ─────────────────────────────────────────────────────────────

function exportCsv() {
  const cols = fields().map((f) => f.label);
  const all = [...state.items].sort((a, b) => cmp(a.data.name, b.data.name));
  const rows = all.map((r) => Object.fromEntries(fields().map((f) => [f.label, r.data[f.name] ?? ""])));
  const day = new Date().toISOString().slice(0, 10);
  download(`inventory-${day}.csv`, "﻿" + toCsv(rows, cols), "text/csv;charset=utf-8");
}

// ─── CSV import: pick a file, match the columns, preview, add ───────────────

function parseCsv(text) {
  text = text.replace(/^﻿/, "");
  const first = text.split(/\r?\n/, 1)[0] || "";
  const sep = [",", ";", "\t"].map((s) => [s, first.split(s).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === sep) { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

/** "1.234,5", "1,5" and "12" all become numbers. */
function parseNumber(s) {
  let v = String(s ?? "").trim().replace(/\s/g, "");
  if (v === "") return "";
  if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(v)) v = v.replace(/\./g, "").replace(",", ".");
  else if (/^-?\d+,\d+$/.test(v)) v = v.replace(",", ".");
  else v = v.replace(/,(?=\d{3}\b)/g, "");
  const n = Number(v);
  return Number.isFinite(n) ? n : "";
}

const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "");

function guessMapping(headers) {
  const map = {};
  for (const f of fields()) {
    const names = [f.name, f.label, ...(f.aliases || [])].map(norm);
    const i = headers.findIndex((h) => names.includes(norm(h)));
    map[f.name] = i >= 0 ? String(i) : "";
  }
  return map;
}

async function readCsvFile(file) {
  const rows = parseCsv(await file.text());
  if (rows.length < 2) throw new Error(t("import_none"));
  const [headers, ...body] = rows;
  state.importData = { fileName: file.name, headers, rows: body, map: guessMapping(headers), existing: "skip" };
  renderImport();
}

function planImport(d) {
  const bySku = new Map(state.items.filter((r) => r.data.sku).map((r) => [String(r.data.sku).trim().toLowerCase(), r]));
  const seen = new Set();
  return d.rows.map((cells) => {
    const data = {};
    for (const f of fields()) {
      const i = d.map[f.name];
      if (i === "" || i === undefined) continue;
      const raw = cells[Number(i)] ?? "";
      data[f.name] = f.type === "number" || f.type === "money" ? parseNumber(raw) : String(raw).trim();
    }
    if (!String(data.name ?? "").trim()) return { data, action: "skip", why: t("import_no_name") };
    const key = String(data.sku || "").trim().toLowerCase();
    if (key && seen.has(key)) return { data, action: "skip", why: t("import_dup") };
    if (key) seen.add(key);
    const existing = key ? bySku.get(key) : null;
    if (existing) return d.existing === "update" ? { data, action: "update", row: existing } : { data, action: "skip", why: t("import_dup") };
    return { data, action: "add" };
  });
}

function renderImport() {
  const d = state.importData;
  main.innerHTML = `
    <a class="back" href="#/">${icon("back")}${esc(t("back"))}</a>
    <section class="card">
      <h1>${esc(t("import_title"))}</h1>
      <p class="muted">${esc(t("import_intro"))}</p>
      <label class="file-drop" for="csv-file">${icon("upload")}<span>${esc(t("import_choose"))}</span>
        ${d ? `<span class="hint">${esc(d.fileName)} · ${esc(t("import_rows", { n: fmtNum(d.rows.length) }))}</span>` : ""}</label>
      <input type="file" id="csv-file" accept=".csv,text/csv,.txt" class="sr-only">
    </section>
    ${d ? `<div id="import-plan"></div>` : ""}`;
  if (d) renderImportPlan();
}

function renderImportPlan() {
  const d = state.importData;
  const plan = planImport(d);
  const count = (a) => plan.filter((p) => p.action === a).length;
  const mapped = fields().filter((f) => d.map[f.name] !== "");
  const colOpt = (i, cur) => `<option value="${i}"${String(i) === cur ? " selected" : ""}>${esc(d.headers[i] || `#${i + 1}`)}</option>`;
  const preview = plan.slice(0, 8);
  const actionBadge = (p) => p.action === "add" ? `<span class="badge ok">${esc(t("import_new"))}</span>`
    : p.action === "update" ? `<span class="badge accent">${esc(t("import_update"))}</span>`
    : `<span class="badge">${esc(p.why)}</span>`;
  const todo = count("add") + count("update");

  document.getElementById("import-plan").innerHTML = `
    <section class="card">
      <h2>${esc(t("import_map"))}</h2>
      <div class="map-grid">
        ${fields().map((f) => `<div class="field"><label for="map-${esc(f.name)}">${esc(f.label)}${f.required ? " *" : ""}</label>
          <select id="map-${esc(f.name)}" data-map="${esc(f.name)}"><option value="">${esc(t("import_skip_col"))}</option>
          ${d.headers.map((_, i) => colOpt(i, d.map[f.name])).join("")}</select></div>`).join("")}
      </div>
      <div class="field narrow-field">
        <label for="import-existing">${esc(t("import_existing"))}</label>
        <select id="import-existing">
          <option value="skip"${d.existing === "skip" ? " selected" : ""}>${esc(t("import_existing_skip"))}</option>
          <option value="update"${d.existing === "update" ? " selected" : ""}>${esc(t("import_existing_update"))}</option>
        </select>
      </div>
    </section>
    <section class="card">
      <h2>${esc(t("import_preview", { n: preview.length }))}</h2>
      <div class="table-wrap"><table class="data">
        <thead><tr><th></th>${mapped.map((f) => `<th>${esc(f.label)}</th>`).join("")}</tr></thead>
        <tbody>${preview.map((p) => `<tr><td>${actionBadge(p)}</td>${mapped.map((f) => `<td${f.type === "number" ? ' class="num"' : ""}>${esc(p.data[f.name] ?? "")}</td>`).join("")}</tr>`).join("")}</tbody>
      </table></div>
      <p class="muted small summary">${esc(t("import_summary", { rows: plan.length, add: count("add"), update: count("update"), skip: count("skip") }))}</p>
      <button class="btn primary" data-action="import-go"${todo ? "" : " disabled"}>${esc(t("import_go", { n: todo }))}</button>
    </section>`;
}

async function runImport(button) {
  const plan = planImport(state.importData).filter((p) => p.action !== "skip");
  const items = sdk.table("items");
  let added = 0, updated = 0;
  button.disabled = true;
  try {
    for (const [i, p] of plan.entries()) {
      button.textContent = t("import_busy", { i: i + 1, n: plan.length });
      if (p.action === "add") {
        if (p.data.quantity === "" || p.data.quantity === undefined) p.data.quantity = 0;
        state.items.push(await items.add(p.data));
        added++;
      } else {
        const before = num(p.row.data.quantity);
        const row = await items.update(p.row.id, p.data);
        replaceItem(row);
        updated++;
        if ("quantity" in p.data && p.data.quantity !== "" && num(p.data.quantity) !== before && state.canMove) {
          state.movements.unshift(await sdk.table("movements").add({ item_id: row.id, item_name: row.data.name, item_sku: row.data.sku || "",
            reason: "counted", counted: num(p.data.quantity), change: round(num(p.data.quantity) - before), note: t("import_csv"),
            who: prefs.get("name"), status: "booked", booked_by: prefs.get("name"), booked_at: nowIso() }));
        }
      }
    }
    toast(t("import_done", { add: added, update: updated }));
    state.importData = null;
    location.hash = "#/";
  } catch (err) {
    showError(err);
    if (added || updated) toast(t("import_done", { add: added, update: updated }));
    button.disabled = false;
    button.textContent = t("import_go", { n: plan.length - added - updated });
  }
}

// ─── screen: printable labels with QR codes ─────────────────────────────────

function labelItems() {
  if (state.labelWhich === "low") return state.items.filter((r) => isLow(r.data)).sort((a, b) => cmp(a.data.name, b.data.name));
  if (state.labelWhich === "filtered") return filtered();
  return [...state.items].sort((a, b) => cmp(a.data.name, b.data.name));
}

/** What a label's QR code holds: a link that opens the item here, or just the SKU. */
function qrText(r) {
  if (config.labels?.qr === "sku") return String(r.data.sku || r.data.name || "");
  return `${location.href.split("#")[0]}#/item/${encodeURIComponent(r.id)}`;
}

function qrSvg(text) {
  if (!window.qrcode || !text) return "";
  const q = window.qrcode(0, "M");
  q.addData(text);
  q.make();
  return q.createSvgTag({ cellSize: 4, margin: 0, scalable: true });   // generated markup, holds no text
}

function renderLabels() {
  const list = labelItems();
  const opt = (v, cur, text) => `<option value="${esc(v)}"${String(v) === String(cur) ? " selected" : ""}>${esc(text)}</option>`;
  const showLoc = config.labels?.show_location !== false;
  main.innerHTML = `
    <section class="card no-print labels-controls">
      <h1>${esc(t("labels_title"))}</h1>
      <p class="muted">${esc(t("labels_intro"))}</p>
      <div class="row controls">
        <div class="field"><label for="l-which">${esc(t("labels_which"))}</label>
          <select id="l-which">${opt("all", state.labelWhich, t("labels_all"))}${opt("filtered", state.labelWhich, t("labels_filtered"))}${opt("low", state.labelWhich, t("labels_low"))}</select></div>
        <div class="field"><label for="l-cols">${esc(t("labels_columns"))}</label>
          <select id="l-cols">${[2, 3, 4].map((n) => opt(n, state.labelCols, String(n))).join("")}</select></div>
        <button class="btn primary" data-action="print"${list.length ? "" : " disabled"}>${icon("printer")}${esc(t("labels_print"))}</button>
      </div>
      <p class="muted small">${esc(list.length ? t("labels_count", { n: list.length }) : t("labels_none"))}</p>
    </section>
    <div class="label-sheet" style="--cols:${Number(state.labelCols) || 3}">
      ${list.map((r) => `<div class="qr-label">
        <div class="qr">${qrSvg(qrText(r))}</div>
        <div class="label-text">
          <div class="label-name">${esc(r.data.name)}</div>
          ${r.data.sku ? `<div class="label-sku">${esc(r.data.sku)}</div>` : ""}
          ${showLoc && r.data.location ? `<div class="label-loc">${esc(r.data.location)}</div>` : ""}
        </div>
      </div>`).join("")}
    </div>`;
}

// ─── events ─────────────────────────────────────────────────────────────────

async function onClick(e) {
  const el = e.target.closest("[data-action],[data-move]");
  if (!el) return;
  const id = el.dataset.id;
  try {
    if (el.dataset.move) return await openMove(id, el.dataset.move);
    switch (el.dataset.action) {
      case "new": return await openItemForm();
      case "edit": return await openItemForm(id);
      case "delete": return await deleteItem(id);
      case "export": return exportCsv();
      case "samples": el.disabled = true; return await loadSamples();
      case "show-low": state.filters.low = !state.filters.low; return renderList();
      case "clear": state.filters = { ...state.filters, q: "", category: "", location: "", low: false }; return renderList();
      case "import-go": return await runImport(el);
      case "print": return window.print();
      case "book": case "reject": {
        const who = bookerName();
        const m = state.movements.find((r) => r.id === id);
        el.disabled = true;
        if (el.dataset.action === "book") { if (await bookMove(m, who)) toast(t("booked")); }
        else { await rejectMove(m, who); toast(t("rejected_done")); }
        return route();
      }
      case "book-all": {
        const who = bookerName();
        el.disabled = true;
        let n = 0;
        for (const m of pendingMoves()) if (await bookMove(m, who)) n++;
        toast(t("booked_n", { n }));
        return route();
      }
    }
  } catch (err) {
    el.disabled = false;
    showError(err);
    if (["book", "reject", "book-all"].includes(el.dataset.action)) route();
  }
}

function onInput(e) {
  if (e.target.id === "q") { state.filters.q = e.target.value; renderRows(); }
}

function onChange(e) {
  const el = e.target;
  const filterIds = { "f-category": "category", "f-location": "location", "f-sort": "sort" };
  if (filterIds[el.id]) { state.filters[filterIds[el.id]] = el.value; return renderRows(); }
  if (el.id === "f-low") { state.filters.low = el.checked; return renderList(); }
  if (el.id === "csv-file" && el.files[0]) return readCsvFile(el.files[0]).catch(showError);
  if (el.dataset.map) { state.importData.map[el.dataset.map] = el.value; return renderImportPlan(); }
  if (el.id === "import-existing") { state.importData.existing = el.value; return renderImportPlan(); }
  if (el.id === "l-which") { state.labelWhich = el.value; return renderLabels(); }
  if (el.id === "l-cols") { state.labelCols = Number(el.value); return renderLabels(); }
  if (el.id === "book-who") prefs.set("name", el.value.trim());
}

// ─── the dialog (one at a time) ─────────────────────────────────────────────

function openDialog({ title, body, submit, danger = false, wide = false, focus = "", onSubmit }) {
  return new Promise((resolve) => {
    const form = document.getElementById("dialog-form");
    const button = document.getElementById("dialog-submit");
    document.getElementById("dialog-title").textContent = title;
    document.getElementById("dialog-body").innerHTML = `${body}<p class="dialog-error" role="alert" hidden></p>`;
    document.getElementById("dialog-cancel").textContent = t("cancel");
    button.textContent = submit;
    button.className = `btn ${danger ? "danger-fill" : "primary"}`;
    button.disabled = false;
    dialog.classList.toggle("wide", wide);
    const errorBox = dialog.querySelector(".dialog-error");

    const onSubmitEvent = async (e) => {
      e.preventDefault();
      errorBox.hidden = true;
      button.disabled = true;
      try {
        await onSubmit?.(form);
        finish(true);
      } catch (err) {
        errorBox.textContent = errText(err);
        errorBox.hidden = false;
        button.disabled = false;
      }
    };
    const onClickEvent = (e) => {
      if (e.target.closest("[data-close]")) dialog.close();
      const step = e.target.closest("[data-step]");
      if (step) {
        const input = step.parentElement.querySelector("input");
        input.value = Math.max(Number(input.min) > 0 ? 1 : 0, round(num(input.value) + Number(step.dataset.step)));
      }
    };
    const onClose = () => finish(false);
    function finish(ok) {
      form.removeEventListener("submit", onSubmitEvent);
      dialog.removeEventListener("click", onClickEvent);
      dialog.removeEventListener("close", onClose);
      if (dialog.open) dialog.close();
      resolve(ok);
    }
    form.addEventListener("submit", onSubmitEvent);
    dialog.addEventListener("click", onClickEvent);
    dialog.addEventListener("close", onClose);
    dialog.showModal();
    const first = (focus && dialog.querySelector(focus)) || dialog.querySelector("input:not([disabled]),select,textarea");
    first?.focus();
  });
}
