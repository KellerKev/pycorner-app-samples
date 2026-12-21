// Sheets: a spreadsheet with formulas, several sheets, charts, and .xlsx/.csv files.
// Workbooks live in this browser (storage "local") or in shared tables (storage "shared"),
// as set in app.config.json.

import { loadSdk } from "./lib/sdk-loader.js";
import { applyBrand } from "./lib/brand.js";
import { esc, toast, showError, formatDate, download } from "./lib/ui.js";
import { Engine, addr, parseAddr, parseRange, colName, isErr, shiftFormula, renameSheetInFormula, serialToDate, FUNCTION_NAMES } from "./formula.js";
import { createGrid } from "./grid.js";
import { parseDelimited, writeDelimited, guessSeparator, readXlsx, writeXlsx, isoDate } from "./io.js";
import { renderChart } from "./chart.js";

const sdk = await loadSdk();
const settings = await sdk.settings();
applyBrand(settings);
const config = settings.config || {};
const T = { ...DEFAULT_TEXTS(), ...(config.texts || {}) };
aboutFooter(T.about);
const SHARED = config.storage === "shared";
const START_ROWS = config.start_rows || 50, START_COLS = config.start_cols || 26;
const MAX_ROWS = config.max_rows || 100000, MAX_COLS = config.max_cols || 702;
const SHARED_LIMIT = 60 * 1024;   // bytes per shared sheet row (the platform allows 64 KB; some room for the rest)

const $ = (s) => document.querySelector(s);
for (const el of document.querySelectorAll("[data-text]")) if (T[el.dataset.text]) el.textContent = T[el.dataset.text];

function DEFAULT_TEXTS() {
  return {
    untitled: "Untitled workbook", sheet: "Sheet", workbooks: "Workbooks", new_workbook: "New workbook",
    no_workbooks: "No workbooks yet.", saved: "Saved", saving: "Saving…", unsaved: "Not saved",
    read_only: "Read only: only the person who made this workbook can change it. Make a copy to edit it.",
    too_big: "“{sheet}” is too big to share ({size} KB; at most {limit} KB per sheet). Move some rows to another sheet, or use the app with local storage.",
    changed_elsewhere: "Somebody changed this workbook since you opened it.",
    sign_in: "Sign in to see the shared workbooks.",
    local_note: "Your workbooks stay in this browser on this device. Download a copy (.xlsx) now and then as a backup.",
    shared_note: "Workbooks are shared with everybody who is signed in to this app.",
    chart_empty: "Select a block of cells with numbers, then press Chart.",
  };
}
const fill = (text, vars) => text.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? "");
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2)).replace(/-/g, "").slice(0, 12);
const clone = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));

// ─── state ─────────────────────────────────────────────────────────────────

let book = null;            // the open workbook: {id, name, active, sheets: [...], readOnly, ...}
let sheet = null;           // the sheet shown
const engine = new Engine();
let undoStack = [], redoStack = [];
let clip = null;            // what was copied here: {text, sheetId, rect, cells, cut}
let info = null;            // shared table info (who may do what)

// ─── number formats ────────────────────────────────────────────────────────

const locale = config.locale || undefined;
const fmtCache = {};
function nf(kind) {
  if (fmtCache[kind]) return fmtCache[kind];
  const pd = config.percent_decimals ?? 1;
  const opts = {
    number: { minimumFractionDigits: 2, maximumFractionDigits: 2 },
    percent: { style: "percent", minimumFractionDigits: pd, maximumFractionDigits: pd },
    currency: { style: "currency", currency: config.currency || "EUR" },
  }[kind];
  try { fmtCache[kind] = new Intl.NumberFormat(locale, opts); } catch { fmtCache[kind] = new Intl.NumberFormat(locale, opts.style === "currency" ? {} : opts); }
  return fmtCache[kind];
}
const currencySymbol = (() => {
  try { return nf("currency").formatToParts(1).find((p) => p.type === "currency")?.value || "€"; } catch { return "€"; }
})();
function generalNumber(v) {
  if (Number.isInteger(v) && Math.abs(v) < 1e15) return String(v);
  const s = String(parseFloat(v.toPrecision(10)));
  return s;
}
function formatDateSerial(v) {
  if (config.date_style === "iso") return isoDate(v);
  return serialToDate(v).toLocaleDateString(locale, { dateStyle: config.date_style || "medium", timeZone: "UTC" });
}
/** A value as the cell shows it */
function formatValue(v, f) {
  if (v === null || v === undefined) return "";
  if (isErr(v)) return v.code;
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (typeof v !== "number") return String(v);
  if (f === "number" || f === "percent" || f === "currency") return nf(f).format(v);
  if (f === "date") return formatDateSerial(v);
  return generalNumber(v);
}

// ─── the grid ──────────────────────────────────────────────────────────────

const grid = createGrid($("#grid"), {
  sheet: () => sheet,
  defaultWidth: config.column_width || 104,
  display(r, c) {
    const cell = sheet.cells[addr(r, c)];
    if (!cell) return null;
    const v = engine.get(sheet.id, r, c);
    const text = formatValue(v, cell.f);
    let cls = "c";
    if (isErr(v)) cls += " err";
    else if (typeof v === "number") cls += " num";
    else if (typeof v === "boolean") cls += " bool";
    if (cell.b) cls += " b";
    if (cell.a) cls += " al-" + cell.a[0];
    return { text, cls, flow: typeof v === "string" && (!cell.a || cell.a === "left") };
  },
  input: (r, c) => String(sheet.cells[addr(r, c)]?.v ?? ""),
  readOnly: () => !!book?.readOnly,
  commit: (r, c, text) => commitInput(r, c, text),
  clear: (rect) => clearRect(rect),
  grow(rows, cols) {
    rows = Math.min(MAX_ROWS, rows); cols = Math.min(MAX_COLS, cols);
    if (rows <= sheet.rows && cols <= sheet.cols) return;
    sheet.rows = Math.max(sheet.rows, rows); sheet.cols = Math.max(sheet.cols, cols);
    queueMicrotask(() => grid.refresh());
  },
  setWidth: () => changed(sheet),
  onSelect: (rect, active) => showSelection(rect, active),
  onEditText: (text) => { $("#formulaInput").value = text; },
  shortcut,
  notice: () => toast(T.read_only),
});

function shortcut(key, e) {
  if (key === "z" && !e.shiftKey) { undo(); return true; }
  if (key === "y" || (key === "z" && e.shiftKey)) { redo(); return true; }
  if (key === "b") { toggleBold(); return true; }
  if (key === "d") { fillFromEdge("down"); return true; }
  if (key === "r") { fillFromEdge("right"); return true; }
  if (key === "s") { saveNow(); return true; }
  return false;
}

