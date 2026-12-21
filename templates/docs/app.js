// Docs: a word processor. A list of documents, a rich-text editor with autosave, import
// (.docx, .md, .txt, .html), export (.html, .md, .txt, print/PDF) and AI help.
// Documents live in shared tables (storage "shared") or in this browser (storage "local").

import { loadSdk } from "./lib/sdk-loader.js";
import { applyBrand } from "./lib/brand.js";
import { esc, toast, showError, formatDate, download } from "./lib/ui.js";
import { sanitizeHtml, mdToHtml, textToHtml, htmlToMd, safeHref } from "./convert.js";

const sdk = await loadSdk();
const settings = await sdk.settings();
applyBrand(settings);
const config = settings.config || {};
const T = { ...DEFAULT_TEXTS(), ...(config.texts || {}) };
const SHARED = config.storage !== "local";
const PART_BYTES = 56 * 1024;                     // one row holds 64 KB; a document is split into parts of this size
const MAX_DOC_BYTES = (config.max_doc_kb || 2048) * 1024;
const $ = (s) => document.querySelector(s);

function DEFAULT_TEXTS() {
  return {
    documents: "Documents", new_document: "New document", untitled: "Untitled document", placeholder: "Start writing…",
    empty: "No documents yet. Start a new one or import a file.", no_match: "No document has that title.",
    saved: "Saved", saving: "Saving…", unsaved: "Not saved yet",
    read_only: "Only the person who wrote this document can change it. Make a copy to edit your own.",
    changed_elsewhere: "This document was changed somewhere else since you opened it.",
    sign_in: "Sign in to see the documents.",
    about: ["Headings, lists, checklists, tables, pictures", "Saves by itself as you type", "Word and Markdown import, PDF export", "AI help with your text"],
    local_note: "Your documents stay in this browser on this device. Download a copy now and then as a backup.",
    shared_note: "Documents are shared with everybody who is signed in to this app.",
    too_big: "This document is too big ({size} KB; at most {limit} KB). Make the pictures smaller or split it into two documents.",
    ai_demo: "AI help works when the app runs on its platform, not in demo mode.",
    ai_temporary: "AI help comes with a paid plan. Sign up free to keep this copy, then upgrade to use it.",
    ai_off: "AI help is switched off for this app.",
  };
}
const fill = (text, vars) => text.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? "");
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2)).replace(/-/g, "").slice(0, 12);
const bytes = (s) => new Blob([s]).size;
for (const [sel, key] of [["#listTitle", "documents"], ["#newLabel", "new_document"]]) $(sel).textContent = T[key];

// ─── the editor (Quill) ────────────────────────────────────────────────────

