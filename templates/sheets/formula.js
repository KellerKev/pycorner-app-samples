// The formula engine: reads "=SUM(A1:A5)*2", works out the value, and keeps every cell up to date
// when another cell changes. No eval() and no Function(): formulas are parsed into a small tree
// and walked by the code below, so a formula can only do what is written here.
//
// Plain module without the page: the app imports it, and tests/formula.test.mjs runs it in node.

// ─── errors and addresses ───────────────────────────────────────────────────

export class FErr {
  constructor(code) { this.code = code; }
  toString() { return this.code; }
}
export const ERR = {
  REF: new FErr("#REF!"), DIV0: new FErr("#DIV/0!"), NAME: new FErr("#NAME?"), VALUE: new FErr("#VALUE!"),
  CYCLE: new FErr("#CYCLE!"), NA: new FErr("#N/A"), NUM: new FErr("#NUM!"), SYNTAX: new FErr("#ERROR!"),
};
const ERR_BY_CODE = Object.fromEntries(Object.values(ERR).map((e) => [e.code, e]));
export const isErr = (v) => v instanceof FErr;

/** 0 -> "A", 25 -> "Z", 26 -> "AA" */
export function colName(c) {
  let s = "";
  for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}
/** "A" -> 0, "AA" -> 26 */
export function colIndex(letters) {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}
export const addr = (r, c) => colName(c) + (r + 1);
export function parseAddr(text) {
  const m = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})$/.exec(String(text).trim());
  return m && +m[2] > 0 ? { r: +m[2] - 1, c: colIndex(m[1]) } : null;
}
/** "A1:B3" -> {r1, c1, r2, c2} (sorted), or null */
export function parseRange(text) {
  const [a, b] = String(text).split(":");
  const p = parseAddr(a), q = b ? parseAddr(b) : p;
  if (!p || !q) return null;
  return { r1: Math.min(p.r, q.r), c1: Math.min(p.c, q.c), r2: Math.max(p.r, q.r), c2: Math.max(p.c, q.c) };
}
/** A sheet name as a formula writes it: Budget, or 'Sheet 2' when it needs quotes */
export function quoteSheet(name) {
  return /^[A-Za-z_][A-Za-z0-9_.]*$/.test(name) && !/^[A-Za-z]{1,3}\d+$/.test(name) && !/^(TRUE|FALSE)$/i.test(name)
    ? name : `'${name.replace(/'/g, "''")}'`;
}

// ─── dates: days since 1899-12-30, like the other spreadsheet programs ──────

const DAY = 86400000;
const EPOCH = Date.UTC(1899, 11, 30);
export function dateToSerial(y, m, d) { return Math.round((Date.UTC(y, m - 1, d) - EPOCH) / DAY); }
export function serialToDate(serial) { return new Date(EPOCH + Math.round(serial) * DAY); }  // read with getUTC*()
export function todaySerial() { const n = new Date(); return dateToSerial(n.getFullYear(), n.getMonth() + 1, n.getDate()); }

// ─── what a typed value means: number, text, TRUE/FALSE, percent, date ──────

export function parseLiteral(input) {
  if (input == null) return null;
  if (typeof input === "number" || typeof input === "boolean") return input;
  const s = String(input);
  if (s === "") return null;
  if (s[0] === "'") return s.slice(1);                                   // '123 keeps it as text
  const t = s.trim();
  if (/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(t)) return Number(t);
  if (/^[+-]?\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) return Number(t.replace(/,/g, ""));
  if (/^[+-]?(\d+\.?\d*|\.\d+)%$/.test(t)) return Number(t.slice(0, -1)) / 100;
  if (/^(true|false)$/i.test(t)) return t.toUpperCase() === "TRUE";
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  if (d && +d[2] >= 1 && +d[2] <= 12 && +d[3] >= 1 && +d[3] <= 31) return dateToSerial(+d[1], +d[2], +d[3]);
  if (ERR_BY_CODE[t.toUpperCase()]) return ERR_BY_CODE[t.toUpperCase()];
  return s;
}

// ─── tokenizer: the formula text as a list of pieces ────────────────────────

const REF_RE = /^(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})/;

