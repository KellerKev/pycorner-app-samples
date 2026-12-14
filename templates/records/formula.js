// Calculated fields: a small formula language that reads like a spreadsheet, and the translation
// of Excel formulas into it. Formulas are read and worked out here, never with eval.
//
// A field with a "formula" in records.json is calculated; its "type" says how the result looks:
//   {"name": "total", "label": "Total", "type": "money", "formula": "[qty] * [unit_price]"}
//
// What a formula may hold:
//   [qty]                 another field of the same row, by its name
//   [item.price]          a field of the row that the link field "item" points at
//   12.5  "text"  TRUE    numbers, text in double quotes ("" for a quote), TRUE / FALSE
//   + - * / ^ %           arithmetic (^ is a power, 5% is 0.05)
//   &                     joins text: [first] & " " & [last]
//   = <> < > <= >=        comparisons, giving TRUE or FALSE
//   IF(...), ROUND(...)   the functions below, with Excel's names and meanings
//
// Values follow Excel: an empty field counts as 0 in sums and "" in text; dates are day numbers
// (so [due] - [from] is a number of days and [from] + 30 a date); errors such as #DIV/0! pass on
// to the result. The import (PyCorner's lib/readData.ts) keeps a copy of this file to check each
// translated Excel formula against the results Excel saved; keep the two the same.

// ─── errors ─────────────────────────────────────────────────────────────────

/** A formula's error value (#DIV/0!, #VALUE!, ...): a result, like in a spreadsheet. */
export class FormulaError {
  constructor(code, why = "") { this.code = code; this.why = why; }
  toString() { return this.code; }
}
const err = (code, why) => new FormulaError(code, why);
const isErr = (v) => v instanceof FormulaError;

/** A formula that can't be read: thrown by compile() with the place it went wrong. */
export class FormulaSyntaxError extends Error {
  constructor(message, at = -1) { super(message); this.at = at; }
}

// ─── dates as day numbers (Excel's: 1 = 1 January 1900, 45658 = 1 January 2025) ─────────

const DAY = 86400000;
const EPOCH = Date.UTC(1899, 11, 30);

export function dateToSerial(y, m, d) { return (Date.UTC(y, m - 1, d) - EPOCH) / DAY; }
function serialParts(serial) {
  const d = new Date(EPOCH + Math.floor(serial + 1e-9) * DAY);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), wd: d.getUTCDay() };
}
const pad = (n) => String(n).padStart(2, "0");
/** A day number as "YYYY-MM-DD". */
export function serialToDate(serial) {
  const p = serialParts(serial);
  return `${p.y}-${pad(p.m)}-${pad(p.d)}`;
}
/** A day number with a time of day as "YYYY-MM-DDTHH:MM". */
export function serialToDateTime(serial) {
  const minutes = Math.round((serial - Math.floor(serial + 1e-9)) * 1440);
  const day = Math.floor(serial + 1e-9) + Math.floor(minutes / 1440);
  return `${serialToDate(day)}T${pad(Math.floor((minutes % 1440) / 60))}:${pad(minutes % 60)}`;
}
function textToSerial(s) {
  let m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(s);
  if (m) return dateToSerial(+m[1], +m[2], +m[3]) + ((+(m[4] || 0)) * 60 + +(m[5] || 0)) / 1440 + (+(m[6] || 0)) / 86400;
  const t = Date.parse(s);
  if (Number.isNaN(t)) return null;
  const d = new Date(t);
  return dateToSerial(d.getFullYear(), d.getMonth() + 1, d.getDate()) + (d.getHours() * 60 + d.getMinutes()) / 1440;
}
function todaySerial() { const d = new Date(); return dateToSerial(d.getFullYear(), d.getMonth() + 1, d.getDate()); }

// ─── field values in and out of formulas ────────────────────────────────────

const empty = (v) => v === undefined || v === null || v === "" || (typeof v === "number" && Number.isNaN(v));

/** A stored field value as a formula sees it (dates become day numbers, empty becomes null). */
export function toFormulaValue(type, v) {
  if (empty(v)) return null;
  switch (type) {
    case "number": case "money": {
      if (typeof v === "number") return v;
      if (typeof v === "boolean") return v ? 1 : 0;
      const n = Number(String(v).trim().replace(",", "."));
      return Number.isFinite(n) ? n : String(v);
    }
    case "date": case "datetime": {
      if (typeof v === "number") return v;
      if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : dateToSerial(v.getFullYear(), v.getMonth() + 1, v.getDate()) + (type === "datetime" ? (v.getHours() * 60 + v.getMinutes()) / 1440 : 0);
      const s = textToSerial(String(v).trim());
      return s == null ? String(v) : type === "date" ? Math.floor(s + 1e-9) : s;
    }
    case "bool": return typeof v === "boolean" ? v : typeof v === "number" ? v !== 0 : /^(true|yes|ja|oui|1|x|✓)$/i.test(String(v).trim());
    default: return v instanceof Date ? String(v.toISOString().slice(0, 10)) : typeof v === "object" ? JSON.stringify(v) : String(v);
  }
}

/** A formula's result as a value of the field's type (null when empty or an error). */
export function fromFormulaValue(type, v) {
  if (v === null || v === undefined || v === "" || isErr(v)) return null;     // IF(…, "", …) leaves it empty
  switch (type) {
    case "number": case "money": { const n = toNum(v); return isErr(n) ? null : n; }
    case "date": {
      if (typeof v === "string") { const s = textToSerial(v); return s == null ? null : serialToDate(s); }
      const n = toNum(v); return isErr(n) || !Number.isFinite(n) ? null : serialToDate(n);
    }
    case "datetime": {
      if (typeof v === "string") { const s = textToSerial(v); return s == null ? null : serialToDateTime(s); }
      const n = toNum(v); return isErr(n) || !Number.isFinite(n) ? null : serialToDateTime(n);
    }
    case "bool": { const b = toBool(v); return isErr(b) ? null : b; }
    default: return toText(v);
  }
}

// ─── coercions (Excel's rules) ──────────────────────────────────────────────