// the formula bar, the address box, the toolbar state and the numbers at the bottom follow the selection
function showSelection(rect, active) {
  const multi = rect.r1 !== rect.r2 || rect.c1 !== rect.c2;
  $("#nameBox").value = multi ? `${addr(rect.r1, rect.c1)}:${addr(rect.r2, rect.c2)}` : addr(active.r, active.c);
  if (document.activeElement !== $("#formulaInput")) $("#formulaInput").value = grid.isEditing() ? $("#formulaInput").value : String(sheet.cells[addr(active.r, active.c)]?.v ?? "");
  const cell = sheet.cells[addr(active.r, active.c)] || {};
  $("#fmtSelect").value = cell.f || "";
  setPressed("bold", !!cell.b);
  for (const a of ["left", "center", "right"]) setPressed(a, cell.a === a);
  showStats(rect, multi);
}
function setPressed(cmd, on) { $(`.tb[data-cmd="${cmd}"]`)?.setAttribute("aria-pressed", String(on)); }

function showStats(rect, multi) {
  const out = $("#stats");
  if (!multi) { out.textContent = ""; return; }
  let sum = 0, count = 0, filled = 0;
  for (const [key] of Object.entries(sheet.cells)) {
    const p = parseAddr(key);
    if (!p || p.r < rect.r1 || p.r > rect.r2 || p.c < rect.c1 || p.c > rect.c2) continue;
    const v = engine.get(sheet.id, p.r, p.c);
    if (v !== null && v !== "") filled++;
    if (typeof v === "number") { sum += v; count++; }
  }
  out.textContent = count ? `Sum ${generalNumber(sum)} · Average ${generalNumber(sum / count)} · Count ${filled}` : filled ? `Count ${filled}` : "";
}

// ─── changing cells (every change can be undone) ───────────────────────────

/** changes: [{key, after: cell | undefined}] on one sheet */
function applyCells(target, changes, { record = true } = {}) {
  if (book.readOnly) { toast(T.read_only); return; }
  const before = changes.map(({ key }) => ({ key, after: clone(target.cells[key]) }));
  const forEngine = [];
  for (const { key, after } of changes) {
    const old = target.cells[key];
    const cleaned = cleanCell(after);
    if (cleaned) target.cells[key] = cleaned; else delete target.cells[key];
    if ((old?.v ?? "") !== (cleaned?.v ?? "")) { const p = parseAddr(key); forEngine.push({ sid: target.id, r: p.r, c: p.c, input: cleaned?.v ?? "" }); }
  }
  if (forEngine.length) engine.set(forEngine);
  if (record) { undoStack.push({ sheetId: target.id, before, after: changes.map((c) => ({ key: c.key, after: clone(c.after) })) }); redoStack = []; }
  if (undoStack.length > 200) undoStack.shift();
  changed(target);
  afterValuesChanged();
}
function cleanCell(cell) {
  if (!cell) return undefined;
  const out = {};
  if (cell.v !== undefined && cell.v !== "") out.v = String(cell.v);
  if (cell.b) out.b = 1;
  if (cell.f) out.f = cell.f;
  if (cell.a) out.a = cell.a;
  return Object.keys(out).length ? out : undefined;
}
function afterValuesChanged() {
  grid.render();
  updateChart();
  const a = grid.active();
  showSelection(grid.rect(), a);
}

function undo() { replay(undoStack, redoStack, "before"); }
function redo() { replay(redoStack, undoStack, "after"); }
function replay(from, to, side) {
  const step = from.pop();
  if (!step) return;
  const target = book.sheets.find((s) => s.id === step.sheetId);
  if (!target) return;
  if (target !== sheet) showSheet(target);
  const list = side === "before" ? step.before : step.after;
  applyCells(target, list.map((x) => ({ key: x.key, after: x.after })), { record: false });
  to.push(step);
  const ps = list.map((x) => parseAddr(x.key));
  if (ps.length) grid.select(Math.min(...ps.map((p) => p.r)), Math.min(...ps.map((p) => p.c)), Math.max(...ps.map((p) => p.r)), Math.max(...ps.map((p) => p.c)));
}

/** What a typed text means: a percent, a currency amount or a date also sets the cell's format */
function commitInput(r, c, text) {
  const key = addr(r, c);
  const old = sheet.cells[key] || {};
  const cell = { ...old, v: text };
  const t = text.trim();
  const money = new RegExp(`^(-?)\\s*[${currencySymbol.replace(/[\]\\^-]/g, "\\$&")}$€£]\\s*(\\d[\\d,]*(\\.\\d+)?)$`).exec(t);
  if (money) { cell.v = money[1] + money[2].replace(/,/g, ""); cell.f ??= "currency"; }
  else if (/^-?(\d+\.?\d*|\.\d+)%$/.test(t)) cell.f ??= "percent";
  else if (/^\d{4}-\d{2}-\d{2}$/.test(t)) cell.f ??= "date";
  else if (/^=\s*TODAY\(\s*\)$/i.test(t)) cell.f ??= "date";
  if ((old.v ?? "") === cell.v && old.f === cell.f) return;
  applyCells(sheet, [{ key, after: cell }]);
}

function clearRect(rect) {
  const changes = [];
  for (const [key, cell] of Object.entries(sheet.cells)) {
    const p = parseAddr(key);
    if (p && p.r >= rect.r1 && p.r <= rect.r2 && p.c >= rect.c1 && p.c <= rect.c2 && cell.v !== undefined) changes.push({ key, after: { ...cell, v: "" } });
  }
  if (changes.length) applyCells(sheet, changes);
}

// apply a change to every cell of the selection
function formatSelection(change) {
  const R = grid.rect();
  const cells = (R.r2 - R.r1 + 1) * (R.c2 - R.c1 + 1);
  const changes = [];
  if (cells > 60000) {            // a whole sheet: only the cells that hold something
    for (const [key, cell] of Object.entries(sheet.cells)) {
      const p = parseAddr(key);
      if (p.r >= R.r1 && p.r <= R.r2 && p.c >= R.c1 && p.c <= R.c2) changes.push({ key, after: change({ ...cell }) });
    }
  } else {
    for (let r = R.r1; r <= R.r2; r++) for (let c = R.c1; c <= R.c2; c++) {
      const key = addr(r, c);
      changes.push({ key, after: change({ ...(sheet.cells[key] || {}) }) });
    }
  }
  applyCells(sheet, changes);
}
function toggleBold() {
  const a = grid.active();
  const on = !sheet.cells[addr(a.r, a.c)]?.b;
  formatSelection((cell) => ({ ...cell, b: on ? 1 : undefined }));
}

// Ctrl+D / Ctrl+R: copy the top row down (or the left column right), formulas follow along
function fillFromEdge(direction) {
  const R = grid.rect();
  const changes = [];
  for (let r = R.r1; r <= R.r2; r++) for (let c = R.c1; c <= R.c2; c++) {
    const fromR = direction === "down" ? R.r1 : r, fromC = direction === "down" ? c : R.c1;
    if (r === fromR && c === fromC) continue;
    const src = sheet.cells[addr(fromR, fromC)];
    const v = src?.v ?? "";
    changes.push({ key: addr(r, c), after: src ? { ...src, v: shiftFormula(v, r - fromR, c - fromC) } : undefined });
  }
  if (changes.length) applyCells(sheet, changes);
}

