// Tests for calculated fields and the Excel translation. Run: node tests/formula.test.mjs
import {
  compile, evaluate, calculator, checkFormula, fromExcel, sameResult, print, toFormulaValue, fromFormulaValue,
  dateToSerial, serialToDate, colToIndex, indexToCol, FormulaSyntaxError, isFormulaError,
} from "../formula.js";

let passed = 0, failed = 0;
function check(name, got, want) {
  const g = isFormulaError(got) ? got.code : got;
  const ok = typeof want === "number" && typeof g === "number" ? Math.abs(g - want) < 1e-9 : JSON.stringify(g) === JSON.stringify(want);
  if (ok) passed++;
  else { failed++; console.log(`FAIL ${name}: got ${JSON.stringify(g)}, want ${JSON.stringify(want)}`); }
}
function throws(name, fn, pattern) {
  try { fn(); failed++; console.log(`FAIL ${name}: did not throw`); }
  catch (e) {
    if (e instanceof FormulaSyntaxError && (!pattern || pattern.test(e.message))) passed++;
    else { failed++; console.log(`FAIL ${name}: threw ${e.message}`); }
  }
}

// one table, values as stored in records
const FIELDS = [
  { name: "qty", type: "number" }, { name: "price", type: "money" }, { name: "name", type: "text" },
  { name: "first", type: "text" }, { name: "last", type: "text" }, { name: "from", type: "date" }, { name: "due", type: "date" },
  { name: "done", type: "bool" }, { name: "note", type: "text" }, { name: "rate", type: "number" },
];
const calc = (formula, data = {}, type = "number") => {
  const tables = new Map([["t", { fields: [...FIELDS, { name: "out", type, formula }] }]]);
  const c = calculator({ tables, resolve: () => null, title: (t, v) => String(v) });
  const r = c.value("t", data, tables.get("t").fields.at(-1));
  return r.error || r.value;
};
const row = { qty: 3, price: 19.99, name: "Laptop", first: "Ada", last: "Lovelace", from: "2026-03-01", due: "2026-03-31", done: false, rate: 0.19 };