function toNum(v) {
  if (isErr(v)) return v;
  if (v === null) return 0;
  if (typeof v === "number") return Number.isFinite(v) ? v : err("#NUM!");
  if (typeof v === "boolean") return v ? 1 : 0;
  const s = String(v).trim();
  if (s === "") return err("#VALUE!", "empty text is not a number");
  const pct = s.endsWith("%");
  const n = Number(pct ? s.slice(0, -1) : s);
  if (Number.isFinite(n)) return pct ? n / 100 : n;
  const d = /^\d{4}-\d{2}-\d{2}/.test(s) ? textToSerial(s) : null;
  return d == null ? err("#VALUE!", `“${s.slice(0, 20)}” is not a number`) : d;
}
export function toText(v) {
  if (isErr(v)) return v;
  if (v === null) return "";
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (typeof v === "number") return Number.isInteger(v) ? String(v) : String(parseFloat(v.toPrecision(15)));
  return String(v);
}
function toBool(v) {
  if (isErr(v)) return v;
  if (v === null) return false;
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  const s = String(v).trim().toUpperCase();
  return s === "TRUE" ? true : s === "FALSE" ? false : err("#VALUE!", "not TRUE or FALSE");
}
const firstErr = (...vs) => vs.find(isErr);

function compare(a, b) {
  const blank = (x, other) => (x !== null ? x : typeof other === "string" ? "" : typeof other === "boolean" ? false : 0);
  a = blank(a, b); b = blank(b, a);
  const rank = (x) => (typeof x === "number" ? 0 : typeof x === "string" ? 1 : 2);
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  if (typeof a === "string") { a = a.toLowerCase(); b = b.toLowerCase(); }
  return a < b ? -1 : a > b ? 1 : 0;
}

function roundTo(n, digits, mode) {
  const f = 10 ** digits;
  const x = Math.abs(n) * f;
  const fixed = Number(x.toPrecision(15));                  // 1.005 * 100 = 100.49999… is 100.5 here
  const r = mode === "up" ? Math.ceil(fixed) : mode === "down" ? Math.floor(fixed) : Math.floor(fixed + 0.5);
  return Math.sign(n) * r / f;
}

// ─── functions ──────────────────────────────────────────────────────────────
//
// Each takes its arguments already worked out, except the "lazy" ones (IF and friends), which get
// a function that works out argument i only when needed, as in a spreadsheet. Aggregates (SUM and
// friends) get [value, fromField] pairs: like Excel, they skip text and TRUE/FALSE that come
// from fields, and read them when typed into the formula.

const num1 = (fn) => (a) => { const n = toNum(a); return isErr(n) ? n : fn(n); };
const text1 = (fn) => (a) => { const s = toText(a); return isErr(s) ? s : fn(s); };
const date1 = (fn) => (a) => { const n = toNum(a); return isErr(n) ? n : fn(serialParts(n)); };

function numbersOf(pairs) {
  const out = [];
  for (const [v, fromField] of pairs) {
    if (isErr(v)) return v;
    if (v === null) continue;
    if (typeof v === "number") { out.push(v); continue; }
    if (fromField) continue;
    const n = toNum(v);
    if (isErr(n)) return n;
    out.push(n);
  }
  return out;
}
const agg = (fn) => ({ agg: true, fn: (pairs) => { const ns = numbersOf(pairs); return isErr(ns) ? ns : fn(ns); } });

function monthsBetween(a, b) {
  const pa = serialParts(a), pb = serialParts(b);
  let m = (pb.y - pa.y) * 12 + (pb.m - pa.m);
  if (pb.d < pa.d) m--;
  return m;
}
function addMonths(serial, months, endOfMonth) {
  const p = serialParts(serial);
  const total = p.y * 12 + (p.m - 1) + Math.trunc(months);
  const y = Math.floor(total / 12), m = (total % 12) + 1;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return dateToSerial(y, m, endOfMonth ? last : Math.min(p.d, last));
}