// Σ: a SUM below (or right of) the selected numbers
function autoSum() {
  const R = grid.rect();
  if (R.r1 === R.r2 && R.c1 === R.c2) {
    let top = R.r1 - 1;                      // a single cell: add up the numbers above it
    while (top >= 0 && typeof engine.get(sheet.id, top, R.c1) === "number") top--;
    if (top === R.r1 - 1) { commitInput(R.r1, R.c1, "=SUM()"); grid.startEdit(); return; }
    commitInput(R.r1, R.c1, `=SUM(${addr(top + 1, R.c1)}:${addr(R.r1 - 1, R.c1)})`);
    return;
  }
  const changes = [];
  if (R.r2 > R.r1) {
    for (let c = R.c1; c <= R.c2; c++) changes.push({ key: addr(R.r2 + 1, c), after: { ...(sheet.cells[addr(R.r2 + 1, c)] || {}), v: `=SUM(${addr(R.r1, c)}:${addr(R.r2, c)})` } });
  } else {
    changes.push({ key: addr(R.r1, R.c2 + 1), after: { ...(sheet.cells[addr(R.r1, R.c2 + 1)] || {}), v: `=SUM(${addr(R.r1, R.c1)}:${addr(R.r1, R.c2)})` } });
  }
  grid.select(R.r1, R.c1, R.r2, R.c2);
  applyCells(sheet, changes);
}

// ─── copy, cut and paste (tab-separated, like the other spreadsheet programs) ─

function plainValue(v, cell) {
  if (v === null || v === undefined) return "";
  if (isErr(v)) return v.code;
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (typeof v === "number" && cell?.f === "date") return isoDate(v);
  if (typeof v === "number" && cell?.f === "percent") return parseFloat((v * 100).toPrecision(12)) + "%";
  if (typeof v === "number") return String(parseFloat(v.toPrecision(15)));
  return String(v);
}
function copySelection(e, cut) {
  const R = grid.rect();
  if ((R.r2 - R.r1 + 1) * (R.c2 - R.c1 + 1) > 500000) { toast("That is too much to copy at once."); return; }
  const rows = [], cells = [];
  for (let r = R.r1; r <= R.r2; r++) {
    const row = [], crow = [];
    for (let c = R.c1; c <= R.c2; c++) {
      const cell = sheet.cells[addr(r, c)];
      row.push(plainValue(engine.get(sheet.id, r, c), cell));
      crow.push(clone(cell));
    }
    rows.push(row); cells.push(crow);
  }
  const text = writeDelimited(rows, "\t");
  e.clipboardData.setData("text/plain", text);
  e.preventDefault();
  clip = { text, sheetId: sheet.id, rect: R, cells, cut };
  grid.showCopy(R);
}
function pasteText(text) {
  if (book.readOnly) { toast(T.read_only); return; }
  const at = grid.rect();
  const changes = [];
  const internal = clip && clip.text.replace(/\r/g, "") === text.replace(/\r/g, "") ? clip : null;
  let block;
  if (internal) block = internal.cells;
  else {
    const rows = parseDelimited(text.replace(/\n$/, ""), "\t");
    block = rows.map((row) => row.map((v) => (v === "" ? undefined : { v })));
  }
  const h = block.length, w = Math.max(...block.map((r) => r.length));
  if (!h || !w) return;
  // one value into a bigger selection fills the selection, as elsewhere
  const fillAll = h === 1 && w === 1 && (at.r2 > at.r1 || at.c2 > at.c1);
  const rows = fillAll ? at.r2 - at.r1 + 1 : h, cols = fillAll ? at.c2 - at.c1 + 1 : w;
  if (at.r1 + rows > MAX_ROWS || at.c1 + cols > MAX_COLS) { toast("That does not fit on the sheet."); return; }
  grid.select(at.r1, at.c1, at.r1 + rows - 1, at.c1 + cols - 1);
  for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) {
    const src = fillAll ? block[0][0] : block[i][j];
    const r = at.r1 + i, c = at.c1 + j;
    let cell = clone(src);
    if (internal && cell?.v && !internal.cut) {                       // formulas move along with the paste
      const fromR = internal.rect.r1 + (fillAll ? 0 : i), fromC = internal.rect.c1 + (fillAll ? 0 : j);
      cell.v = shiftFormula(cell.v, r - fromR, c - fromC);
    }
    if (!internal && cell) cell = { ...(sheet.cells[addr(r, c)] || {}), v: cell.v };   // plain text keeps the formatting here
    changes.push({ key: addr(r, c), after: cell });
  }
  if (internal?.cut && internal.sheetId === sheet.id) {                // a cut empties where it came from
    const R = internal.rect;
    const targets = new Set(changes.map((x) => x.key));
    for (let r = R.r1; r <= R.r2; r++) for (let c = R.c1; c <= R.c2; c++) {
      const key = addr(r, c);
      if (!targets.has(key) && sheet.cells[key]) changes.push({ key, after: undefined });
    }
    clip = null;
    grid.showCopy(null);
  }
  applyCells(sheet, changes);
}
const gridHasFocus = () => document.activeElement === $("#grid");
document.addEventListener("copy", (e) => { if (gridHasFocus()) copySelection(e, false); });
document.addEventListener("cut", (e) => {
  if (!gridHasFocus()) return;
  if (book.readOnly) { toast(T.read_only); return; }
  copySelection(e, true);
});
document.addEventListener("paste", (e) => {
  if (!gridHasFocus()) return;
  e.preventDefault();
  pasteText(e.clipboardData.getData("text/plain") || "");
});

// ─── the formula bar and the address box ───────────────────────────────────

const fbar = $("#formulaInput");
let fbarStart = "";
fbar.addEventListener("focus", () => {
  if (book.readOnly) { fbar.blur(); toast(T.read_only); return; }
  const a = grid.active();
  fbarStart = String(sheet.cells[addr(a.r, a.c)]?.v ?? "");
  if (grid.isEditing()) fbarStart = fbar.value;
});
fbar.addEventListener("input", () => grid.editorText(fbar.value));
fbar.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === "Tab") {
    e.preventDefault();
    const a = grid.active();
    if (grid.isEditing()) grid.finishEdit(false);
    commitInput(a.r, a.c, fbar.value);
    fbarStart = fbar.value;
    grid.focus();
    grid.select(a.r + (e.key === "Enter" ? 1 : 0), a.c + (e.key === "Tab" ? 1 : 0));
  } else if (e.key === "Escape") {
    fbar.value = fbarStart;
    if (grid.isEditing()) grid.finishEdit(false);
    grid.focus();
  }
});
fbar.addEventListener("change", () => {           // left the bar with a change and without Enter
  if (fbar.value === fbarStart || grid.isEditing()) return;
  const a = grid.active();
  commitInput(a.r, a.c, fbar.value);
});

$("#nameBox").addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  e.preventDefault();
  const r = parseRange(e.target.value.replace(/\$/g, ""));
  if (!r) { toast("Type a cell like B12 or a range like A1:C5."); return; }
  grid.focus();
  grid.select(r.r1, r.c1, r.r2, r.c2);
});
$("#nameBox").addEventListener("focus", (e) => e.target.select());

