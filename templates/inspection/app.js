// Inspection checklist: site walks, vehicle checks, safety rounds, made for a phone and for places
// without signal. Each check is answered OK / Not OK / N.A., with a note (required for "Not OK") and
// photos; the inspection ends with a signature.
//
// Where things are kept:
//   on this device (sdk.local)   drafts (draft-<id>.json), photos (photo-<id>-<check>-<n>.jpg),
//                                finished reports (report-<id>.json) and the ones not sent yet
//                                (unsent-<id>.json)
//   shared table "inspections"   a compact summary of each finished inspection: everyone signed in
//                                adds, only editors read. Photos stay on the device (too big for a
//                                row); the row lists their file names.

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
  canSend: false,     // may add to the shared table
  isEditor: false,    // may read all inspections
  drafts: [],         // inspections in progress on this device
  unsent: [],         // finished, not sent yet
  reports: [],        // finished on this device (sent or not)
  shared: [],         // rows of the shared table (editors)
  draft: null,        // the inspection on screen
  sending: false,
  lastError: null,
  filters: { checklist: "", q: "", from: "", to: "", failures: false },
};

// ─── small helpers ──────────────────────────────────────────────────────────

/** A text from app.config.json ("texts"), with {placeholders} filled in. */
function t(key, vars = {}) {
  const s = texts[key] ?? key;
  return String(s).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));
}

const nowIso = () => new Date().toISOString();
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const showDay = (ymd) => (ymd ? formatDate(`${ymd}T12:00:00`) : "");
const sel = (s) => CSS.escape(s);

/** Remembers small things on this device (your name), per app. */
const prefs = {
  get(key) { try { return localStorage.getItem(`${location.pathname}:${key}`) || ""; } catch { return ""; } },
  set(key, value) { try { localStorage.setItem(`${location.pathname}:${key}`, value); } catch { /* private mode */ } },
};

function errText(err) {
  if (err instanceof TypeError || !navigator.onLine) return t("err_0");
  return (err?.status !== undefined && texts[`err_${err.status}`]) || err?.message || t("err_generic");
}