export function tokenize(src) {
  const out = [];
  let i = 0;
  const push = (t, v, start, extra = {}) => out.push({ t, v, s: start, e: i, ...extra });
  while (i < src.length) {
    const ch = src[i];
    const start = i;
    if (/\s/.test(ch)) { i++; continue; }
    const rest = src.slice(i);
    let m;
    if ((m = /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i.exec(rest))) { i += m[0].length; push("num", Number(m[0]), start); continue; }
    if (ch === '"') {
      let s = ""; i++;
      while (i < src.length) {
        if (src[i] === '"') { if (src[i + 1] === '"') { s += '"'; i += 2; continue; } break; }
        s += src[i++];
      }
      if (src[i] !== '"') throw new SyntaxError("A text in quotes is not closed.");
      i++; push("str", s, start); continue;
    }
    if (ch === "#") {
      const e = Object.keys(ERR_BY_CODE).find((code) => rest.toUpperCase().startsWith(code));
      if (!e) throw new SyntaxError("Unknown error value.");
      i += e.length; push("err", e, start); continue;
    }
    // a sheet prefix: 'Sheet 2'! or Budget!
    let sheet = null;
    if (ch === "'") {
      let s = ""; i++;
      while (i < src.length) {
        if (src[i] === "'") { if (src[i + 1] === "'") { s += "'"; i += 2; continue; } break; }
        s += src[i++];
      }
      if (src[i] !== "'" || src[i + 1] !== "!") throw new SyntaxError("A sheet name in quotes must be followed by !");
      i += 2; sheet = s;
    } else if ((m = /^([A-Za-z_][A-Za-z0-9_.]*)!/.exec(rest))) {
      i += m[0].length; sheet = m[1];
    }
    if (sheet !== null || ch === "$" || /[A-Za-z_]/.test(ch)) {
      const here = src.slice(i);
      const ident = /^[A-Za-z_][A-Za-z0-9_.]*/.exec(here);
      const isCall = ident && /^\s*\(/.test(here.slice(ident[0].length));
      const ref = REF_RE.exec(here);
      if (ref && !(isCall && ident[0].length === ref[0].length) && !/[A-Za-z0-9_]/.test(here[ref[0].length] || "")) {
        i += ref[0].length;
        push("ref", null, start, { sheet, absC: ref[1] === "$", c: colIndex(ref[2]), absR: ref[3] === "$", r: +ref[4] - 1 });
        continue;
      }
      if (sheet !== null) throw new SyntaxError("A cell must follow the sheet name.");
      if (ident) {
        i += ident[0].length;
        const word = ident[0].toUpperCase();
        if (isCall) push("func", word, start);
        else if (word === "TRUE" || word === "FALSE") push("bool", word === "TRUE", start);
        else push("name", ident[0], start);
        continue;
      }
    }
    if ((m = /^(<=|>=|<>)/.exec(rest))) { i += 2; push("op", m[0], start); continue; }
    if ("+-*/^&=<>%".includes(ch)) { i++; push("op", ch, start); continue; }
    if (ch === "(") { i++; push("lp", ch, start); continue; }
    if (ch === ")") { i++; push("rp", ch, start); continue; }
    if (ch === "," || ch === ";") { i++; push("comma", ch, start); continue; }
    if (ch === ":") { i++; push("colon", ch, start); continue; }
    throw new SyntaxError(`Unexpected "${ch}".`);
  }
  return out;
}

// ─── parser: the pieces as a tree (operator precedence like the other programs) ─

const BINARY = { "=": 1, "<>": 1, "<": 1, ">": 1, "<=": 1, ">=": 1, "&": 2, "+": 3, "-": 3, "*": 4, "/": 4, "^": 5 };
const UNARY = 6;   // -2^2 is 4, as elsewhere

export function parse(src) {
  const tokens = tokenize(src);
  let pos = 0;
  const peek = () => tokens[pos];
  const next = () => tokens[pos++];
  const expect = (t) => { const k = next(); if (!k || k.t !== t) throw new SyntaxError("The formula is incomplete."); return k; };

  function primary() {
    const k = next();
    if (!k) throw new SyntaxError("The formula is incomplete.");
    switch (k.t) {
      case "num": return { k: "num", v: k.v };
      case "str": return { k: "str", v: k.v };
      case "bool": return { k: "bool", v: k.v };
      case "err": return { k: "err", v: ERR_BY_CODE[k.v] };
      case "name": return { k: "name", v: k.v };
      case "ref": {
        if (peek()?.t === "colon" && tokens[pos + 1]?.t === "ref" && tokens[pos + 1].sheet === null) {
          next(); const b = next();
          return { k: "range", sheet: k.sheet, r1: Math.min(k.r, b.r), c1: Math.min(k.c, b.c), r2: Math.max(k.r, b.r), c2: Math.max(k.c, b.c) };
        }
        return { k: "ref", sheet: k.sheet, r: k.r, c: k.c };
      }
      case "func": {
        expect("lp");
        const args = [];
        if (peek()?.t === "rp") { next(); return { k: "fn", name: k.v, args }; }
        for (;;) {
          if (peek()?.t === "comma" || peek()?.t === "rp") args.push({ k: "blank" });
          else args.push(expr(0));
          const sep = next();
          if (!sep) throw new SyntaxError("A bracket is not closed.");
          if (sep.t === "rp") break;
          if (sep.t !== "comma") throw new SyntaxError("Expected , or ) in the function.");
        }
        return { k: "fn", name: k.v, args };
      }
      case "lp": { const e = expr(0); expect("rp"); return e; }
      case "op":
        if (k.v === "-") return { k: "neg", a: expr(UNARY) };
        if (k.v === "+") return expr(UNARY);
    }
    throw new SyntaxError("Unexpected part in the formula.");
  }

  function expr(minPrec) {
    let left = primary();
    for (;;) {
      const k = peek();
      if (!k || k.t !== "op") break;
      if (k.v === "%") { next(); left = { k: "pct", a: left }; continue; }   // binds tightest
      const prec = BINARY[k.v];
      if (prec === undefined || prec < minPrec) break;
      next();
      left = { k: "bin", op: k.v, a: left, b: expr(prec + 1) };   // left-associative, like the others (2^3^2 = 64)
    }
    return left;
  }

  const tree = expr(0);
  if (pos < tokens.length) throw new SyntaxError("There is more after the end of the formula.");
  return tree;
}

/** Every cell and range a formula reads: [{sheet, r1, c1, r2, c2}] (sheet null = its own sheet) */
export function refsOf(node, out = []) {
  if (!node) return out;
  if (node.k === "ref") out.push({ sheet: node.sheet, r1: node.r, c1: node.c, r2: node.r, c2: node.c });
  else if (node.k === "range") out.push({ sheet: node.sheet, r1: node.r1, c1: node.c1, r2: node.r2, c2: node.c2 });
  else if (node.k === "fn") node.args.forEach((a) => refsOf(a, out));
  else if (node.a) { refsOf(node.a, out); if (node.b) refsOf(node.b, out); }
  return out;
}

// ─── rewriting formulas: copy/paste moves relative references, renamed sheets ─

function rewrite(input, fn) {
  if (typeof input !== "string" || input[0] !== "=") return input;
  let tokens;
  try { tokens = tokenize(input.slice(1)); } catch { return input; }
  let out = "", last = 0;
  const body = input.slice(1);
  for (const k of tokens) {
    if (k.t !== "ref") continue;
    const replaced = fn(k);
    if (replaced == null) continue;
    out += body.slice(last, k.s) + replaced;
    last = k.e;
  }
  return "=" + out + body.slice(last);
}
function refText(k, sheet, r, c) {
  if (r < 0 || c < 0) return "#REF!";
  return (sheet != null ? quoteSheet(sheet) + "!" : "") + (k.absC ? "$" : "") + colName(c) + (k.absR ? "$" : "") + (r + 1);
}
/** The formula as it reads when copied dr rows down and dc columns right ($ parts stay). */
export function shiftFormula(input, dr, dc) {
  return rewrite(input, (k) => refText(k, k.sheet, k.r + (k.absR ? 0 : dr), k.c + (k.absC ? 0 : dc)));
}
/** References to a renamed sheet follow the new name. */
export function renameSheetInFormula(input, oldName, newName) {
  return rewrite(input, (k) => (k.sheet != null && k.sheet.toLowerCase() === oldName.toLowerCase() ? refText(k, newName, k.r, k.c) : null));
}

// ─── values: how numbers, text and TRUE/FALSE turn into each other ──────────

export function toNum(v) {
  if (v instanceof FErr) return v;
  if (v == null || v === "") return 0;
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  const n = parseLiteral(v);
  return typeof n === "number" ? n : ERR.VALUE;
}
export function toStr(v) {
  if (v instanceof FErr) return v;
  if (v == null) return "";
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (typeof v === "number") return String(Number.isInteger(v) ? v : parseFloat(v.toPrecision(15)));
  return String(v);
}
function toBool(v) {
  if (v instanceof FErr) return v;
  if (v == null || v === "") return false;
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  const s = String(v).toUpperCase();
  if (s === "TRUE") return true;
  if (s === "FALSE") return false;
  return ERR.VALUE;
}
// compare like the other programs: numbers < text < TRUE/FALSE, text ignores case
function rank(v) { return typeof v === "number" ? 0 : typeof v === "string" ? 1 : 2; }
function compare(a, b) {
  if (a == null) a = typeof b === "string" ? "" : typeof b === "boolean" ? false : 0;
  if (b == null) b = typeof a === "string" ? "" : typeof a === "boolean" ? false : 0;
  const ra = rank(a), rb = rank(b);
  if (ra !== rb) return ra < rb ? -1 : 1;
  if (typeof a === "string") { const x = a.toLowerCase(), y = b.toLowerCase(); return x < y ? -1 : x > y ? 1 : 0; }
  return a < b ? -1 : a > b ? 1 : 0;
}

// a range is a grid of values, kept apart from single values
class Range {
  constructor(rows) { this.rows = rows; }
  get height() { return this.rows.length; }
  get width() { return this.rows[0]?.length || 0; }
  flat() { return this.rows.flat(); }
}

// ─── evaluating a tree ──────────────────────────────────────────────────────

/**
 * ctx = { get(sheetName|null, r, c) -> value, hasSheet(name) -> bool, today() -> serial }
 * Returns a number, text, true/false, null (empty) or an FErr.
 */
export function evaluate(node, ctx) {
  const v = ev(node, ctx);
  if (v instanceof Range) return v.height === 1 && v.width === 1 ? v.rows[0][0] ?? 0 : ERR.VALUE;
  return v == null ? 0 : v;
}

const MAX_RANGE_CELLS = 1_000_000;

function ev(node, ctx) {
  switch (node.k) {
    case "num": case "str": case "bool": return node.v;
    case "err": return node.v;
    case "blank": return null;
    case "name": return ERR.NAME;
    case "ref":
      if (node.sheet != null && !ctx.hasSheet(node.sheet)) return ERR.REF;
      return ctx.get(node.sheet, node.r, node.c);
    case "range": {
      if (node.sheet != null && !ctx.hasSheet(node.sheet)) return ERR.REF;
      if ((node.r2 - node.r1 + 1) * (node.c2 - node.c1 + 1) > MAX_RANGE_CELLS) return ERR.REF;
      const rows = [];
      for (let r = node.r1; r <= node.r2; r++) {
        const row = [];
        for (let c = node.c1; c <= node.c2; c++) row.push(ctx.get(node.sheet, r, c));
        rows.push(row);
      }
      return new Range(rows);
    }
    case "neg": { const a = toNum(single(ev(node.a, ctx))); return a instanceof FErr ? a : -a; }
    case "pct": { const a = toNum(single(ev(node.a, ctx))); return a instanceof FErr ? a : a / 100; }
    case "bin": return binary(node.op, single(ev(node.a, ctx)), single(ev(node.b, ctx)));
    case "fn": {
      const f = FUNCTIONS[node.name];
      if (!f) return ERR.NAME;
      return f(node.args, ctx);
    }
  }
  return ERR.SYNTAX;
}
function single(v) {
  if (v instanceof Range) return v.height === 1 && v.width === 1 ? v.rows[0][0] : ERR.VALUE;
  return v;
}

function binary(op, a, b) {
  if (a instanceof FErr) return a;
  if (b instanceof FErr) return b;
  if (op === "&") return toStr(a) + toStr(b);
  if (BINARY[op] === 1) {
    const c = compare(a, b);
    return { "=": c === 0, "<>": c !== 0, "<": c < 0, ">": c > 0, "<=": c <= 0, ">=": c >= 0 }[op];
  }
  const x = toNum(a), y = toNum(b);
  if (x instanceof FErr) return x;
  if (y instanceof FErr) return y;
  let r;
  switch (op) {
    case "+": r = x + y; break;
    case "-": r = x - y; break;
    case "*": r = x * y; break;
    case "/": if (y === 0) return ERR.DIV0; r = x / y; break;
    case "^": r = Math.pow(x, y); break;
  }
  return Number.isFinite(r) ? r : ERR.NUM;
}

// ─── functions ──────────────────────────────────────────────────────────────

// Each argument as a list of values; `fromRef` says whether it came from cells (text in cells
// is skipped by SUM and friends, while SUM("x") typed directly is an error).
function argValues(args, ctx) {
  const out = [];
  for (const a of args) {
    const v = ev(a, ctx);
    if (v instanceof Range) for (const x of v.flat()) out.push({ v: x, fromRef: true });
    else out.push({ v, fromRef: a.k === "ref" });
  }
  return out;
}
function numbersOf(args, ctx) {
  const nums = [];
  for (const { v, fromRef } of argValues(args, ctx)) {
    if (v instanceof FErr) return v;
    if (fromRef) { if (typeof v === "number") nums.push(v); continue; }
    if (v == null) continue;
    const n = toNum(v);
    if (n instanceof FErr) return n;
    nums.push(n);
  }
  return nums;
}
const one = (args, ctx, i) => (args[i] ? single(ev(args[i], ctx)) : null);
const need = (args, min, max = min) => args.length >= min && args.length <= max;
function roundHalfAway(x, digits) {
  const f = Math.pow(10, digits);
  const r = Math.round(Math.abs(x) * f * (1 + Number.EPSILON)) / f;
  return Math.sign(x) * r;
}

// "<5", ">=10", "<>done", "apples", "a*" (wildcards * and ?)
function criteriaTest(crit) {
  if (typeof crit === "number" || typeof crit === "boolean") return (v) => v !== null && compare(v, crit) === 0;
  const s = toStr(crit);
  const m = /^(<=|>=|<>|<|>|=)?(.*)$/s.exec(s);
  const op = m[1] || "=";
  const raw = m[2];
  const lit = raw === "" ? null : parseLiteral(raw);
  if (typeof lit === "string" && (op === "=" || op === "<>") && /[*?]/.test(lit)) {
    const re = new RegExp("^" + lit.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".") + "$", "i");
    return op === "=" ? (v) => typeof v === "string" && re.test(v) : (v) => !(typeof v === "string" && re.test(v));
  }
  if (lit === null) return op === "<>" ? (v) => v !== null && v !== "" : (v) => v === null || v === "";
  return (v) => {
    if (v === null) return op === "<>";
    if (op !== "=" && op !== "<>" && rank(v) !== rank(lit)) return false;
    const c = compare(v, lit);
    return { "=": c === 0, "<>": c !== 0, "<": c < 0, ">": c > 0, "<=": c <= 0, ">=": c >= 0 }[op];
  };
}
function rangeArg(args, ctx, i) {
  const v = args[i] ? ev(args[i], ctx) : null;
  if (v instanceof FErr) return v;
  return v instanceof Range ? v : new Range([[v]]);
}