const Delta = Quill.import("delta");
const quill = new Quill("#editor", {
  theme: "snow",
  placeholder: T.placeholder,
  modules: {
    toolbar: {
      container: "#toolbar",
      handlers: {
        undo: () => quill.history.undo(),
        redo: () => quill.history.redo(),
        image: () => { $("#imagePick").value = ""; $("#imagePick").click(); },
        "table-menu": () => toggleTableMenu(),
      },
    },
    history: { delay: 700, maxStack: 300, userOnly: true },
    table: true,
    uploader: { handler: (range, files) => insertImages(range, files) },
    keyboard: { bindings: keyBindings() },
  },
});
// pictures pasted as HTML: only pictures inside the document itself, never a remote address
quill.clipboard.addMatcher("IMG", (node, delta) => (/^data:image\//.test(node.getAttribute("src") || "") ? delta : new Delta()));
quill.clipboard.addMatcher(Node.ELEMENT_NODE, (node, delta) => {
  delta.ops.forEach((op) => { if (op.attributes?.link && !safeHref(op.attributes.link)) delete op.attributes.link; });
  return delta;
});

function keyBindings() {
  const fmt = (name, value) => function () { const f = this.quill.getFormat(); this.quill.format(name, f[name] === value ? false : value, "user"); };
  return {
    h1: { key: "1", shortKey: true, altKey: true, handler: fmt("header", 1) },
    h2: { key: "2", shortKey: true, altKey: true, handler: fmt("header", 2) },
    h3: { key: "3", shortKey: true, altKey: true, handler: fmt("header", 3) },
    normal: { key: "0", shortKey: true, altKey: true, handler() { this.quill.format("header", false, "user"); } },
    ordered: { key: "7", shortKey: true, shiftKey: true, handler: fmt("list", "ordered") },
    bullet: { key: "8", shortKey: true, shiftKey: true, handler: fmt("list", "bullet") },
    check: { key: "9", shortKey: true, shiftKey: true, handler() { const f = this.quill.getFormat(); this.quill.format("list", f.list === "checked" || f.list === "unchecked" ? false : "unchecked", "user"); } },
    strike: { key: "X", shortKey: true, shiftKey: true, handler: fmt("strike", true) },
    code: { key: "E", shortKey: true, handler: fmt("code", true) },
    link: { key: "K", shortKey: true, handler() { quill.getModule("toolbar").handlers.link.call(quill.getModule("toolbar"), !quill.getFormat().link); } },
    save: { key: "S", shortKey: true, handler() { saveNow(); } },
    print: { key: "P", shortKey: true, handler() { printDoc(); } },
  };
}

// ─── state ─────────────────────────────────────────────────────────────────

let docs = [];             // the list: [{id, title, updated, author, mine}]
let current = null;        // the open document: {id, title, updated, mine, readOnly, parts}
let dirty = false;
let info = null;           // shared table rights

// ─── storage: shared tables or files in this browser ───────────────────────

class Conflict extends Error {}
class TooBig extends Error {}

const sharedStore = {
  docs: () => sdk.table("docs"),
  parts: () => sdk.table("doc_parts"),
  async list() {
    const out = [];
    let after = null;
    do {
      const page = await this.docs().list({ limit: 100, after });
      for (const r of page.rows) out.push({ id: r.id, title: r.data.title, updated: r.updated, author: r.author, mine: r.mine });
      after = page.next;
    } while (after);
    return out;
  },
  async load(id, retry = true) {
    const row = await this.docs().get(id);
    let html = row.data.html || "";
    if (Array.isArray(row.data.parts) && row.data.parts.length) {
      try {
        const parts = [];
        for (const pid of row.data.parts) parts.push((await this.parts().get(pid)).data.html || "");
        html = parts.join("");
      } catch (err) {
        if (err.status === 404 && retry) return this.load(id, false);   // saved somewhere else in this moment: read again
        throw err;
      }
    }
    return { id, title: row.data.title, html, updated: row.updated, mine: row.mine, parts: row.data.parts || [] };
  },
  // a document bigger than one row is split: the parts are written first, then the document row
  // points at them, then the old parts are removed (so a reader never sees half a document)
  async save(doc, html, { force = false } = {}) {
    if (!force && doc.updated) {
      const now = await this.docs().get(doc.id);
      if (now.updated !== doc.updated) throw new Conflict(T.changed_elsewhere);
    }
    const old = doc.parts || [];
    let data;
    if (bytes(JSON.stringify({ title: doc.title, html })) <= PART_BYTES) data = { title: doc.title, html, parts: null };
    else {
      const ids = [];
      for (const chunk of splitHtml(html, PART_BYTES)) ids.push((await this.parts().add({ doc: doc.id, html: chunk })).id);
      data = { title: doc.title, html: "", parts: ids };
    }
    const row = await this.docs().update(doc.id, data);
    for (const pid of old) await this.parts().remove(pid).catch(() => {});
    doc.parts = data.parts || [];
    doc.updated = row.updated;
  },
  async create(title, html) {
    if (bytes(JSON.stringify({ title, html })) <= PART_BYTES) return (await this.docs().add({ title, html })).id;
    const row = await this.docs().add({ title, html: "" });
    const doc = { id: row.id, title, updated: null, parts: [] };
    await this.save(doc, html, { force: true });
    return doc.id;
  },
  async remove(id) {
    const row = await this.docs().get(id).catch(() => null);
    for (const pid of row?.data.parts || []) await this.parts().remove(pid).catch(() => {});
    await this.docs().remove(id);
  },
  async changedSince(doc) { const now = await this.docs().get(doc.id); return now.updated !== doc.updated; },
};

const localStore = {
  file: (id) => `doc-${id}.json`,
  async list() {
    const out = [];
    for (const f of await sdk.local.list()) {
      if (!/^doc-.+\.json$/.test(f.name)) continue;
      try {
        const d = JSON.parse(await (await sdk.local.file(f.name)).text());
        out.push({ id: d.id, title: d.title, updated: d.updated, mine: true });
      } catch { /* a broken file is skipped */ }
    }
    return out;
  },
  async load(id) {
    const f = await sdk.local.file(this.file(id));
    if (!f) throw new Error("That document is gone.");
    const d = JSON.parse(await f.text());
    return { id, title: d.title, html: d.html || "", updated: d.updated, created: d.created, mine: true };
  },
  async save(doc, html) {
    const updated = new Date().toISOString();
    await sdk.local.save(this.file(doc.id), JSON.stringify({ format: "docs/1", id: doc.id, title: doc.title, html, created: doc.created || updated, updated }));
    doc.updated = updated;
  },
  async create(title, html) {
    const doc = { id: uid(), title };
    await this.save(doc, html);
    return doc.id;
  },
  async remove(id) { await sdk.local.remove(this.file(id)); },
  async changedSince() { return false; },
};
const store = SHARED ? sharedStore : localStore;

/** HTML cut into pieces of at most `max` bytes (as JSON), between characters, never inside a character */
function splitHtml(html, max) {
  const out = [];
  let i = 0;
  while (i < html.length) {
    let len = Math.min(html.length - i, max - 64);
    while (len > 1 && bytes(JSON.stringify(html.slice(i, i + len))) > max - 32) len = Math.floor(len * 0.9);
    if (/[\uD800-\uDBFF]/.test(html[i + len - 1] || "")) len--;   // keep emoji pairs together
    out.push(html.slice(i, i + len));
    i += len;
  }
  return out;
}

// ─── the document list ─────────────────────────────────────────────────────

const ICON = {
  doc: `<svg viewBox="0 0 20 20"><path d="M5.5 2.5h6l3.5 3.5v11.5h-9.5z M11.5 2.5V6h3.5 M8 10h5M8 13h5"/></svg>`,
  rename: `<svg viewBox="0 0 20 20"><path d="M4 16h3l8.5-8.5-3-3L4 13z"/></svg>`,
  copy: `<svg viewBox="0 0 20 20"><rect x="7" y="7" width="10" height="10" rx="2"/><path d="M13 7V4.5A1.5 1.5 0 0 0 11.5 3h-7A1.5 1.5 0 0 0 3 4.5v7A1.5 1.5 0 0 0 4.5 13H7"/></svg>`,
  trash: `<svg viewBox="0 0 20 20"><path d="M4 6h12M8 6V4h4v2M6 6l1 11h6l1-11"/></svg>`,
};
const isEditor = () => SHARED && info?.can.read && info?.can.change;
const mayChange = (d) => !SHARED || d.mine || info?.can.change;

async function showList() {
  if (current) await closeDoc();
  setView("list");
  $("#storageNote").textContent = SHARED ? T.shared_note : T.local_note;
  $("#docList").innerHTML = `<p class="empty">…</p>`;
  try { docs = await store.list(); } catch (err) { showError(err); docs = []; }
  docs.sort((a, b) => String(b.updated).localeCompare(String(a.updated)));
  renderList();
}
function renderList() {
  const q = $("#search").value.trim().toLowerCase();
  const rows = docs.filter((d) => !q || String(d.title || "").toLowerCase().includes(q));
  if (!rows.length) { $("#docList").innerHTML = `<p class="empty">${esc(q ? T.no_match : T.empty)}</p>`; return; }
  const who = isEditor();
  $("#docList").innerHTML = `
    <div class="doc-row head" aria-hidden="true"><span>Title</span><span>Last changed</span>${who ? "<span>By</span>" : ""}<span></span></div>
    ${rows.map((d) => `
    <div class="doc-row${who ? " with-author" : ""}" data-id="${esc(d.id)}">
      <a class="doc-open" href="#/doc/${encodeURIComponent(d.id)}"><span class="ico">${ICON.doc}</span><span class="t">${esc(d.title || T.untitled)}</span></a>
      <span class="when">${esc(formatDate(d.updated, true))}</span>
      ${who ? `<span class="who">${esc(d.author || "")}</span>` : ""}
      <span class="acts">
        ${mayChange(d) ? `<button type="button" data-a="rename" title="Rename" aria-label="Rename ${esc(d.title)}">${ICON.rename}</button>` : ""}
        ${canAdd() ? `<button type="button" data-a="dup" title="Make a copy" aria-label="Copy ${esc(d.title)}">${ICON.copy}</button>` : ""}
        ${mayChange(d) ? `<button type="button" data-a="delete" class="danger" title="Delete" aria-label="Delete ${esc(d.title)}">${ICON.trash}</button>` : ""}
      </span>
    </div>`).join("")}`;
}
$("#search").addEventListener("input", renderList);
$("#docList").addEventListener("click", async (e) => {
  const act = e.target.closest("[data-a]")?.dataset.a;
  if (!act) return;
  const id = e.target.closest(".doc-row").dataset.id;
  const d = docs.find((x) => x.id === id);
  try {
    if (act === "rename") {
      const title = await ask({ title: "Rename document", label: "Title", value: d.title, ok: "Rename" });
      if (!title?.trim()) return;
      const doc = await store.load(id);
      doc.title = title.trim().slice(0, 200);
      await store.save(doc, doc.html, { force: true });
    }
    if (act === "dup") {
      const doc = await store.load(id);
      await store.create(`${doc.title} (copy)`, doc.html);
    }
    if (act === "delete") {
      if (!(await confirmBox({ title: `Delete “${d.title || T.untitled}”?`, text: "It is gone for good.", ok: "Delete", danger: true }))) return;
      await store.remove(id);
      toast("Deleted.");
    }
    await showList();
  } catch (err) { showError(err); }
});
const canAdd = () => !SHARED || !!info?.can.add;
$("#newBtn").addEventListener("click", () => newDoc());
$("#importBtn").addEventListener("click", () => pickImport());

async function newDoc(title = T.untitled, html = "") {
  try {
    if (!canAdd()) { toast("Please sign in first.", "bad"); return; }
    const id = await store.create(title, html);
    location.hash = `#/doc/${encodeURIComponent(id)}`;
    if (!html) setTimeout(() => { $("#docTitle").focus(); $("#docTitle").select(); }, 150);
  } catch (err) { if (err instanceof TooBig) toast(err.message, "bad"); else showError(err); }
}

// ─── opening, editing and saving a document ────────────────────────────────

function setView(view) {
  $("#listView").hidden = view !== "list";
  $("#editorView").hidden = view !== "editor";
  for (const el of document.querySelectorAll(".editor-only")) el.hidden = view !== "editor";
  document.body.dataset.view = view;
}

/** Stored HTML -> the editor, through the sanitiser and the editor's own reader */
function setHtml(html) {
  const delta = quill.clipboard.convert({ html: sanitizeHtml(html), text: "" });
  quill.setContents(delta, "silent");
  quill.history.clear();
}
const getHtml = () => quill.getLength() <= 1 ? "" : quill.root.innerHTML;

async function openDoc(id) {
  if (current?.id === id) return;
  if (current) await closeDoc();
  setView("editor");
  quill.disable();
  setSaveState("");
  try {
    const doc = await store.load(id);
    current = doc;
    current.readOnly = !mayChange(doc);
    $("#docTitle").value = doc.title || T.untitled;
    $("#docTitle").readOnly = current.readOnly;
    document.title = `${doc.title || T.untitled} · ${config.title || "Docs"}`;
    setHtml(doc.html);
    dirty = false;
    hideBanner();
    if (current.readOnly) {
      showBanner(`<span class="grow">${esc(T.read_only)}</span>${canAdd() ? `<button type="button" class="btn small primary" data-b="copy">Make a copy</button>` : ""}`, "info");
      setSaveState("");
    } else {
      quill.enable();
      setSaveState(T.saved);
      setTimeout(() => quill.focus(), 0);
    }
    $("#toolbar").hidden = current.readOnly;
    const menu = $("#fileBtn").nextElementSibling;
    for (const act of ["new", "duplicate", "import"]) menu.querySelector(`[data-act=${act}]`).disabled = !canAdd();
    menu.querySelector("[data-act=delete]").disabled = current.readOnly;
    updateWordCount();
    $("#pageScroll").scrollTop = 0;
  } catch (err) {
    showError(err);
    location.hash = "";
  }
}

async function closeDoc() {
  if (dirty) await saveNow();
  current = null;
  dirty = false;
  document.title = config.title || "Docs";
}

let saveTimer = 0, saving = null, conflict = false;
quill.on("text-change", (_d, _o, source) => {
  updateWordCount();
  if (!current || current.readOnly || source === "silent") return;
  dirty = true;
  setSaveState(T.unsaved, "busy");
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, (config.autosave_seconds ?? 1.5) * 1000);
});
$("#docTitle").addEventListener("input", () => {
  if (!current || current.readOnly) return;
  current.title = $("#docTitle").value.trim().slice(0, 200) || T.untitled;
  current.titleSet = true;
  document.title = `${current.title} · ${config.title || "Docs"}`;
  dirty = true;
  setSaveState(T.unsaved, "busy");
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, (config.autosave_seconds ?? 1.5) * 1000);
});
$("#docTitle").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); quill.focus(); } });