const ICONS = {
  check: '<path d="M5 12.5l4.5 4.5L19 7"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  minus: '<path d="M6 12h12"/>',
  camera: '<path d="M4 8h3l2-3h6l2 3h3v11H4zM12 17a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z"/>',
  note: '<path d="M5 4h10l4 4v12H5zM9 12h6M9 16h4"/>',
  printer: '<path d="M7 9V4h10v5M7 17H5a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-2M7 14h10v6H7z"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
  back: '<path d="M15 6l-6 6 6 6"/>',
  chevron: '<path d="M9 6l6 6-6 6"/>',
  send: '<path d="M4 12l16-8-6 16-2.5-6.5zM11.5 13.5 20 4"/>',
  cloudOff: '<path d="M3 3l18 18M8 7a5 5 0 0 1 9 2.5A4 4 0 0 1 19.5 16M16 19H7a4 4 0 0 1-1.5-7.7"/>',
  clipboard: '<path d="M8 4h8v3H8zM6 5H5v16h14V5h-1M9 12l2 2 4-4"/>',
  car: '<path d="M5 16h14v-4l-2-5H7l-2 5zM5 16v2M19 16v2M7.5 13h.01M16.5 13h.01"/>',
  shield: '<path d="M12 3l8 3v6c0 4.5-3.5 8-8 9-4.5-1-8-4.5-8-9V6z"/>',
  download: '<path d="M12 4v11m0 0-4-4m4 4 4-4M5 19h14"/>',
  arrowDown: '<path d="M12 5v14m0 0-6-6m6 6 6-6"/>',
};
const icon = (name) => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] || ICONS.clipboard}</svg>`;

// ─── checklists (from app.config.json) ──────────────────────────────────────

const checklists = () => config.checklists || [];
const checklistOf = (key) => checklists().find((c) => c.key === key);

/** Sections with numbered checks: an item is "text" or {id, text}; ids default to "1.2". */
function sectionsOf(list) {
  return (list?.sections || []).map((s, si) => ({
    title: s.title,
    items: (s.items || []).map((it, ii) => (typeof it === "string" ? { id: `${si + 1}.${ii + 1}`, text: it } : { id: String(it.id || `${si + 1}.${ii + 1}`), text: it.text })),
  }));
}
const allItems = (list) => sectionsOf(list).flatMap((s) => s.items);

function headerFields(list) {
  return (config.header_fields || []).map((f) => (f.name === "place" && list?.place_label ? { ...f, label: list.place_label } : f));
}

// ─── storage on this device ─────────────────────────────────────────────────

async function readJson(name) {
  try {
    const f = await sdk.local.file(name);
    return f ? JSON.parse(await f.text()) : null;
  } catch { return null; }
}
const saveJson = (name, data) => sdk.local.save(name, JSON.stringify(data));

async function loadLocal() {
  const files = (await sdk.local.list()).map((f) => f.name);
  const read = async (prefix) => (await Promise.all(files.filter((n) => n.startsWith(prefix) && n.endsWith(".json")).map(readJson))).filter(Boolean);
  state.drafts = (await read("draft-")).sort((a, b) => String(b.updated).localeCompare(String(a.updated)));
  state.unsent = await read("unsent-");
  state.reports = (await read("report-")).sort((a, b) => String(b.finished_at).localeCompare(String(a.finished_at)));
}

let saveTimer = null;
let savePromise = Promise.resolve();
/** Autosave the draft on screen (a moment after the last change). */
function saveDraftSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveDraftNow, 400);
}
function saveDraftNow() {
  clearTimeout(saveTimer);
  const d = state.draft;
  if (!d) return savePromise;
  d.updated = nowIso();
  savePromise = savePromise.then(() => saveJson(`draft-${d.id}.json`, d)).then(() => {
    const el = document.getElementById("saved-note");
    if (el) { el.textContent = t("saved_local"); el.classList.add("show"); }
  }).catch(showError);
  return savePromise;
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
  aboutFooter(texts.about);
  applyBrand(settings);

  const info = await sdk.table("inspections").info();
  state.canSend = info.can.add;
  state.isEditor = info.can.read && info.can.change;
  await loadLocal();
  sdk.local.persist();                     // ask the browser to keep drafts and photos

  main.addEventListener("click", onClick);
  main.addEventListener("input", onInput);
  main.addEventListener("change", onChange);
  window.addEventListener("hashchange", () => { route(); window.scrollTo(0, 0); });
  window.addEventListener("online", () => { renderOfflineNote(); sendUnsent(); });
  window.addEventListener("offline", renderOfflineNote);
  document.addEventListener("visibilitychange", () => { if (document.hidden) saveDraftNow(); });
  window.addEventListener("resize", () => sizeSignature());
  setInterval(() => { if (navigator.onLine && state.unsent.length) sendUnsent(); }, 60000);
  route();
  sendUnsent();
}

// ─── routing: #/ home, #/do/<id>, #/report/local|shared/<id>, #/all ─────────

async function route() {
  await saveDraftNow();
  const [, view = "", a = "", b = ""] = location.hash.split("/");
  state.draft = null;
  main.classList.toggle("narrow", view !== "all");
  renderTabs(view);
  try {
    if (view === "do") return await renderInspection(decodeURIComponent(a));
    if (view === "report") return await renderReport(a, decodeURIComponent(b));
    if (view === "all" && state.isEditor) return await renderAll();
    return renderHome();
  } catch (err) {
    showError(err);
  }
}

function renderTabs(view) {
  tabsBar.hidden = !state.isEditor || view === "do";
  tabsBar.classList.toggle("narrow", view !== "all");
  if (tabsBar.hidden) return;
  const tab = (href, key, active) => `<a href="${href}"${active ? ' aria-current="page"' : ""}>${esc(t(key))}</a>`;
  tabsBar.innerHTML = `<div class="tabs-inner">${tab("#/", "tab_inspect", view !== "all")}${tab("#/all", "tab_all", view === "all")}</div>`;
}

function renderOfflineNote() {
  const el = document.getElementById("offline-note");
  if (el) el.hidden = navigator.onLine;
}

// ─── screen: home ───────────────────────────────────────────────────────────

const listIcon = (key) => ({ vehicle: "car", "safety-round": "shield" })[key] || "clipboard";

function renderHome() {
  const drafts = state.drafts;
  const unsent = state.unsent;
  const reports = state.reports.slice(0, 20);
  const unsentIds = new Set(unsent.map((u) => u.client_id));
  const reason = state.lastError ? errText(state.lastError) : "";

  main.innerHTML = `
    <p class="banner warn" id="offline-note"${navigator.onLine ? " hidden" : ""}>${icon("cloudOff")}${esc(t("offline"))}</p>
    ${state.canSend ? "" : `<p class="banner">${esc(t("visitor_note"))}</p>`}

    ${unsent.length ? `<section class="card unsent">
      <div class="section-head"><h2>${esc(t("unsent_title"))} <span class="badge warn">${unsent.length}</span></h2>
        <button class="btn primary small" data-action="send-now"${state.sending ? " disabled" : ""}>${icon("send")}${esc(state.sending ? t("sending") : t("send_now"))}</button></div>
      <p class="muted small">${esc(t("unsent_intro"))}</p>
      ${reason ? `<p class="small bad-text">${esc([401, 403].includes(state.lastError?.status) ? t("unsent_signin") : t("still_unsent", { reason }))}</p>` : ""}
      <ul class="plain-list">${unsent.map((u) => reportLine(u, "local")).join("")}</ul>
    </section>` : ""}

    ${drafts.length ? `<section class="card">
      <h2>${esc(t("drafts_title"))}</h2>
      <ul class="plain-list">${drafts.map((d) => {
        const list = checklistOf(d.checklist);
        const total = allItems(list).length;
        const done = Object.keys(d.answers || {}).length;
        return `<li class="line">
          <span class="line-icon">${icon(listIcon(d.checklist))}</span>
          <a class="line-main" href="#/do/${encodeURIComponent(d.id)}">
            <strong>${esc(list?.title || d.checklist)}${d.header?.place ? ` · ${esc(d.header.place)}` : ""}</strong>
            <span class="muted small">${esc(t("draft_line", { date: formatDate(d.started, true), done, total }))}</span>
            <span class="mini-progress"><span style="width:${total ? Math.round((done / total) * 100) : 0}%"></span></span>
          </a>
          <a class="btn small primary" href="#/do/${encodeURIComponent(d.id)}">${esc(t("resume"))}</a>
          <button class="btn small ghost" data-action="discard" data-id="${esc(d.id)}" aria-label="${esc(t("discard"))}">${icon("trash")}</button>
        </li>`;
      }).join("")}</ul>
    </section>` : ""}

    <section>
      <h2 class="plain-head">${esc(t("start_title"))}</h2>
      <div class="start-grid">
        ${checklists().map((c) => `<button class="start-card" data-action="start" data-key="${esc(c.key)}">
          <span class="start-icon">${icon(listIcon(c.key))}</span>
          <span class="start-text"><strong>${esc(c.title)}</strong><span class="muted small">${esc(c.description || "")}</span>
            <span class="faint small">${esc(t("items_count", { n: allItems(c).length }))}</span></span>
          <span class="chev">${icon("chevron")}</span>
        </button>`).join("")}
      </div>
    </section>

    <section class="card">
      <h2>${esc(t("history_title"))}</h2>
      ${reports.length ? `<ul class="plain-list">${reports.map((r) => reportLine(r, "local", unsentIds.has(r.client_id))).join("")}</ul>`
        : `<p class="muted small">${esc(t("history_empty"))}</p>`}
    </section>`;
}

function reportLine(r, source, unsent = false) {
  return `<li class="line">
    <span class="line-icon">${icon(listIcon(r.checklist))}</span>
    <a class="line-main" href="#/report/${source}/${encodeURIComponent(r.client_id)}">
      <strong>${esc(r.checklist_title || r.checklist)}${r.header?.place ? ` · ${esc(r.header.place)}` : ""}</strong>
      <span class="muted small">${esc(showDay(r.header?.date))}${r.header?.inspector ? ` · ${esc(r.header.inspector)}` : ""}</span>
    </a>
    ${r.failures ? `<span class="badge bad">${esc(t("failures_n", { n: r.failures }))}</span>` : `<span class="badge ok">${icon("check")}</span>`}
    ${unsent ? `<span class="badge warn">${esc(t("status_unsent"))}</span>` : ""}
  </li>`;
}

async function startInspection(key) {
  const list = checklistOf(key);
  const header = {};
  for (const f of headerFields(list)) {
    if (f.default === "today") header[f.name] = today();
    else if (f.remember) header[f.name] = prefs.get(f.name);
    else if (f.default) header[f.name] = f.default;
  }
  const draft = { id: uid(), checklist: key, header, answers: {}, notes: {}, photos: {}, signature: [], started: nowIso(), updated: nowIso() };
  await saveJson(`draft-${draft.id}.json`, draft);
  state.drafts.unshift(draft);
  location.hash = `#/do/${encodeURIComponent(draft.id)}`;
}