const FUNCTIONS = {
  SUM(args, ctx) { const n = numbersOf(args, ctx); return n instanceof FErr ? n : n.reduce((a, b) => a + b, 0); },
  AVERAGE(args, ctx) {
    const n = numbersOf(args, ctx);
    if (n instanceof FErr) return n;
    return n.length ? n.reduce((a, b) => a + b, 0) / n.length : ERR.DIV0;
  },
  MIN(args, ctx) { const n = numbersOf(args, ctx); return n instanceof FErr ? n : n.length ? Math.min(...n) : 0; },
  MAX(args, ctx) { const n = numbersOf(args, ctx); return n instanceof FErr ? n : n.length ? Math.max(...n) : 0; },
  COUNT(args, ctx) {
    let n = 0;
    for (const { v, fromRef } of argValues(args, ctx)) {
      if (typeof v === "number") n++;
      else if (!fromRef && v != null && !(v instanceof FErr) && typeof toNum(v) === "number") n++;
    }
    return n;
  },
  COUNTA(args, ctx) { return argValues(args, ctx).filter(({ v }) => v !== null && v !== undefined).length; },
  IF(args, ctx) {
    if (!need(args, 1, 3)) return ERR.VALUE;
    const c = toBool(one(args, ctx, 0));
    if (c instanceof FErr) return c;
    const pick = c ? args[1] : args[2];
    if (!pick) return c ? 0 : false;
    const v = single(ev(pick, ctx));
    return v == null ? 0 : v;
  },
  IFERROR(args, ctx) {
    if (!need(args, 2)) return ERR.VALUE;
    const v = one(args, ctx, 0);
    return v instanceof FErr ? one(args, ctx, 1) ?? 0 : v ?? 0;
  },
  AND(args, ctx) { return logical(args, ctx, (list) => list.every(Boolean)); },
  OR(args, ctx) { return logical(args, ctx, (list) => list.some(Boolean)); },
  NOT(args, ctx) { if (!need(args, 1)) return ERR.VALUE; const b = toBool(one(args, ctx, 0)); return b instanceof FErr ? b : !b; },
  ROUND(args, ctx) {
    if (!need(args, 1, 2)) return ERR.VALUE;
    const x = toNum(one(args, ctx, 0)), d = args[1] ? toNum(one(args, ctx, 1)) : 0;
    if (x instanceof FErr) return x;
    if (d instanceof FErr) return d;
    return roundHalfAway(x, Math.trunc(d));
  },
  ABS(args, ctx) { if (!need(args, 1)) return ERR.VALUE; const x = toNum(one(args, ctx, 0)); return x instanceof FErr ? x : Math.abs(x); },
  CONCAT(args, ctx) {
    let s = "";
    for (const { v } of argValues(args, ctx)) { if (v instanceof FErr) return v; s += toStr(v); }
    return s;
  },
  LEN(args, ctx) { if (!need(args, 1)) return ERR.VALUE; const s = toStr(one(args, ctx, 0)); return s instanceof FErr ? s : s.length; },
  UPPER(args, ctx) { if (!need(args, 1)) return ERR.VALUE; const s = toStr(one(args, ctx, 0)); return s instanceof FErr ? s : s.toUpperCase(); },
  LOWER(args, ctx) { if (!need(args, 1)) return ERR.VALUE; const s = toStr(one(args, ctx, 0)); return s instanceof FErr ? s : s.toLowerCase(); },
  TODAY(args, ctx) { return args.length ? ERR.VALUE : ctx.today(); },
  SUMIF(args, ctx) {
    if (!need(args, 2, 3)) return ERR.VALUE;
    const range = rangeArg(args, ctx, 0);
    if (range instanceof FErr) return range;
    const crit = one(args, ctx, 1);
    if (crit instanceof FErr) return crit;
    const sumRange = args[2] ? rangeAt(args[2], range, ctx) : range;
    if (sumRange instanceof FErr) return sumRange;
    const test = criteriaTest(crit);
    let total = 0;
    range.rows.forEach((row, i) => row.forEach((v, j) => {
      const s = sumRange.rows[i]?.[j];
      if (test(v) && typeof s === "number") total += s;
    }));
    return total;
  },
  COUNTIF(args, ctx) {
    if (!need(args, 2)) return ERR.VALUE;
    const range = rangeArg(args, ctx, 0);
    if (range instanceof FErr) return range;
    const crit = one(args, ctx, 1);
    if (crit instanceof FErr) return crit;
    const test = criteriaTest(crit);
    return range.flat().filter((v) => !(v instanceof FErr) && test(v)).length;
  },
  VLOOKUP(args, ctx) {
    if (!need(args, 3, 4)) return ERR.VALUE;
    const key = one(args, ctx, 0);
    if (key instanceof FErr) return key;
    const table = rangeArg(args, ctx, 1);
    if (table instanceof FErr) return table;
    const col = toNum(one(args, ctx, 2));
    if (col instanceof FErr) return col;
    if (col < 1) return ERR.VALUE;
    if (col > table.width) return ERR.REF;
    const approx = args[3] ? toBool(one(args, ctx, 3)) : true;
    if (approx instanceof FErr) return approx;
    const pick = (i) => { const v = table.rows[i][Math.trunc(col) - 1]; return v == null ? 0 : v; };
    if (!approx) {
      const test = typeof key === "string" ? criteriaTest("=" + key) : (v) => v !== null && compare(v, key) === 0;
      for (let i = 0; i < table.height; i++) if (test(table.rows[i][0])) return pick(i);
      return ERR.NA;
    }
    let found = -1;                    // sorted lookup: the last row whose first value is <= key
    for (let i = 0; i < table.height; i++) {
      const v = table.rows[i][0];
      if (v == null || rank(v) !== rank(key)) continue;
      if (compare(v, key) <= 0) found = i; else break;
    }
    return found < 0 ? ERR.NA : pick(found);
  },
};
FUNCTIONS.CONCATENATE = FUNCTIONS.CONCAT;