async function saveNow({ force = false } = {}) {
  clearTimeout(saveTimer);
  if (!current || current.readOnly || (conflict && !force)) return;
  if (saving) await saving;
  if (!dirty && !force) return;
  const doc = current;
  // an untitled document is named after its first line
  if ((!doc.title || doc.title === T.untitled) && !doc.titleSet) {
    const first = quill.getText().split("\n").find((l) => l.trim());
    if (first) { doc.title = first.trim().slice(0, 80); $("#docTitle").value = doc.title; }
  }
  const html = getHtml();
  const size = bytes(html);
  if (size > MAX_DOC_BYTES) {
    setSaveState(T.unsaved, "bad");
    showBanner(esc(fill(T.too_big, { size: Math.ceil(size / 1024), limit: Math.floor(MAX_DOC_BYTES / 1024) })), "bad");
    return;
  }
  setSaveState(T.saving, "busy");
  dirty = false;
  saving = (async () => {
    try {
      await store.save(doc, html, { force });
      if (doc === current) { setSaveState(dirty ? T.unsaved : T.saved, dirty ? "busy" : ""); if (!conflict) hideBanner(); }
    } catch (err) {
      dirty = true;
      setSaveState(T.unsaved, "bad");
      if (err instanceof Conflict) showConflict();
      else showError(err);
    }
  })();
  await saving;
  saving = null;
}
function setSaveState(text, kind = "") { const el = $("#saveState"); el.textContent = text; el.className = `save-state editor-only ${kind}`; }

