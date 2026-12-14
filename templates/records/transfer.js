// Moving rows in and out: import from .csv / .xlsx / .json with a column mapping and a preview,
// export to .csv / .xlsx / .json. Spreadsheets are read and written with SheetJS (lib/xlsx.full.min.js,
// Apache-2.0), which is loaded the first time it is needed.

import { esc, toast, download, toCsv } from "./lib/ui.js";
import { icon, typeIcon } from "./icons.js";
import { coerce, isEmpty, toNumber, toDate, toDateTime, toBool, displayText, SEARCHABLE } from "./fields.js";
import { valueOf, toObjects, slug } from "./store.js";
import { openDialog } from "./widgets.js";
import { findHeader, pickSheet, isTotalsLabel } from "./reconcile.js";

// ─── SheetJS, loaded on demand ──────────────────────────────────────────────

let xlsxPromise = null;
export function loadXlsx() {
  xlsxPromise ??= new Promise((resolve, reject) => {
    if (window.XLSX) return resolve(window.XLSX);
    const s = Object.assign(document.createElement("script"), { src: new URL("./lib/xlsx.full.min.js", import.meta.url).href });
    s.onload = () => (window.XLSX ? resolve(window.XLSX) : reject(new Error("The spreadsheet reader didn't start.")));
    s.onerror = () => { xlsxPromise = null; reject(new Error("The spreadsheet reader couldn't be loaded.")); };
    document.head.append(s);
  });
  return xlsxPromise;
}

// ─── export ─────────────────────────────────────────────────────────────────

function exportValue(field, value, links, forXlsx) {
  if (isEmpty(value)) return forXlsx && field.type === "bool" ? false : "";
  switch (field.type) {
    case "number": case "money": { const n = toNumber(value); return n == null ? String(value) : n; }
    case "bool": return forXlsx ? toBool(value) : toBool(value) ? "TRUE" : "FALSE";
    case "date": { const d = toDate(value); return d ? (forXlsx ? new Date(`${d}T00:00:00`) : d) : String(value); }
    case "datetime": { const d = toDateTime(value); return d ? (forXlsx ? new Date(d) : d.replace("T", " ")) : String(value); }
    case "link": return links.titleOfValue(field.table, value);
    default: return String(value);     // toCsv keeps text that looks like a formula from running
  }
}

/** Saves rows as a file. format: "csv" | "xlsx" | "json". */
export async function exportRows({ table, rows, fields, links, format, name }) {
  const base = slug(name || table.label) || table.name;
  if (format === "json") {
    download(`${base}.json`, JSON.stringify(toObjects(rows), null, 2), "application/json");
    return;
  }
  const headers = fields.map((f) => f.label);
  if (format === "csv") {
    const objects = rows.map((r) => Object.fromEntries(fields.map((f) => [f.name, exportValue(f, valueOf(r, f), links, false)])));
    download(`${base}.csv`, "\ufeff" + toCsv(objects, fields.map((f) => f.name), headers), "text/csv;charset=utf-8");
    return;
  }
  const XLSX = await loadXlsx();
  const aoa = [headers, ...rows.map((r) => fields.map((f) => exportValue(f, valueOf(r, f), links, true)))];
  const ws = XLSX.utils.aoa_to_sheet(aoa, { cellDates: true, dateNF: "yyyy-mm-dd" });
  // formats per column: money with two decimals, dates readable
  fields.forEach((f, c) => {
    for (let r = 1; r < aoa.length; r++) {
      const cell = ws[XLSX.utils.encode_cell({ r, c })];
      if (!cell) continue;
      if (f.type === "money" && cell.t === "n") cell.z = "#,##0.00";
      if (f.type === "datetime" && cell.t === "d") cell.z = "yyyy-mm-dd hh:mm";
    }
  });
  ws["!cols"] = fields.map((f, c) => ({ wch: Math.min(48, Math.max(8, headers[c].length + 2, ...aoa.slice(1, 200).map((row) => String(row[c] ?? "").length + 1))) }));
  ws["!autofilter"] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(0, aoa.length - 1), c: Math.max(0, fields.length - 1) } }) };
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, (table.label || "Rows").replace(/[\\/?*[\]:]/g, " ").slice(0, 31));
  const out = XLSX.write(wb, { type: "array", bookType: "xlsx", compression: true });
  download(`${base}.xlsx`, new Blob([out], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
}

// ─── reading a file ─────────────────────────────────────────────────────────

/** A picked file as sheets: [{name, rows: [[cell, ...], ...]}]. */
export async function readTableFile(file) {
  const lower = file.name.toLowerCase();
  if (lower.endsWith(".json")) {
    const list = JSON.parse(await file.text());
    if (!Array.isArray(list)) throw new Error("This JSON file isn't a list of rows.");
    const objs = list.filter((o) => o && typeof o === "object" && !Array.isArray(o));
    const cols = [...new Set(objs.flatMap((o) => Object.keys(o)))];
    return [{ name: file.name, rows: [cols, ...objs.map((o) => cols.map((c) => o[c] ?? ""))] }];
  }
  const XLSX = await loadXlsx();
  let wb;
  if (/\.(csv|tsv|txt)$/.test(lower)) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let text;
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { text = new TextDecoder("windows-1252").decode(bytes); }
    text = text.replace(/^﻿/, "");
    const first = text.split(/\r?\n/, 1)[0] || "";
    const sep = lower.endsWith(".tsv") || first.split("\t").length > first.split(",").length ? "\t"
      : first.split(";").length > first.split(",").length ? ";" : ",";
    wb = XLSX.read(text, { type: "string", raw: true, FS: sep, dense: true });
  } else {
    wb = XLSX.read(await file.arrayBuffer(), { type: "array", cellDates: true, dense: true });
  }
  return wb.SheetNames.map((name) => ({
    name,
    rows: XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: "", raw: true, blankrows: false }),
  })).filter((s) => s.rows.length);
}