function logical(args, ctx, combine) {
  const list = [];
  for (const { v, fromRef } of argValues(args, ctx)) {
    if (v instanceof FErr) return v;
    if (v == null || (fromRef && typeof v === "string")) continue;
    const b = toBool(v);
    if (b instanceof FErr) return b;
    list.push(b);
  }
  return list.length ? combine(list) : ERR.VALUE;
}
// SUMIF's third argument: as big as the first, starting at its own top-left cell
function rangeAt(node, like, ctx) {
  if (node.k !== "range" && node.k !== "ref") return ERR.VALUE;
  const r1 = node.k === "ref" ? node.r : node.r1, c1 = node.k === "ref" ? node.c : node.c1;
  return ev({ k: "range", sheet: node.sheet, r1, c1, r2: r1 + like.height - 1, c2: c1 + like.width - 1 }, ctx);
}

export const FUNCTION_NAMES = Object.keys(FUNCTIONS).sort();

// ─── the engine: every cell of a workbook, kept up to date ──────────────────
//
// It stores each sheet's inputs, the parsed formulas, and who reads whom. When a cell changes,
// everything that depends on it (directly or through others) is worked out again in order
// (a topological sort); what is left over reads in a circle and becomes #CYCLE!.

const BLOCK = 6;                   // ranges are filed by blocks of 64 rows, so a change only checks its own block
const gk = (sid, r, c) => `${sid}!${r},${c}`;
function splitKey(key) {
  const bang = key.lastIndexOf("!");
  const [r, c] = key.slice(bang + 1).split(",");
  return { sid: key.slice(0, bang), r: +r, c: +c };
}