// ─── toolbar ───────────────────────────────────────────────────────────────

$(".toolbar").addEventListener("click", (e) => {
  const b = e.target.closest(".tb");
  if (!b) return;
  const cmd = b.dataset.cmd;
  if (cmd === "undo") undo();
  else if (cmd === "redo") redo();
  else if (book.readOnly && cmd !== "chart") toast(T.read_only);
  else if (cmd === "bold") toggleBold();
  else if (cmd === "left" || cmd === "center" || cmd === "right") {
    const a = grid.active();
    const now = sheet.cells[addr(a.r, a.c)]?.a;
    formatSelection((cell) => ({ ...cell, a: now === cmd ? undefined : cmd }));
  }
  else if (cmd === "clear") formatSelection((cell) => ({ v: cell.v }));
  else if (cmd === "sum") autoSum();
  else if (cmd === "chart") makeChart();
  grid.focus();
});
$("#fmtSelect").addEventListener("change", (e) => {
  const f = e.target.value || undefined;
  formatSelection((cell) => ({ ...cell, f }));
  grid.focus();
});

// ─── sheets (tabs) ─────────────────────────────────────────────────────────

function reloadEngine() { engine.load(book.sheets.map((s) => ({ id: s.id, name: s.name, cells: s.cells }))); }

function showSheet(s) {
  if (grid.isEditing()) grid.finishEdit(true);
  sheet = s;
  book.active = book.sheets.indexOf(s);
  grid.resetScroll();
  grid.refresh();
  grid.select(0, 0);
  renderTabs();
  showChartPanel(!!sheet.chart && !matchMedia("(max-width: 760px)").matches);   // on a phone the chart waits for a tap
}

function renderTabs() {
  $("#tabs").innerHTML = book.sheets.map((s, i) => `
    <button type="button" class="sheet-tab" role="tab" data-i="${i}" aria-selected="${s === sheet}">
      <span>${esc(s.name)}</span><span class="tab-menu" data-menu="${i}" title="Sheet options" aria-label="Sheet options">▾</span>
    </button>`).join("");
  $("#addSheet").disabled = book.readOnly;
}
$("#tabs").addEventListener("click", (e) => {
  const menu = e.target.closest("[data-menu]");
  const tab = e.target.closest(".sheet-tab");
  if (!tab) return;
  const s = book.sheets[+tab.dataset.i];
  if (s !== sheet) showSheet(s);
  if (menu) openTabMenu(menu, s);
  else grid.focus();
});
$("#tabs").addEventListener("dblclick", (e) => { const tab = e.target.closest(".sheet-tab"); if (tab) renameSheet(book.sheets[+tab.dataset.i]); });
$("#addSheet").addEventListener("click", () => { addSheet(); grid.focus(); });

