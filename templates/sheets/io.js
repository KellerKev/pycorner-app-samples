// Files in and out: tab-separated text for the clipboard, .csv, and .xlsx (through the vendored
// spreadsheet library in lib/xlsx.full.min.js, loaded the first time it is needed).

import { addr, parseAddr, colName, isErr, serialToDate } from "./formula.js";

// ─── tab-separated text (what other spreadsheet programs put on the clipboard) ─

/** "a\tb\n1\t2" -> [["a","b"],["1","2"]]; quoted fields may hold tabs, line breaks and "" */
export function parseDelimited(text, sep = "\t") {
  const rows = [];
  let row = [], field = "", i = 0, quoted = false;
  text = text.replace(/\r\n?/g, "\n");
  while (i < text.length) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        quoted = false; i++; continue;
      }
      field += ch; i++; continue;
    }
    if (ch === '"' && field === "") { quoted = true; i++; continue; }
    if (ch === sep) { row.push(field); field = ""; i++; continue; }
    if (ch === "\n") { row.push(field); rows.push(row); row = []; field = ""; i++; continue; }
    field += ch; i++;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows;
}

export function writeDelimited(rows, sep = "\t") {
  const cell = (v) => {
    const s = v == null ? "" : String(v);
    return s.includes(sep) || /["\n\r]/.test(s) || (sep === "," && s.includes(";")) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return rows.map((r) => r.map(cell).join(sep)).join(sep === "\t" ? "\n" : "\r\n");
}

/** Comma, semicolon or tab: whichever the first lines use most. */
export function guessSeparator(text) {
  const head = text.split(/\r?\n/).slice(0, 5).join("\n");
  const count = (ch) => head.split(ch).length - 1;
  return [",", ";", "\t"].sort((a, b) => count(b) - count(a))[0];
}

// ─── .xlsx through the vendored library ─────────────────────────────────────

let xlsxPromise = null;
export function loadXlsx() {
  if (globalThis.XLSX) return Promise.resolve(globalThis.XLSX);
  xlsxPromise ??= new Promise((resolve, reject) => {
    const s = Object.assign(document.createElement("script"), { src: "lib/xlsx.full.min.js" });
    s.onload = () => resolve(globalThis.XLSX);
    s.onerror = () => { xlsxPromise = null; reject(new Error("The spreadsheet library could not be loaded.")); };
    document.head.append(s);
  });
  return xlsxPromise;
}

// number formats of other programs -> ours
function formatFromCode(XLSX, z) {
  if (!z || z === "General") return null;
  if (XLSX.SSF.is_date(z)) return "date";
  if (z.includes("%")) return "percent";
  if (/[€$£¥]|\[\$/.test(z)) return "currency";
  if (/0\.00/.test(z) || /#,##0/.test(z)) return "number";
  return null;
}

/** An .xlsx (ArrayBuffer) -> {sheets: [{name, rows, cols, cells, widths}]} with values and formulas */
export async function readXlsx(buffer, { minRows = 50, minCols = 26 } = {}) {
  const XLSX = await loadXlsx();
  const wb = XLSX.read(buffer, { type: "array", cellFormula: true, cellNF: true, cellDates: false });
  const sheets = wb.SheetNames.map((name) => {
    const ws = wb.Sheets[name];
    const cells = {};
    let maxR = 0, maxC = 0;
    for (const key of Object.keys(ws)) {
      if (key[0] === "!") continue;
      const p = parseAddr(key);
      if (!p) continue;
      const cell = ws[key];
      let v;
      if (cell.f) v = "=" + cell.f;
      else if (cell.t === "n") v = String(cell.v);
      else if (cell.t === "b") v = cell.v ? "TRUE" : "FALSE";
      else if (cell.t === "e") v = cell.w || "#N/A";
      else if (cell.t === "d") v = cell.v instanceof Date ? cell.v.toISOString().slice(0, 10) : String(cell.v);
      else if (cell.v == null || cell.v === "") continue;
      else v = String(cell.v);
      // text that would read as a number or formula stays text
      if (cell.t === "s" && (/^[=+-]?[\d.]/.test(v) || v.startsWith("=") || /^(true|false)$/i.test(v))) v = "'" + v;
      const out = { v };
      const f = formatFromCode(XLSX, cell.z);
      if (f) out.f = f;
      cells[addr(p.r, p.c)] = out;
      maxR = Math.max(maxR, p.r); maxC = Math.max(maxC, p.c);
    }
    const widths = {};
    (ws["!cols"] || []).forEach((col, i) => {
      if (!col) return;
      const px = col.wpx || (col.wch ? Math.round(col.wch * 7 + 12) : 0);
      if (px) widths[i] = Math.max(32, Math.min(480, px));
    });
    return { name: name.slice(0, 60), rows: Math.max(minRows, maxR + 21), cols: Math.max(minCols, maxC + 1), cells, widths };
  });
  return { sheets };
}

// the error numbers .xlsx files use (#CYCLE! and #ERROR! have none and are written as #VALUE!)
const ERROR_CODES = { "#NULL!": 0x00, "#DIV/0!": 0x07, "#VALUE!": 0x0F, "#REF!": 0x17, "#NAME?": 0x1D, "#NUM!": 0x24, "#N/A": 0x2A };

/**
 * The workbook as an .xlsx Blob. `valueOf(sheet, r, c)` gives the worked-out value (written next
 * to each formula, so other programs show it before they recalculate).
 */
export async function writeXlsx(book, valueOf, { currencySymbol = "€" } = {}) {
  const XLSX = await loadXlsx();
  const wb = XLSX.utils.book_new();
  const codes = { number: "#,##0.00", percent: "0.0%", currency: `"${currencySymbol}"#,##0.00`, date: "yyyy-mm-dd" };
  const used = new Set();
  for (const sheet of book.sheets) {
    const ws = {};
    let maxR = 0, maxC = 0;
    for (const [key, cell] of Object.entries(sheet.cells)) {
      const p = parseAddr(key);
      if (!p || cell.v == null || cell.v === "") continue;
      const value = valueOf(sheet, p.r, p.c);
      const out = {};
      if (isErr(value)) { out.t = "e"; out.v = ERROR_CODES[value.code] ?? 0x0F; out.w = value.code; }
      else if (typeof value === "number") { out.t = "n"; out.v = value; }
      else if (typeof value === "boolean") { out.t = "b"; out.v = value; }
      else { out.t = "s"; out.v = value == null ? "" : String(value); }
      if (String(cell.v).startsWith("=")) out.f = String(cell.v).slice(1);
      if (cell.f && codes[cell.f]) out.z = codes[cell.f];
      ws[key] = out;
      maxR = Math.max(maxR, p.r); maxC = Math.max(maxC, p.c);
    }
    ws["!ref"] = `A1:${colName(maxC)}${maxR + 1}`;
    const cols = [];
    for (let c = 0; c <= maxC; c++) cols.push(sheet.widths?.[c] ? { wpx: sheet.widths[c] } : {});
    ws["!cols"] = cols;
    // sheet names elsewhere: at most 31 characters, none of : \ / ? * [ ]
    let name = sheet.name.replace(/[:\\/?*[\]]/g, " ").slice(0, 31) || "Sheet";
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${name.slice(0, 27)} (${n})`;
    used.add(name.toLowerCase());
    XLSX.utils.book_append_sheet(wb, ws, name);
  }
  const data = XLSX.write(wb, { type: "array", bookType: "xlsx" });
  return new Blob([data], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

/** A date serial as yyyy-mm-dd (for .csv and the clipboard) */
export function isoDate(serial) {
  const d = serialToDate(serial);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}