function showConflict() {
  conflict = true;
  showBanner(`<span class="grow">${esc(T.changed_elsewhere)}</span>
    <button type="button" class="btn small" data-b="theirs">Load their version</button>
    ${canAdd() ? `<button type="button" class="btn small" data-b="copy-mine">Save mine as a copy</button>` : ""}
    <button type="button" class="btn small primary" data-b="mine">Keep mine</button>`, "");
}
function showBanner(html, cls = "") { const b = $("#banner"); b.className = `banner ${cls}`; b.innerHTML = html; b.hidden = false; }
function hideBanner() { $("#banner").hidden = true; }
$("#banner").addEventListener("click", async (e) => {
  const a = e.target.closest("[data-b]")?.dataset.b;
  if (!a) return;
  try {
    if (a === "theirs") { conflict = false; dirty = false; const id = current.id; current = null; await openDoc(id); }
    if (a === "mine") { conflict = false; hideBanner(); await saveNow({ force: true }); }
    if (a === "copy-mine") {
      const html = getHtml(), title = `${current.title} (my version)`;
      conflict = false; dirty = false; current = null;
      await newDoc(title, html);
    }
    if (a === "copy") await newDoc(`${current.title} (copy)`, getHtml());
  } catch (err) { showError(err); }
});

// coming back to the tab: has somebody else saved meanwhile?
document.addEventListener("visibilitychange", async () => {
  if (document.visibilityState !== "visible" || !current || !SHARED || conflict) return;
  try {
    if (!(await store.changedSince(current))) return;
    if (!dirty) { const id = current.id; current = null; await openDoc(id); toast("Updated to the latest version."); }
    else showConflict();
  } catch { /* offline: try again on save */ }
});
window.addEventListener("beforeunload", (e) => { if (dirty) { saveNow(); e.preventDefault(); e.returnValue = ""; } });