const norm = (s) => String(s ?? "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]/g, "");

/** For each field, the column that looks like it (by name or label), or -1. */
function guessMapping(fields, header) {
  const cols = header.map(norm);
  const used = new Set();
  return fields.map((f) => {
    for (const key of [norm(f.label), norm(f.name)]) {
      const i = cols.findIndex((c, j) => c && c === key && !used.has(j));
      if (i >= 0) { used.add(i); return i; }
    }
    return -1;
  });
}

// ─── the import dialog ──────────────────────────────────────────────────────

/**
 * Lets the person pick a file, map its columns to the table's fields, look at a preview and add
 * the rows. `store` is the table's store; `links` resolves link fields; onDone(count) afterwards.
 */
export function importDialog({ store, links, onDone }) {
  const table = store.table;
  const fields = table.fields.filter((f) => f.formula === undefined);     // calculated fields work themselves out
  let sheets = [], sheet = 0, headerRow = true, mapping = [];
  let start = 0;                   // the row with the column names: rows above it (a title) are left out
  let running = null;              // AbortController while rows are being added

  const d = openDialog({
    title: `Import into ${table.label}`,
    wide: true,
    html: `<div class="imp" data-step="pick">
      <label class="drop" for="imp-file">
        ${icon("upload", "big")}
        <strong>Choose a file</strong>
        <span class="muted small">Excel (.xlsx, .xls), CSV or a JSON list of rows. It is read in this browser.</span>
        <input type="file" id="imp-file" accept=".csv,.tsv,.txt,.xlsx,.xls,.xlsm,.ods,.json">
      </label>
      <div class="imp-map" hidden></div>
    </div>`,
    onClose: () => running?.abort(),
  });
  const box = d.querySelector(".imp-map");
  const drop = d.querySelector(".drop");

  d.querySelector("#imp-file").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    drop.classList.add("busy");
    try {
      sheets = await readTableFile(file);
      if (!sheets.length) throw new Error("This file has no rows.");
      sheet = Math.max(0, pickSheet(sheets, table));      // the sheet named like this table, if any
      headerRow = true;
      locate();
      drop.hidden = true;
      box.hidden = false;
      box.dataset.file = file.name;
      renderMap();
    } catch (err) {
      toast(`This file can't be read: ${err.message}`, "bad");
    } finally {
      drop.classList.remove("busy");
    }
  });

  // An old workbook often has a title above the table: start at the row that names this
  // table's fields, the way the first import did.
  function locate() {
    const h = findHeader(sheets[sheet].rows, fields);
    start = h > 0 ? h : 0;
    mapping = guessMapping(fields, sheets[sheet].rows[start] || []);
  }
  const header = () => {
    const first = sheets[sheet].rows[start] || [];
    const width = Math.max(...sheets[sheet].rows.slice(0, 50).map((r) => r.length));
    return Array.from({ length: width }, (_, i) => (headerRow && !isEmpty(first[i]) ? String(first[i]) : `Column ${colName(i)}`));
  };
  // a totals row at the foot of an old table ("Total" in its first filled cell) is not a row of data
  const isTotals = (r) => isTotalsLabel((r || []).find((c) => !isEmpty(c)));
  const raw = () => sheets[sheet].rows.slice(start + (headerRow ? 1 : 0));
  const body = () => raw().filter((r) => !isTotals(r));

  /** The file's rows as field values, plus the problems found. */
  function convert(limit = Infinity) {
    const out = [];
    let problems = 0, missing = 0;
    const rows = body();
    for (let i = 0; i < rows.length && out.length < limit; i++) {
      const raw = rows[i];
      const data = {};
      const bad = {};
      fields.forEach((f, fi) => {
        const c = mapping[fi];
        if (c < 0) return;
        const { value, problem } = coerce(f, raw[c], links);
        if (problem) { bad[f.name] = problem; problems++; }
        if (value !== null && value !== "") data[f.name] = value;
      });
      const lacks = fields.some((f) => f.required && f.type !== "bool" && isEmpty(data[f.name]));
      if (lacks) missing++;
      out.push({ data, bad, lacks, raw });
    }
    return { out, problems, missing };
  }

  function renderMap() {
    const cols = header();
    const preview = convert(5);
    const all = convert();
    const usable = all.out.filter((r) => !r.lacks).length;
    const linked = fields.some((f, i) => f.type === "link" && mapping[i] >= 0);
    box.innerHTML = `
      <div class="imp-top">
        <div class="imp-file">${icon("table")} <strong>${esc(box.dataset.file)}</strong>
          <span class="muted">· ${body().length} rows</span></div>
        ${sheets.length > 1 ? `<label class="inline">Sheet <select id="imp-sheet">${sheets.map((s, i) => `<option value="${i}"${i === sheet ? " selected" : ""}>${esc(s.name)}</option>`).join("")}</select></label>` : ""}
        <label class="inline check"><input type="checkbox" id="imp-header"${headerRow ? " checked" : ""}> ${start ? "This row has" : "First row has"} the column names</label>
        ${start ? `<span class="muted small">${start} row${start === 1 ? "" : "s"} above it (a title) left out</span>` : ""}
        ${raw().length > body().length ? `<span class="muted small">totals row left out</span>` : ""}
      </div>
      <h3>Which column goes into which field?</h3>
      <div class="imp-grid">${fields.map((f, i) => `
        <div class="imp-field">${typeIcon(f.type)}<span>${esc(f.label)}${f.required ? ' <span class="req">*</span>' : ""}</span></div>
        <select data-map="${i}" aria-label="Column for ${esc(f.label)}">
          <option value="-1">— leave empty —</option>
          ${cols.map((c, j) => `<option value="${j}"${mapping[i] === j ? " selected" : ""}>${esc(c)}</option>`).join("")}
        </select>`).join("")}
      </div>
      ${linked ? `<p class="hint">Link fields match the other table's rows by their name (${esc(fields.filter((f) => f.type === "link").map((f) => f.label).join(", "))}) or id.</p>` : ""}
      <h3>Preview</h3>
      <div class="table-wrap preview"><table class="data"><thead><tr>${fields.filter((f, i) => mapping[i] >= 0).map((f) => `<th>${esc(f.label)}</th>`).join("") || "<th>Nothing mapped yet</th>"}</tr></thead>
        <tbody>${preview.out.map((r) => `<tr class="${r.lacks ? "lacks" : ""}">${fields.filter((f, i) => mapping[i] >= 0).map((f) => {
          const fi = fields.indexOf(f);
          const bad = r.bad[f.name];
          return `<td class="${bad ? "bad" : ""}" title="${bad ? esc(`${String(r.raw[mapping[fi]])}: ${bad}`) : ""}">${bad ? esc(String(r.raw[mapping[fi]])) : esc(displayText(f, r.data[f.name], links))}</td>`;
        }).join("")}</tr>`).join("")}</tbody></table></div>
      <div class="imp-summary">
        ${all.problems ? `<span class="badge warn">${all.problems === 1 ? "1 cell can't be read and stays" : `${all.problems} cells can't be read and stay`} empty</span>` : ""}
        ${all.missing ? `<span class="badge bad">${all.missing === 1 ? "1 row misses" : `${all.missing} rows miss`} a required field and ${all.missing === 1 ? "is" : "are"} skipped</span>` : ""}
        ${!all.problems && !all.missing ? `<span class="badge ok">${icon("check")} Everything can be read</span>` : ""}
      </div>
      <div class="imp-progress" hidden><div class="bar"><span></span></div><div class="small muted" aria-live="polite"></div></div>
      <div class="dlg-actions">
        <button type="button" class="btn" data-close>Cancel</button>
        <button type="button" class="btn primary" id="imp-go"${usable ? "" : " disabled"}>${icon("upload")} Add ${usable} row${usable === 1 ? "" : "s"}</button>
      </div>`;
    box.querySelector("#imp-sheet")?.addEventListener("change", (e) => { sheet = Number(e.target.value); locate(); renderMap(); });
    box.querySelector("#imp-header").addEventListener("change", (e) => { headerRow = e.target.checked; if (headerRow) mapping = guessMapping(fields, sheets[sheet].rows[start] || []); renderMap(); });
    for (const sel of box.querySelectorAll("[data-map]")) sel.addEventListener("change", () => { mapping[Number(sel.dataset.map)] = Number(sel.value); renderMap(); });
    box.querySelector("#imp-go").addEventListener("click", () => run(all.out.filter((r) => !r.lacks).map((r) => r.data)));
  }

  async function run(list) {
    const go = box.querySelector("#imp-go");
    const progress = box.querySelector(".imp-progress");
    const bar = progress.querySelector(".bar span");
    const text = progress.querySelector("div.small");
    for (const el of box.querySelectorAll("select, input")) el.disabled = true;
    progress.hidden = false;
    go.disabled = true;
    const cancel = box.querySelector("[data-close]");
    cancel.textContent = "Stop";
    cancel.removeAttribute("data-close");
    running = new AbortController();
    cancel.onclick = () => running.abort();
    const show = (n, total) => { bar.style.width = `${Math.round((n / Math.max(1, total)) * 100)}%`; text.textContent = `Added ${n} of ${total}…`; };
    show(0, list.length);
    let added = 0;
    try {
      added = await store.addMany(list, { onProgress: show, signal: running.signal });
      text.textContent = running.signal.aborted ? `Stopped. ${added} of ${list.length} rows were added.` : `Done: ${added} row${added === 1 ? "" : "s"} added.`;
      progress.classList.add(running.signal.aborted ? "warn" : "ok");
    } catch (err) {
      added = err.done || 0;
      progress.classList.add("bad");
      text.textContent = `Stopped after ${added} of ${list.length} rows: ${err.status === 409 ? "the table is full" : err.status === 403 ? "you aren't allowed to add here" : err.message || "something went wrong"}. The rows before it were added.`;
    }
    running = null;
    cancel.textContent = "Close";
    cancel.onclick = null;
    cancel.setAttribute("data-close", "");
    go.hidden = true;
    onDone?.(added);
  }
  return d;
}

const colName = (i) => { let s = ""; i++; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };

/** Words used by the search box: everything readable in a row, lower-case. */
export function searchText(table, row, links) {
  return table.fields.filter((f) => SEARCHABLE.has(f.type) || f.type === "number" || f.type === "money")
    .map((f) => displayText(f, valueOf(row, f), links)).join(" \u0001 ").toLowerCase();
}
