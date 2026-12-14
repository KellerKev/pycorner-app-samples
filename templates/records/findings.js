// "What we found": what an import learned about the file it read, in words. The import (PyCorner's
// "Import a file") writes findings.json into the app; the app shows it to editors (#/findings).
// It names sheets, columns and counts only, never a row's values. PyCorner keeps a copy of this
// file for the import dialog; keep the two the same.
//
// findings.json: {"file": "Orders.xlsx", "made": "2026-12-14", "items": [{"kind": ..., ...}]}
// Each item has a kind and some of: sheet, field, table, count, reason, detail, excel, cell,
// fields (names), sheets (names), row.

const REASONS = {
  other_rows: "it uses other rows, like a running total",
  total: "it adds up a whole column",
  other_sheet: "it reads another sheet",
  function: "this app has no such function",
  lookup: "its lookup could not become a link to another table",
  name: "it uses a name that isn't one cell of the workbook",
  error: "it holds an error value",
  syntax: "it could not be read",
  empty_cell: "it reads an empty cell",
  other_column: "it reads a column outside the table",
  mixed: "the rows don't all have the same formula",
  differs: "this app's results differed from the ones Excel saved",
};

/** The three groups a findings list is shown in, with the kinds in each. */
export const FINDING_GROUPS = [
  ["carried", "Carried over", ["formula_carried", "link", "constant"]],
  ["left", "Left out", ["formula_left", "form", "report", "totals_row", "header_row"]],
  ["look", "Worth a look", ["hidden_sheet", "hidden_columns", "duplicate_rows", "same_columns"]],
];

const n = (k, one, many = `${one}s`) => `${Number(k || 0).toLocaleString()} ${Number(k) === 1 ? one : many}`;
const q = (s) => `“${s}”`;
const list = (xs) => (xs || []).map(q).join(", ");

/** One finding as a sentence (plain text: escape it before putting it into HTML). */
export function findingText(f) {
  const where = f.sheet ? ` in ${f.sheet}` : "";
  switch (f.kind) {
    case "formula_carried":
      return `${q(f.field)}${where} is calculated: ${n(f.count, "formula")} became one formula of the app.`;
    case "formula_left":
      return `${q(f.field)}${where} keeps the values only: ${REASONS[f.reason] || "its formula couldn't be carried over"}`
        + `${f.reason === "differs" ? ` (${n(f.count, "row")})` : f.detail ? ` (${f.detail})` : ""}.`;
    case "constant":
      return `${q(f.field)}${where} uses the value of ${f.cell} as a fixed value: change the formula when that value changes.`;
    case "link":
      return `${q(f.field)}${where} now links to ${f.table}: ${n(f.count, "value")} match the rows there.`;
    case "form":
      return `${f.sheet} looks like a form (labels beside values), not a table: not imported.`;
    case "report":
      return `${f.sheet} looks like a report worked out from other sheets (${n(f.count, "formula")}): not imported; the dashboard shows figures like these.`;
    case "totals_row":
      return `${f.sheet}: ${f.count > 1 ? `${n(f.count, "totals row")} were` : "a totals row was"} left out; the app's report and dashboard add up columns themselves.`;
    case "header_row":
      return `${f.sheet}: the table starts at row ${f.row}; ${n((f.row || 1) - 1, "row")} above it (a title) were left out.`;
    case "hidden_sheet":
      return `${f.sheet} is hidden in the workbook.`;
    case "hidden_columns":
      return `${f.sheet} has hidden columns: ${list(f.fields)}${f.count ? `, ${n(f.count, "of them", "of them")} with formulas` : ""}.`;
    case "duplicate_rows":
      return `${f.sheet}: ${n(f.count, "row")} appear${f.count === 1 ? "s" : ""} more than once.`;
    case "same_columns":
      return `${(f.sheets || []).join(", ")} have the same columns: they could be one table with a column saying which.`;
    default:
      return "";
  }
}

/** The Excel formula a finding is about, when there is one (shown under the sentence). */
export const findingFormula = (f) => (typeof f.excel === "string" && f.excel ? (f.excel.startsWith("=") ? f.excel : `=${f.excel}`) : "");