// arithmetic and precedence (Excel's: negation before ^, ^ before * /)
check("times", calc("[qty] * [price]", row), 59.97);
check("precedence", calc("1 + 2 * 3", {}), 7);
check("parens", calc("(1 + 2) * 3", {}), 9);
check("neg before power", calc("-2^2", {}), 4);
check("power left to right", calc("2^3^2", {}), 64);
check("percent", calc("200 * 15%", {}), 30);
check("div by zero", calc("[qty] / 0", row), "#DIV/0!");
check("empty field is 0", calc("[qty] + 1", {}), 1);
check("text number", calc('"4" * 2', {}), 8);
check("text not number", calc('"four" * 2', {}), "#VALUE!");
check("bool in arithmetic", calc("TRUE + 1", {}), 2);
check("float noise", calc("0.1 + 0.2", {}, "text"), "0.3");
// comparisons
check("eq", calc("[qty] = 3", row, "bool"), true);
check("neq", calc('[name] <> "laptop"', row, "bool"), false);           // text compares without case
check("empty = 0", calc("[qty] = 0", {}, "bool"), true);
check("empty = text", calc('[name] = ""', {}, "bool"), true);
check("number < text", calc('5 < "a"', {}, "bool"), true);
// text
check("join", calc('[first] & " " & [last]', row, "text"), "Ada Lovelace");
check("join number", calc('"Qty: " & [qty]', row, "text"), "Qty: 3");
check("join empty", calc('[note] & "!"', row, "text"), "!");
check("CONCAT", calc('CONCAT([first], "-", [last])', row, "text"), "Ada-Lovelace");
check("TEXTJOIN skips empty", calc('TEXTJOIN(", ", TRUE, [first], [note], [last])', row, "text"), "Ada, Lovelace");
check("LEFT", calc("LEFT([name], 3)", row, "text"), "Lap");
check("RIGHT", calc("RIGHT([name], 3)", row, "text"), "top");
check("MID", calc("MID([name], 2, 3)", row, "text"), "apt");
check("LEN", calc("LEN([name])", row), 6);
check("UPPER", calc("UPPER([first])", row, "text"), "ADA");
check("PROPER", calc('PROPER("ada LOVELACE")', {}, "text"), "Ada Lovelace");
check("TRIM", calc('TRIM("  a   b ")', {}, "text"), "a b");
check("SUBSTITUTE", calc('SUBSTITUTE("a-b-c", "-", "+")', {}, "text"), "a+b+c");
check("SUBSTITUTE nth", calc('SUBSTITUTE("a-b-c", "-", "+", 2)', {}, "text"), "a-b+c");
check("FIND", calc('FIND("t", [name])', row), 4);
check("SEARCH", calc('SEARCH("TOP", [name])', row), 4);
check("FIND missing", calc('FIND("z", [name])', row), "#VALUE!");
check("VALUE", calc('VALUE("1 234")', {}), 1234);
// logic
check("IF", calc('IF([qty] > 2, "many", "few")', row, "text"), "many");
check("IF no else", calc("IF([qty] > 5, 1)", row, "bool"), false);
check("IF lazy", calc("IF(TRUE, 1, 1/0)", {}), 1);
check("IFS", calc('IFS([qty] > 5, "a", [qty] > 2, "b")', row, "text"), "b");
check("IFS none", calc('IFS([qty] > 5, "a")', row, "text"), "#N/A");
check("AND", calc("AND([qty] > 1, [price] < 20)", row, "bool"), true);
check("OR", calc("OR([done], [qty] = 4)", row, "bool"), false);
check("NOT", calc("NOT([done])", row, "bool"), true);
check("IFERROR", calc("IFERROR([qty] / 0, 0)", row), 0);
check("ISBLANK", calc("ISBLANK([note])", row, "bool"), true);
check("error passes on", calc("1 + [qty] / 0", row), "#DIV/0!");
// numbers
check("ROUND", calc("ROUND([qty] * [price], 1)", row), 60);
check("ROUND half away", calc("ROUND(2.5, 0)", {}), 3);
check("ROUND -2.5", calc("ROUND(-2.5, 0)", {}), -3);
check("ROUND 1.005", calc("ROUND(1.005, 2)", {}), 1.01);
check("ROUND tens", calc("ROUND(1234, -2)", {}), 1200);
check("ROUNDUP", calc("ROUNDUP(1.21, 1)", {}), 1.3);
check("ROUNDDOWN", calc("ROUNDDOWN(-1.29, 1)", {}), -1.2);
check("INT", calc("INT(-1.5)", {}), -2);
check("MOD sign", calc("MOD(-3, 2)", {}), 1);
check("SUM", calc("SUM([qty], [price], 1)", row), 23.99);
check("SUM skips text fields", calc("SUM([qty], [name])", row), 3);
check("SUM reads typed text", calc('SUM([qty], "2")', row), 5);
check("AVERAGE", calc("AVERAGE([qty], 5)", row), 4);
check("AVERAGE none", calc("AVERAGE([note])", row), "#DIV/0!");
check("MIN MAX", calc("MAX([qty], 10) - MIN([qty], 10)", row), 7);
check("COUNT", calc("COUNT([qty], [name], [price])", row), 2);
check("SQRT neg", calc("SQRT(-1)", {}), "#NUM!");
// dates are day numbers
check("serial", dateToSerial(2025, 1, 1), 45658);
check("serial back", serialToDate(45658), "2025-01-01");
check("date diff", calc("[due] - [from]", row), 30);
check("DAYS", calc("DAYS([due], [from])", row), 30);
check("date + days", calc("[from] + 30", row, "date"), "2026-03-31");
check("DATEDIF m", calc('DATEDIF([from], [due], "m")', row), 0);
check("DATEDIF y", calc('DATEDIF(DATE(2020, 5, 10), DATE(2026, 5, 9), "Y")', {}), 5);
check("DATEDIF backwards", calc('DATEDIF([due], [from], "d")', row), "#NUM!");
check("YEAR MONTH DAY", calc("YEAR([due]) * 10000 + MONTH([due]) * 100 + DAY([due])", row), 20260331);
check("EDATE", calc("EDATE([due], 1)", row, "date"), "2026-04-30");
check("EOMONTH", calc("EOMONTH([from], 0)", row, "date"), "2026-03-31");
check("WEEKDAY", calc("WEEKDAY([from])", row), 1);                 // 1 March 2026 is a Sunday
check("WEEKDAY monday", calc("WEEKDAY([from], 2)", row), 7);
check("NETWORKDAYS", calc("NETWORKDAYS([from], [due])", row), 22);
check("date compare", calc("[due] > [from]", row, "bool"), true);
check("DATE month overflow", calc("DATE(2026, 13, 1)", {}, "date"), "2027-01-01");
check("datetime out", fromFormulaValue("datetime", 45658.5), "2025-01-01T12:00");
check("date in", toFormulaValue("date", "2025-01-01"), 45658);
check("date in from Date", toFormulaValue("date", new Date(2025, 0, 1)), 45658);
// result types
check("money result", calc('"12.50"', {}, "money"), 12.5);
check("bool result", calc("1", {}, "bool"), true);
check("empty text leaves a number empty", calc('IF([done], 1, "")', row), null);
check("text result of date", calc("[from]", row, "text"), "46082");