async function discardDraft(id) {
  if (!(await confirmDialog(t("discard"), t("discard_confirm"), t("discard")))) return;
  const d = state.drafts.find((x) => x.id === id);
  for (const name of Object.values(d?.photos || {}).flat()) await sdk.local.remove(name);
  await sdk.local.remove(`draft-${id}.json`);
  state.drafts = state.drafts.filter((x) => x.id !== id);
  renderHome();
}

// ─── screen: doing an inspection ────────────────────────────────────────────

async function renderInspection(id) {
  const draft = state.drafts.find((d) => d.id === id) || (await readJson(`draft-${id}.json`));
  const list = draft && checklistOf(draft.checklist);
  if (!draft || !list) { location.hash = "#/"; return; }
  state.draft = draft;
  const sections = sectionsOf(list);

  main.innerHTML = `
    <div class="progress" id="progress">
      <a class="progress-back" href="#/" aria-label="${esc(t("back_home"))}">${icon("back")}</a>
      <div class="progress-main">
        <div class="progress-text"><strong>${esc(list.title)}</strong>
          <span class="progress-count" id="progress-count"></span>
          <span class="badge bad" id="progress-bad" hidden></span></div>
        <div class="progress-track"><span id="progress-fill"></span></div>
      </div>
    </div>

    <section class="card header-card">
      <div class="header-grid">
        ${headerFields(list).map((f) => `<div class="field${f.type === "date" ? "" : " span-2"}">
          <label for="h-${esc(f.name)}">${esc(f.label)}${f.required ? " *" : ""}</label>
          <input type="${f.type === "date" ? "date" : "text"}" id="h-${esc(f.name)}" data-header="${esc(f.name)}" value="${esc(draft.header[f.name] || "")}" maxlength="200"${f.required ? " required" : ""}${f.name === "inspector" ? ' autocomplete="name"' : ""}>
        </div>`).join("")}
      </div>
    </section>

    ${sections.map((s) => `<section class="card check-section">
      <h2>${esc(s.title)}</h2>
      ${s.items.map((it) => checkItem(it, draft)).join("")}
    </section>`).join("")}

    <section class="card signature-card" id="signature-card">
      <h2>${esc(t("signature"))}</h2>
      <div class="sig-wrap"><canvas id="sig" aria-label="${esc(t("signature_hint"))}" role="img"></canvas>
        <span class="sig-hint" id="sig-hint">${esc(t("signature_hint"))}</span></div>
      <div class="row sig-foot"><button type="button" class="btn small" data-action="sig-clear">${esc(t("signature_clear"))}</button>
        <span class="faint small saved-note" id="saved-note"></span></div>
      <p class="item-error" id="sig-error" hidden>${esc(t("signature_needed"))}</p>
    </section>

    <div class="bottom-bar">
      <button type="button" class="btn" data-action="next-open">${icon("arrowDown")}${esc(t("next_open"))}</button>
      <button type="button" class="btn primary" data-action="finish">${icon("check")}${esc(t("finish"))}</button>
    </div>`;

  document.documentElement.style.setProperty("--header-h", `${document.querySelector(".app-header").offsetHeight}px`);
  setupSignature();
  updateProgress();
  for (const it of allItems(list)) renderThumbs(it.id);
}