export class Engine {
  constructor({ today = todaySerial } = {}) { this.today = today; this.reset(); }

  reset() {
    this.idByName = new Map();      // lower-case name -> sheet id
    this.values = new Map();        // key -> value
    this.formulas = new Map();      // key -> {sid, ast | error, refs}
    this.readers = new Map();       // key -> Set of formula keys that read this one cell
    this.watchers = new Map();      // sheet id -> Map(row block -> [{r1, c1, r2, c2, owner}]): ranges formulas read
  }

  /** sheets = [{id, name, cells: {A1: {v: "input"}}}] */
  load(sheets) {
    this.reset();
    for (const s of sheets) this.idByName.set(s.name.toLowerCase(), s.id);
    const changed = [];
    for (const s of sheets) {
      for (const [a, cell] of Object.entries(s.cells || {})) {
        const p = parseAddr(a);
        if (!p || cell == null) continue;
        this.put(s.id, p.r, p.c, cell.v ?? "");
      }
    }
    return this.recalc([...this.formulas.keys()]);   // literals need no work; every formula does
  }

  /** One or more changes [{sid, r, c, input}]; returns the keys whose values were worked out again. */
  set(changes) {
    for (const ch of changes) this.put(ch.sid, ch.r, ch.c, ch.input);
    return this.recalc(changes.map((ch) => gk(ch.sid, ch.r, ch.c)));
  }

