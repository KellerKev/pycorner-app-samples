// Do the app's rows match the old file? The comparison behind "Check against the old file"
// (check.js): per table, the rows in the old sheet and in the app, the rows found in both by their
// key, how many of those differ, and per number field the two totals. No DOM here, so tests run in
// Node (tests/reconcile.test.mjs).
//
// What leaves the browser (the result kept for the IT partner) is counts and totals only, never a
// row's values: see summary().

export const norm = (s) => String(s ?? "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]/g, "");
const TOTAL_RE = /^(totaal|totalen|total|totals|sum|summe|gesamt|gesamtsumme|grand ?total)$/i;
/** A cell that labels a totals row ("Total", "Totaal:", "Summe"), as the first import left those out. */
export const isTotalsLabel = (v) => TOTAL_RE.test(String(v ?? "").trim().replace(/[:.]$/, ""));
const NUMERIC = new Set(["number", "money"]);
const CENT = 0.005;

/** The row index (0-based, within the first 30 rows) whose cells name most of the fields, or -1. */
export function findHeader(rows, fields) {
  const want = new Set(fields.flatMap((f) => [norm(f.label), norm(f.name)]).filter(Boolean));
  let best = -1, bestHits = 0;
  rows.slice(0, 30).forEach((row, i) => {
    const hits = new Set((row || []).map(norm).filter((c) => want.has(c))).size;
    if (hits > bestHits) { best = i; bestHits = hits; }
  });
  return bestHits >= Math.min(2, fields.length) ? best : -1;
}

/** For each field, the column of the header that names it (label, then name), or -1. */
export function mapColumns(fields, header) {
  const cols = (header || []).map(norm);
  const used = new Set();
  return fields.map((f) => {
    for (const key of [norm(f.label), norm(f.name)]) {
      const i = cols.findIndex((c, j) => c && c === key && !used.has(j));
      if (i >= 0) { used.add(i); return i; }
    }
    return -1;
  });
}

/** The sheet that is this table: same name as its label or name, else the one whose header names most fields. */
export function pickSheet(sheets, table) {
  const names = [norm(table.label), norm(table.name)];
  const byName = sheets.findIndex((s) => names.includes(norm(s.name)));
  if (byName >= 0) return byName;
  let best = -1, bestHits = 0;
  sheets.forEach((s, i) => {
    const h = findHeader(s.rows, table.fields);
    if (h < 0) return;
    const hits = mapColumns(table.fields, s.rows[h]).filter((c) => c >= 0).length;
    if (hits > bestHits) { best = i; bestHits = hits; }
  });
  return best;
}

export const toNum = (v) => {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "boolean" || v == null || v === "") return null;
  let s = String(v).trim().replace(/[€$£\s]/g, "");
  if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(s) || /^-?\d+,\d+$/.test(s)) s = s.replace(/\./g, "").replace(",", ".");
  else s = s.replace(/,/g, "");
  const n = Number(s);
  return s !== "" && Number.isFinite(n) ? n : null;
};
const text = (v) => (v == null ? "" : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).trim());
const isBlank = (cells) => cells.every((c) => c === "" || c == null);

/**
 * Compare one table.
 *   table: {name, label, fields: [{name, label, type, formula?}]}
 *   sheetRows: the old sheet as rows of cells (SheetJS header: 1, with Excel's saved results)
 *   appRows: the app's rows as {field name: value}, calculated fields already worked out
 *   key: the field rows are matched by (the table's title field), or ""
 * -> {name, label, sheet, header, mapped: [field names], old_rows, new_rows, matched, differ,
 *     only_old, only_new, fields: [{name, label, old, new, rows}], examples: [{key, fields}]}
 * examples (the first rows that differ) stay in the browser: summary() leaves them out.
 */