function updateWordCount() {
  const text = quill.getText().trim();
  const words = text ? text.split(/\s+/).length : 0;
  $("#wordCount").textContent = `${words.toLocaleString()} ${words === 1 ? "word" : "words"}`;
}

// ─── pictures: made smaller and kept inside the document ───────────────────

const MAX_PX = config.image_max_px || 1400;
const MAX_IMG_BYTES = (config.image_max_kb || 350) * 1024;

async function shrinkImage(blob) {
  const bitmap = await createImageBitmap(blob);
  let scale = Math.min(1, MAX_PX / Math.max(bitmap.width, bitmap.height));
  const keepPng = blob.type === "image/png" && blob.size <= MAX_IMG_BYTES && scale === 1;
  if (keepPng || (blob.type === "image/gif" && blob.size <= MAX_IMG_BYTES)) return toDataUrl(blob);
  for (let attempt = 0; attempt < 6; attempt++) {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";                         // transparent parts become white in a JPEG
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const out = await new Promise((r) => canvas.toBlob(r, "image/jpeg", 0.84 - attempt * 0.06));
    if (out && out.size <= MAX_IMG_BYTES) return toDataUrl(out);
    scale *= 0.75;
  }
  throw new Error("That picture is too big, even made smaller.");
}
const toDataUrl = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(r.result);
  r.onerror = () => reject(new Error("The picture could not be read."));
  r.readAsDataURL(blob);
});

async function insertImages(range, files) {
  if (!current || current.readOnly) return;
  let index = range?.index ?? quill.getLength() - 1;
  for (const file of files) {
    if (!file.type.startsWith("image/")) continue;
    try {
      const url = await shrinkImage(file);
      quill.insertEmbed(index, "image", url, "user");
      index++;
    } catch (err) { showError(err); }
  }
  quill.setSelection(index, 0, "user");
}
$("#imagePick").addEventListener("change", (e) => insertImages(quill.getSelection(true), [...e.target.files]));

// big pictures inside imported files are made smaller too
async function shrinkImagesIn(html) {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
  for (const img of doc.querySelectorAll("img[src^='data:']")) {
    try {
      const blob = await (await fetch(img.getAttribute("src"))).blob();
      if (blob.size > MAX_IMG_BYTES || blob.type === "image/bmp" || blob.type === "image/tiff") img.setAttribute("src", await shrinkImage(blob));
    } catch { img.remove(); }
  }
  return doc.body.innerHTML;
}

// on a phone the toolbar scrolls sideways, which would cut off its drop-downs: they are placed on the page instead
const narrow = matchMedia("(max-width: 760px)");
$("#toolbar").addEventListener("click", (e) => {
  const label = e.target.closest(".ql-picker-label");
  const opts = label?.parentElement.querySelector(".ql-picker-options");
  if (!opts) return;
  if (!narrow.matches) { opts.style.left = opts.style.top = ""; return; }
  const r = label.getBoundingClientRect();
  opts.style.left = Math.max(8, Math.min(r.left, innerWidth - opts.offsetWidth - 8)) + "px";
  opts.style.top = r.bottom + 4 + "px";
});

// ─── tables ────────────────────────────────────────────────────────────────

const tableMenu = $("#tableMenu");
function toggleTableMenu() {
  if (!tableMenu.hidden) { tableMenu.hidden = true; return; }
  const range = quill.getSelection(true);
  const [cell] = range ? quill.getModule("table").getTable(range) : [];
  for (const b of tableMenu.querySelectorAll("[data-in-table]")) b.disabled = !cell;
  tableMenu.querySelector("[data-table=insert]").disabled = !!cell;
  const btn = $(".ql-table-menu").getBoundingClientRect();
  tableMenu.hidden = false;
  tableMenu.style.left = Math.max(8, Math.min(btn.left, innerWidth - tableMenu.offsetWidth - 8)) + "px";
  tableMenu.style.top = btn.bottom + 6 + "px";
  tableMenu.querySelector("button:not(:disabled)")?.focus();
}
tableMenu.addEventListener("click", (e) => {
  const a = e.target.closest("[data-table]")?.dataset.table;
  if (!a) return;
  tableMenu.hidden = true;
  const t = quill.getModule("table");
  quill.focus();
  ({ insert: () => t.insertTable(3, 3), rowAbove: () => t.insertRowAbove(), rowBelow: () => t.insertRowBelow(), colLeft: () => t.insertColumnLeft(),
     colRight: () => t.insertColumnRight(), delRow: () => t.deleteRow(), delCol: () => t.deleteColumn(), delTable: () => t.deleteTable() })[a]();
});
tableMenu.addEventListener("keydown", (e) => { if (e.key === "Escape") { tableMenu.hidden = true; quill.focus(); } });
document.addEventListener("pointerdown", (e) => { if (!tableMenu.hidden && !e.target.closest("#tableMenu, .ql-table-menu")) tableMenu.hidden = true; });

// ─── menus in the header ───────────────────────────────────────────────────