  get(sid, r, c) { const v = this.values.get(gk(sid, r, c)); return v === undefined ? null : v; }
  isFormula(sid, r, c) { return this.formulas.has(gk(sid, r, c)); }

  // store one input; formulas register what they read
  put(sid, r, c, input) {
    const key = gk(sid, r, c);
    this.forget(key);
    const s = input == null ? "" : String(input);
    if (s.length > 1 && s[0] === "=") {
      let ast = null, error = null;
      try { ast = parse(s.slice(1)); } catch { error = ERR.SYNTAX; }
      const refs = ast ? refsOf(ast) : [];
      this.formulas.set(key, { sid, ast, error, refs });
      for (const ref of refs) {
        const target = ref.sheet == null ? sid : this.idByName.get(ref.sheet.toLowerCase());
        if (target == null) continue;
        if (ref.r1 === ref.r2 && ref.c1 === ref.c2) {
          const k = gk(target, ref.r1, ref.c1);
          if (!this.readers.has(k)) this.readers.set(k, new Set());
          this.readers.get(k).add(key);
        } else {
          if (!this.watchers.has(target)) this.watchers.set(target, new Map());
          const blocks = this.watchers.get(target);
          const w = { r1: ref.r1, c1: ref.c1, r2: ref.r2, c2: ref.c2, owner: key };
          for (let b = ref.r1 >> BLOCK; b <= ref.r2 >> BLOCK; b++) {
            if (!blocks.has(b)) blocks.set(b, []);
            blocks.get(b).push(w);
          }
        }
      }
      this.values.delete(key);
    } else {
      const v = parseLiteral(s);
      if (v === null) this.values.delete(key); else this.values.set(key, v);
    }
  }