// reading formulas
throws("unclosed paren", () => compile("(1 + 2"), /closed/);
throws("unknown function", () => compile("FOO(1)"), /FOO/);
throws("arg count", () => compile("ROUND()"), /ROUND/);
throws("bad field", () => compile("[a b]"), /field name/);
throws("stray", () => compile("1 2"), /out of place/);
check("refs", compile("[a] + [b.c] + [a]").refs, ["a", "b.c"]);
check("semicolon args", calc("ROUND(1.26; 1)", {}), 1.3);
check("leading =", calc("=1+1", {}), 2);
check("print", print(compile('IF([a] > 1, [b] * (2 + 3), "x""y")').tree), 'IF([a] > 1, [b] * (2 + 3), "x""y")');
check("print neg", print(compile("-(1 + 2) ^ 2").tree), "-(1 + 2) ^ 2");
check("print keeps meaning", print(compile("1 - (2 - 3)").tree), "1 - (2 - 3)");

// links: [item.price] reads the linked row
{
  const tables = new Map([
    ["items", { fields: [{ name: "name", type: "text" }, { name: "price", type: "money" }] }],
    ["loans", { fields: [{ name: "item", type: "link", table: "items" }, { name: "days", type: "number" },
      { name: "cost", type: "money", formula: "[item.price] * [days]" }, { name: "what", type: "text", formula: "[item]" },
      { name: "twice", type: "money", formula: "[cost] * 2" }] }],
  ]);
  const itemRows = { r1: { name: "Camera", price: 12 } };
  const c = calculator({ tables, resolve: (t, v) => (itemRows[v] ? { data: itemRows[v] } : null), title: (t, v) => itemRows[v]?.name ?? String(v) });
  const loans = tables.get("loans").fields;
  check("link lookup", c.value("loans", { item: "r1", days: 3 }, loans[2]).value, 36);
  check("link title", c.value("loans", { item: "r1", days: 3 }, loans[3]).value, "Camera");
  check("formula of formula", c.value("loans", { item: "r1", days: 3 }, loans[4]).value, 72);
  check("link missing", c.value("loans", { item: "nope", days: 3 }, loans[2]).error.code, "#N/A");
  check("link empty", c.value("loans", { days: 3 }, loans[2]).error.code, "#N/A");
}
// a loop gives #REF!, not a hang
{
  const fields = [{ name: "a", type: "number", formula: "[b] + 1" }, { name: "b", type: "number", formula: "[a] + 1" }];
  const tables = new Map([["t", { fields }]]);
  const c = calculator({ tables, resolve: () => null });
  check("loop", c.value("t", {}, fields[0]).error.code, "#REF!");
  check("checkFormula loop", /own result/.test(checkFormula("[b] + 1", { name: "t", fields }, tables)), true);
}
{
  const t = { name: "loans", label: "Loans", fields: [{ name: "item", type: "link", table: "items" }, { name: "days", type: "number" }] };
  const tables = new Map([["items", { fields: [{ name: "price" }] }], ["loans", t]]);
  check("checkFormula ok", checkFormula("[item.price] * [days]", t, tables), "");
  check("checkFormula missing", /no field “nope”/.test(checkFormula("[nope]", t, tables)), true);
  check("checkFormula not a link", /isn't a link/.test(checkFormula("[days.x]", t, tables)), true);
  check("checkFormula syntax", /closed/.test(checkFormula("(1", t, tables)), true);
}

// ─── Excel ────────────────────────────────────────────────────────────────
check("colToIndex", colToIndex("AA"), 26);
check("indexToCol", indexToCol(27), "AB");

// an "Orders" sheet: header in row 1, data in rows 2..41; A name, B qty, C price, D date, E (formula)
const columns = new Map([[0, "name"], [1, "qty"], [2, "price"], [3, "from"], [4, "total"]]);
const constants = { "Orders!H1": 0.19, "Settings!B2": 0.21, "Orders!H3": null };
const opts = (row, extra = {}) => ({
  at: { sheet: "Orders", row },
  table: { sheet: "Orders", first: 2, last: 41, columns },
  cell: (sheet, col, r) => constants[`${sheet}!${indexToCol(col)}${r}`],
  name: (n) => (n === "TaxRate" ? { sheet: "Settings", col: 1, row: 2 } : null),
  header: (h) => ({ Qty: "qty", "Unit price": "price" })[h] || null,
  lookup: ({ field, sheet, keyCol, valueCol }) => (field === "name" && sheet === "Products" && keyCol === 0 ? ["name", "price", "stock"][valueCol] || null : null),
  ...extra,
});
const xl = (f, row = 5, extra) => { const r = fromExcel(f, opts(row, extra)); return r.formula ?? `!${r.reason}${r.detail ? `:${r.detail}` : ""}`; };
check("xl same row", xl("=B5*C5"), "[qty] * [price]");
check("xl absolute col", xl("=$B5*$C5"), "[qty] * [price]");
check("xl same text every row", xl("=B6*C6", 6), "[qty] * [price]");
check("xl lower case", xl("=b5*c5"), "[qty] * [price]");
check("xl constant cell", xl("=C5*(1+$H$1)"), "[price] * (1 + 0.19)");
check("xl other sheet constant", xl("=C5*Settings!$B$2"), "[price] * 0.21");
check("xl defined name", xl("=C5*TaxRate"), "[price] * 0.21");
{
  const dated = { cell: (sheet, col, r) => ({ "Orders!H1": new Date(Date.UTC(2026, 0, 1)), "Orders!H2": new Date(Date.UTC(2026, 0, 1, 12)) })[`${sheet}!${indexToCol(col)}${r}`] };
  check("xl date constant", xl("=E5-$H$1", 5, dated), "[total] - DATE(2026, 1, 1)");
  check("xl date and time constant", xl("=$H$2", 5, dated), "DATE(2026, 1, 1) + 0.5");
}
check("xl unknown name", xl("=C5*Discount"), "!name:Discount");
check("xl empty constant", xl("=C5*$H$3"), "!empty_cell:H3");
check("xl running total", xl("=E4+B5"), "!other_rows:E4");
check("xl total", xl("=SUM(B2:B41)", 42), "!total:B");
check("xl column total", xl("=SUM(B:B)"), "!total");
check("xl row sum", xl("=SUM(B5:C5)"), "SUM([qty], [price])");
check("xl row sum skips gaps", xl("=SUM(A5:C5)"), "SUM([name], [qty], [price])");
check("xl IF", xl('=IF(B5>10,"bulk","single")'), 'IF([qty] > 10, "bulk", "single")');
check("xl AND OR", xl("=AND(B5>1,OR(C5<5,C5>10))"), "AND([qty] > 1, OR([price] < 5, [price] > 10))");
check("xl ROUND", xl("=ROUND(B5*C5,2)"), "ROUND([qty] * [price], 2)");
check("xl text join", xl('=A5&" x"&B5'), '[name] & " x" & [qty]');
check("xl CONCATENATE", xl('=CONCATENATE(A5," (",B5,")")'), 'CONCATENATE([name], " (", [qty], ")")');
check("xl date diff", xl("=TODAY()-D5"), "TODAY() - [from]");
check("xl DATEDIF", xl('=DATEDIF(D5,TODAY(),"m")'), 'DATEDIF([from], TODAY(), "m")');
check("xl xlfn prefix", xl("=_xlfn.DAYS(TODAY(),D5)"), "DAYS(TODAY(), [from])");
check("xl percent", xl("=C5*19%"), "[price] * 19%");
check("xl structured", xl("=[@Qty]*[@[Unit price]]"), "[qty] * [price]");
check("xl structured this row", xl("=Orders[[#This Row],[Qty]]*2"), "[qty] * 2");
check("xl structured column", xl("=SUM(Orders[Qty])"), "!total:Qty");
check("xl unknown function", xl("=SUMIF(A:A,A5,B:B)"), "!function:SUMIF");
check("xl other sheet range", xl("=COUNTA(Items!A:A)"), "!other_sheet:Items");
check("xl error literal", xl("=IF(B5>0,C5,#N/A)"), "!error:#N/A");
check("xl array", xl("={1,2}"), "!syntax:an array of values");
check("xl other column outside table", xl("=B5*G5"), "!other_column:G");
check("xl VLOOKUP", xl("=VLOOKUP(A5,Products!$A$2:$C$99,2,FALSE)"), "[name.price]");
check("xl VLOOKUP whole columns", xl("=B5*VLOOKUP(A5,Products!A:C,2,0)"), "[qty] * [name.price]");
check("xl VLOOKUP FALSE() (LibreOffice)", xl("=VLOOKUP(A5,Products!$A$2:$C$99,2,FALSE())"), "[name.price]");
check("xl VLOOKUP nearest", xl("=VLOOKUP(A5,Products!A:C,2)"), "!lookup:VLOOKUP without FALSE (a nearest match)");
check("xl VLOOKUP unknown sheet", xl("=VLOOKUP(A5,Stock!A:C,2,FALSE)"), "!lookup:VLOOKUP");
check("xl XLOOKUP", xl('=XLOOKUP(A5,Products!A:A,Products!C:C,"none")'), 'IFNA([name.stock], "none")');
{
  const r = fromExcel("=C5*Settings!$B$2", opts(5));
  check("xl constants listed", r.constants, ["Settings!B2"]);
  const l = fromExcel("=VLOOKUP(A5,Products!A:C,2,FALSE)", opts(5));
  check("xl lookups listed", l.lookups, [{ field: "name", sheet: "Products" }]);
}
// the translation reads back and works the same
check("xl round trip", calc(xl("=ROUND(B5*C5*(1+$H$1),2)"), row), 71.36);

// Excel's saved results against ours
check("same number", sameResult(59.97, 59.970000000000006), true);
check("different number", sameResult(59.97, 60), false);
check("same text", sameResult("Ada", "Ada"), true);
check("same bool", sameResult(true, true), true);
check("no saved result", sameResult(undefined, 5), true);
check("empty vs 0", sameResult("", 0), true);
check("date vs serial", sameResult(new Date(2025, 0, 1), 45658), true);

console.log(`${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