function wireMenu(button) {
  const pop = button.nextElementSibling;
  const set = (open) => { pop.hidden = !open; button.setAttribute("aria-expanded", String(open)); if (open) (pop.querySelector("button:not(:disabled)") || pop).focus?.(); };
  button.addEventListener("click", () => { const open = pop.hidden; closeMenus(); if (open) { button.dispatchEvent(new Event("menuopen")); set(true); } });
  pop.addEventListener("keydown", (e) => {
    const items = [...pop.querySelectorAll("button:not(:disabled)")];
    const i = items.indexOf(document.activeElement);
    if (e.key === "Escape") { set(false); button.focus(); }
    if (e.key === "ArrowDown" && items.length) { e.preventDefault(); items[(i + 1) % items.length].focus(); }
    if (e.key === "ArrowUp" && items.length) { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
  });
  pop.addEventListener("click", (e) => { if (e.target.closest("button")) set(false); });
}
function closeMenus() {
  for (const pop of document.querySelectorAll(".menu .menu-pop")) { pop.hidden = true; pop.previousElementSibling.setAttribute("aria-expanded", "false"); }
}
document.addEventListener("pointerdown", (e) => { if (!e.target.closest(".menu")) closeMenus(); });
wireMenu($("#fileBtn"));
wireMenu($("#aiBtn"));

$("#fileBtn").nextElementSibling.addEventListener("click", async (e) => {
  const act = e.target.closest("[data-act]")?.dataset.act;
  if (!act || !current) return;
  const title = current.title || T.untitled;
  try {
    if (act === "new") await newDoc();
    if (act === "duplicate") await newDoc(`${title} (copy)`, getHtml());
    if (act === "import") pickImport();
    if (act === "html") download(`${fileName(title)}.html`, exportHtml(title), "text/html");
    if (act === "md") download(`${fileName(title)}.md`, htmlToMd(semanticHtml()), "text/markdown");
    if (act === "txt") download(`${fileName(title)}.txt`, quill.getText(), "text/plain");
    if (act === "print") printDoc();
    if (act === "shortcuts") showShortcuts();
    if (act === "delete") {
      if (current.readOnly) { toast(T.read_only); return; }
      if (!(await confirmBox({ title: `Delete “${title}”?`, text: "It is gone for good.", ok: "Delete", danger: true }))) return;
      const id = current.id;
      dirty = false; current = null;
      await store.remove(id);
      toast("Deleted.");
      location.hash = "";
    }
  } catch (err) { showError(err); }
});
const fileName = (s) => String(s).replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 100) || "document";
$("#backBtn").addEventListener("click", () => { location.hash = ""; });

// ─── export ────────────────────────────────────────────────────────────────

/** Clean HTML of the document (lists as ul/ol, checklists with boxes), for export and printing */
function semanticHtml() {
  const doc = new DOMParser().parseFromString(`<body>${quill.getSemanticHTML()}</body>`, "text/html");
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!n.parentElement.closest("pre")) n.textContent = n.textContent.replace(/ (?! )/g, " ");
  }
  for (const li of doc.querySelectorAll("li[data-list=checked], li[data-list=unchecked]")) {
    const box = doc.createElement("input");
    box.type = "checkbox"; box.disabled = true; box.checked = li.dataset.list === "checked";
    li.prepend(box, " ");
    li.parentElement.classList.add("checklist");
  }
  for (const el of doc.querySelectorAll("[contenteditable], [spellcheck]")) { el.removeAttribute("contenteditable"); el.removeAttribute("spellcheck"); }
  return doc.body.innerHTML;
}
const EXPORT_CSS = `body{font:16px/1.65 Georgia,"Times New Roman",serif;color:#1a1a1a;max-width:46rem;margin:2.5rem auto;padding:0 1.25rem}
h1,h2,h3{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;line-height:1.25}img{max-width:100%;height:auto}
blockquote{border-left:3px solid #ccc;margin:1rem 0;padding:.2rem 1rem;color:#555}pre{background:#f4f4f4;padding:.8rem 1rem;border-radius:6px;overflow:auto}
code{background:#f4f4f4;padding:.1rem .3rem;border-radius:4px;font-size:.92em}table{border-collapse:collapse;width:100%;margin:1rem 0}
td,th{border:1px solid #ccc;padding:.4rem .6rem;vertical-align:top}ul.checklist{list-style:none;padding-left:.4rem}
.ql-align-center{text-align:center}.ql-align-right{text-align:right}.ql-align-justify{text-align:justify}`;
// the title as a heading, unless the document already starts with it
const titleHeading = (title) => (quill.getText().split("\n").find((l) => l.trim())?.trim() === title.trim() ? "" : title);
function exportHtml(title) {
  const heading = titleHeading(title);
  return `<!doctype html>\n<html lang="${esc(document.documentElement.lang || "en")}">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n` +
    `<title>${esc(title)}</title>\n<style>${EXPORT_CSS}</style>\n</head>\n<body>\n${heading ? `<h1>${esc(heading)}</h1>\n` : ""}${semanticHtml()}\n</body>\n</html>\n`;
}
function printDoc() {
  if (!current) return;
  const before = document.title;
  document.title = current.title || T.untitled;          // the suggested PDF file name
  window.print();
  document.title = before;
}
window.addEventListener("beforeprint", () => { $("#printTitle").textContent = current ? titleHeading(current.title || T.untitled) : ""; });