export const FUNCTIONS = {
  // logic
  IF: { min: 2, max: 3, lazy: true, fn: (arg) => { const c = toBool(arg(0)); return isErr(c) ? c : c ? arg(1) : arg.count > 2 ? arg(2) : false; } },
  IFS: { min: 2, max: 254, lazy: true, fn: (arg) => {
    for (let i = 0; i + 1 < arg.count; i += 2) { const c = toBool(arg(i)); if (isErr(c)) return c; if (c) return arg(i + 1); }
    return err("#N/A", "no condition was true");
  } },
  IFERROR: { min: 2, max: 2, lazy: true, fn: (arg) => { const v = arg(0); return isErr(v) ? arg(1) : v; } },
  IFNA: { min: 2, max: 2, lazy: true, fn: (arg) => { const v = arg(0); return isErr(v) && v.code === "#N/A" ? arg(1) : v; } },
  AND: { min: 1, max: 255, agg: true, fn: (pairs) => logic(pairs, (bs) => bs.every(Boolean)) },
  OR: { min: 1, max: 255, agg: true, fn: (pairs) => logic(pairs, (bs) => bs.some(Boolean)) },
  XOR: { min: 1, max: 255, agg: true, fn: (pairs) => logic(pairs, (bs) => bs.filter(Boolean).length % 2 === 1) },
  NOT: { min: 1, max: 1, fn: (a) => { const b = toBool(a); return isErr(b) ? b : !b; } },
  TRUE: { min: 0, max: 0, fn: () => true },
  FALSE: { min: 0, max: 0, fn: () => false },
  ISBLANK: { min: 1, max: 1, fn: (a) => a === null },
  ISNUMBER: { min: 1, max: 1, fn: (a) => typeof a === "number" },
  ISTEXT: { min: 1, max: 1, fn: (a) => typeof a === "string" },
  ISERROR: { min: 1, max: 1, fn: (a) => isErr(a) },
  ISNA: { min: 1, max: 1, fn: (a) => isErr(a) && a.code === "#N/A" },
  // numbers
  SUM: agg((ns) => ns.reduce((s, n) => s + n, 0)),
  AVERAGE: agg((ns) => (ns.length ? ns.reduce((s, n) => s + n, 0) / ns.length : err("#DIV/0!", "nothing to average"))),
  MIN: agg((ns) => (ns.length ? Math.min(...ns) : 0)),
  MAX: agg((ns) => (ns.length ? Math.max(...ns) : 0)),
  COUNT: { min: 1, max: 255, agg: true, fn: (pairs) => pairs.filter(([v, f]) => typeof v === "number" || (!f && !isErr(toNum(v)) && v !== null && typeof v !== "boolean")).length },
  COUNTA: { min: 1, max: 255, agg: true, fn: (pairs) => pairs.filter(([v]) => v !== null).length },
  PRODUCT: agg((ns) => ns.reduce((s, n) => s * n, 1)),
  ROUND: { min: 1, max: 2, fn: (a, d = 0) => { const n = toNum(a), k = toNum(d); return firstErr(n, k) || roundTo(n, Math.trunc(k), "half"); } },
  ROUNDUP: { min: 1, max: 2, fn: (a, d = 0) => { const n = toNum(a), k = toNum(d); return firstErr(n, k) || roundTo(n, Math.trunc(k), "up"); } },
  ROUNDDOWN: { min: 1, max: 2, fn: (a, d = 0) => { const n = toNum(a), k = toNum(d); return firstErr(n, k) || roundTo(n, Math.trunc(k), "down"); } },
  TRUNC: { min: 1, max: 2, fn: (a, d = 0) => { const n = toNum(a), k = toNum(d); return firstErr(n, k) || roundTo(n, Math.trunc(k), "down"); } },
  INT: { min: 1, max: 1, fn: num1(Math.floor) },
  ABS: { min: 1, max: 1, fn: num1(Math.abs) },
  SIGN: { min: 1, max: 1, fn: num1(Math.sign) },
  SQRT: { min: 1, max: 1, fn: num1((n) => (n < 0 ? err("#NUM!", "square root of a negative number") : Math.sqrt(n))) },
  POWER: { min: 2, max: 2, fn: (a, b) => power(toNum(a), toNum(b)) },
  MOD: { min: 2, max: 2, fn: (a, b) => {
    const n = toNum(a), d = toNum(b);
    return firstErr(n, d) || (d === 0 ? err("#DIV/0!", "MOD by 0") : n - d * Math.floor(n / d));
  } },
  // text
  CONCAT: { min: 1, max: 255, agg: true, fn: (pairs) => { const e = firstErr(...pairs.map(([v]) => v)); return e || pairs.map(([v]) => toText(v)).join(""); } },
  CONCATENATE: { min: 1, max: 255, fn: (...vs) => firstErr(...vs) || vs.map(toText).join("") },
  TEXTJOIN: { min: 3, max: 255, agg: true, fn: (pairs) => {
    const e = firstErr(...pairs.map(([v]) => v)); if (e) return e;
    const sep = toText(pairs[0][0]), skip = toBool(pairs[1][0]);
    if (isErr(skip)) return skip;
    return pairs.slice(2).map(([v]) => toText(v)).filter((s) => !(skip && s === "")).join(sep);
  } },
  LEFT: { min: 1, max: 2, fn: (a, n = 1) => { const s = toText(a), k = toNum(n); return firstErr(s, k) || (k < 0 ? err("#VALUE!") : s.slice(0, Math.trunc(k))); } },
  RIGHT: { min: 1, max: 2, fn: (a, n = 1) => { const s = toText(a), k = toNum(n); return firstErr(s, k) || (k < 0 ? err("#VALUE!") : Math.trunc(k) === 0 ? "" : s.slice(-Math.trunc(k))); } },
  MID: { min: 3, max: 3, fn: (a, p, n) => { const s = toText(a), i = toNum(p), k = toNum(n); return firstErr(s, i, k) || (i < 1 || k < 0 ? err("#VALUE!") : s.substr(Math.trunc(i) - 1, Math.trunc(k))); } },
  LEN: { min: 1, max: 1, fn: text1((s) => s.length) },
  UPPER: { min: 1, max: 1, fn: text1((s) => s.toUpperCase()) },
  LOWER: { min: 1, max: 1, fn: text1((s) => s.toLowerCase()) },
  PROPER: { min: 1, max: 1, fn: text1((s) => s.toLowerCase().replace(/(^|[^\p{L}])(\p{L})/gu, (_, a, b) => a + b.toUpperCase())) },
  TRIM: { min: 1, max: 1, fn: text1((s) => s.replace(/ +/g, " ").trim()) },
  SUBSTITUTE: { min: 3, max: 4, fn: (a, o, n, which) => {
    const s = toText(a), old = toText(o), neu = toText(n);
    const e = firstErr(s, old, neu); if (e) return e;
    if (old === "") return s;
    if (which === undefined) return s.split(old).join(neu);
    const k = toNum(which); if (isErr(k)) return k;
    let at = -1;
    for (let i = 0; i < k; i++) { at = s.indexOf(old, at + 1); if (at < 0) return s; }
    return s.slice(0, at) + neu + s.slice(at + old.length);
  } },
  REPT: { min: 2, max: 2, fn: (a, n) => { const s = toText(a), k = toNum(n); return firstErr(s, k) || (k < 0 || s.length * k > 32767 ? err("#VALUE!") : s.repeat(Math.trunc(k))); } },
  FIND: { min: 2, max: 3, fn: (f, w, p = 1) => find(f, w, p, false) },
  SEARCH: { min: 2, max: 3, fn: (f, w, p = 1) => find(f, w, p, true) },
  EXACT: { min: 2, max: 2, fn: (a, b) => { const x = toText(a), y = toText(b); return firstErr(x, y) || x === y; } },
  VALUE: { min: 1, max: 1, fn: (a) => toNum(typeof a === "string" ? a.trim().replace(/[\s  ']/g, "") : a) },
  // dates
  TODAY: { min: 0, max: 0, fn: () => todaySerial() },
  NOW: { min: 0, max: 0, fn: () => { const d = new Date(); return todaySerial() + (d.getHours() * 60 + d.getMinutes()) / 1440; } },
  DATE: { min: 3, max: 3, fn: (y, m, d) => {
    const a = toNum(y), b = toNum(m), c = toNum(d); const e = firstErr(a, b, c); if (e) return e;
    const year = a < 1900 ? a + 1900 : a;
    return (Date.UTC(Math.trunc(year), Math.trunc(b) - 1, Math.trunc(c)) - EPOCH) / DAY;
  } },
  YEAR: { min: 1, max: 1, fn: date1((p) => p.y) },
  MONTH: { min: 1, max: 1, fn: date1((p) => p.m) },
  DAY: { min: 1, max: 1, fn: date1((p) => p.d) },
  WEEKDAY: { min: 1, max: 2, fn: (a, kind = 1) => {
    const n = toNum(a), k = toNum(kind); const e = firstErr(n, k); if (e) return e;
    const wd = serialParts(n).wd;                                   // 0 = Sunday
    return k === 2 ? ((wd + 6) % 7) + 1 : k === 3 ? (wd + 6) % 7 : wd + 1;
  } },
  DAYS: { min: 2, max: 2, fn: (end, start) => { const a = toNum(end), b = toNum(start); return firstErr(a, b) || Math.floor(a + 1e-9) - Math.floor(b + 1e-9); } },
  DATEDIF: { min: 3, max: 3, fn: (start, end, unit) => {
    const a = toNum(start), b = toNum(end), u = toText(unit); const e = firstErr(a, b, u); if (e) return e;
    const s = Math.floor(a + 1e-9), t = Math.floor(b + 1e-9);
    if (s > t) return err("#NUM!", "the start is after the end");
    switch (u.toUpperCase()) {
      case "D": return t - s;
      case "M": return monthsBetween(s, t);
      case "Y": return Math.floor(monthsBetween(s, t) / 12);
      case "YM": return monthsBetween(s, t) % 12;
      case "MD": { const ps = serialParts(s), pt = serialParts(t); return pt.d >= ps.d ? pt.d - ps.d : t - addMonths(s, monthsBetween(s, t), false); }
      case "YD": { const years = Math.floor(monthsBetween(s, t) / 12); return t - addMonths(s, years * 12, false); }
      default: return err("#NUM!", "DATEDIF's unit is D, M, Y, YM, MD or YD");
    }
  } },
  EDATE: { min: 2, max: 2, fn: (a, m) => { const n = toNum(a), k = toNum(m); return firstErr(n, k) || addMonths(n, k, false); } },
  EOMONTH: { min: 2, max: 2, fn: (a, m) => { const n = toNum(a), k = toNum(m); return firstErr(n, k) || addMonths(n, k, true); } },
  NETWORKDAYS: { min: 2, max: 2, fn: (a, b) => {
    const x = toNum(a), y = toNum(b); const e = firstErr(x, y); if (e) return e;
    let s = Math.floor(x + 1e-9), t = Math.floor(y + 1e-9), sign = 1;
    if (s > t) { [s, t] = [t, s]; sign = -1; }
    if (t - s > 366 * 200) return err("#NUM!");
    let n = 0;
    for (let d = s; d <= t; d++) { const wd = serialParts(d).wd; if (wd !== 0 && wd !== 6) n++; }
    return sign * n;
  } },
};

function logic(pairs, decide) {
  const bs = [];
  for (const [v] of pairs) {
    if (isErr(v)) return v;
    if (v === null) continue;
    const b = toBool(v);
    if (isErr(b)) return b;
    bs.push(b);
  }
  return bs.length ? decide(bs) : err("#VALUE!", "nothing to check");
}
function power(a, b) {
  const e = firstErr(a, b); if (e) return e;
  if (a === 0 && b === 0) return err("#NUM!");
  if (a === 0 && b < 0) return err("#DIV/0!");
  const r = a ** b;
  return Number.isFinite(r) ? r : err("#NUM!");
}
function find(f, w, p, caseless) {
  let needle = toText(f), hay = toText(w); const start = toNum(p);
  const e = firstErr(needle, hay, start); if (e) return e;
  if (caseless) { needle = needle.toLowerCase(); hay = hay.toLowerCase(); }
  if (start < 1 || start > hay.length + 1) return err("#VALUE!");
  const i = hay.indexOf(needle, Math.trunc(start) - 1);
  return i < 0 ? err("#VALUE!", "not found") : i + 1;
}

// ─── reading a formula ──────────────────────────────────────────────────────
//
// The tree: {k: "num"|"str"|"bool", v} · {k: "ref", name, sub?} · {k: "call", fn, args}
//           {k: "bin", op, a, b} · {k: "neg", a} · {k: "pct", a} · {k: "blank"}
// Excel's formulas are read by the same grammar with their own words (cells, ranges, sheets),
// then lowered to this tree (fromExcel below).

const PREC = { "=": 1, "<>": 1, "<": 1, ">": 1, "<=": 1, ">=": 1, "&": 2, "+": 3, "-": 3, "*": 4, "/": 4, "^": 5 };
const OPS = ["<>", "<=", ">=", "=", "<", ">", "&", "+", "-", "*", "/", "^", "%", "(", ")", ",", ";"];
const NUMBER = /^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/;

function lexString(src, i) {
  let j = i + 1, out = "";
  for (;;) {
    if (j >= src.length) throw new FormulaSyntaxError("A text in quotes isn't closed.", i);
    if (src[j] === '"') { if (src[j + 1] === '"') { out += '"'; j += 2; continue; } return [out, j + 1]; }
    out += src[j++];
  }
}

/** Tokens of our own formulas. */
function lex(src) {
  const toks = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    const at = i;
    if (c === '"') { const [v, j] = lexString(src, i); toks.push({ t: "str", v, at }); i = j; continue; }
    if (c === "[") {
      const j = src.indexOf("]", i);
      if (j < 0) throw new FormulaSyntaxError("A [field] isn't closed with ].", i);
      const inner = src.slice(i + 1, j).trim();
      const m = /^([A-Za-z_][A-Za-z0-9_]*)(?:\.([A-Za-z_][A-Za-z0-9_]*))?$/.exec(inner);
      if (!m) throw new FormulaSyntaxError(`“[${inner}]” isn't a field name (letters, digits and _).`, i);
      toks.push({ t: "ref", name: m[1], sub: m[2], at });
      i = j + 1;
      continue;
    }
    const n = NUMBER.exec(src.slice(i));
    if (n) { toks.push({ t: "num", v: Number(n[0]), at }); i += n[0].length; continue; }
    const w = /^[A-Za-z_][A-Za-z0-9_.]*/.exec(src.slice(i));
    if (w) { toks.push({ t: "word", v: w[0], at }); i += w[0].length; continue; }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (op) { toks.push({ t: "op", v: op === ";" ? "," : op, at }); i += op.length; continue; }
    throw new FormulaSyntaxError(`“${c}” can't be used in a formula.`, i);
  }
  return toks;
}

/** The grammar, shared by our formulas and Excel's (atom reads what differs). */
function parse(toks, atom) {
  let p = 0;
  const peek = () => toks[p];
  const isOp = (v) => peek() && peek().t === "op" && peek().v === v;
  const fail = (msg) => { throw new FormulaSyntaxError(msg, peek() ? peek().at : -1); };

  function expr(min) {
    let left = unary();
    for (;;) {
      const t = peek();
      if (!t || t.t !== "op" || !(t.v in PREC) || PREC[t.v] < min) return left;
      p++;
      left = { k: "bin", op: t.v, a: left, b: expr(PREC[t.v] + 1) };
    }
  }
  function unary() {
    if (isOp("-")) { p++; return { k: "neg", a: unary() }; }
    if (isOp("+")) { p++; return unary(); }
    let node = primary();
    while (isOp("%")) { p++; node = { k: "pct", a: node }; }
    return node;
  }
  function primary() {
    const t = peek();
    if (!t) fail("The formula ends too early.");
    if (t.t === "op" && t.v === "(") {
      p++;
      const inner = expr(1);
      if (!isOp(")")) fail("A ( isn't closed with ).");
      p++;
      return inner;
    }
    if (t.t === "num") { p++; return { k: "num", v: t.v }; }
    if (t.t === "str") { p++; return { k: "str", v: t.v }; }
    if (t.t === "word") {
      p++;
      if (isOp("(")) {
        p++;
        const args = [];
        if (isOp(")")) { p++; return { k: "call", fn: t.v, args, at: t.at }; }
        for (;;) {
          args.push(isOp(",") || isOp(")") ? { k: "blank" } : expr(1));
          if (isOp(",")) { p++; continue; }
          if (isOp(")")) { p++; break; }
          fail(`${t.v}( isn't closed with ).`);
        }
        return { k: "call", fn: t.v, args, at: t.at };
      }
      const up = t.v.toUpperCase();
      if (up === "TRUE" || up === "FALSE") return { k: "bool", v: up === "TRUE" };
    }
    const node = atom(t);
    if (!node) fail(t.t === "word" ? `“${t.v}” isn't known here.` : `“${t.v ?? ""}” is out of place.`);
    p++;
    return node;
  }

  const tree = expr(1);
  if (p < toks.length) fail(`“${toks[p].v ?? ""}” is out of place.`);
  return tree;
}

const cache = new Map();

/**
 * Reads a formula. Returns {tree, refs}: refs are the field names it uses ("item.price" for a
 * field through a link). Throws FormulaSyntaxError when it can't be read.
 */
export function compile(text) {
  const src = String(text ?? "");
  if (cache.has(src)) return cache.get(src);
  if (src.length > 2000) throw new FormulaSyntaxError("A formula holds at most 2000 characters.");
  const toks = lex(src.replace(/^\s*=/, ""));
  if (!toks.length) throw new FormulaSyntaxError("The formula is empty.");
  const tree = parse(toks, (t) => (t.t === "ref" ? { k: "ref", name: t.name, sub: t.sub } : null));
  const refs = new Set();
  (function walk(n) {
    if (n.k === "ref") refs.add(n.sub ? `${n.name}.${n.sub}` : n.name);
    if (n.k === "call") {
      const fn = FUNCTIONS[n.fn.toUpperCase()];
      if (!fn) throw new FormulaSyntaxError(`${n.fn} isn't a function this app knows.`, n.at);
      if (n.args.length < fn.min || n.args.length > fn.max) {
        throw new FormulaSyntaxError(`${n.fn.toUpperCase()} takes ${fn.min === fn.max ? fn.min : `${fn.min} to ${fn.max}`} value${fn.max === 1 ? "" : "s"}.`, n.at);
      }
    }
    for (const c of [n.a, n.b, ...(n.args || [])]) if (c) walk(c);
  })(tree);
  const out = { tree, refs: [...refs] };
  if (cache.size > 500) cache.clear();
  cache.set(src, out);
  return out;
}

// ─── working a formula out ──────────────────────────────────────────────────

/**
 * Works out a compiled formula. ref(name, sub) gives a field's value as toFormulaValue() makes it
 * (or a FormulaError). Returns a number, text, TRUE/FALSE, null (empty) or a FormulaError.
 */
export function evaluate(compiled, ref) {
  return ev(compiled.tree, ref);
}

function ev(n, ref) {
  switch (n.k) {
    case "num": case "str": case "bool": return n.v;
    case "blank": return null;
    case "ref": return ref(n.name, n.sub);
    case "neg": { const v = toNum(ev(n.a, ref)); return isErr(v) ? v : -v; }
    case "pct": { const v = toNum(ev(n.a, ref)); return isErr(v) ? v : v / 100; }
    case "bin": {
      const a = ev(n.a, ref), b = ev(n.b, ref);
      if (n.op === "&") { const x = toText(a), y = toText(b); return firstErr(x, y) || x + y; }
      if (PREC[n.op] === 1) {
        const e = firstErr(a, b); if (e) return e;
        const c = compare(a, b);
        return { "=": c === 0, "<>": c !== 0, "<": c < 0, ">": c > 0, "<=": c <= 0, ">=": c >= 0 }[n.op];
      }
      const x = toNum(a), y = toNum(b);
      const e = firstErr(x, y); if (e) return e;
      switch (n.op) {
        case "+": return x + y;
        case "-": return x - y;
        case "*": return x * y;
        case "/": return y === 0 ? err("#DIV/0!", "divided by 0") : x / y;
        case "^": return power(x, y);
      }
      return err("#VALUE!");
    }
    case "call": {
      const fn = FUNCTIONS[n.fn.toUpperCase()];
      if (!fn) return err("#NAME?", `${n.fn} isn't known`);
      if (fn.lazy) {
        const arg = (i) => ev(n.args[i], ref);
        arg.count = n.args.length;
        return fn.fn(arg);
      }
      if (fn.agg) return fn.fn(n.args.map((a) => [ev(a, ref), a.k === "ref"]));
      return fn.fn(...n.args.map((a) => ev(a, ref)));
    }
  }
  return err("#VALUE!");
}

// ─── calculated fields of a set of tables ───────────────────────────────────

/**
 * Works out calculated fields. tables: name -> {fields}; resolve(table, value) gives the row
 * a link value points at ({data} or null); title(table, value) the words naming it.
 * value(tableName, data, field) -> {value, error}: value as the field's type, error a FormulaError.
 */
export function calculator({ tables, resolve, title }) {
  const calcStack = new Map();     // data -> the formulas being worked out for it (to stop loops)
  const fieldOf = (t, name) => (tables.get(t)?.fields || []).find((f) => f.name === name);

  function raw(tableName, data, field) {
    if (!field.formula) {
      const v = data ? data[field.name] : null;
      if (field.type === "link") return empty(v) ? null : title ? title(field.table, v) : String(v);
      return toFormulaValue(field.type, v);
    }
    const key = data;
    const mark = `${tableName}\u0000${field.name}`;
    const seen = calcStack.get(key) || new Set();
    if (seen.has(mark)) return err("#REF!", "the formula uses its own result");
    seen.add(mark);
    calcStack.set(key, seen);
    try {
      let compiled;
      try { compiled = compile(field.formula); } catch (e) { return err("#NAME?", e.message); }
      return evaluate(compiled, (name, sub) => {
        const f = fieldOf(tableName, name);
        if (!f) return err("#NAME?", `there is no field ${name}`);
        if (!sub) return raw(tableName, data, f);
        if (f.type !== "link" || !f.table) return err("#NAME?", `${name} isn't a link to another table`);
        const g = fieldOf(f.table, sub);
        if (!g) return err("#NAME?", `there is no field ${sub} where ${name} links`);
        const v = data ? data[name] : null;
        const target = empty(v) ? null : resolve(f.table, v);
        if (!target) return err("#N/A", `${name} links to no row`);
        return raw(f.table, target.data || target, g);
      });
    } finally {
      seen.delete(mark);
      if (!seen.size) calcStack.delete(key);
    }
  }

  return {
    value(tableName, data, field) {
      const v = raw(tableName, data, field);
      return isErr(v) ? { value: null, error: v } : { value: fromFormulaValue(field.type, v), error: null };
    },
    raw,
  };
}

/**
 * Checks a formula before the design is saved: it can be read, uses fields that are there and
 * doesn't use its own result (self: the field it belongs to). Returns "" or what is wrong, in words.
 */
export function checkFormula(formula, table, tablesByName, self = null) {
  let compiled;
  try { compiled = compile(formula); } catch (e) { return e.message; }
  for (const r of compiled.refs) {
    const [name, sub] = r.split(".");
    const f = table.fields.find((x) => x.name === name);
    if (!f) return `There is no field “${name}” in ${table.label || table.name}.`;
    if (sub) {
      if (f.type !== "link" || !f.table) return `“${name}” isn't a link, so [${r}] can't be looked up.`;
      const target = tablesByName.get(f.table);
      if (!target || !target.fields.some((x) => x.name === sub)) return `There is no field “${sub}” in the table ${name} links to.`;
    }
  }
  // a field that uses itself, through other calculated fields of the same table
  const byName = new Map(table.fields.map((f) => [f.name, f]));
  const uses = (f) => { try { return f.formula ? compile(f.formula).refs.filter((r) => !r.includes(".")) : []; } catch { return []; } };
  const start = self || table.fields.find((f) => f.formula === formula);
  if (start) {
    const seen = new Set();
    const visit = (f) => {
      for (const r of uses(f)) {
        if (r === start.name) return true;
        const g = byName.get(r);
        if (g && !seen.has(r)) { seen.add(r); if (visit(g)) return true; }
      }
      return false;
    };
    if (visit(start)) return `“${start.label || start.name}” uses its own result.`;
  }
  return "";
}

// ─── writing a tree back as text ────────────────────────────────────────────

function nodePrec(n) {
  if (n.k === "bin") return PREC[n.op];
  if (n.k === "neg") return 6;
  if (n.k === "pct") return 7;
  if (n.k === "num" && n.v < 0) return 6;
  return 8;
}
const numText = (v) => (Number.isInteger(v) ? String(v) : String(parseFloat(v.toPrecision(15))));

/** A tree as formula text (the inverse of compile). */
export function print(n) {
  const wrap = (c, need) => (nodePrec(c) < need ? `(${print(c)})` : print(c));
  switch (n.k) {
    case "num": return n.v < 0 ? `-${numText(-n.v)}` : numText(n.v);
    case "str": return `"${n.v.replace(/"/g, '""')}"`;
    case "bool": return n.v ? "TRUE" : "FALSE";
    case "blank": return "";
    case "ref": return `[${n.name}${n.sub ? `.${n.sub}` : ""}]`;
    case "neg": return `-${wrap(n.a, 6)}`;
    case "pct": return `${wrap(n.a, 7)}%`;
    case "call": return `${n.fn.toUpperCase()}(${n.args.map(print).join(", ")})`;
    case "bin": {
      const p = PREC[n.op];
      return `${wrap(n.a, p)} ${n.op} ${wrap(n.b, p + 1)}`;
    }
  }
  return "";
}

// ─── Excel formulas ─────────────────────────────────────────────────────────

export const colToIndex = (letters) => [...letters.toUpperCase()].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
export const indexToCol = (i) => { let s = ""; for (i += 1; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };

const ERROR_LIT = /^#(NULL!|DIV\/0!|VALUE!|REF!|NAME\?|NUM!|N\/A|GETTING_DATA)/i;
const CELL = /^(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})(?![A-Za-z0-9_(.])/;
const CELL_RANGE = /^(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7}):(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})(?![A-Za-z0-9_(.])/;
const COL_RANGE = /^(\$?)([A-Za-z]{1,3}):(\$?)([A-Za-z]{1,3})(?![A-Za-z0-9_(.])/;
const ROW_RANGE = /^(\$?)(\d{1,7}):(\$?)(\d{1,7})(?![A-Za-z0-9_(.])/;

function bracketGroup(src, i) {             // src[i] === "[": the text up to the matching ]
  let depth = 0;
  for (let j = i; j < src.length; j++) {
    if (src[j] === "'") { j++; continue; }    // ' escapes the next character in a column name
    if (src[j] === "[") depth++;
    else if (src[j] === "]" && --depth === 0) return [src.slice(i, j + 1), j + 1];
  }
  throw new FormulaSyntaxError("A [ isn't closed.", i);
}
function structured(group) {
  // [@Qty]  [@[Unit price]]  [[#This Row],[Qty]]  [Qty]  [#Totals]
  const inner = group.slice(1, -1);
  const unesc = (s) => s.replace(/'(.)/g, "$1");
  const items = [...inner.matchAll(/\[((?:[^\]']|'.)*)\]/g)].map((m) => unesc(m[1]));
  let thisRow = /^@/.test(inner) || items.some((x) => /^#this row$/i.test(x));
  let cols = items.filter((x) => !x.startsWith("#"));
  if (!items.length) cols = [unesc(inner.replace(/^@/, ""))];
  else if (/^@[^[]/.test(inner)) { cols = [unesc(inner.slice(1))]; thisRow = true; }
  if (items.length && /^@\[/.test(inner)) thisRow = true;
  return { thisRow, cols, special: items.filter((x) => x.startsWith("#") && !/^#this row$/i.test(x)) };
}

function lexExcel(src) {
  const toks = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    const at = i;
    const rest = src.slice(i);
    if (c === '"') { const [v, j] = lexString(src, i); toks.push({ t: "str", v, at }); i = j; continue; }
    if (c === "{") throw new FormulaSyntaxError("an array of values", i);
    let m = ERROR_LIT.exec(rest);
    if (m) { toks.push({ t: "err", v: m[0].toUpperCase(), at }); i += m[0].length; continue; }
    // a sheet before a reference: 'My sheet'!A1 or Sheet1!A1
    let sheet = null;
    m = /^'((?:[^']|'')+)'!/.exec(rest) || /^([A-Za-z0-9_.À-￿]+)!/.exec(rest);
    if (m) { sheet = m[1].replace(/''/g, "'"); i += m[0].length; }
    const r = src.slice(i);
    if ((m = CELL_RANGE.exec(r))) {
      toks.push({ t: "range", sheet, from: { col: colToIndex(m[2]), row: +m[4], colAbs: !!m[1], rowAbs: !!m[3] }, to: { col: colToIndex(m[6]), row: +m[8], colAbs: !!m[5], rowAbs: !!m[7] }, at });
      i += m[0].length; continue;
    }
    if ((m = CELL.exec(r))) {
      toks.push({ t: "cell", sheet, col: colToIndex(m[2]), row: +m[4], colAbs: !!m[1], rowAbs: !!m[3], at });
      i += m[0].length; continue;
    }
    if ((m = COL_RANGE.exec(r))) {
      toks.push({ t: "range", sheet, from: { col: colToIndex(m[2]), row: null }, to: { col: colToIndex(m[4]), row: null }, at });
      i += m[0].length; continue;
    }
    if ((m = ROW_RANGE.exec(r))) {
      toks.push({ t: "range", sheet, from: { col: null, row: +m[2] }, to: { col: null, row: +m[4] }, at });
      i += m[0].length; continue;
    }
    if (sheet) {
      const w = /^[A-Za-z_][A-Za-z0-9_.]*/.exec(r);                 // a name kept on a sheet
      if (w) { toks.push({ t: "name", v: w[0], sheet, at }); i += w[0].length; continue; }
      throw new FormulaSyntaxError("a reference to another sheet that can't be read", at);
    }
    if (c === "[") { const [g, j] = bracketGroup(src, i); toks.push({ t: "sref", table: null, ...structured(g), at }); i = j; continue; }
    const n = NUMBER.exec(rest);
    if (n) { toks.push({ t: "num", v: Number(n[0]), at }); i += n[0].length; continue; }
    const w = /^[A-Za-z_\\][A-Za-z0-9_.\\]*/.exec(rest);
    if (w) {
      i += w[0].length;
      if (src[i] === "[") { const [g, j] = bracketGroup(src, i); toks.push({ t: "sref", table: w[0], ...structured(g), at }); i = j; continue; }
      const word = w[0].replace(/^_xlfn\.|^_xlws\./i, "").replace(/^_xlfn\./i, "");
      if (src[i] === "(") toks.push({ t: "word", v: word, at });
      else if (/^(TRUE|FALSE)$/i.test(word)) toks.push({ t: "word", v: word, at });
      else toks.push({ t: "name", v: w[0], sheet: null, at });
      continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (op && op !== ";") { toks.push({ t: "op", v: op, at }); i += op.length; continue; }
    throw new FormulaSyntaxError(`“${c}”`, i);
  }
  return toks;
}

/** Why an Excel formula can't become a calculated field: {reason, detail}. */
class LeftOut extends Error {
  constructor(reason, detail = "") { super(reason); this.reason = reason; this.detail = detail; }
}

// The functions that may be handed a range of cells along the row (SUM(C5:F5)).
const RANGE_OK = new Set(["SUM", "AVERAGE", "MIN", "MAX", "COUNT", "COUNTA", "PRODUCT", "CONCAT", "TEXTJOIN", "AND", "OR", "XOR"]);

/**
 * Turns one Excel cell formula into a formula of this app, or says why not.
 *
 * at: {sheet, row}                    where the formula is (row as Excel counts, from 1)
 * table: {sheet, first, last, columns: Map(col index -> field name)}   the table the row belongs to
 * cell(sheet, col, row)               the value Excel saved in a cell outside the table (a constant)
 * name(text)                          a defined name as {sheet, col, row} of one cell, or null
 * header(text)                        the field of a table column named in [@Column]
 * lookup({field, sheet, keyCol, valueCol})   "price" when field links to that sheet's rows and
 *                                     valueCol is one of its fields (VLOOKUP, XLOOKUP), else null
 *
 * Returns {formula, constants: ["Settings!B2"], lookups: [{field, sheet}]} or
 * {reason: "other_rows"|"total"|"other_sheet"|"function"|"lookup"|"name"|"error"|"syntax"|"empty_cell", detail}.
 */
export function fromExcel(text, { at, table, cell, name, header, lookup }) {
  const constants = [], lookups = [];
  let tree;
  try {
    tree = parse(lexExcel(String(text).replace(/^\s*=/, "")), (t) => {
      if (t.t === "cell" || t.t === "range" || t.t === "sref" || t.t === "name" || t.t === "err") return { k: "x", tok: t };
      return null;
    });
  } catch (e) {
    return { reason: "syntax", detail: e instanceof FormulaSyntaxError ? e.message.slice(0, 80) : "" };
  }
  const sameSheet = (s) => !s || s === at.sheet;

  function constant(sheet, col, row) {
    const v = cell(sheet || at.sheet, col, row);
    if (v === undefined || v === null || v === "") throw new LeftOut("empty_cell", `${sheet && !sameSheet(sheet) ? `${sheet}!` : ""}${indexToCol(col)}${row}`);
    constants.push(`${sheet && !sameSheet(sheet) ? `${sheet}!` : ""}${indexToCol(col)}${row}`);
    if (v instanceof Date) {        // a date as SheetJS reads it (midnight UTC): DATE(y, m, d), plus the time of day
      const num = (x) => ({ k: "num", v: x });
      const day = { k: "call", fn: "DATE", args: [num(v.getUTCFullYear()), num(v.getUTCMonth() + 1), num(v.getUTCDate())] };
      const time = (v.getUTCHours() * 3600 + v.getUTCMinutes() * 60 + v.getUTCSeconds()) / 86400;
      return time ? { k: "bin", op: "+", a: day, b: num(Math.round(time * 1e6) / 1e6) } : day;
    }
    if (typeof v === "number") return { k: "num", v };
    if (typeof v === "boolean") return { k: "bool", v };
    return { k: "str", v: String(v) };
  }
  function cellRef(t) {
    if (sameSheet(t.sheet)) {
      const field = table.columns.get(t.col);
      const inRows = t.row >= table.first && t.row <= table.last;
      if (field && t.row === at.row) return { k: "ref", name: field };
      if (field && inRows) throw new LeftOut("other_rows", `${indexToCol(t.col)}${t.row}`);
      if (!field && t.row === at.row) throw new LeftOut("other_column", indexToCol(t.col));
      return constant(null, t.col, t.row);      // a cell beside or above the table: a fixed value
    }
    return constant(t.sheet, t.col, t.row);
  }
  function rangeCells(t) {     // a range along this row, as fields
    const { from, to } = t;
    if (!sameSheet(t.sheet)) throw new LeftOut("other_sheet", t.sheet);
    if (from.row === null || from.col === null) throw new LeftOut("total", "");
    if (from.row !== at.row || to.row !== at.row) {
      if (from.col === to.col && table.columns.has(from.col)) throw new LeftOut("total", indexToCol(from.col));
      throw new LeftOut("other_rows", `${indexToCol(from.col)}${from.row}:${indexToCol(to.col)}${to.row}`);
    }
    const out = [];
    for (let c = Math.min(from.col, to.col); c <= Math.max(from.col, to.col); c++) {
      const field = table.columns.get(c);
      if (field) out.push({ k: "ref", name: field });
    }
    if (!out.length) throw new LeftOut("other_column", `${indexToCol(from.col)}:${indexToCol(to.col)}`);
    return out;
  }
  function srefNode(t) {
    if (t.special.length || !t.thisRow || t.cols.length !== 1) throw new LeftOut("total", t.cols.join(", "));
    const field = header(t.cols[0]);
    if (!field) throw new LeftOut("other_column", t.cols[0]);
    return { k: "ref", name: field };
  }
  function lookupNode(fn, args) {
    const fail = () => { throw new LeftOut("lookup", fn); };
    const key = lower(args[0]);
    if (key.k !== "ref" || key.sub) fail();
    const rangeTok = (a) => (a.k === "x" && a.tok.t === "range" ? a.tok : null);
    let sheet, keyCol, valueCol;
    if (fn === "VLOOKUP") {
      const r = rangeTok(args[1]);
      if (!r || r.from.col === null || args[2]?.k !== "num") fail();
      const exact = args[3];
      // FALSE, 0, or FALSE() as LibreOffice and Google Sheets save it
      const isFalse = (x) => (x.k === "bool" && !x.v) || (x.k === "num" && x.v === 0) || (x.k === "call" && /^FALSE$/i.test(x.fn) && !x.args.length);
      if (!exact || !isFalse(exact)) throw new LeftOut("lookup", "VLOOKUP without FALSE (a nearest match)");
      sheet = r.sheet || at.sheet; keyCol = Math.min(r.from.col, r.to.col); valueCol = keyCol + args[2].v - 1;
    } else {
      const k = rangeTok(args[1]), v = rangeTok(args[2]);
      if (!k || !v || k.from.col === null || v.from.col === null || k.from.col !== k.to.col || v.from.col !== v.to.col) fail();
      if ((k.sheet || at.sheet) !== (v.sheet || at.sheet)) fail();
      if (args.length > 4) fail();
      sheet = k.sheet || at.sheet; keyCol = k.from.col; valueCol = v.from.col;
    }
    const sub = lookup({ field: key.name, sheet, keyCol, valueCol });
    if (!sub) fail();
    lookups.push({ field: key.name, sheet });
    const ref = { k: "ref", name: key.name, sub };
    if (fn === "XLOOKUP" && args[3] && args[3].k !== "blank") return { k: "call", fn: "IFNA", args: [ref, lower(args[3])] };
    return ref;
  }

  function lower(n) {
    switch (n.k) {
      case "x": {
        const t = n.tok;
        if (t.t === "cell") return cellRef(t);
        if (t.t === "range") {
          if (t.from.row !== null && t.from.col !== null && t.from.row === t.to.row && t.from.col === t.to.col) return cellRef({ ...t, ...t.from });
          throw new LeftOut(sameSheet(t.sheet) ? "total" : "other_sheet", t.sheet || "");
        }
        if (t.t === "sref") return srefNode(t);
        if (t.t === "err") throw new LeftOut("error", t.v);
        if (t.t === "name") {
          const target = name(t.v);
          if (!target) throw new LeftOut("name", t.v);
          return constant(target.sheet, target.col, target.row);
        }
        throw new LeftOut("syntax", "");
      }
      case "call": {
        const fn = n.fn.toUpperCase();
        if (fn === "VLOOKUP" || fn === "XLOOKUP") return lookupNode(fn, n.args);
        if (!FUNCTIONS[fn]) throw new LeftOut("function", fn.slice(0, 40));
        const args = [];
        for (const a of n.args) {
          if (a.k === "x" && a.tok.t === "range" && RANGE_OK.has(fn) && !(a.tok.from.row === a.tok.to.row && a.tok.from.col === a.tok.to.col)) args.push(...rangeCells(a.tok));
          else args.push(lower(a));
        }
        const def = FUNCTIONS[fn];
        if (args.length < def.min || args.length > def.max) throw new LeftOut("syntax", fn);
        return { k: "call", fn, args };
      }
      case "bin": return { k: "bin", op: n.op, a: lower(n.a), b: lower(n.b) };
      case "neg": return { k: "neg", a: lower(n.a) };
      case "pct": return { k: "pct", a: lower(n.a) };
      default: return n;
    }
  }

  try {
    const out = lower(tree);
    return { formula: print(out), constants, lookups };
  } catch (e) {
    if (e instanceof LeftOut) return { reason: e.reason, detail: e.detail };
    return { reason: "syntax", detail: "" };
  }
}

/** Does a value Excel saved match what this app works out? (numbers to 9 digits, text exactly) */
export function sameResult(excel, mine) {
  if (excel === undefined) return true;                            // Excel saved no result
  if (isErr(excel) || isErr(mine)) return isErr(excel) && isErr(mine);
  if (excel === null || excel === "") return mine === null || mine === "" || mine === 0;
  if (excel instanceof Date) excel = toFormulaValue("datetime", excel);
  if (typeof excel === "number") {
    const n = typeof mine === "boolean" || mine === null ? NaN : toNum(mine);
    if (isErr(n) || Number.isNaN(n)) return false;
    return Math.abs(excel - n) <= 1e-9 * Math.max(1, Math.abs(excel));
  }
  if (typeof excel === "boolean") return mine === excel;
  return toText(mine) === String(excel);
}

export { isErr as isFormulaError, err as formulaError };
