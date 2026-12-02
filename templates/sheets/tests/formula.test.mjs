// Tests for the formula engine. Run: node tests/formula.test.mjs
import { Engine, ERR, isErr, shiftFormula, renameSheetInFormula, parseLiteral, colName, colIndex, dateToSerial } from "../formula.js";

let passed = 0, failed = 0;
function check(name, got, want) {
  const g = isErr(got) ? got.code : got;
  const ok = typeof want === "number" && typeof g === "number" ? Math.abs(g - want) < 1e-9 : g === want;
  if (ok) passed++;
  else { failed++; console.log(`FAIL ${name}: got ${JSON.stringify(g)}, want ${JSON.stringify(want)}`); }
}

// a workbook from {Sheet: {A1: "input"}}
function book(spec, today = 46000) {
  const sheets = Object.entries(spec).map(([name, cells], i) => ({
    id: "s" + i, name, cells: Object.fromEntries(Object.entries(cells).map(([a, v]) => [a, { v }])),
  }));
  const e = new Engine({ today: () => today });
  e.load(sheets);
  const idOf = (name) => sheets.find((s) => s.name === name).id;
  const at = (a, sheet = sheets[0].name) => {
    const m = /^([A-Z]+)(\d+)$/.exec(a);
    return e.get(idOf(sheet), +m[2] - 1, colIndex(m[1]));
  };
  const set = (a, v, sheet = sheets[0].name) => {
    const m = /^([A-Z]+)(\d+)$/.exec(a);
    e.set([{ sid: idOf(sheet), r: +m[2] - 1, c: colIndex(m[1]), input: v }]);
  };
  return { e, at, set };
}
const calc = (formula, cells = {}) => {
  const b = book({ Sheet1: { ...cells, Z99: formula } });
  return b.at("Z99");
};

// addresses and literals
check("colName 0", colName(0), "A");
check("colName 25", colName(25), "Z");
check("colName 26", colName(26), "AA");
check("colName 701", colName(701), "ZZ");
check("colIndex AA", colIndex("AA"), 26);
check("literal number", parseLiteral("12.5"), 12.5);
check("literal thousands", parseLiteral("1,234.5"), 1234.5);
check("literal percent", parseLiteral("15%"), 0.15);
check("literal text", parseLiteral("hello"), "hello");
check("literal apostrophe", parseLiteral("'123"), "123");
check("literal bool", parseLiteral("true"), true);
check("literal date", parseLiteral("2026-01-31"), dateToSerial(2026, 1, 31));
check("date serial known", dateToSerial(2000, 1, 1), 36526);

// arithmetic and precedence
check("add", calc("=1+2"), 3);
check("precedence", calc("=2+3*4"), 14);
check("parentheses", calc("=(2+3)*4"), 20);
check("power", calc("=2^10"), 1024);
check("power left-assoc", calc("=2^3^2"), 64);
check("unary minus before power", calc("=-2^2"), 4);
check("percent", calc("=50%"), 0.5);
check("division", calc("=7/2"), 3.5);
check("div by zero", calc("=1/0"), "#DIV/0!");
check("concat op", calc('="a"&"b"&1'), "ab1");
check("string escape", calc('="say ""hi"""'), 'say "hi"');
check("text + number", calc('="x"+1'), "#VALUE!");
check("numeric text + number", calc('="2"+1'), 3);
check("empty ref is 0", calc("=A1+1"), 1);
check("bool arithmetic", calc("=TRUE+1"), 2);

// comparisons
check("eq", calc("=1=1"), true);
check("neq", calc("=1<>1"), false);
check("lt", calc("=1<2"), true);
check("text case-insensitive", calc('="ABC"="abc"'), true);
check("number < text", calc('=5<"a"'), true);
check("ge", calc("=3>=3"), true);

// references
check("ref", calc("=A1*2", { A1: "21" }), 42);
check("abs ref", calc("=$A$1+$B1+C$1", { A1: "1", B1: "2", C1: "3" }), 6);
check("range sum", calc("=SUM(A1:A3)", { A1: "1", A2: "2", A3: "3" }), 6);
check("reversed range", calc("=SUM(A3:A1)", { A1: "1", A2: "2", A3: "3" }), 6);
check("range as value", calc("=A1:A2", { A1: "1", A2: "2" }), "#VALUE!");
check("unknown name", calc("=foo+1"), "#NAME?");
check("unknown function", calc("=NOPE(1)"), "#NAME?");
check("syntax error", calc("=1+"), "#ERROR!");
check("syntax error 2", calc("=SUM(1,2"), "#ERROR!");
check("error literal", calc("=#N/A"), "#N/A");