// ─── import ────────────────────────────────────────────────────────────────

function pickImport() { const p = $("#importPick"); p.value = ""; p.click(); }
$("#importPick").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (file) await importFile(file);
});

let mammothPromise = null;
function loadMammoth() {
  if (globalThis.mammoth) return Promise.resolve(globalThis.mammoth);
  mammothPromise ??= new Promise((resolve, reject) => {
    const s = Object.assign(document.createElement("script"), { src: "lib/mammoth.browser.min.js" });
    s.onload = () => resolve(globalThis.mammoth);
    s.onerror = () => { mammothPromise = null; reject(new Error("The .docx reader could not be loaded.")); };
    document.head.append(s);
  });
  return mammothPromise;
}

async function importFile(file) {
  const name = file.name.replace(/\.[^.]+$/, "").slice(0, 120) || T.untitled;
  try {
    let html;
    if (/\.docx$/i.test(file.name)) {
      toast("Reading the .docx file…");
      const mammoth = await loadMammoth();
      const result = await mammoth.convertToHtml({ arrayBuffer: await file.arrayBuffer() });
      html = result.value;
    } else if (/\.(md|markdown)$/i.test(file.name)) html = mdToHtml(await file.text());
    else if (/\.html?$/i.test(file.name)) html = await file.text();
    else if (/\.txt$/i.test(file.name)) html = textToHtml(await file.text());
    else { toast("Pick a .docx, .md, .txt or .html file.", "bad"); return; }
    html = await shrinkImagesIn(sanitizeHtml(html));
    // through the editor once, so only what it understands is kept
    const delta = quill.clipboard.convert({ html, text: "" });
    const scratch = new Quill(document.createElement("div"), { modules: { table: true } });
    scratch.setContents(delta, "silent");
    await newDoc(name, scratch.root.innerHTML);
    toast(`“${file.name}” imported.`);
  } catch (err) { showError(err); }
}

// ─── AI help ───────────────────────────────────────────────────────────────

const AI_ON = config.ai !== false;
const AI_READY = AI_ON && !sdk.demo;
const PROMPTS = {
  summarise: "Summarise the following text. Use a few short paragraphs or bullet points and the same language as the text.",
  shorter: "Rewrite the following text so it is about half as long. Keep the meaning, the tone and the language.",
  grammar: "Correct the spelling, grammar and punctuation of the following text. Change nothing else and keep the language.",
  translate: "Translate the following text into {language}. Keep the structure (headings, lists, emphasis).",
  ...(config.ai_prompts || {}),
};
const languages = config.languages || ["English", "German", "French", "Spanish", "Italian", "Dutch"];
$("#aiLanguages").innerHTML = languages.map((l) => `<button type="button" role="menuitem" data-ai="translate" data-lang="${esc(l)}">${esc(l)}</button>`).join("");
if (!AI_READY) {
  // A try-out copy on the platform (sdk.temporary) has AI once it is kept on a paid plan: say that,
  // not "demo mode", so nobody thinks the app has no AI
  $("#aiNote").textContent = !AI_ON ? T.ai_off : sdk.temporary ? T.ai_temporary : T.ai_demo;
  $("#aiNote").hidden = false;
  for (const b of $("#aiMenu").querySelectorAll("button")) b.disabled = true;
  $("#aiBtn").classList.add("muted-btn");
}
if (!AI_ON) $("#aiBtn").closest(".menu").classList.add("ai-off");

let aiRange = null, aiAnswer = "";
$("#aiBtn").addEventListener("menuopen", () => {
  const r = quill.getSelection();
  aiRange = r && r.length ? { index: r.index, length: r.length } : null;
  $("#aiScope").textContent = aiRange ? "On the selected text" : "On the whole document";
});
$("#aiMenu").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-ai]");
  if (!b || !AI_READY || !current) return;
  const range = aiRange || { index: 0, length: quill.getLength() };
  const source = htmlToMd(quill.getSemanticHTML(range.index, range.length));
  if (!source.trim()) { toast("There is no text to work on yet."); return; }
  const task = fill(PROMPTS[b.dataset.ai], { language: b.dataset.lang || "" });
  const titles = { summarise: "Summary", shorter: "Shorter version", grammar: "Corrected text", translate: `In ${b.dataset.lang}` };
  $("#aiTitle").textContent = titles[b.dataset.ai];
  $("#aiResult").innerHTML = `<p class="muted ai-wait"><span class="spinner"></span> Working on it…</p>`;
  for (const id of ["#aiCopy", "#aiInsert", "#aiReplace"]) $(id).disabled = true;
  $("#aiReplace").hidden = b.dataset.ai === "summarise" && !aiRange;
  $("#aiDlg").showModal();
  try {
    const answer = await sdk.ai().chat(`${task}\nAnswer with the result only, in Markdown, with no introduction or comment.\n\n---\n\n${source}`);
    aiAnswer = String(answer || "").replace(/^```(?:markdown)?\n([\s\S]*?)\n```\s*$/, "$1");
    $("#aiResult").innerHTML = sanitizeHtml(mdToHtml(aiAnswer));
    for (const id of ["#aiCopy", "#aiInsert", "#aiReplace"]) $(id).disabled = current.readOnly && id !== "#aiCopy";
    aiRange = range;
  } catch (err) {
    $("#aiResult").innerHTML = `<p class="bad-text">${esc(err?.message || "The AI could not answer just now.")}</p>`;
  }
});
function aiDelta() { return quill.clipboard.convert({ html: sanitizeHtml(mdToHtml(aiAnswer)), text: "" }); }
$("#aiReplace").addEventListener("click", () => {
  const r = aiRange;
  quill.updateContents(new Delta().retain(r.index).delete(Math.min(r.length, quill.getLength() - 1 - r.index)).concat(aiDelta()), "user");
  $("#aiDlg").close();
});
$("#aiInsert").addEventListener("click", () => {
  const r = aiRange;
  const end = Math.min(r.index + r.length, quill.getLength() - 1);
  quill.updateContents(new Delta().retain(end).insert("\n").concat(aiDelta()), "user");
  $("#aiDlg").close();
});
$("#aiCopy").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText(aiAnswer); toast("Copied."); } catch { toast("Copying is not allowed here.", "bad"); }
});
for (const b of document.querySelectorAll("[data-close]")) b.addEventListener("click", () => b.closest("dialog").close());