function checkItem(it, draft) {
  const answer = draft.answers[it.id] || "";
  const note = draft.notes[it.id] || "";
  const opt = (value, label, ico) => `<label class="seg-btn ${value}">
    <input type="radio" name="a-${esc(it.id)}" value="${value}" data-answer="${esc(it.id)}"${answer === value ? " checked" : ""}>
    <span>${icon(ico)}${esc(label)}</span></label>`;
  return `<div class="check-item" id="item-${esc(it.id)}" data-item="${esc(it.id)}" data-state="${answer}">
    <div class="ci-text" id="q-${esc(it.id)}">${esc(it.text)}</div>
    <div class="answers" role="radiogroup" aria-labelledby="q-${esc(it.id)}">
      ${opt("ok", t("answer_ok"), "check")}${opt("bad", t("answer_bad"), "x")}${opt("na", t("answer_na"), "minus")}
    </div>
    <div class="ci-note"${answer === "bad" || note ? "" : " hidden"}>
      <label class="sr-only" for="n-${esc(it.id)}">${esc(t("note"))}</label>
      <textarea id="n-${esc(it.id)}" data-note="${esc(it.id)}" rows="2" maxlength="1000" placeholder="${esc(t("note_placeholder"))}">${esc(note)}</textarea>
    </div>
    <div class="ci-tools">
      <button type="button" class="btn small ghost" data-action="add-note" data-id="${esc(it.id)}">${icon("note")}${esc(t("add_note"))}</button>
      <label class="btn small ghost photo-btn">${icon("camera")}${esc(t("add_photo"))}
        <input type="file" accept="image/*" capture="environment" data-photo="${esc(it.id)}" class="sr-only"></label>
      <div class="thumbs" data-thumbs="${esc(it.id)}"></div>
    </div>
    <p class="item-error" hidden></p>
  </div>`;
}

function updateProgress() {
  const d = state.draft;
  const items = allItems(checklistOf(d.checklist));
  const done = items.filter((it) => d.answers[it.id]).length;
  const bad = items.filter((it) => d.answers[it.id] === "bad").length;
  document.getElementById("progress-count").textContent = t("answered", { done, total: items.length });
  document.getElementById("progress-fill").style.width = `${items.length ? (done / items.length) * 100 : 0}%`;
  const badEl = document.getElementById("progress-bad");
  badEl.hidden = !bad;
  badEl.textContent = t("failures_n", { n: bad });
}

function setAnswer(itemId, value) {
  const d = state.draft;
  d.answers[itemId] = value;
  const box = main.querySelector(`#item-${sel(itemId)}`);
  box.dataset.state = value;
  box.classList.remove("needs");
  box.querySelector(".item-error").hidden = true;
  if (value === "bad") {
    const note = box.querySelector(".ci-note");
    note.hidden = false;
  }
  updateProgress();
  saveDraftSoon();
}

/** Scroll to the first check without an answer (or to the signature). */
function nextOpen() {
  const d = state.draft;
  const open = allItems(checklistOf(d.checklist)).find((it) => !d.answers[it.id] || (d.answers[it.id] === "bad" && !String(d.notes[it.id] || "").trim()));
  const target = open ? main.querySelector(`#item-${sel(open.id)}`) : document.getElementById("signature-card");
  target.scrollIntoView({ behavior: "smooth", block: "center" });
  target.classList.add("flash");
  setTimeout(() => target.classList.remove("flash"), 900);
}

// ─── photos (downscaled in the browser, kept on this device) ────────────────

async function downscale(file) {
  const max = Number(config.photo_max_px) || 1280;
  let source;
  try {
    source = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    source = await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error(t("photo_failed")));
      img.src = URL.createObjectURL(file);
    });
  }
  const w0 = source.width || source.naturalWidth;
  const h0 = source.height || source.naturalHeight;
  const scale = Math.min(1, max / Math.max(w0, h0));
  const canvas = Object.assign(document.createElement("canvas"), { width: Math.round(w0 * scale), height: Math.round(h0 * scale) });
  canvas.getContext("2d").drawImage(source, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", Number(config.photo_quality) || 0.8));
  if (!blob) throw new Error(t("photo_failed"));
  return blob;
}

async function addPhotos(itemId, files) {
  const d = state.draft;
  for (const file of files) {
    const blob = await downscale(file);
    const name = `photo-${d.id}-${itemId}-${Date.now().toString(36)}.jpg`;
    await sdk.local.save(name, blob);
    (d.photos[itemId] ||= []).push(name);
  }
  renderThumbs(itemId);
  saveDraftSoon();
}

const objectUrls = new Map();
async function photoUrl(name) {
  if (objectUrls.has(name)) return objectUrls.get(name);
  const file = await sdk.local.file(name);
  const url = file ? URL.createObjectURL(file) : "";
  if (url) objectUrls.set(name, url);
  return url;
}

async function renderThumbs(itemId) {
  const box = main.querySelector(`[data-thumbs="${sel(itemId)}"]`);
  if (!box || !state.draft) return;
  const names = state.draft.photos[itemId] || [];
  const parts = await Promise.all(names.map(async (n) => {
    const url = await photoUrl(n);
    return url ? `<span class="thumb"><img src="${esc(url)}" alt=""><button type="button" data-action="photo-remove" data-id="${esc(itemId)}" data-name="${esc(n)}" aria-label="${esc(t("photo_remove"))}">${icon("x")}</button></span>` : "";
  }));
  box.innerHTML = parts.join("");
}

