// Tests for the check against the old file. Run: node tests/reconcile.test.mjs
import { findHeader, mapColumns, pickSheet, compareTable, allMatch, summary, toNum, isTotalsLabel } from "../reconcile.js";

let passed = 0, failed = 0;
const eq = (name, got, want) => {
  if (JSON.stringify(got) === JSON.stringify(want)) passed++;
  else { failed++; console.log(`FAIL ${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); }
};

const uren = { name: "uren", label: "Uren", title_field: "nr", fields: [
  { name: "nr", label: "Nr", type: "text" },
  { name: "klantnr", label: "Klantnr", type: "link", table: "klanten" },
  { name: "uren", label: "Uren", type: "number" },
  { name: "tarief", label: "Tarief", type: "money", formula: "[klantnr.uurtarief]" },
  { name: "bedrag", label: "Bedrag", type: "money", formula: "[uren] * [tarief]" },
  { name: "datum", label: "Datum", type: "date" },
] };
const sheet = [
  ["Urenregistratie 2026"], [],
  ["Nr", "Datum", "Klantnr", "Uren", "Tarief", "Bedrag"],
  ["U1", new Date(Date.UTC(2026, 0, 2)), "K001", 2, 85, 170],
  ["U2", new Date(Date.UTC(2026, 0, 3)), "K002", 1.5, 90, 135],
  ["U3", new Date(Date.UTC(2026, 0, 4)), "K001", 0.5, 85, 42.5],
  ["", "", "", "", "", ""],
  ["Totaal", "", "", 4, "", 347.5],
];
const app = [
  { nr: "U1", klantnr: "K001", uren: 2, tarief: 85, bedrag: 170, datum: "2026-01-02" },
  { nr: "U2", klantnr: "K002", uren: 1.5, tarief: 90, bedrag: 135, datum: "2026-01-03" },
  { nr: "U3", klantnr: "K001", uren: 0.5, tarief: 85, bedrag: 42.5, datum: "2026-01-04" },
];

eq("header", findHeader(sheet, uren.fields), 2);
eq("columns", mapColumns(uren.fields, sheet[2]), [0, 2, 3, 4, 5, 1]);
eq("sheet by name", pickSheet([{ name: "Overzicht", rows: [["x"]] }, { name: "Uren", rows: sheet }], uren), 1);
eq("sheet by columns", pickSheet([{ name: "Blad1", rows: [["a"]] }, { name: "Blad2", rows: sheet }], uren), 1);
eq("no sheet", pickSheet([{ name: "Blad1", rows: [["a", "b"]] }], uren), -1);
eq("numbers", [toNum("1.234,50"), toNum("1,234.50"), toNum("€ 12,5"), toNum("x"), toNum(""), toNum(3)], [1234.5, 1234.5, 12.5, null, null, 3]);

let r = compareTable(uren, sheet, app, "nr");
eq("same: counts", [r.header, r.old_rows, r.new_rows, r.matched, r.differ, r.only_old, r.only_new], [3, 3, 3, 3, 0, 0, 0]);
eq("same: totals", r.fields.map((f) => [f.name, f.old, f.new]), [["uren", 4, 4], ["tarief", 260, 260], ["bedrag", 347.5, 347.5]]);
eq("same: no link compared", r.mapped.includes("klantnr"), false);
eq("all match", allMatch([r]), true);

const changed = app.map((x) => ({ ...x }));
changed[1].bedrag = 136;              // a rule nobody wrote down
changed.pop();                        // a row that didn't come over
changed.push({ nr: "U9", uren: 1, tarief: 85, bedrag: 85, datum: "2026-01-09" });
r = compareTable(uren, sheet, changed, "nr");
eq("diff: counts", [r.matched, r.differ, r.only_old, r.only_new], [2, 1, 1, 1]);
eq("diff: example", r.examples, [{ key: "U2", fields: ["Bedrag"] }]);
eq("diff: bedrag", r.fields.find((f) => f.name === "bedrag"), { name: "bedrag", label: "Bedrag", old: 347.5, new: 391, rows: 3 });
eq("diff: not all", allMatch([r]), false);

const s = summary("Uren-jan.xlsx", [r], new Date(Date.UTC(2026, 0, 31, 9)));
eq("summary keeps counts", s.tables[0].differ, 3);
eq("summary has no keys", JSON.stringify(s).includes("U2"), false);
eq("summary at", s.at, "2026-01-31T09:00:00");

eq("no header", compareTable(uren, [["a", "b"], [1, 2]], app).header, -1);
eq("no table", allMatch([]), false);

eq("totals label", isTotalsLabel("Totaal:"), true);
eq("totals label summe", isTotalsLabel(" Summe "), true);
eq("totals label grand", isTotalsLabel("Grand total"), true);
eq("not totals", isTotalsLabel("Totalbetrag Mai"), false);
eq("not totals empty", isTotalsLabel(undefined), false);

console.log(`${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