// ─── shortcuts, small dialogs ──────────────────────────────────────────────

function showShortcuts() {
  const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";
  const rows = [["B / I / U", "bold, italic, underline"], ["Shift + X", "strikethrough"], ["E", "inline code"], ["K", "link"],
    ["Alt + 1 / 2 / 3", "heading 1, 2, 3"], ["Alt + 0", "normal text"], ["Shift + 7 / 8 / 9", "numbered list, bullets, checklist"],
    ["Z / Shift + Z", "undo, redo"], ["S", "save now"], ["P", "print or save as PDF"]];
  $("#keysBody").innerHTML = `<table class="data"><tbody>${rows.map(([k, v]) => `<tr><td><kbd>${esc(mod)} + ${esc(k)}</kbd></td><td>${esc(v)}</td></tr>`).join("")}
    <tr><td><kbd>- </kbd> <kbd>1. </kbd> <kbd>[ ] </kbd></td><td>typed at the start of a line: a list or a checklist</td></tr></tbody></table>`;
  $("#keysDlg").showModal();
}

function ask({ title, text = "", label = "", value = "", ok = "OK", danger = false, input = true }) {
  const dlg = $("#askDlg");
  $("#askTitle").textContent = title;
  $("#askText").textContent = text;
  $("#askText").hidden = !text;
  $("#askField").hidden = !input;
  $("#askLabel").textContent = label;
  $("#askInput").value = value;
  $("#askOk").textContent = ok;
  $("#askOk").className = `btn ${danger ? "danger" : "primary"}`;
  dlg.returnValue = "";
  dlg.showModal();
  if (input) { $("#askInput").focus(); $("#askInput").select(); }
  return new Promise((resolve) => {
    dlg.addEventListener("close", () => resolve(dlg.returnValue === "ok" ? (input ? $("#askInput").value : true) : input ? null : false), { once: true });
  });
}
const confirmBox = (o) => ask({ ...o, input: false });

// ─── start: the address says what to show (#/doc/<id> or the list) ─────────

async function route() {
  const m = /^#\/doc\/(.+)$/.exec(location.hash);
  if (m) await openDoc(decodeURIComponent(m[1]));
  else await showList();
}
window.addEventListener("hashchange", route);

async function seedWelcome() {
  if (!config.welcome) return;
  try {
    const r = await fetch(config.welcome, { cache: "no-store" });
    if (!r.ok) return;
    const html = sanitizeHtml(await r.text());
    const scratch = new Quill(document.createElement("div"), { modules: { table: true } });
    scratch.setContents(quill.clipboard.convert({ html, text: "" }), "silent");
    await store.create(config.welcome_title || "Welcome to your documents", scratch.root.innerHTML);
  } catch (err) { console.error(err); }
}
const seededKey = `docs-seeded:${location.pathname}`;
const seededBefore = () => { try { return localStorage.getItem(seededKey) === "1"; } catch { return false; } };
const markSeeded = () => { try { localStorage.setItem(seededKey, "1"); } catch { /* private mode */ } };

// What the app does: the "about" texts as a short list, on the screen a visitor who isn't signed
// in sees (and a search engine, which sees only that screen).
function aboutList(items) {
  const list = (Array.isArray(items) ? items : String(items || "").split("\n")).filter(Boolean);
  return list.length ? `<ul class="about-list">${list.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : "";
}

async function start() {
  if (SHARED) {
    try { info = await sdk.table("docs").info(); } catch (err) { showError(err); }
    if (info && !info.can.read) {
      setView("list");
      $("#newBtn").disabled = !info.can.add; $("#importBtn").disabled = !info.can.add;
      $("#docList").innerHTML = `<p class="empty">${esc(T.sign_in)}</p>${aboutList(T.about)}`;
      return;
    }
  } else sdk.local.persist();
  if (!seededBefore() && (!SHARED || info?.can.change)) {
    markSeeded();
    try { if (!(await store.list()).length) await seedWelcome(); } catch (err) { showError(err); }
  }
  $("#newBtn").disabled = !canAdd(); $("#importBtn").disabled = !canAdd();
  await route();
}
try { await start(); } catch (err) { showError(err); }