async function removePhoto(itemId, name) {
  const d = state.draft;
  d.photos[itemId] = (d.photos[itemId] || []).filter((n) => n !== name);
  if (!d.photos[itemId].length) delete d.photos[itemId];
  await sdk.local.remove(name);
  renderThumbs(itemId);
  saveDraftSoon();
}

// ─── the signature pad (touch and mouse; strokes kept in the draft) ─────────

let pad = null;

function setupSignature() {
  const canvas = document.getElementById("sig");
  pad = { canvas, ctx: canvas.getContext("2d"), stroke: null };
  sizeSignature();
  canvas.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    pad.stroke = [point(e)];
    state.draft.signature.push(pad.stroke);
    drawSignature();
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!pad.stroke) return;
    pad.stroke.push(point(e));
    drawSignature();
  });
  const end = () => {
    if (!pad.stroke) return;
    pad.stroke = null;
    document.getElementById("sig-error").hidden = true;
    saveDraftSoon();
  };
  canvas.addEventListener("pointerup", end);
  canvas.addEventListener("pointercancel", end);
}

/** Points are kept as fractions of the pad, so the signature survives another screen size. */
function point(e) {
  const r = pad.canvas.getBoundingClientRect();
  return [Math.round(((e.clientX - r.left) / r.width) * 1000) / 1000, Math.round(((e.clientY - r.top) / r.height) * 1000) / 1000];
}

function sizeSignature() {
  if (!pad || !document.body.contains(pad.canvas)) return;
  const r = pad.canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  pad.canvas.width = Math.round(r.width * dpr);
  pad.canvas.height = Math.round(r.height * dpr);
  drawSignature();
}

function paint(ctx, strokes, w, h, width) {
  ctx.lineWidth = width;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = "#111827";
  for (const s of strokes) {
    ctx.beginPath();
    s.forEach(([x, y], i) => (i ? ctx.lineTo(x * w, y * h) : ctx.moveTo(x * w, y * h)));
    if (s.length === 1) ctx.lineTo(s[0][0] * w + 0.5, s[0][1] * h + 0.5);
    ctx.stroke();
  }
}

function drawSignature() {
  const { canvas, ctx } = pad;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  paint(ctx, state.draft?.signature || [], canvas.width, canvas.height, 2.4 * (window.devicePixelRatio || 1));
  document.getElementById("sig-hint").hidden = !!state.draft?.signature.length;
}

/** The signature as a small PNG (data URL), shrunk until it is under about 20 KB. */
function signaturePng(strokes) {
  if (!strokes?.length) return "";
  for (const w of [420, 320, 240, 180]) {
    const h = Math.round(w / 2.5);
    const c = Object.assign(document.createElement("canvas"), { width: w, height: h });
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, w, h);
    paint(ctx, strokes, w, h, Math.max(1.5, w / 180));
    const url = c.toDataURL("image/png");
    if (url.length < 27000) return url;          // ~20 KB of image as base64
  }
  return "";
}

// ─── finishing: check, summarise, send (or keep for later) ──────────────────

function problems() {
  const d = state.draft;
  const list = checklistOf(d.checklist);
  const out = [];
  for (const f of headerFields(list)) {
    if (f.required && !String(d.header[f.name] || "").trim()) out.push({ el: document.getElementById(`h-${f.name}`), text: t("required", { field: f.label }) });
  }
  for (const it of allItems(list)) {
    const a = d.answers[it.id];
    const box = main.querySelector(`#item-${sel(it.id)}`);
    if (!a && config.require_all_answers !== false) out.push({ el: box, text: t("answer_needed") });
    else if (a === "bad" && !String(d.notes[it.id] || "").trim()) out.push({ el: box, text: t("note_needed") });
  }
  if (config.require_signature !== false && !d.signature.length) out.push({ el: document.getElementById("signature-card"), text: t("signature_needed"), sig: true });
  return out;
}

function showProblems(list) {
  main.querySelectorAll(".needs").forEach((el) => el.classList.remove("needs"));
  main.querySelectorAll(".item-error").forEach((el) => { el.hidden = true; });
  for (const p of list) {
    p.el.classList.add("needs");
    const msg = p.sig ? document.getElementById("sig-error") : p.el.querySelector?.(".item-error");
    if (msg) { msg.textContent = p.text; msg.hidden = false; }
    if (p.el.tagName === "INPUT") p.el.setAttribute("aria-invalid", "true");
  }
}

function buildSummary(d) {
  const list = checklistOf(d.checklist);
  const sections = sectionsOf(list).map((s) => ({
    title: s.title,
    items: s.items.map((it) => {
      const row = { id: it.id, text: it.text, answer: d.answers[it.id] || "" };
      if (d.notes[it.id]) row.note = d.notes[it.id];
      if (d.photos[it.id]?.length) row.photos = d.photos[it.id];
      return row;
    }),
  }));
  const answers = sections.flatMap((s) => s.items.map((i) => i.answer));
  const count = (a) => answers.filter((x) => x === a).length;
  return {
    client_id: d.id,
    checklist: d.checklist,
    checklist_title: list.title,
    header: d.header,
    sections,
    counts: { ok: count("ok"), bad: count("bad"), na: count("na"), total: answers.length },
    failures: count("bad"),
    signature: signaturePng(d.signature),
    started: d.started,
    finished_at: nowIso(),
  };
}