  forget(key) {
    const old = this.formulas.get(key);
    if (!old) return;
    this.formulas.delete(key);
    for (const ref of old.refs) {
      const target = ref.sheet == null ? old.sid : this.idByName.get(ref.sheet.toLowerCase());
      if (target == null) continue;
      if (ref.r1 === ref.r2 && ref.c1 === ref.c2) this.readers.get(gk(target, ref.r1, ref.c1))?.delete(key);
      else {
        const blocks = this.watchers.get(target);
        for (let b = ref.r1 >> BLOCK; blocks && b <= ref.r2 >> BLOCK; b++) {
          const list = blocks.get(b);
          if (list) blocks.set(b, list.filter((w) => w.owner !== key));
        }
      }
    }
  }

  // the formulas that read this cell, directly or through a range
  dependentsOf(key) {
    const out = new Set(this.readers.get(key) || []);
    const { sid, r, c } = splitKey(key);
    for (const w of this.watchers.get(sid)?.get(r >> BLOCK) || []) {
      if (r >= w.r1 && r <= w.r2 && c >= w.c1 && c <= w.c2) out.add(w.owner);
    }
    return out;
  }

  recalc(changedKeys) {
    // 1. everything downstream of the changes
    const dirty = new Set();
    const deps = new Map();
    const depsOf = (k) => { if (!deps.has(k)) deps.set(k, this.dependentsOf(k)); return deps.get(k); };
    const stack = [];
    for (const k of changedKeys) { if (this.formulas.has(k)) dirty.add(k); stack.push(k); }
    const seen = new Set();
    while (stack.length) {
      const k = stack.pop();
      if (seen.has(k)) continue;
      seen.add(k);
      for (const d of depsOf(k)) { dirty.add(d); stack.push(d); }
    }
    // 2. in order: a formula is worked out after every dirty formula it reads
    const waiting = new Map([...dirty].map((k) => [k, 0]));
    for (const k of dirty) for (const d of depsOf(k)) if (waiting.has(d)) waiting.set(d, waiting.get(d) + 1);
    const queue = [...dirty].filter((k) => waiting.get(k) === 0);
    while (queue.length) {
      const k = queue.pop();
      waiting.delete(k);
      this.values.set(k, this.compute(k));
      for (const d of depsOf(k)) {
        if (!waiting.has(d)) continue;
        const n = waiting.get(d) - 1;
        waiting.set(d, n);
        if (n === 0) queue.push(d);
      }
    }
    // 3. what is left reads in a circle (or reads something that does)
    for (const k of waiting.keys()) this.values.set(k, ERR.CYCLE);
    return new Set([...changedKeys, ...dirty]);
  }

  compute(key) {
    const f = this.formulas.get(key);
    if (!f) return this.values.get(key) ?? null;
    if (f.error) return f.error;
    const ctx = {
      get: (sheet, r, c) => {
        const sid = sheet == null ? f.sid : this.idByName.get(sheet.toLowerCase());
        if (sid == null) return ERR.REF;
        const v = this.values.get(gk(sid, r, c));
        return v === undefined ? null : v;
      },
      hasSheet: (name) => this.idByName.has(name.toLowerCase()),
      today: this.today,
    };
    try { return evaluate(f.ast, ctx); } catch { return ERR.VALUE; }
  }
}