// other sheets
{
  const b = book({ Budget: { A1: "='Sheet 2'!B2*2", A2: "=Income!A1+1", A3: "=Missing!A1", A4: "=SUM('Sheet 2'!B1:B3)" },
                   "Sheet 2": { B1: "1", B2: "5", B3: "10" }, Income: { A1: "100" } });
  check("quoted sheet ref", b.at("A1"), 10);
  check("bare sheet ref", b.at("A2"), 101);
  check("missing sheet", b.at("A3"), "#REF!");
  check("sheet range", b.at("A4"), 16);
  b.set("B2", "7", "Sheet 2");
  check("cross-sheet recalc", b.at("A1"), 14);
  check("cross-sheet range recalc", b.at("A4"), 18);
}

// functions
const nums = { A1: "4", A2: "8", A3: "hello", A4: "", A5: "TRUE", B1: "15" };
check("SUM ignores text in refs", calc("=SUM(A1:A5)", nums), 12);
check("SUM direct text error", calc('=SUM(1,"x")'), "#VALUE!");
check("SUM direct numeric text", calc('=SUM(1,"2")'), 3);
check("SUM single ref with text", calc("=SUM(A3)", nums), 0);
check("AVERAGE", calc("=AVERAGE(A1:A5)", nums), 6);
check("AVERAGE empty", calc("=AVERAGE(C1:C3)"), "#DIV/0!");
check("MIN", calc("=MIN(A1:A3, 2)", nums), 2);
check("MAX", calc("=MAX(A1:A3)", nums), 8);
check("MAX empty", calc("=MAX(C1:C3)"), 0);
check("COUNT", calc("=COUNT(A1:A5)", nums), 2);
check("COUNTA", calc("=COUNTA(A1:A5)", nums), 4);
check("IF true", calc('=IF(A1>3,"big","small")', nums), "big");
check("IF false", calc('=IF(A1>5,"big","small")', nums), "small");
check("IF no else", calc("=IF(FALSE,1)"), false);
check("IF lazy", calc("=IF(TRUE,1,1/0)"), 1);
check("AND", calc("=AND(TRUE,1,A1>3)", nums), true);
check("OR", calc("=OR(FALSE,0)"), false);
check("NOT", calc("=NOT(A1=4)", nums), false);
check("ROUND", calc("=ROUND(2.345,2)"), 2.35);
check("ROUND half away", calc("=ROUND(-2.5,0)"), -3);
check("ROUND neg digits", calc("=ROUND(1234,-2)"), 1200);
check("ROUND 1.005", calc("=ROUND(1.005,2)"), 1.01);
check("ABS", calc("=ABS(-3)"), 3);
check("CONCAT", calc('=CONCAT("a",A1,"-",A1:A2)', nums), "a4-48");
check("CONCATENATE", calc('=CONCATENATE("x","y")'), "xy");
check("LEN", calc('=LEN("hello")'), 5);
check("UPPER", calc('=UPPER("abc")'), "ABC");
check("LOWER", calc("=LOWER(A3)", nums), "hello");
check("TODAY", calc("=TODAY()"), 46000);
check("TODAY+1", calc("=TODAY()+1"), 46001);
check("IFERROR", calc('=IFERROR(1/0,"none")'), "none");
check("error propagates", calc("=SUM(A1, 1/0)", nums), "#DIV/0!");