async function finish(button) {
  const list = problems();
  showProblems(list);
  if (list.length) {
    list[0].el.scrollIntoView({ behavior: "smooth", block: "center" });
    toast(t("finish_problems", { n: list.length }), "bad");
    return;
  }
  button.disabled = true;
  const d = state.draft;
  const summary = buildSummary(d);
  for (const f of headerFields(checklistOf(d.checklist))) if (f.remember) prefs.set(f.name, d.header[f.name] || "");

  // Keep everything on this device first, then try to send.
  await saveJson(`report-${d.id}.json`, summary);
  await saveJson(`unsent-${d.id}.json`, summary);
  clearTimeout(saveTimer);
  state.draft = null;
  await savePromise;                         // a save still on its way must not bring the draft back
  await sdk.local.remove(`draft-${d.id}.json`);
  state.drafts = state.drafts.filter((x) => x.id !== d.id);
  state.reports.unshift(summary);
  state.unsent.push(summary);

  const sent = await sendOne(summary);
  if (sent) toast(t("finished_sent"));
  else if (!state.canSend || [401, 403].includes(state.lastError?.status)) toast(t("finished_signin"));
  else toast(t("finished_unsent"));
  location.hash = `#/report/local/${encodeURIComponent(d.id)}`;
}

async function sendOne(summary) {
  try {
    const row = await sdk.table("inspections").add(summary, { queue: false });   // this app keeps its own unsent reports
    await sdk.local.remove(`unsent-${summary.client_id}.json`);
    state.unsent = state.unsent.filter((u) => u.client_id !== summary.client_id);
    if (state.isEditor) state.shared.unshift(row);
    state.lastError = null;
    return true;
  } catch (err) {
    state.lastError = err;
    return false;
  }
}

/** Send everything that waits; runs on start, when the connection comes back, and on request. */
async function sendUnsent(manual = false) {
  if (state.sending || !state.unsent.length) return;
  state.sending = true;
  if (isHome()) renderHome();
  let n = 0;
  for (const u of [...state.unsent]) {
    if (await sendOne(u)) n++;
    else break;
  }
  state.sending = false;
  if (n) toast(t("sent_n", { n }));
  else if (manual && state.lastError) toast(t("still_unsent", { reason: errText(state.lastError) }), "bad");
  if (isHome()) renderHome();
}

const isHome = () => !location.hash.split("/")[1];

// ─── screen: a report (printable) ───────────────────────────────────────────

async function renderReport(source, id) {
  let r = null;
  if (source === "local") r = state.reports.find((x) => x.client_id === id) || (await readJson(`report-${id}.json`));
  else if (state.isEditor) {
    if (!state.shared.length) await loadShared();
    r = state.shared.find((x) => x.id === id)?.data || null;
  }
  if (!r) {
    main.innerHTML = `<a class="back" href="#/">${icon("back")}${esc(t("back_home"))}</a><div class="card empty">${esc(t("report_missing"))}</div>`;
    return;
  }
  const local = source === "local";
  const unsent = local && state.unsent.some((u) => u.client_id === r.client_id);
  const list = checklistOf(r.checklist);
  const head = headerFields(list);
  const answerLabel = { ok: t("answer_ok"), bad: t("answer_bad"), na: t("answer_na") };
  const photoCount = (r.sections || []).flatMap((s) => s.items).reduce((n, i) => n + (i.photos?.length || 0), 0);

  main.innerHTML = `
    <div class="row report-actions no-print">
      <a class="back" href="${local ? "#/" : "#/all"}">${icon("back")}${esc(local ? t("back_home") : t("all_title"))}</a>
      <span class="spacer"></span>
      ${local && photoCount ? `<button class="btn small" data-action="download-photos" data-id="${esc(r.client_id)}" aria-label="${esc(t("download_photos"))}">${icon("download")}<span class="hide-sm">${esc(t("download_photos"))}</span></button>` : ""}
      ${local ? `<button class="btn small ghost" data-action="remove-local" data-id="${esc(r.client_id)}" aria-label="${esc(t("remove_local"))}">${icon("trash")}</button>` : ""}
      <button class="btn small primary" data-action="print">${icon("printer")}${esc(t("print"))}</button>
    </div>
    <article class="card report">
      <header class="report-head">
        <div>
          <div class="muted small">${esc(t("report"))}</div>
          <h1>${esc(r.checklist_title || r.checklist)}</h1>
          ${local ? `<span class="badge ${unsent ? "warn" : "ok"} no-print">${esc(unsent ? t("status_unsent") : t("status_sent"))}</span>` : ""}
        </div>
        <div class="report-counts">
          <span class="count ok"><strong>${r.counts?.ok ?? 0}</strong>${esc(t("summary_ok"))}</span>
          <span class="count bad"><strong>${r.counts?.bad ?? 0}</strong>${esc(t("summary_bad"))}</span>
          <span class="count na"><strong>${r.counts?.na ?? 0}</strong>${esc(t("summary_na"))}</span>
        </div>
      </header>
      <dl class="report-meta">
        ${head.map((f) => `<div><dt>${esc(f.label)}</dt><dd>${esc(f.type === "date" ? showDay(r.header?.[f.name]) : r.header?.[f.name] || "")}</dd></div>`).join("")}
        <div><dt>${esc(t("col_finished"))}</dt><dd>${esc(formatDate(r.finished_at, true))}</dd></div>
      </dl>
      ${(r.sections || []).map((s) => `<section class="report-section">
        <h2>${esc(s.title)}</h2>
        <ul class="report-items">${s.items.map((i) => `<li class="ri ${esc(i.answer)}">
          <span class="ri-answer ${esc(i.answer)}">${esc(answerLabel[i.answer] || "–")}</span>
          <div class="ri-body"><div>${esc(i.text)}</div>
            ${i.note ? `<div class="ri-note">${esc(i.note)}</div>` : ""}
            ${i.photos?.length ? `<div class="ri-photos" data-photos="${esc(JSON.stringify(i.photos))}">${local ? "" : `<span class="faint small">${esc(t("photos_elsewhere", { n: i.photos.length }))}</span>`}</div>` : ""}
          </div></li>`).join("")}</ul>
      </section>`).join("")}
      ${r.signature && r.signature.startsWith("data:image/png;base64,") ? `<div class="report-sign"><div class="muted small">${esc(t("signature"))}</div>
        <img src="${esc(r.signature)}" alt="${esc(t("signature"))}"><div class="small">${esc(r.header?.inspector || "")}</div></div>` : ""}
    </article>`;

  if (local) {
    for (const el of main.querySelectorAll("[data-photos]")) {
      const names = JSON.parse(el.dataset.photos);
      const urls = await Promise.all(names.map(photoUrl));
      el.innerHTML = urls.filter(Boolean).map((u) => `<img src="${esc(u)}" alt="">`).join("");
    }
  }
}