function uniqueSheetName(base) {
  const taken = new Set(book.sheets.map((s) => s.name.toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base} ${n}`.toLowerCase())) return `${base} ${n}`;
}
function newSheet(name, extra = {}) {
  return { id: uid(), name, rows: START_ROWS, cols: START_COLS, cells: {}, widths: {}, chart: null, ...extra };
}
function addSheet(data = null) {
  if (book.readOnly) { toast(T.read_only); return; }
  const s = { ...newSheet(""), ...(data || {}), id: uid() };
  s.name = uniqueSheetName(data?.name || `${T.sheet} ${book.sheets.length + 1}`);
  book.sheets.push(s);
  book.structureChanged = true;
  reloadEngine();
  changed(s);
  showSheet(s);
  return s;
}
async function renameSheet(s) {
  if (book.readOnly) { toast(T.read_only); return; }
  const name = await ask({ title: "Rename sheet", label: "Name", value: s.name, ok: "Rename" });
  if (name == null) return;
  const clean = name.trim().slice(0, 60);
  if (!clean) return;
  if (book.sheets.some((o) => o !== s && o.name.toLowerCase() === clean.toLowerCase())) { toast("Another sheet already has that name.", "bad"); return; }
  const old = s.name;
  s.name = clean;
  for (const o of book.sheets) {                  // formulas that point at the sheet follow the new name
    let touched = false;
    for (const cell of Object.values(o.cells)) {
      if (typeof cell.v === "string" && cell.v.startsWith("=")) {
        const nv = renameSheetInFormula(cell.v, old, clean);
        if (nv !== cell.v) { cell.v = nv; touched = true; }
      }
    }
    if (touched) changed(o);
  }
  book.structureChanged = true;
  reloadEngine();
  changed(s);
  renderTabs();
  afterValuesChanged();
}
async function deleteSheet(s) {
  if (book.readOnly) { toast(T.read_only); return; }
  if (book.sheets.length === 1) { toast("A workbook keeps at least one sheet."); return; }
  if (!(await confirmBox({ title: `Delete “${s.name}”?`, text: "Its cells are gone for good; formulas that read it show #REF!.", ok: "Delete", danger: true }))) return;
  const i = book.sheets.indexOf(s);
  book.sheets.splice(i, 1);
  (book.removedRows ||= []).push(s.rowId);
  book.structureChanged = true;
  undoStack = undoStack.filter((u) => u.sheetId !== s.id);
  redoStack = redoStack.filter((u) => u.sheetId !== s.id);
  reloadEngine();
  scheduleSave();
  showSheet(book.sheets[Math.max(0, i - 1)]);
}
function duplicateSheet(s) {
  addSheet({ name: `${s.name} copy`, cells: clone(s.cells), widths: clone(s.widths || {}), rows: s.rows, cols: s.cols, chart: clone(s.chart) });
}
function moveSheet(s, d) {
  const i = book.sheets.indexOf(s), j = i + d;
  if (j < 0 || j >= book.sheets.length) return;
  [book.sheets[i], book.sheets[j]] = [book.sheets[j], book.sheets[i]];
  book.structureChanged = true;
  scheduleSave();
  renderTabs();
}
function openTabMenu(anchor, s) {
  document.querySelector(".tab-pop")?.remove();
  const pop = document.createElement("div");
  pop.className = "menu-pop tab-pop";
  pop.setAttribute("role", "menu");
  const i = book.sheets.indexOf(s);
  pop.innerHTML = `
    <button type="button" role="menuitem" data-a="rename">Rename</button>
    <button type="button" role="menuitem" data-a="dup">Duplicate</button>
    <button type="button" role="menuitem" data-a="left" ${i === 0 ? "disabled" : ""}>Move left</button>
    <button type="button" role="menuitem" data-a="right" ${i === book.sheets.length - 1 ? "disabled" : ""}>Move right</button>
    <hr><button type="button" role="menuitem" data-a="delete" class="danger" ${book.sheets.length === 1 ? "disabled" : ""}>Delete</button>`;
  document.body.append(pop);
  const b = anchor.getBoundingClientRect();
  pop.style.left = Math.min(b.left, innerWidth - pop.offsetWidth - 8) + "px";
  pop.style.top = b.top - pop.offsetHeight - 6 + "px";
  pop.querySelector("button:not(:disabled)")?.focus();
  const close = () => { pop.remove(); document.removeEventListener("pointerdown", outside, true); };
  const outside = (e) => { if (!pop.contains(e.target)) close(); };
  document.addEventListener("pointerdown", outside, true);
  pop.addEventListener("keydown", (e) => { if (e.key === "Escape") { close(); grid.focus(); } });
  pop.addEventListener("click", (e) => {
    const a = e.target.closest("button")?.dataset.a;
    if (!a) return;
    close();
    if (book.readOnly) { toast(T.read_only); return; }
    ({ rename: () => renameSheet(s), dup: () => duplicateSheet(s), left: () => moveSheet(s, -1), right: () => moveSheet(s, 1), delete: () => deleteSheet(s) })[a]();
  });
}

// ─── the chart panel ───────────────────────────────────────────────────────

function makeChart() {
  const R = grid.rect();
  if (R.r1 === R.r2 && R.c1 === R.c2) { toast(T.chart_empty); return; }
  if (book.readOnly) { showChartPanel(true, { range: `${addr(R.r1, R.c1)}:${addr(R.r2, R.c2)}`, type: sheet.chart?.type || "bar" }); return; }
  sheet.chart = { range: `${addr(R.r1, R.c1)}:${addr(R.r2, R.c2)}`, type: sheet.chart?.type || "bar" };
  changed(sheet);
  showChartPanel(true);
}
let viewChart = null;   // the chart shown (a read-only viewer can look without saving)
function showChartPanel(open, chart = sheet.chart) {
  viewChart = open ? chart : null;
  $("#chartPanel").hidden = !open;
  if (open) updateChart();
  grid.render();
}
function updateChart() {
  if (!viewChart || $("#chartPanel").hidden) return;
  const R = parseRange(viewChart.range);
  if (!R) return;
  const values = [];
  for (let r = R.r1; r <= Math.min(R.r2, R.r1 + 199); r++) {
    const row = [];
    for (let c = R.c1; c <= Math.min(R.c2, R.c1 + 20); c++) row.push(engine.get(sheet.id, r, c));
    values.push(row);
  }
  const fmtOf = sheet.cells[addr(R.r1 + 1, R.c1 + 1)]?.f;
  $("#chartRange").textContent = viewChart.range;
  $("#chartBody").innerHTML = renderChart(values, { type: viewChart.type, fmt: (v) => formatValue(v, fmtOf), empty: T.chart_empty });
  for (const b of document.querySelectorAll(".seg button")) b.setAttribute("aria-checked", String(b.dataset.type === viewChart.type));
}
$(".seg").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b || !viewChart) return;
  viewChart.type = b.dataset.type;
  if (viewChart === sheet.chart && !book.readOnly) changed(sheet);
  updateChart();
});
$("#chartClose").addEventListener("click", () => showChartPanel(false));
$("#chartUse").addEventListener("click", () => makeChart());
$("#chartRemove").addEventListener("click", () => {
  if (!book.readOnly && sheet.chart) { sheet.chart = null; changed(sheet); }
  showChartPanel(false);
});
// a small tooltip over bars and points
$("#chartBody").addEventListener("pointermove", (e) => {
  const tipEl = $(".chart-tip");
  const t = e.target.closest("[data-tip]");
  if (!t) { tipEl.hidden = true; return; }
  const p = $("#chartPanel").getBoundingClientRect();
  tipEl.textContent = t.dataset.tip;
  tipEl.hidden = false;
  tipEl.style.left = Math.min(e.clientX - p.left + 12, p.width - tipEl.offsetWidth - 8) + "px";
  tipEl.style.top = e.clientY - p.top + $("#chartPanel").scrollTop - 34 + "px";
});
$("#chartBody").addEventListener("pointerleave", () => { $(".chart-tip").hidden = true; });

// ─── storage: local files or shared tables ─────────────────────────────────

class Conflict extends Error {}
class TooBig extends Error {}

const sheetData = (s) => ({ sid: s.id, name: s.name, rows: s.rows, cols: s.cols, cells: s.cells, widths: s.widths || {}, chart: s.chart || null });
const bytes = (obj) => new Blob([JSON.stringify(obj)]).size;

const localStore = {
  file: (id) => `book-${id}.json`,
  async list() {
    const files = (await sdk.local.list()).filter((f) => /^book-.+\.json$/.test(f.name));
    const out = [];
    for (const f of files) {
      try {
        const data = JSON.parse(await (await sdk.local.file(f.name)).text());
        out.push({ id: data.id, name: data.name, updated: data.updated || f.modified, mine: true });
      } catch { /* a broken file is skipped */ }
    }
    return out.sort((a, b) => String(b.updated).localeCompare(String(a.updated)));
  },
  async load(id) {
    const f = await sdk.local.file(this.file(id));
    if (!f) throw new Error("That workbook is gone.");
    const data = JSON.parse(await f.text());
    return { id, name: data.name, active: data.active || 0, sheets: data.sheets.map(normalSheet), created: data.created };
  },
  async save(b) {
    const now = new Date().toISOString();
    await sdk.local.save(this.file(b.id), JSON.stringify({ format: "sheets/1", id: b.id, name: b.name, active: b.active,
      created: b.created || now, updated: now, sheets: b.sheets.map(sheetData) }));
    for (const s of b.sheets) s.dirty = false;
  },
  async create(data) {
    const b = { id: uid(), name: data.name, active: 0, sheets: data.sheets.map(normalSheet), created: new Date().toISOString() };
    await this.save(b);
    return b.id;
  },
  async remove(id) { await sdk.local.remove(this.file(id)); },
};

const sharedStore = {
  books: () => sdk.table("workbooks"),
  sheets: () => sdk.table("sheets"),
  async list() {
    const out = [];
    let after = null;
    do {
      const page = await this.books().list({ limit: 100, after });
      for (const r of page.rows) out.push({ id: r.id, name: r.data.name, updated: r.updated, author: r.author, mine: r.mine });
      after = page.next;
    } while (after);
    return out.sort((a, b) => String(b.updated).localeCompare(String(a.updated)));
  },
  async load(id) {
    const row = await this.books().get(id);
    const sheets = [];
    for (const sheetRowId of row.data.sheets || []) {
      try {
        const sr = await this.sheets().get(sheetRowId);
        sheets.push({ ...normalSheet({ ...sr.data, id: sr.data.sid }), rowId: sr.id, rowUpdated: sr.updated });
      } catch (err) { if (err.status !== 404) throw err; }
    }
    if (!sheets.length) sheets.push(newSheet(`${T.sheet} 1`));
    return { id, name: row.data.name, active: row.data.active || 0, sheets, mine: row.mine };
  },
  async save(b, { force = false } = {}) {
    for (const s of b.sheets) {                       // check sizes first: all or nothing
      if (!s.dirty && s.rowId) continue;
      const size = bytes({ ...sheetData(s), book: b.id });
      if (size > SHARED_LIMIT) throw new TooBig(fill(T.too_big, { sheet: s.name, size: Math.ceil(size / 1024), limit: Math.floor(SHARED_LIMIT / 1024) }));
    }
    for (const s of b.sheets) {
      if (!s.dirty && s.rowId) continue;
      if (s.rowId) {
        if (!force) {
          const now = await this.sheets().get(s.rowId).catch((err) => (err.status === 404 ? null : Promise.reject(err)));
          if (now && now.updated !== s.rowUpdated) throw new Conflict(T.changed_elsewhere);
        }
        const row = await this.sheets().update(s.rowId, { ...sheetData(s), book: b.id });
        s.rowUpdated = row.updated;
      } else {
        const row = await this.sheets().add({ ...sheetData(s), book: b.id });
        s.rowId = row.id; s.rowUpdated = row.updated;
        b.structureChanged = true;
      }
      s.dirty = false;
    }
    if (b.structureChanged || b.nameChanged) {
      await this.books().update(b.id, { name: b.name, active: b.active, sheets: b.sheets.map((s) => s.rowId) });
      b.structureChanged = b.nameChanged = false;
    }
    for (const rowId of b.removedRows || []) if (rowId) await this.sheets().remove(rowId).catch(() => {});
    b.removedRows = [];
  },
  async create(data) {
    for (const s of data.sheets) {
      const size = bytes(sheetData(normalSheet(s)));
      if (size > SHARED_LIMIT) throw new TooBig(fill(T.too_big, { sheet: s.name, size: Math.ceil(size / 1024), limit: Math.floor(SHARED_LIMIT / 1024) }));
    }
    const row = await this.books().add({ name: data.name, active: 0, sheets: [] });
    const ids = [];
    for (const s of data.sheets) ids.push((await this.sheets().add({ ...sheetData(normalSheet(s)), book: row.id })).id);
    await this.books().update(row.id, { sheets: ids });
    return row.id;
  },
  async remove(id) {
    const row = await this.books().get(id).catch(() => null);
    for (const sid of row?.data.sheets || []) await this.sheets().remove(sid).catch(() => {});
    await this.books().remove(id);
  },
};
const store = SHARED ? sharedStore : localStore;

function normalSheet(s) {
  return { id: s.id || s.sid || uid(), name: String(s.name || `${T.sheet} 1`).slice(0, 60), rows: Math.max(START_ROWS, s.rows || 0),
           cols: Math.max(START_COLS, s.cols || 0), cells: s.cells || {}, widths: s.widths || {}, chart: s.chart || null };
}

// ─── saving (automatic, a moment after each change) ────────────────────────

let saveTimer = 0, saving = null, conflictShown = false;
function changed(s) { if (!book || book.readOnly) return; s.dirty = true; scheduleSave(); }
function scheduleSave() {
  if (!book || book.readOnly) return;
  setSaveState(T.unsaved, "busy");
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, (config.autosave_seconds ?? 1) * 1000);
}
async function saveNow({ force = false } = {}) {
  clearTimeout(saveTimer);
  if (!book || book.readOnly || conflictShown && !force) return;
  if (saving) { await saving; if (!book.sheets.some((s) => s.dirty) && !book.structureChanged && !book.nameChanged) return; }
  const target = book;
  setSaveState(T.saving, "busy");
  saving = (async () => {
    try {
      await store.save(target, { force });
      if (target === book) { setSaveState(T.saved); hideBanner("save"); }
    } catch (err) {
      setSaveState(T.unsaved, "bad");
      if (err instanceof Conflict) showConflict();
      else if (err instanceof TooBig) showBanner("save", esc(err.message), "bad");
      else showError(err);
    }
  })();
  await saving;
  saving = null;
}
function setSaveState(text, kind = "") { const el = $("#saveState"); el.textContent = text; el.className = `save-state ${kind}`; }

function showConflict() {
  conflictShown = true;
  showBanner("save", `<span class="grow">${esc(T.changed_elsewhere)}</span>
    <button type="button" class="btn small" data-b="reload">Load their version</button>
    <button type="button" class="btn small primary" data-b="mine">Keep mine</button>`, "");
}
let bannerKind = "";
function showBanner(kind, html, cls = "") {
  bannerKind = kind;
  const b = $("#banner");
  b.className = `banner ${cls}`;
  b.innerHTML = html;
  b.hidden = false;
}
function hideBanner(kind) { if (!kind || bannerKind === kind) { $("#banner").hidden = true; bannerKind = ""; } }
$("#banner").addEventListener("click", async (e) => {
  const a = e.target.closest("[data-b]")?.dataset.b;
  if (a === "reload") { conflictShown = false; hideBanner(); await openBook(book.id); }
  if (a === "mine") { conflictShown = false; hideBanner(); await saveNow({ force: true }); }
  if (a === "copy") await copyBook();
});
window.addEventListener("beforeunload", (e) => {
  if (book && !book.readOnly && (book.sheets.some((s) => s.dirty) || book.structureChanged || book.nameChanged)) {
    saveNow();
    e.preventDefault();
    e.returnValue = "";
  }
});

// ─── opening and making workbooks ──────────────────────────────────────────

const lastKey = `sheets-last:${location.pathname}`;
const remember = (id) => { try { localStorage.setItem(lastKey, id); } catch { /* private mode */ } };
const remembered = () => { try { return localStorage.getItem(lastKey); } catch { return null; } };

async function openBook(id) {
  if (book && !book.readOnly) await saveNow();
  const loaded = await store.load(id);
  book = loaded;
  book.readOnly = SHARED && !loaded.mine && !info?.can.change;
  undoStack = []; redoStack = []; clip = null; grid.showCopy(null);
  reloadEngine();
  $("#bookName").value = book.name;
  $("#bookName").readOnly = book.readOnly;
  remember(id);
  setSaveState(book.readOnly ? "" : T.saved);
  const mayCopy = !SHARED || !!info?.can.add;
  if (book.readOnly) showBanner("ro", `<span class="grow">${esc(T.read_only)}</span>${mayCopy ? `<button type="button" class="btn small primary" data-b="copy">Make a copy</button>` : ""}`, "info");
  else hideBanner();
  for (const b of document.querySelectorAll(".tb:not([data-cmd=chart]), #fmtSelect")) b.disabled = book.readOnly;
  for (const act of ["new", "copy", "import"]) filePop.querySelector(`[data-act=${act}]`).disabled = !mayCopy;
  showSheet(book.sheets[Math.min(book.active || 0, book.sheets.length - 1)]);
  grid.focus();
}

async function createBook(data) {
  const id = await store.create(data);
  await openBook(id);
  return id;
}
const blankBook = () => ({ name: T.untitled, sheets: [newSheet(`${T.sheet} 1`)] });
async function copyBook() {
  await createBook({ name: `${book.name} (copy)`, sheets: book.sheets.map((s) => ({ ...sheetData(s), id: uid() })) });
  toast("Copy made.");
}

$("#bookName").addEventListener("change", (e) => {
  if (book.readOnly) return;
  book.name = e.target.value.trim().slice(0, 120) || T.untitled;
  e.target.value = book.name;
  book.nameChanged = true;
  scheduleSave();
});
$("#bookName").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); grid.focus(); } });

// ─── the workbooks dialog ──────────────────────────────────────────────────

const ICON = {
  book: `<svg viewBox="0 0 20 20"><rect x="3" y="3" width="14" height="14" rx="2"/><path d="M3 8h14M3 12.5h14M8 3v14"/></svg>`,
  rename: `<svg viewBox="0 0 20 20"><path d="M4 16h3l8.5-8.5-3-3L4 13z"/></svg>`,
  copy: `<svg viewBox="0 0 20 20"><rect x="7" y="7" width="10" height="10" rx="2"/><path d="M13 7V4.5A1.5 1.5 0 0 0 11.5 3h-7A1.5 1.5 0 0 0 3 4.5v7A1.5 1.5 0 0 0 4.5 13H7"/></svg>`,
  trash: `<svg viewBox="0 0 20 20"><path d="M4 6h12M8 6V4h4v2M6 6l1 11h6l1-11"/></svg>`,
};
let bookRows = [];
async function showBooks() {
  const dlg = $("#booksDlg");
  $("#storageNote").textContent = SHARED ? T.shared_note : T.local_note;
  $("#newBook").disabled = SHARED && info && !info.can.add;
  if (!dlg.open) dlg.showModal();
  $("#bookList").innerHTML = `<p class="empty">…</p>`;
  try { bookRows = await store.list(); } catch (err) { showError(err); bookRows = []; }
  renderBookList();
}
function renderBookList() {
  const q = $("#bookSearch").value.trim().toLowerCase();
  const rows = bookRows.filter((b) => !q || String(b.name).toLowerCase().includes(q));
  const editor = SHARED && info?.can.change;
  $("#bookList").innerHTML = rows.length ? rows.map((b) => {
    const mayChange = !SHARED || b.mine || editor;
    const who = SHARED && editor && b.author ? ` · ${esc(b.author)}` : "";
    return `<div class="book${book?.id === b.id ? " current" : ""}" data-id="${esc(b.id)}">
      <button type="button" class="open"><span class="ico">${ICON.book}</span>
        <span><span class="title">${esc(b.name || T.untitled)}</span><span class="meta">${esc(formatDate(b.updated, true))}${who}</span></span></button>
      <span class="acts">
        ${mayChange ? `<button type="button" data-a="rename" title="Rename" aria-label="Rename">${ICON.rename}</button>` : ""}
        <button type="button" data-a="dup" title="Make a copy" aria-label="Make a copy">${ICON.copy}</button>
        ${mayChange ? `<button type="button" data-a="delete" class="danger" title="Delete" aria-label="Delete">${ICON.trash}</button>` : ""}
      </span></div>`;
  }).join("") : `<p class="empty">${esc(q ? "Nothing matches." : T.no_workbooks)}</p>`;
}
$("#bookSearch").addEventListener("input", renderBookList);
$("#bookList").addEventListener("click", async (e) => {
  const row = e.target.closest(".book");
  if (!row) return;
  const id = row.dataset.id;
  const entry = bookRows.find((b) => b.id === id);
  const act = e.target.closest("[data-a]")?.dataset.a;
  try {
    if (!act && e.target.closest(".open")) { $("#booksDlg").close(); await openBook(id); return; }
    if (act === "rename") {
      const name = await ask({ title: "Rename workbook", label: "Name", value: entry.name, ok: "Rename" });
      if (!name?.trim()) return;
      if (book?.id === id) { book.name = name.trim(); book.nameChanged = true; $("#bookName").value = book.name; await saveNow(); }
      else { const b = await store.load(id); b.name = name.trim(); b.nameChanged = true; await store.save(b, { force: true }); }
    }
    if (act === "dup") {
      const b = await store.load(id);
      await store.create({ name: `${b.name} (copy)`, sheets: b.sheets.map((s) => ({ ...sheetData(s), id: uid() })) });
    }
    if (act === "delete") {
      if (!(await confirmBox({ title: `Delete “${entry.name}”?`, text: "The workbook is gone for good.", ok: "Delete", danger: true }))) return;
      await store.remove(id);
      if (book?.id === id) {
        book = null;
        const rest = await store.list();
        if (rest.length) await openBook(rest[0].id); else await createBook(blankBook());
      }
    }
    await showBooks();
  } catch (err) { if (err instanceof TooBig) toast(err.message, "bad"); else showError(err); }
});
$("#newBook").addEventListener("click", async () => {
  try { $("#booksDlg").close(); await createBook(blankBook()); $("#bookName").focus(); $("#bookName").select(); } catch (err) { showError(err); }
});
$("#importBook").addEventListener("click", () => { $("#booksDlg").close(); pickFile(); });
$("#booksBtn").addEventListener("click", showBooks);
for (const b of document.querySelectorAll("[data-close]")) b.addEventListener("click", () => b.closest("dialog").close());

// ─── the File menu ─────────────────────────────────────────────────────────

const fileBtn = $("#fileBtn"), filePop = fileBtn.nextElementSibling;
function setMenu(open) { filePop.hidden = !open; fileBtn.setAttribute("aria-expanded", String(open)); if (open) filePop.querySelector("button")?.focus(); }
fileBtn.addEventListener("click", () => setMenu(filePop.hidden));
document.addEventListener("pointerdown", (e) => { if (!filePop.hidden && !e.target.closest(".menu")) setMenu(false); });
filePop.addEventListener("keydown", (e) => {
  const items = [...filePop.querySelectorAll("button:not(:disabled)")];
  const i = items.indexOf(document.activeElement);
  if (e.key === "Escape") { setMenu(false); fileBtn.focus(); }
  if (e.key === "ArrowDown") { e.preventDefault(); items[(i + 1) % items.length].focus(); }
  if (e.key === "ArrowUp") { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
});
filePop.addEventListener("click", async (e) => {
  const act = e.target.closest("[data-act]")?.dataset.act;
  if (!act) return;
  setMenu(false);
  try {
    if (act === "new") { await createBook(blankBook()); $("#bookName").focus(); $("#bookName").select(); }
    if (act === "copy") await copyBook();
    if (act === "import") pickFile();
    if (act === "xlsx") await exportXlsx();
    if (act === "csv") exportCsv();
    if (act === "help") showHelp();
  } catch (err) { if (err instanceof TooBig) toast(err.message, "bad"); else showError(err); }
});

// ─── import and export ─────────────────────────────────────────────────────

function pickFile() { const p = $("#filePick"); p.value = ""; p.click(); }
$("#filePick").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try { await importFile(file); } catch (err) { if (err instanceof TooBig) toast(err.message, "bad"); else showError(err); }
});
async function importFile(file) {
  const base = file.name.replace(/\.[^.]+$/, "").slice(0, 100) || T.untitled;
  if (/\.(csv|tsv|txt)$/i.test(file.name)) {
    const text = await file.text();
    const rows = parseDelimited(text, /\.tsv$/i.test(file.name) ? "\t" : guessSeparator(text));
    const cells = {};
    rows.forEach((row, r) => row.forEach((v, c) => { if (v !== "") cells[addr(r, c)] = { v: /^=/.test(v) ? "'" + v : v }; }));
    const data = { name: base, cells, rows: rows.length + 20, cols: Math.max(START_COLS, ...rows.map((r) => r.length)) };
    if (book && !book.readOnly) { addSheet(data); toast(`“${file.name}” added as a new sheet.`); }
    else await createBook({ name: base, sheets: [data] });
    return;
  }
  setSaveState("Reading the file…", "busy");
  const { sheets } = await readXlsx(await file.arrayBuffer(), { minRows: START_ROWS, minCols: START_COLS });
  if (!sheets.length) { toast("That file has no sheets."); return; }
  await createBook({ name: base, sheets: sheets.map((s) => ({ ...s, id: uid() })) });
  toast(`“${file.name}” opened as a new workbook.`);
}
async function exportXlsx() {
  await saveNow();
  const blob = await writeXlsx(book, (s, r, c) => engine.get(s.id, r, c), { currencySymbol });
  download(`${safeName(book.name)}.xlsx`, blob);
}
function exportCsv() {
  let maxR = -1, maxC = -1;
  for (const key of Object.keys(sheet.cells)) { const p = parseAddr(key); if (sheet.cells[key].v !== undefined) { maxR = Math.max(maxR, p.r); maxC = Math.max(maxC, p.c); } }
  const rows = [];
  for (let r = 0; r <= maxR; r++) {
    const row = [];
    for (let c = 0; c <= maxC; c++) row.push(plainValue(engine.get(sheet.id, r, c), sheet.cells[addr(r, c)]));
    rows.push(row);
  }
  download(`${safeName(book.name)} - ${safeName(sheet.name)}.csv`, "﻿" + writeDelimited(rows, ","), "text/csv");
}
const safeName = (s) => String(s).replace(/[\\/:*?"<>|]+/g, " ").trim() || "workbook";

// ─── help ──────────────────────────────────────────────────────────────────

const FUNCTION_HELP = {
  SUM: "SUM(B2:B9) adds up numbers", AVERAGE: "AVERAGE(B2:B9) the mean", MIN: "MIN(B2:B9) the smallest", MAX: "MAX(B2:B9) the largest",
  COUNT: "COUNT(B2:B9) how many numbers", COUNTA: "COUNTA(A2:A9) how many cells are not empty",
  IF: 'IF(C2>100, "high", "ok") one of two values', IFERROR: 'IFERROR(B2/C2, 0) a value instead of an error',
  AND: "AND(A1>0, B1>0) all true?", OR: "OR(A1>0, B1>0) any true?", NOT: "NOT(A1) the opposite",
  ROUND: "ROUND(B2, 2) to 2 decimals", ABS: "ABS(B2) without the minus", CONCAT: 'CONCAT(A2, " ", B2) joins text',
  CONCATENATE: "CONCATENATE(A2, B2) the same as CONCAT", LEN: "LEN(A2) number of characters", UPPER: "UPPER(A2) CAPITALS",
  LOWER: "LOWER(A2) small letters", TODAY: "TODAY() today's date", SUMIF: 'SUMIF(A2:A9, "Rent", C2:C9) adds where the condition holds',
  COUNTIF: 'COUNTIF(C2:C9, ">100") counts where the condition holds', VLOOKUP: 'VLOOKUP("Pear", A2:C9, 3, FALSE) finds a row, gives a column',
};
function showHelp() {
  const fns = FUNCTION_NAMES.map((n) => { const [use, ...what] = (FUNCTION_HELP[n] || n).split(") "); return `<tr><td>${esc(use + (what.length ? ")" : ""))}</td><td>${esc(what.join(") "))}</td></tr>`; }).join("");
  const keys = [["Arrows, Tab, Enter", "move around (Shift selects)"], ["Ctrl + arrow", "jump to the edge of the data"], ["Typing or F2", "edit the cell; Esc cancels"],
    ["Alt + Enter", "a new line inside the cell"], ["Ctrl + C / X / V", "copy, cut, paste (works with other spreadsheet programs)"],
    ["Ctrl + Z / Y", "undo, redo"], ["Ctrl + B", "bold"], ["Ctrl + D / R", "fill down / right from the first row or column"],
    ["Delete", "empty the selected cells"], ["Double-click a column edge", "fit the column to its text"]]
    .map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join("");
  $("#helpBody").innerHTML = `
    <p class="muted">Start a formula with <code>=</code>. Use cells (<code>A1</code>, <code>$A$1</code>), ranges (<code>A1:B9</code>), other sheets
      (<code>'Sheet 2'!A1</code>), <code>+ - * / ^</code>, <code>&amp;</code> to join text, and <code>= &lt;&gt; &lt; &gt; &lt;= &gt;=</code> to compare.</p>
    <h3>Functions</h3><div class="table-wrap"><table class="data"><tbody>${fns}</tbody></table></div>
    <h3>Keyboard</h3><div class="table-wrap"><table class="data"><tbody>${keys}</tbody></table></div>`;
  $("#helpDlg").showModal();
}

// ─── small dialogs: ask for a text, confirm ────────────────────────────────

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
    dlg.addEventListener("close", () => {
      resolve(dlg.returnValue === "ok" ? (input ? $("#askInput").value : true) : input ? null : false);
      if (!$("#booksDlg").open) grid.focus();
    }, { once: true });
  });
}
const confirmBox = (o) => ask({ ...o, input: false });

// ─── start ─────────────────────────────────────────────────────────────────

async function seedSample() {
  if (!config.sample) return null;
  try {
    const r = await fetch(config.sample, { cache: "no-store" });
    if (!r.ok) return null;
    const data = await r.json();
    return await store.create({ name: data.name, sheets: data.sheets.map((s) => ({ ...s, id: uid() })) });
  } catch (err) { console.error(err); return null; }
}
function seededBefore() { try { return localStorage.getItem(`sheets-seeded:${location.pathname}`) === "1"; } catch { return false; } }
function markSeeded() { try { localStorage.setItem(`sheets-seeded:${location.pathname}`, "1"); } catch { /* private mode */ } }

async function start() {
  if (SHARED) {
    try { info = await sdk.table("workbooks").info(); }
    catch (err) { showError(err); }
    if (info && !info.can.read) {
      book = { id: "", name: "", sheets: [newSheet(`${T.sheet} 1`)], readOnly: true };
      reloadEngine(); showSheet(book.sheets[0]);
      showBanner("ro", esc(T.sign_in), "info");
      return;
    }
  } else {
    sdk.local.persist();
  }
  let list = [];
  try { list = await store.list(); } catch (err) { showError(err); }
  if (!list.length && !seededBefore() && (!SHARED || info?.can.change)) {
    markSeeded();
    const id = await seedSample();
    if (id) list = await store.list();
  }
  const last = remembered();
  const pick = list.find((b) => b.id === last) || list[0];
  if (pick) await openBook(pick.id);
  else if (!SHARED || info?.can.add) await createBook(blankBook());
  else {
    book = { id: "", name: "", sheets: [newSheet(`${T.sheet} 1`)], readOnly: true };
    reloadEngine(); showSheet(book.sheets[0]);
  }
}

try { await start(); } catch (err) { showError(err); }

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