const tbl = { A1: "apple", B1: "3", A2: "pear", B2: "5", A3: "apple", B3: "7", A4: "plum", B4: "1" };
check("SUMIF text", calc('=SUMIF(A1:A4,"apple",B1:B4)', tbl), 10);
check("SUMIF op", calc('=SUMIF(B1:B4,">2")', tbl), 15);
check("SUMIF wildcard", calc('=SUMIF(A1:A4,"p*",B1:B4)', tbl), 6);
check("SUMIF sum range by corner", calc('=SUMIF(A1:A4,"pear",B1)', tbl), 5);
check("COUNTIF", calc('=COUNTIF(A1:A4,"apple")', tbl), 2);
check("COUNTIF ne", calc('=COUNTIF(A1:A4,"<>apple")', tbl), 2);
check("COUNTIF number", calc("=COUNTIF(B1:B4,5)", tbl), 1);
check("COUNTIF <=", calc('=COUNTIF(B1:B4,"<=3")', tbl), 2);
check("VLOOKUP exact", calc('=VLOOKUP("pear",A1:B4,2,FALSE)', tbl), 5);
check("VLOOKUP case", calc('=VLOOKUP("PLUM",A1:B4,2,FALSE)', tbl), 1);
check("VLOOKUP missing", calc('=VLOOKUP("kiwi",A1:B4,2,FALSE)', tbl), "#N/A");
check("VLOOKUP bad col", calc('=VLOOKUP("pear",A1:B4,3,FALSE)', tbl), "#REF!");
const sorted = { A1: "0", B1: "F", A2: "50", B2: "C", A3: "70", B3: "B", A4: "90", B4: "A" };
check("VLOOKUP approx", calc("=VLOOKUP(75,A1:B4,2)", sorted), "B");
check("VLOOKUP approx top", calc("=VLOOKUP(95,A1:B4,2,TRUE)", sorted), "A");
check("VLOOKUP approx below", calc("=VLOOKUP(-1,A1:B4,2)", sorted), "#N/A");

// recalculation through the dependency graph
{
  const b = book({ S: { A1: "1", A2: "=A1*2", A3: "=A2+A1", A4: "=SUM(A1:A3)" } });
  check("chain initial", b.at("A4"), 6);
  b.set("A1", "10");
  check("chain A2", b.at("A2"), 20);
  check("chain A3", b.at("A3"), 30);
  check("chain A4", b.at("A4"), 60);
  b.set("A2", "=A1*3");
  check("formula change", b.at("A4"), 80);
  b.set("A5", "5");
  check("outside range unchanged", b.at("A4"), 80);
  b.set("A3", "");
  check("cleared cell in range", b.at("A4"), 40);
}
{
  const b = book({ S: { A1: "=B1", B1: "=A1", C1: "=A1+1", D1: "=D1", E1: "7" } });
  check("cycle A1", b.at("A1"), "#CYCLE!");
  check("cycle B1", b.at("B1"), "#CYCLE!");
  check("downstream of cycle", b.at("C1"), "#CYCLE!");
  check("self ref", b.at("D1"), "#CYCLE!");
  b.set("B1", "=E1");
  check("cycle broken A1", b.at("A1"), 7);
  check("cycle broken C1", b.at("C1"), 8);
}
{
  const b = book({ S: { A1: "=SUM(B1:B3)" } });
  b.set("B2", "=A1");
  check("cycle via range", b.at("A1"), "#CYCLE!");
}
{
  // a long chain (2,000 cells) is worked out without running out of stack
  const cells = { A1: "1" };
  for (let r = 2; r <= 2000; r++) cells["A" + r] = `=A${r - 1}+1`;
  const b = book({ S: cells });
  check("long chain", b.at("A2000"), 2000);
  b.set("A1", "101");
  check("long chain recalc", b.at("A2000"), 2100);
}

// rewriting formulas
check("shift relative", shiftFormula("=A1+$B$2+C$3+$D4", 2, 1), "=B3+$B$2+D$3+$D6");
check("shift range", shiftFormula("=SUM(A1:A5)", 1, 0), "=SUM(A2:A6)");
check("shift off the sheet", shiftFormula("=A1", -1, 0), "=#REF!");
check("shift keeps strings", shiftFormula('="A1"&A1', 1, 0), '="A1"&A2');
check("shift other sheet", shiftFormula("='Sheet 2'!A1", 0, 1), "='Sheet 2'!B1");
check("rename sheet", renameSheetInFormula("='Sheet 2'!A1+Sheet3!B2", "Sheet 2", "Costs"), "=Costs!A1+Sheet3!B2");
check("rename needs quotes", renameSheetInFormula("=Costs!A1", "Costs", "My costs"), "='My costs'!A1");

console.log(`${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