async function downloadPhotos(id) {
  const r = state.reports.find((x) => x.client_id === id);
  for (const name of (r?.sections || []).flatMap((s) => s.items).flatMap((i) => i.photos || [])) {
    const file = await sdk.local.file(name);
    if (file) download(name, file);
  }
}

async function removeLocal(id) {
  if (!(await confirmDialog(t("remove_local"), t("remove_local_confirm"), t("remove_local")))) return;
  const r = state.reports.find((x) => x.client_id === id);
  for (const name of (r?.sections || []).flatMap((s) => s.items).flatMap((i) => i.photos || [])) await sdk.local.remove(name);
  await sdk.local.remove(`report-${id}.json`);
  await sdk.local.remove(`unsent-${id}.json`);
  state.reports = state.reports.filter((x) => x.client_id !== id);
  state.unsent = state.unsent.filter((x) => x.client_id !== id);
  toast(t("removed"));
  location.hash = "#/";
}

// ─── screen: all inspections (editors) ──────────────────────────────────────

async function loadShared() {
  const rows = [];
  let after = null;
  do {
    const page = await sdk.table("inspections").list({ limit: 100, after });
    rows.push(...page.rows);
    after = page.next;
  } while (after);
  // A retry after a lost answer can send the same inspection twice: show it once.
  const seen = new Set();
  state.shared = rows.filter((r) => { const k = r.data.client_id || r.id; if (seen.has(k)) return false; seen.add(k); return true; });
}

function sharedRows() {
  const f = state.filters;
  const q = f.q.trim().toLowerCase();
  return state.shared.filter((r) => {
    const d = r.data;
    const day = d.header?.date || String(d.finished_at || "").slice(0, 10);
    if (f.checklist && d.checklist !== f.checklist) return false;
    if (f.failures && !d.failures) return false;
    if (f.from && day < f.from) return false;
    if (f.to && day > f.to) return false;
    return !q || Object.values(d.header || {}).join(" ").toLowerCase().includes(q);
  });
}

async function renderAll() {
  await loadShared();
  const f = state.filters;
  const opt = (v, cur, text) => `<option value="${esc(v)}"${v === cur ? " selected" : ""}>${esc(text)}</option>`;
  main.innerHTML = `
    <div class="page-head"><h1>${esc(t("all_title"))}</h1>
      <button class="btn" data-action="export">${icon("download")}${esc(t("export_csv"))}</button></div>
    <div class="filters">
      <div class="field"><label for="f-q">${esc(t("search"))}</label><input type="search" id="f-q" value="${esc(f.q)}" autocomplete="off"></div>
      <div class="field"><label for="f-checklist">${esc(t("filter_checklist"))}</label>
        <select id="f-checklist">${opt("", f.checklist, t("all_checklists"))}${checklists().map((c) => opt(c.key, f.checklist, c.title)).join("")}</select></div>
      <div class="field"><label for="f-from">${esc(t("from"))}</label><input type="date" id="f-from" value="${esc(f.from)}"></div>
      <div class="field"><label for="f-to">${esc(t("to"))}</label><input type="date" id="f-to" value="${esc(f.to)}"></div>
      <label class="choice"><input type="checkbox" id="f-failures"${f.failures ? " checked" : ""}> ${esc(t("only_failures"))}</label>
    </div>
    <p class="muted small" id="shown"></p>
    <div id="all-list"></div>`;
  renderAllList();
}