export function compareTable(table, sheetRows, appRows, key = "") {
  const out = { name: table.name, label: table.label, header: -1, mapped: [], old_rows: 0, new_rows: appRows.length,
    matched: 0, differ: 0, only_old: 0, only_new: 0, fields: [], examples: [] };
  const h = findHeader(sheetRows, table.fields);
  if (h < 0) return out;
  out.header = h + 1;
  const cols = mapColumns(table.fields, sheetRows[h]);
  const mapped = table.fields.map((f, i) => ({ f, c: cols[i] })).filter((x) => x.c >= 0 && x.f.type !== "link");
  out.mapped = mapped.map((x) => x.f.name);
  const keyCol = mapped.find((x) => x.f.name === key) || mapped.find((x) => !NUMERIC.has(x.f.type) && x.f.formula === undefined);
  const first = mapped[0];
  const old = [];
  for (const row of sheetRows.slice(h + 1)) {
    const cells = mapped.map((x) => row?.[x.c]);
    if (isBlank(cells)) continue;
    if (isTotalsLabel(text(row?.[first.c]))) continue;            // a totals row, as the import left out
    old.push(Object.fromEntries(mapped.map((x) => [x.f.name, row?.[x.c]])));
  }
  out.old_rows = old.length;
  for (const { f } of mapped.filter((x) => NUMERIC.has(x.f.type))) {
    const sum = (rows) => rows.reduce((a, r) => a + (toNum(r[f.name]) ?? 0), 0);
    out.fields.push({ name: f.name, label: f.label, old: round2(sum(old)), new: round2(sum(appRows)), rows: old.length });
  }
  if (keyCol) {
    const index = (rows) => {
      const m = new Map();
      for (const r of rows) { const k = norm(text(r[keyCol.f.name])); if (k) m.set(k, [...(m.get(k) || []), r]); }
      return m;
    };
    const a = index(old), b = index(appRows);
    for (const [k, rs] of a) {
      const theirs = b.get(k) || [];
      const n = Math.min(rs.length, theirs.length);
      out.only_old += rs.length - n;
      for (let i = 0; i < n; i++) {
        out.matched++;
        const bad = mapped.filter(({ f }) => differs(f, rs[i][f.name], theirs[i][f.name])).map(({ f }) => f.label);
        if (bad.length) { out.differ++; if (out.examples.length < 20) out.examples.push({ key: text(rs[i][keyCol.f.name]), fields: bad }); }
      }
    }
    for (const [k, rs] of b) out.only_new += Math.max(0, rs.length - (a.get(k) || []).length);
  }
  return out;
}

const round2 = (n) => Math.round(n * 100) / 100;

function differs(field, a, b) {
  if (NUMERIC.has(field.type)) {
    const x = toNum(a), y = toNum(b);
    if (x == null && y == null) return false;
    return x == null || y == null || Math.abs(x - y) >= CENT;
  }
  if (field.type === "date" || field.type === "datetime") {
    const d = (v) => (v instanceof Date ? v.toISOString().slice(0, field.type === "date" ? 10 : 16) : text(v).replace(" ", "T").slice(0, field.type === "date" ? 10 : 16));
    return d(a) !== d(b);
  }
  if (field.type === "bool") {
    const t = (v) => (v === true || /^(true|yes|ja|1|waar|wahr)$/i.test(text(v)));
    return t(a) !== t(b);
  }
  return norm(text(a)) !== norm(text(b));
}

/** Every table matches: as many rows, none differing or missing, every total to the cent. */
export function allMatch(tables) {
  return tables.length > 0 && tables.every((t) => t.header >= 0 && t.old_rows === t.new_rows && !t.differ && !t.only_old && !t.only_new
    && t.fields.every((f) => Math.abs(f.old - f.new) < CENT));
}

/** What is kept for the IT partner: counts and totals, never a row's values or keys. */
export function summary(file, tables, at = new Date()) {
  return {
    file: String(file || "").slice(0, 200),
    at: at.toISOString().slice(0, 19),
    tables: tables.map((t) => ({ name: t.name, label: t.label, old_rows: t.old_rows, new_rows: t.new_rows,
      matched: t.matched, differ: t.differ + t.only_old + t.only_new,
      fields: t.fields.map((f) => ({ name: f.name, label: f.label, old: f.old, new: f.new, rows: f.rows })) })),
  };
}