function renderAllList() {
  const rows = sharedRows();
  document.getElementById("shown").textContent = t("shown", { n: rows.length, total: state.shared.length });
  const box = document.getElementById("all-list");
  if (!state.shared.length) { box.innerHTML = `<div class="card flat empty">${esc(t("all_empty"))}</div>`; return; }
  const place = headerFields(null).find((f) => f.name === "place")?.label || "";
  const who = headerFields(null).find((f) => f.name === "inspector")?.label || "";
  box.innerHTML = `<div class="table-wrap"><table class="data all-table">
    <thead><tr><th>${esc(t("col_date"))}</th><th>${esc(t("col_checklist"))}</th><th>${esc(place)}</th><th>${esc(who)}</th><th class="num">${esc(t("col_failures"))}</th></tr></thead>
    <tbody>${rows.map((r) => {
      const d = r.data;
      return `<tr data-href="#/report/shared/${encodeURIComponent(r.id)}" tabindex="0">
        <td>${esc(showDay(d.header?.date))}</td>
        <td><a href="#/report/shared/${encodeURIComponent(r.id)}">${esc(d.checklist_title || d.checklist)}</a></td>
        <td class="wrap">${esc(d.header?.place || "")}</td>
        <td>${esc(d.header?.inspector || "")}</td>
        <td class="num">${d.failures ? `<span class="badge bad">${d.failures}</span>` : `<span class="badge ok">0</span>`}</td>
      </tr>`;
    }).join("")}</tbody></table></div>`;
}

function exportCsv() {
  const heads = headerFields(null);
  const cols = [t("col_checklist"), ...heads.map((f) => f.label), t("col_failures"), t("col_items"), t("col_failed"), t("col_finished")];
  const rows = sharedRows().map((r) => {
    const d = r.data;
    const failed = (d.sections || []).flatMap((s) => s.items).filter((i) => i.answer === "bad").map((i) => `${i.text}${i.note ? `: ${i.note}` : ""}`);
    const out = { [cols[0]]: d.checklist_title || d.checklist };
    for (const f of heads) out[f.label] = d.header?.[f.name] ?? "";
    Object.assign(out, { [t("col_failures")]: d.failures || 0, [t("col_items")]: d.counts?.total ?? "", [t("col_failed")]: failed.join(" | "), [t("col_finished")]: d.finished_at || "" });
    return out;
  });
  download(`inspections-${today()}.csv`, "﻿" + toCsv(rows, cols), "text/csv;charset=utf-8");
}

// ─── events ─────────────────────────────────────────────────────────────────

async function onClick(e) {
  const row = e.target.closest("tr[data-href]");
  if (row && !e.target.closest("a")) { location.hash = row.dataset.href; return; }
  const el = e.target.closest("[data-action]");
  if (!el) return;
  try {
    switch (el.dataset.action) {
      case "start": el.disabled = true; return await startInspection(el.dataset.key);
      case "discard": return await discardDraft(el.dataset.id);
      case "send-now": return await sendUnsent(true);
      case "add-note": {
        const box = el.closest(".check-item").querySelector(".ci-note");
        box.hidden = false;
        return box.querySelector("textarea").focus();
      }
      case "photo-remove": return await removePhoto(el.dataset.id, el.dataset.name);
      case "sig-clear": state.draft.signature = []; drawSignature(); return saveDraftSoon();
      case "next-open": return nextOpen();
      case "finish": return await finish(el);
      case "print": return window.print();
      case "download-photos": return await downloadPhotos(el.dataset.id);
      case "remove-local": return await removeLocal(el.dataset.id);
      case "export": return exportCsv();
    }
  } catch (err) {
    el.disabled = false;
    showError(err);
  }
}

function onInput(e) {
  const el = e.target;
  if (el.dataset.note && state.draft) {
    state.draft.notes[el.dataset.note] = el.value;
    if (!el.value) delete state.draft.notes[el.dataset.note];
    const box = el.closest(".check-item");
    if (el.value.trim()) { box.classList.remove("needs"); box.querySelector(".item-error").hidden = true; }
    return saveDraftSoon();
  }
  if (el.dataset.header && state.draft) {
    state.draft.header[el.dataset.header] = el.value;
    el.removeAttribute("aria-invalid");
    el.classList.remove("needs");
    return saveDraftSoon();
  }
  if (el.id === "f-q") { state.filters.q = el.value; renderAllList(); }
}

function onChange(e) {
  const el = e.target;
  if (el.dataset.answer) return setAnswer(el.dataset.answer, el.value);
  if (el.dataset.photo && el.files.length) {
    const files = [...el.files];
    el.value = "";
    return addPhotos(el.dataset.photo, files).catch(showError);
  }
  const filters = { "f-checklist": "checklist", "f-from": "from", "f-to": "to" };
  if (filters[el.id]) { state.filters[filters[el.id]] = el.value; renderAllList(); }
  if (el.id === "f-failures") { state.filters.failures = el.checked; renderAllList(); }
}

main.addEventListener("keydown", (e) => {
  const row = e.target.closest?.("tr[data-href]");
  if (row && e.key === "Enter") location.hash = row.dataset.href;
});

// ─── a yes/no dialog ────────────────────────────────────────────────────────

function confirmDialog(title, text, yes) {
  return new Promise((resolve) => {
    const form = document.getElementById("dialog-form");
    document.getElementById("dialog-title").textContent = title;
    document.getElementById("dialog-body").innerHTML = `<p>${esc(text)}</p>`;
    document.getElementById("dialog-cancel").textContent = t("cancel");
    const button = document.getElementById("dialog-submit");
    button.textContent = yes;
    button.className = "btn danger-fill";
    const onSubmitEvent = (e) => { e.preventDefault(); finish(true); };
    const onClickEvent = (e) => { if (e.target.closest("[data-close]")) dialog.close(); };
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
    button.focus();
  });
}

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
