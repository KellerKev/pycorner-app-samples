// The dashboard (#/dashboard): figures and charts over the app's tables. One row of filters
// above everything (a date range first, then choices) scopes every figure and chart; each chart
// has a table view; the whole dashboard exports to Excel and prints.
//
// records.json "dashboard" says what it shows:
//   {"title": "Overview",
//    "charts": [{"title": "Loans per month", "table": "loans", "kind": "line", "group": "from",
//                "period": "month", "value": "count"}, ...],
//    "filters": [{"table": "items", "field": "category"}]}
//   kind    "number" (a figure), "bar" (rows split by a field, largest first) or "line" (over time)
//   value   "count", or "sum:<field>", "avg:<field>", "min:<field>", "max:<field>" of a number field
//   group   bar: the field to split by; line: the date field along the time axis
//   period  line: "day", "week", "month", "quarter", "year", or "auto" (the default: what gives a
//           readable line for the dates there are)
//   date    the date field the date range applies to (a line's own date field by default, else
//           the table's first date field)
// Without one, autoDashboard() picks a start from the tables; editors change it here and save.

import { esc, toast, showError, download } from "./lib/ui.js";
import { icon } from "./icons.js";
import { displayText, toNumber, toDate, toDateTime, isEmpty, formatMoney, formatNumber, formatCompact, NUMERIC } from "./fields.js";
import { valueOf, saveDefinition } from "./store.js";
import { loadXlsx } from "./transfer.js";
import { openDialog, confirmDialog } from "./widgets.js";

const DATE_TYPES = new Set(["date", "datetime"]);
const SPLIT_TYPES = new Set(["select", "text", "link", "bool", "email", "phone", "url"]);
const PERIODS = [["day", "Day"], ["week", "Week"], ["month", "Month"], ["quarter", "Quarter"], ["year", "Year"]];
const PERIOD_CHOICES = [["auto", "Picked from the dates"], ...PERIODS];
const periodName = (p) => PERIODS.find(([k]) => k === p)?.[1] || "Period";
const HOW = { sum: "Total", avg: "Average", min: "Lowest", max: "Highest" };
const MAX_BARS = 10;
const MAX_POINTS = 400;

const fieldOf = (t, name) => (t && name ? t.fields.find((f) => f.name === name) || null : null);
const lowerFirst = (s) => (/^[A-Z][a-z]/.test(s) ? s[0].toLowerCase() + s.slice(1) : s);

// ─── a starting dashboard ───────────────────────────────────────────────────

/** A dashboard picked from the tables: counts, totals of money, rows over time, splits by choice. */
export function autoDashboard(def) {
  const charts = [], filters = [];
  for (const t of def.tables.slice(0, 4)) {
    const date = t.fields.find((f) => DATE_TYPES.has(f.type));
    const money = t.fields.find((f) => f.type === "money");
    charts.push({ title: t.label, table: t.name, kind: "number", value: "count" });
    if (money) charts.push({ title: /total|sum/i.test(money.label) ? `${money.label} of ${t.label.toLowerCase()}` : `${money.label}, total`, table: t.name, kind: "number", value: `sum:${money.name}` });
    if (date) charts.push({ title: `${t.label} over time`, table: t.name, kind: "line", group: date.name, period: "auto", value: "count" });
    for (const f of t.fields.filter((x) => x.type === "select" && x.formula === undefined).slice(0, 2)) {
      charts.push({ title: `${t.label} by ${lowerFirst(f.label)}`, table: t.name, kind: "bar", group: f.name, value: "count" });
    }
    const link = t.fields.find((x) => x.type === "link");
    if (link) charts.push({ title: `${t.label} per ${lowerFirst(link.label)}`, table: t.name, kind: "bar", group: link.name, value: "count" });
    const choice = t.fields.find((x) => x.type === "select" && x.formula === undefined);
    if (choice && filters.length < 3) filters.push({ table: t.name, field: choice.name });
  }
  const numbers = charts.filter((c) => c.kind === "number").slice(0, 4);
  return { charts: [...numbers, ...charts.filter((c) => c.kind !== "number")].slice(0, 12), filters };
}

/** The dashboard records.json holds, cleaned, or null. */
export function normalizeDashboard(d) {
  if (!d || typeof d !== "object") return null;
  const charts = (Array.isArray(d.charts) ? d.charts : []).filter((c) => c && typeof c === "object" && c.table && ["number", "bar", "line"].includes(c.kind))
    .map((c) => ({ ...c, title: String(c.title || ""), value: typeof c.value === "string" ? c.value : "count" }));
  const filters = (Array.isArray(d.filters) ? d.filters : []).filter((f) => f && f.table && f.field);
  return { ...(d.title ? { title: String(d.title) } : {}), charts, filters };
}

// ─── state: the date range and filters (kept while the app is open) ─────────

const PRESETS = [["all", "All time"], ["7", "Last 7 days"], ["30", "Last 30 days"], ["90", "Last 90 days"],
  ["month", "This month"], ["year", "This year"], ["12m", "Last 12 months"], ["custom", "Custom range"]];
let range = { preset: "all", from: "", to: "" };
let chosen = {};                       // "table.field" -> the chosen value's words
let editing = null;                    // the dashboard being changed (editors), or null
let tableView = new Set();             // charts shown as tables, by index

const pad = (k) => String(k).padStart(2, "0");
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
function rangeDates() {
  const now = new Date();
  const back = (days) => iso(new Date(now.getFullYear(), now.getMonth(), now.getDate() - days));
  switch (range.preset) {
    case "7": return { from: back(6), to: iso(now) };
    case "30": return { from: back(29), to: iso(now) };
    case "90": return { from: back(89), to: iso(now) };
    case "month": return { from: iso(new Date(now.getFullYear(), now.getMonth(), 1)), to: iso(now) };
    case "year": return { from: `${now.getFullYear()}-01-01`, to: iso(now) };
    case "12m": return { from: iso(new Date(now.getFullYear(), now.getMonth() - 11, 1)), to: iso(now) };
    case "custom": return { from: range.from, to: range.to };
    default: return { from: "", to: "" };
  }
}
function rangeWords() {
  const { from, to } = rangeDates();
  if (!from && !to) return "All time";
  const show = (d) => displayText({ type: "date" }, d);
  if (range.preset !== "custom") return `${PRESETS.find(([k]) => k === range.preset)[1]} (${show(from)} – ${show(to)})`;
  return from && to ? `${show(from)} – ${show(to)}` : from ? `From ${show(from)}` : `Up to ${show(to)}`;
}

/** The date range and the chosen filters, in words. */
function scopeWords(tables) {
  return [rangeWords(), ...Object.entries(chosen).map(([k, v]) => {
    const [tn, fn] = k.split(".");
    const f = fieldOf(tables.get(tn), fn);
    return f ? `${f.label}: ${v}` : "";
  }).filter(Boolean)];
}

// ─── the numbers ────────────────────────────────────────────────────────────

/** The words a row's value is grouped and filtered by. */
function keyOf(f, v, links) {
  if (f.type === "bool") return v === true || v === "true" ? "Yes" : "No";
  return isEmpty(v) ? "" : displayText(f, v, links);
}

function dateFieldOf(t, c) {
  return fieldOf(t, c.date) || (c.kind === "line" ? fieldOf(t, c.group) : null) || t.fields.find((f) => DATE_TYPES.has(f.type)) || null;
}
const dayOf = (f, v) => (f.type === "datetime" ? (toDateTime(v) || "").slice(0, 10) : toDate(v));

/** The rows a chart counts: in the date range, matching the filters on its table. */
function rowsFor(ctx, dash, c, t) {
  let rows = ctx.app.stores.get(t.name).rows;
  const { from, to } = rangeDates();
  const df = dateFieldOf(t, c);
  if (df && (from || to)) rows = rows.filter((r) => { const d = dayOf(df, valueOf(r, df)); return !!d && (!from || d >= from) && (!to || d <= to); });
  for (const flt of dash.filters) {
    if (flt.table !== t.name) continue;
    const want = chosen[`${flt.table}.${flt.field}`];
    const f = fieldOf(t, flt.field);
    if (f && want !== undefined) rows = rows.filter((r) => keyOf(f, valueOf(r, f), ctx.app.links) === want);
  }
  return rows;
}

/** count / sum / avg / min / max of rows; null when there is nothing to take an average of. */
function aggregate(rows, value, t) {
  const [how, name] = String(value || "count").split(":");
  if (how === "count" || !HOW[how]) return rows.length;
  const f = fieldOf(t, name);
  if (!f) return null;
  let sum = 0, n = 0, min = Infinity, max = -Infinity;
  for (const r of rows) {
    const x = toNumber(valueOf(r, f));
    if (x == null) continue;
    sum += x; n++;
    if (x < min) min = x;
    if (x > max) max = x;
  }
  if (how === "sum") return sum;
  if (!n) return null;
  return how === "avg" ? sum / n : how === "min" ? min : max;
}
const isMoney = (c, t) => { const [how, name] = String(c.value || "").split(":"); return how !== "count" && fieldOf(t, name)?.type === "money"; };
const fmt = (c, t, v) => (v == null ? "–" : isMoney(c, t) ? formatMoney(v) : formatNumber(Math.round(v * 100) / 100));
function valueLabel(c, t) {
  const [how, name] = String(c.value || "count").split(":");
  const f = fieldOf(t, name);
  return how === "count" || !f ? "Rows" : `${HOW[how] || "Total"} ${lowerFirst(f.label)}`;
}

/** Bars: the rows split by a field, largest first; past MAX_BARS the rest is one "Other" bar. */
function bars(ctx, c, t, rows) {
  const f = fieldOf(t, c.group);
  const groups = new Map();
  for (const r of rows) {
    const k = keyOf(f, valueOf(r, f), ctx.app.links);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  let items = [...groups].map(([k, rs]) => ({ label: k || "(empty)", value: aggregate(rs, c.value, t), rows: rs }));
  items.sort((a, b) => (b.value ?? -Infinity) - (a.value ?? -Infinity) || a.label.localeCompare(b.label));
  if (items.length > MAX_BARS) {
    const rest = items.slice(MAX_BARS - 1);
    items = items.slice(0, MAX_BARS - 1);
    items.push({ label: `Other (${rest.length})`, value: aggregate(rest.flatMap((x) => x.rows), c.value, t), other: true });
  }
  return items;
}

/** The start of a period ("YYYY-MM-DD") holding a day. */
function periodStart(day, period) {
  const [y, m, d] = day.split("-").map(Number);
  switch (period) {
    case "day": return day;
    case "week": { const dt = new Date(Date.UTC(y, m - 1, d)); dt.setUTCDate(d - ((dt.getUTCDay() + 6) % 7)); return dt.toISOString().slice(0, 10); }
    case "quarter": return `${y}-${pad(Math.floor((m - 1) / 3) * 3 + 1)}-01`;
    case "year": return `${y}-01-01`;
    default: return `${y}-${pad(m)}-01`;
  }
}
function nextPeriod(start, period) {
  const [y, m, d] = start.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (period === "day") dt.setUTCDate(d + 1);
  else if (period === "week") dt.setUTCDate(d + 7);
  else if (period === "quarter") dt.setUTCMonth(m - 1 + 3);
  else if (period === "year") dt.setUTCFullYear(y + 1);
  else dt.setUTCMonth(m);
  return dt.toISOString().slice(0, 10);
}
function periodLabel(start, period, long = false) {
  const dt = new Date(`${start}T00:00:00`);
  const opt = (o) => dt.toLocaleDateString(undefined, o);
  switch (period) {
    case "day": case "week": return (period === "week" && long ? "Week of " : "") + opt({ day: "numeric", month: "short", ...(long ? { year: "numeric" } : {}) });
    case "quarter": return `Q${Math.floor(dt.getMonth() / 3) + 1} ${dt.getFullYear()}`;
    case "year": return String(dt.getFullYear());
    default: return opt({ month: "short", year: "numeric" });
  }
}

/** The period that gives a readable line: at least 4 points, most of them with 2 or more rows. */
function autoPeriod(days) {
  if (!days.length) return "month";
  let lo = days[0], hi = days[0];
  for (const d of days) { if (d < lo) lo = d; if (d > hi) hi = d; }
  for (const p of ["day", "week", "month", "quarter"]) {
    let n = 0;
    for (let k = periodStart(lo, p); k <= hi && n <= 61; k = nextPeriod(k, p)) n++;
    if (n >= 4 && n <= 60 && days.length / n >= 2) return p;
  }
  for (const p of ["month", "quarter"]) {        // few rows: still more than one point when the dates allow
    let n = 0;
    for (let k = periodStart(lo, p); k <= hi && n <= 61; k = nextPeriod(k, p)) n++;
    if (n >= 2 && n <= 60) return p;
  }
  return "year";
}

/** Points along time: one per period from the first row to the last (or across the range). The
 * list's .period says which period was used. */
function points(c, t, rows) {
  const f = fieldOf(t, c.group);
  const dated = [];
  for (const r of rows) { const d = dayOf(f, valueOf(r, f)); if (d) dated.push([d, r]); }
  const period = PERIODS.some(([k]) => k === c.period) ? c.period : autoPeriod(dated.map(([d]) => d));
  const groups = new Map();
  for (const [d, r] of dated) {
    const k = periodStart(d, period);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  const { from, to } = rangeDates();
  const keys = [...groups.keys()].sort();
  let first = from ? periodStart(from, period) : keys[0];
  const last = to ? periodStart(to, period) : keys[keys.length - 1];
  if (!first || !last) return Object.assign([], { period });
  const out = [];
  const empty = String(c.value || "count").startsWith("count") || String(c.value).startsWith("sum") ? 0 : null;
  for (let k = first; k <= last && out.length < MAX_POINTS * 4; k = nextPeriod(k, period)) {
    const rs = groups.get(k);
    out.push({ key: k, label: periodLabel(k, period), long: periodLabel(k, period, true), value: rs ? aggregate(rs, c.value, t) : empty });
  }
  return Object.assign(out.slice(-MAX_POINTS), { period });
}

// ─── drawing ────────────────────────────────────────────────────────────────

function niceTicks(lo, hi, count = 4) {
  if (hi === lo) hi = lo + 1;
  const raw = (hi - lo) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((s) => s * mag).find((s) => s >= raw) || raw;
  const start = Math.floor(lo / step) * step, end = Math.ceil(hi / step) * step;
  const ticks = [];
  for (let v = start; v <= end + step / 2; v += step) ticks.push(Math.round(v / step) * step);
  return ticks;
}
const tickText = (c, t, v) => (Math.abs(v) >= 10000 ? formatCompact(v, isMoney(c, t)) : isMoney(c, t) ? formatCompact(v, true) : formatNumber(v));

function barsHtml(c, t, items) {
  const max = Math.max(0, ...items.map((x) => x.value ?? 0));
  const room = 0.8 + 0.6 * Math.max(...items.map((x) => fmt(c, t, x.value).length));     // the value label's width, in em
  return `<div class="viz-bars" role="list" style="--val-w:${room.toFixed(1)}em">${items.map((x, i) => {
    const w = max > 0 && x.value > 0 ? Math.max(0.005, x.value / max) : 0;
    return `<div class="viz-bar-row" role="listitem" tabindex="0" data-i="${i}" aria-label="${esc(`${x.label}: ${fmt(c, t, x.value)}`)}">
      <span class="viz-bar-label" title="${esc(x.label)}">${esc(x.label)}</span>
      <span class="viz-bar-track"><span class="viz-bar${x.other ? " other" : ""}" style="width:calc((100% - var(--val-w)) * ${w.toFixed(4)})"></span><span class="viz-bar-val">${esc(fmt(c, t, x.value))}</span></span>
    </div>`;
  }).join("")}</div>`;
}

/** A line over time, drawn to the card's width, with an area wash and the last value at its end. */
function lineSvg(c, t, pts, width) {
  const W = Math.max(260, Math.round(width)), H = 220;
  const vals = pts.map((p) => p.value).filter((v) => v != null);
  const ticks = niceTicks(Math.min(0, ...vals), Math.max(0, ...vals));
  const lo = ticks[0], hi = ticks[ticks.length - 1];
  const left = Math.min(72, 12 + Math.max(...ticks.map((v) => tickText(c, t, v).length)) * 7), right = 16, top = 22, bottom = 26;
  const pw = W - left - right, ph = H - top - bottom;
  const x = (i) => left + (pts.length === 1 ? pw / 2 : (i / (pts.length - 1)) * pw);
  const y = (v) => top + ph - ((v - lo) / (hi - lo)) * ph;
  const grid = ticks.map((v) => `<line class="viz-grid${v === 0 ? " base" : ""}" x1="${left}" x2="${W - right}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}"/>
    <text class="viz-tick" x="${left - 8}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end">${esc(tickText(c, t, v))}</text>`).join("");
  // segments without gaps (an average of no rows leaves a gap)
  const segs = [];
  let cur = [];
  pts.forEach((p, i) => { if (p.value == null) { if (cur.length) segs.push(cur); cur = []; } else cur.push(i); });
  if (cur.length) segs.push(cur);
  const path = (seg) => seg.map((i, k) => `${k ? "L" : "M"}${x(i).toFixed(1)},${y(pts[i].value).toFixed(1)}`).join("");
  const base = y(Math.max(lo, Math.min(0, hi)));
  const areas = segs.map((seg) => `<path class="viz-area" d="${path(seg)}L${x(seg[seg.length - 1]).toFixed(1)},${base.toFixed(1)}L${x(seg[0]).toFixed(1)},${base.toFixed(1)}Z"/>`).join("");
  const lines = segs.map((seg) => (seg.length > 1 ? `<path class="viz-line" d="${path(seg)}"/>` : "")).join("");
  const dots = segs.filter((seg) => seg.length === 1).map((seg) => `<circle class="viz-dot" cx="${x(seg[0]).toFixed(1)}" cy="${y(pts[seg[0]].value).toFixed(1)}" r="4"/>`).join("");
  // x labels: evenly spaced, never touching (widths estimated), always the last one
  const lastI0 = pts.length - 1;
  const anchor = (i) => (pts.length === 1 ? "middle" : i === 0 ? "start" : i === lastI0 ? "end" : "middle");
  const span = (i) => {
    const w = pts[i].label.length * 6.6, cx = x(i), a = anchor(i);
    return a === "start" ? [cx, cx + w] : a === "end" ? [cx - w, cx] : [cx - w / 2, cx + w / 2];
  };
  const every = Math.max(1, Math.ceil(pts.length / Math.max(2, Math.floor(pw / 90))));
  const shown = [];
  for (let i = 0; i < pts.length; i += every) {
    const sp = span(i);
    if (shown.length && sp[0] < span(shown[shown.length - 1])[1] + 12) continue;
    if (i !== lastI0 && sp[1] > span(lastI0)[0] - 12) continue;
    shown.push(i);
  }
  if (!shown.includes(lastI0)) shown.push(lastI0);
  const xl = shown.map((i) => `<text class="viz-tick" x="${x(i).toFixed(1)}" y="${H - 6}" text-anchor="${anchor(i)}">${esc(pts[i].label)}</text>`).join("");
  const lastI = [...pts.keys()].reverse().find((i) => pts[i].value != null);
  const end = lastI == null ? "" : `<circle class="viz-end" cx="${x(lastI).toFixed(1)}" cy="${y(pts[lastI].value).toFixed(1)}" r="4"/>
    <text class="viz-endval" x="${Math.min(x(lastI), W - right).toFixed(1)}" y="${(y(pts[lastI].value) - 10).toFixed(1)}" text-anchor="${pts.length === 1 ? "middle" : "end"}">${esc(fmt(c, t, pts[lastI].value))}</text>`;
  return { W, H, left, right, top, ph, x, y, svg: `<svg class="viz-svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" tabindex="0" role="img"
      aria-label="${esc(`${c.title}: ${pts.length} ${pts.length === 1 ? "point" : "points"}, last ${lastI == null ? "none" : fmt(c, t, pts[lastI].value)}`)}">
    ${grid}${areas}${lines}${dots}${end}${xl}
    <line class="viz-cross" x1="0" x2="0" y1="${top}" y2="${top + ph}" visibility="hidden"/>
    <circle class="viz-hot" r="4" visibility="hidden"/>
    <rect class="viz-hit" x="${left}" y="0" width="${pw}" height="${H}" fill="transparent"/>
  </svg>` };
}

function tableHtml(c, t, items, groupLabel) {
  return `<div class="viz-table-wrap"><table class="data viz-table"><thead><tr><th scope="col">${esc(groupLabel)}</th><th scope="col" class="num">${esc(valueLabel(c, t))}</th></tr></thead>
    <tbody>${items.map((x) => `<tr><td>${esc(x.long || x.label)}</td><td class="num">${esc(fmt(c, t, x.value))}</td></tr>`).join("")}</tbody></table></div>`;
}

/** One tooltip per card: the value leads, the label follows (both as text, never as HTML). */
function tip(card, value, label, px, py) {
  let el = card.querySelector(".viz-tip");
  if (!el) { el = document.createElement("div"); el.className = "viz-tip"; el.setAttribute("role", "status"); card.append(el); }
  el.replaceChildren(Object.assign(document.createElement("strong"), { textContent: value }), Object.assign(document.createElement("span"), { textContent: label }));
  el.hidden = false;
  const box = card.getBoundingClientRect();
  el.style.left = `${Math.max(4, Math.min(px - box.left + 12, box.width - el.offsetWidth - 4))}px`;
  el.style.top = `${Math.max(4, py - box.top - el.offsetHeight - 10)}px`;
}
const untip = (card) => { const el = card.querySelector(".viz-tip"); if (el) el.hidden = true; };

// ─── the page ───────────────────────────────────────────────────────────────

/**
 * Shows the dashboard in `main`. ctx: {app, ensure(name), canDesign()}.
 */
export async function renderDashboard(main, ctx) {
  const { app } = ctx;
  const saved = normalizeDashboard(app.def.dashboard);
  const dash = editing || saved || autoDashboard(app.def);
  const tables = new Map(app.def.tables.map((t) => [t.name, t]));
  const used = [...new Set([...dash.charts.map((c) => c.table), ...dash.filters.map((f) => f.table)])].filter((n) => tables.has(n));
  main.innerHTML = `<div class="loading" aria-busy="true"><span class="spinner"></span> Loading…</div>`;
  const failed = new Set();
  await Promise.all(used.map((n) => ctx.ensure(n).catch(() => failed.add(n))));
  if (!document.body.contains(main)) return;
  for (const n of used) if (ctx.app.stores.get(n)?.cantRead) failed.add(n);

  const filterCtl = (flt, i) => {
    const t = tables.get(flt.table), f = fieldOf(t, flt.field);
    if (!f || failed.has(t.name)) return "";
    const key = `${flt.table}.${flt.field}`;
    const seen = new Set((f.type === "select" ? f.options : []).filter(Boolean));
    for (const r of app.stores.get(t.name).rows) { const k = keyOf(f, valueOf(r, f), app.links); if (k) seen.add(k); if (seen.size > 200) break; }
    const opts = f.type === "select" ? [...seen] : [...seen].sort((a, b) => a.localeCompare(b));
    const label = dash.filters.filter((x) => x.field === flt.field).length > 1 ? `${f.label} (${t.label})` : f.label;
    return `<label class="viz-filter"><span>${esc(label)}</span><select data-filter="${esc(key)}" data-fi="${i}">
      <option value="">All</option>${opts.map((o) => `<option${chosen[key] === o ? " selected" : ""}>${esc(o)}</option>`).join("")}</select></label>`;
  };
  const numbers = dash.charts.map((c, i) => [c, i]).filter(([c]) => c.kind === "number");
  const charts = dash.charts.map((c, i) => [c, i]).filter(([c]) => c.kind !== "number");
  const title = dash.title || "Dashboard";

  main.innerHTML = `
    <section class="dash" aria-labelledby="dash-title">
      <div class="list-head">
        <div class="lh-title"><h1 id="dash-title">${esc(title)}</h1>${saved ? "" : `<span class="badge" title="Picked from the tables. Editors can change it and save it.">Automatic</span>`}</div>
        <div class="lh-actions no-print">
          ${editing ? `<button type="button" class="btn" data-act="cancel">Cancel</button>
            <button type="button" class="btn primary" data-act="save">${icon("save")} Save dashboard</button>`
          : `<button type="button" class="btn" data-act="export" title="Excel file with every figure and chart" aria-label="Export">${icon("download")}<span class="hide-sm">Export</span></button>
            <button type="button" class="btn" data-act="print" aria-label="Print">${icon("print")}<span class="hide-sm">Print</span></button>
            ${ctx.canDesign() ? `<button type="button" class="btn" data-act="edit">${icon("design")}<span class="hide-sm">Change</span></button>` : ""}`}
        </div>
      </div>
      ${editing ? `<div class="banner no-print">${icon("info")}<div>Change the figures and charts, then save. ${saved ? `<button type="button" class="linklike" data-act="auto">Go back to the automatic dashboard</button>` : ""}</div></div>` : ""}
      <div class="viz-filters" role="group" aria-label="Filters">
        <label class="viz-filter"><span>Dates</span><select id="viz-range">${PRESETS.map(([k, l]) => `<option value="${k}"${range.preset === k ? " selected" : ""}>${esc(l)}</option>`).join("")}</select></label>
        ${range.preset === "custom" ? `<label class="viz-filter"><span>From</span><input type="date" id="viz-from" value="${esc(range.from)}"></label>
          <label class="viz-filter"><span>To</span><input type="date" id="viz-to" value="${esc(range.to)}"></label>` : ""}
        ${dash.filters.map(filterCtl).join("")}
        ${editing ? `<button type="button" class="btn small" data-act="filters">${icon("filter")} Choose filters</button>` : ""}
      </div>
      <p class="viz-scope small muted">${esc(scopeWords(tables).join(" · "))}</p>
      ${numbers.length ? `<div class="viz-tiles">${numbers.map(([c, i], k) => tileHtml(ctx, dash, c, i, tables, failed, k === 0)).join("")}</div>` : ""}
      <div class="viz-grid-cards">${charts.map(([c, i]) => cardHtml(ctx, dash, c, i, tables, failed)).join("")}</div>
      ${editing ? `<button type="button" class="btn no-print" data-act="add">${icon("plus")} Add a figure or chart</button>` : ""}
      ${!dash.charts.length ? `<div class="card empty">${icon("info", "big")}<p>Nothing on the dashboard yet.</p></div>` : ""}
    </section>`;

  drawLines(main, ctx, dash, tables, failed);
  wire(main, ctx, dash, tables, failed);
}

function missing(c, tables, failed) {
  const t = tables.get(c.table);
  if (!t) return "Its table is no longer there.";
  if (failed.has(t.name)) return "Its table can't be read.";
  if (c.kind !== "number" && !fieldOf(t, c.group)) return "The field it splits by is no longer there.";
  const [how, name] = String(c.value || "count").split(":");
  if (how !== "count" && !fieldOf(t, name)) return "The field it adds up is no longer there.";
  return "";
}

function editButtons(i, last) {
  if (!editing) return "";
  return `<span class="viz-edit no-print">
    <button type="button" class="btn ghost icon-btn small" data-move="${i}:-1" aria-label="Move earlier"${i === 0 ? " disabled" : ""}>${icon("up")}</button>
    <button type="button" class="btn ghost icon-btn small" data-move="${i}:1" aria-label="Move later"${i === last ? " disabled" : ""}>${icon("down")}</button>
    <button type="button" class="btn ghost icon-btn small" data-edit="${i}" aria-label="Change">${icon("design")}</button>
    <button type="button" class="btn ghost icon-btn small danger" data-del="${i}" aria-label="Remove">${icon("trash")}</button></span>`;
}

function tileHtml(ctx, dash, c, i, tables, failed, hero) {
  const problem = missing(c, tables, failed);
  const t = tables.get(c.table);
  let value = "–", sub = "";
  if (!problem) {
    const rows = rowsFor(ctx, dash, c, t);
    const v = aggregate(rows, c.value, t);
    value = v == null ? "–" : formatCompact(v, isMoney(c, t));
    if (!String(c.value || "count").startsWith("count")) sub = `${rows.length.toLocaleString()} ${rows.length === 1 ? "row" : "rows"} of ${t.label}`;
    else sub = c.title.toLowerCase() === t.label.toLowerCase() ? "rows" : `rows of ${t.label}`;
  }
  return `<div class="card viz-tile${hero ? " hero" : ""}">
    <div class="viz-tile-head"><span class="viz-tile-label">${esc(c.title || valueLabel(c, t))}</span>${editButtons(i, dash.charts.length - 1)}</div>
    ${problem ? `<p class="small muted">${esc(problem)}</p>` : `<div class="viz-tile-value">${esc(value)}</div><div class="small muted">${esc(sub)}</div>`}
  </div>`;
}

function cardHtml(ctx, dash, c, i, tables, failed) {
  const problem = missing(c, tables, failed);
  const t = tables.get(c.table);
  let body = "", groupLabel = "";
  if (problem) body = `<p class="small muted">${esc(problem)}</p>`;
  else {
    const rows = rowsFor(ctx, dash, c, t);
    const items = c.kind === "bar" ? bars(ctx, c, t, rows) : points(c, t, rows);
    groupLabel = c.kind === "line" ? periodName(items.period) : fieldOf(t, c.group).label;
    if (!rows.length || !items.length) body = `<p class="viz-empty small muted">No rows in this range.</p>`;
    else if (tableView.has(i)) body = tableHtml(c, t, items, groupLabel);
    else body = c.kind === "bar" ? barsHtml(c, t, items) : `<div class="viz-line-box" data-line="${i}"></div>`;
  }
  return `<figure class="card viz-card" data-chart="${i}">
    <figcaption class="viz-head">
      <span class="viz-title">${esc(c.title || "Chart")}</span>
      <span class="viz-sub small muted">${problem ? "" : esc(`${valueLabel(c, t)} · ${t.label}`)}</span>
      ${problem ? "" : `<button type="button" class="btn ghost small viz-toggle no-print" data-table="${i}" aria-pressed="${tableView.has(i)}">${tableView.has(i) ? "Chart" : "Table"}</button>`}
      ${editButtons(i, dash.charts.length - 1)}
    </figcaption>
    ${body}
  </figure>`;
}

/** Lines are drawn once their card's width is known, and again when it changes. */
function drawLines(main, ctx, dash, tables, failed) {
  for (const box of main.querySelectorAll("[data-line]")) {
    const i = Number(box.dataset.line);
    const c = dash.charts[i], t = tables.get(c.table);
    const pts = points(c, t, rowsFor(ctx, dash, c, t));
    const draw = () => {
      const g = lineSvg(c, t, pts, box.clientWidth || 320);
      box.innerHTML = g.svg;
      const card = box.closest(".viz-card");
      const svg = box.querySelector("svg"), cross = svg.querySelector(".viz-cross"), hot = svg.querySelector(".viz-hot");
      let at = -1;
      const show = (k, px, py) => {
        at = k;
        const p = pts[k];
        cross.setAttribute("x1", g.x(k)); cross.setAttribute("x2", g.x(k)); cross.setAttribute("visibility", "visible");
        if (p.value != null) { hot.setAttribute("cx", g.x(k)); hot.setAttribute("cy", g.y(p.value)); hot.setAttribute("visibility", "visible"); }
        else hot.setAttribute("visibility", "hidden");
        const r = svg.getBoundingClientRect();
        tip(card, fmt(c, t, p.value), p.long, px ?? r.left + (g.x(k) / g.W) * r.width, py ?? r.top + ((p.value != null ? g.y(p.value) : g.top) / g.H) * r.height);
      };
      const hide = () => { at = -1; cross.setAttribute("visibility", "hidden"); hot.setAttribute("visibility", "hidden"); untip(card); };
      svg.addEventListener("pointermove", (e) => {
        const r = svg.getBoundingClientRect();
        const px = ((e.clientX - r.left) / r.width) * g.W;
        const k = pts.length === 1 ? 0 : Math.round(((px - g.left) / (g.W - g.left - g.right)) * (pts.length - 1));
        show(Math.max(0, Math.min(pts.length - 1, k)), e.clientX, e.clientY);
      });
      svg.addEventListener("pointerleave", hide);
      svg.addEventListener("blur", hide);
      svg.addEventListener("focus", () => show(pts.length - 1));
      svg.addEventListener("keydown", (e) => {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); show(Math.max(0, Math.min(pts.length - 1, (at < 0 ? pts.length - 1 : at) + (e.key === "ArrowLeft" ? -1 : 1)))); }
        else if (e.key === "Escape") hide();
      });
    };
    draw();
    let last = box.clientWidth;
    const ro = new ResizeObserver(() => { if (!document.body.contains(box)) { ro.disconnect(); return; } if (Math.abs(box.clientWidth - last) > 8) { last = box.clientWidth; draw(); } });
    ro.observe(box);
  }
}

function wire(main, ctx, dash, tables, failed) {
  const root = main.querySelector(".dash");
  const again = () => renderDashboard(main, ctx);
  root.querySelector("#viz-range").addEventListener("change", (e) => {
    range.preset = e.target.value;
    if (range.preset === "custom" && !range.from && !range.to) { const d = rangeDates(); Object.assign(range, d); }
    again();
  });
  root.addEventListener("change", (e) => {
    const el = e.target;
    if (el.id === "viz-from" || el.id === "viz-to") { range[el.id === "viz-from" ? "from" : "to"] = el.value; again(); }
    else if (el.dataset.filter) { if (el.value === "") delete chosen[el.dataset.filter]; else chosen[el.dataset.filter] = el.value; again(); }
  });
  // bar tooltips: the mark (its whole row) is the target, on hover and on focus
  for (const card of root.querySelectorAll(".viz-card")) {
    const c = dash.charts[Number(card.dataset.chart)];
    const t = tables.get(c?.table);
    const rowTip = (row, e) => {
      const lab = row.querySelector(".viz-bar-label").textContent, val = row.querySelector(".viz-bar-val").textContent;
      const r = row.getBoundingClientRect();
      tip(card, val, `${lab} · ${t ? valueLabel(c, t) : ""}`, e ? e.clientX : r.left + r.width / 2, e ? e.clientY : r.top);
    };
    card.addEventListener("pointermove", (e) => { const row = e.target.closest(".viz-bar-row"); if (row) rowTip(row, e); else if (!e.target.closest("svg")) untip(card); });
    card.addEventListener("pointerleave", () => untip(card));
    card.addEventListener("focusin", (e) => { const row = e.target.closest(".viz-bar-row"); if (row) rowTip(row); });
    card.addEventListener("focusout", () => untip(card));
  }
  root.addEventListener("click", async (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.table !== undefined) { const i = Number(b.dataset.table); if (tableView.has(i)) tableView.delete(i); else tableView.add(i); again(); return; }
    if (b.dataset.move) { const [i, d] = b.dataset.move.split(":").map(Number); const j = i + d; [editing.charts[i], editing.charts[j]] = [editing.charts[j], editing.charts[i]]; tableView.clear(); again(); return; }
    if (b.dataset.del) { editing.charts.splice(Number(b.dataset.del), 1); tableView.clear(); again(); return; }
    if (b.dataset.edit) { chartDialog(ctx, editing.charts[Number(b.dataset.edit)], (c) => { editing.charts[Number(b.dataset.edit)] = c; again(); }); return; }
    switch (b.dataset.act) {
      case "export": exportDashboard(ctx, dash, tables, failed).catch(showError); break;
      case "print": window.print(); break;
      case "edit": editing = structuredClone(normalizeDashboard(ctx.app.def.dashboard) || autoDashboard(ctx.app.def)); again(); break;
      case "cancel": editing = null; tableView.clear(); again(); break;
      case "add": chartDialog(ctx, null, (c) => { editing.charts.push(c); again(); }); break;
      case "filters": filtersDialog(ctx, (filters) => { editing.filters = filters; again(); }); break;
      case "auto":
        if (!(await confirmDialog("Go back to the automatic dashboard? The saved figures and charts are removed from the app.", { yes: "Use the automatic one" }))) return;
        await save(ctx, null, b);
        break;
      case "save": await save(ctx, editing, b); break;
    }
  });
}

async function save(ctx, dash, button) {
  button.disabled = true;
  try {
    const def = structuredClone(ctx.app.def);
    if (dash) def.dashboard = normalizeDashboard(dash); else delete def.dashboard;
    const where = await saveDefinition(ctx.app.sdk, def);
    editing = null;
    tableView.clear();
    await ctx.app.onSaved(def, where, { quiet: true });
    toast(where === "browser" ? "Dashboard saved in this browser (demo mode)." : "Dashboard saved into the app.");
    renderDashboard(document.getElementById("main"), ctx);
  } catch (err) {
    button.disabled = false;
    showError(err.status === 403 ? Object.assign(new Error("Only the app's editors can save the dashboard."), { status: 0 }) : err);
  }
}

// ─── changing a chart ───────────────────────────────────────────────────────

function chartDialog(ctx, chart, done) {
  const tables = ctx.app.def.tables;
  const c = { kind: "bar", value: "count", period: "auto", table: tables[0]?.name, ...(chart ? structuredClone(chart) : {}) };
  const d = openDialog({ title: chart ? "Change the chart" : "Add a figure or chart", html: `<form class="viz-form" novalidate></form>` });
  const form = d.querySelector("form");
  const render = () => {
    const t = tables.find((x) => x.name === c.table) || tables[0];
    c.table = t.name;
    const splits = t.fields.filter((f) => SPLIT_TYPES.has(f.type));
    const dates = t.fields.filter((f) => DATE_TYPES.has(f.type));
    const nums = t.fields.filter((f) => NUMERIC.has(f.type));
    if (c.kind === "line" && !dates.some((f) => f.name === c.group)) c.group = dates[0]?.name || "";
    if (c.kind === "bar" && !splits.some((f) => f.name === c.group)) c.group = splits[0]?.name || "";
    const opt = (v, l, cur) => `<option value="${esc(v)}"${v === cur ? " selected" : ""}>${esc(l)}</option>`;
    form.innerHTML = `
      <div class="field"><label for="vc-table">Table</label><select id="vc-table" data-k="table">${tables.map((x) => opt(x.name, x.label, c.table)).join("")}</select></div>
      <fieldset class="field"><legend>Show</legend><div class="seg">${[["number", "A figure"], ["bar", "Bars by a field"], ["line", "A line over time"]].map(([k, l]) =>
        `<label><input type="radio" name="vc-kind" data-k="kind" value="${k}"${c.kind === k ? " checked" : ""}><span>${l}</span></label>`).join("")}</div></fieldset>
      ${c.kind === "bar" ? `<div class="field"><label for="vc-group">Split by</label>${splits.length ? `<select id="vc-group" data-k="group">${splits.map((f) => opt(f.name, f.label, c.group)).join("")}</select>` : `<p class="small muted">${esc(t.label)} has no choice, text or link field to split by.</p>`}</div>` : ""}
      ${c.kind === "line" ? `<div class="d-grid2"><div class="field"><label for="vc-group">Along</label>${dates.length ? `<select id="vc-group" data-k="group">${dates.map((f) => opt(f.name, f.label, c.group)).join("")}</select>` : `<p class="small muted">${esc(t.label)} has no date field.</p>`}</div>
        <div class="field"><label for="vc-period">One point per</label><select id="vc-period" data-k="period">${PERIOD_CHOICES.map(([k, l]) => opt(k, l, c.period || "auto")).join("")}</select></div></div>` : ""}
      <div class="field"><label for="vc-value">Value</label><select id="vc-value" data-k="value">${opt("count", "Number of rows", c.value)}${nums.flatMap((f) =>
        Object.entries(HOW).map(([h, w]) => opt(`${h}:${f.name}`, `${w} ${lowerFirst(f.label)}`, c.value))).join("")}</select></div>
      ${dates.length ? `<div class="field"><label for="vc-date">The date range applies to</label><select id="vc-date" data-k="date">${dates.map((f) => opt(f.name, f.label, dateFieldOf(t, c)?.name)).join("")}</select></div>` : ""}
      <div class="field"><label for="vc-title">Title</label><input type="text" id="vc-title" data-k="title" value="${esc(c.title || "")}" placeholder="${esc(suggestTitle(c, t))}"></div>
      <div class="dlg-actions"><button type="button" class="btn" data-close>Cancel</button><button type="submit" class="btn primary">${chart ? "Change" : "Add"}</button></div>`;
  };
  form.addEventListener("change", (e) => {
    const k = e.target.dataset.k;
    if (!k || k === "title") return;
    c[k] = e.target.value;
    if (k === "table") { c.group = ""; c.value = "count"; delete c.date; }
    if (k === "kind" && c.kind === "line" && !c.period) c.period = "auto";
    render();
  });
  form.addEventListener("input", (e) => { if (e.target.dataset.k === "title") c.title = e.target.value; });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const t = tables.find((x) => x.name === c.table);
    if (c.kind !== "number" && !c.group) { toast(c.kind === "line" ? "Choose a date field." : "Choose a field to split by.", "bad"); return; }
    const out = { title: (c.title || "").trim() || suggestTitle(c, t), table: c.table, kind: c.kind, value: c.value || "count" };
    if (c.kind !== "number") out.group = c.group;
    if (c.kind === "line") out.period = c.period || "auto";
    const auto = t.fields.find((f) => DATE_TYPES.has(f.type))?.name;
    const dateNow = c.date || (c.kind === "line" ? c.group : auto);
    if (dateNow && dateNow !== (c.kind === "line" ? c.group : auto)) out.date = dateNow;
    d.close();
    done(out);
  });
  render();
}

function suggestTitle(c, t) {
  const [how, name] = String(c.value || "count").split(":");
  const f = fieldOf(t, name), g = fieldOf(t, c.group);
  const what = how === "count" || !f ? t.label : `${HOW[how]} ${lowerFirst(f.label)}`;
  if (c.kind === "number") return what;
  if (c.kind === "line") return PERIODS.some(([k]) => k === c.period) ? `${what} per ${periodName(c.period).toLowerCase()}` : `${what} over time`;
  return g ? `${what} by ${lowerFirst(g.label)}` : what;
}

function filtersDialog(ctx, done) {
  const cur = new Set(editing.filters.map((f) => `${f.table}.${f.field}`));
  const choices = ctx.app.def.tables.flatMap((t) => t.fields.filter((f) => ["select", "link", "bool"].includes(f.type)).map((f) => [t, f]));
  const d = openDialog({ title: "Filters above the dashboard", html: `<form>
    <p class="small muted">Each filter narrows the figures and charts of its own table.</p>
    ${choices.length ? choices.map(([t, f]) => `<label class="checkline"><input type="checkbox" value="${esc(`${t.name}.${f.name}`)}"${cur.has(`${t.name}.${f.name}`) ? " checked" : ""}> ${esc(f.label)} <span class="faint small">${esc(t.label)}</span></label>`).join("")
      : `<p>No choice, link or yes/no fields to filter by.</p>`}
    <div class="dlg-actions"><button type="button" class="btn" data-close>Cancel</button><button type="submit" class="btn primary">Use these</button></div></form>` });
  d.querySelector("form").addEventListener("submit", (e) => {
    e.preventDefault();
    const filters = [...d.querySelectorAll("input:checked")].slice(0, 6).map((x) => { const [table, field] = x.value.split("."); return { table, field }; });
    d.close();
    done(filters);
  });
}

// ─── export ─────────────────────────────────────────────────────────────────

async function exportDashboard(ctx, dash, tables, failed) {
  const XLSX = await loadXlsx();
  const wb = XLSX.utils.book_new();
  const names = new Set();
  const sheetName = (s) => {
    let n = String(s || "Chart").replace(/[\\/?*[\]:]/g, " ").slice(0, 28).trim() || "Chart", k = 2, out = n;
    while (names.has(out.toLowerCase())) out = `${n} ${k++}`;
    names.add(out.toLowerCase());
    return out;
  };
  const scope = scopeWords(tables);
  const front = [[dash.title || ctx.app.def.title || "Dashboard"], [`Rows: ${scope.join(" · ")}`], [`Made ${new Date().toLocaleString()}`], [], ["Figure", "Value"]];
  for (const c of dash.charts.filter((x) => x.kind === "number")) {
    const t = tables.get(c.table);
    if (missing(c, tables, failed)) continue;
    front.push([c.title || valueLabel(c, t), aggregate(rowsFor(ctx, dash, c, t), c.value, t)]);
  }
  const ws = XLSX.utils.aoa_to_sheet(front);
  ws["!cols"] = [{ wch: 36 }, { wch: 16 }];
  XLSX.utils.book_append_sheet(wb, ws, sheetName("Figures"));
  for (const c of dash.charts.filter((x) => x.kind !== "number")) {
    const t = tables.get(c.table);
    if (missing(c, tables, failed)) continue;
    const rows = rowsFor(ctx, dash, c, t);
    const items = c.kind === "bar" ? bars(ctx, c, t, rows) : points(c, t, rows);
    const head = c.kind === "line" ? periodName(items.period) : fieldOf(t, c.group).label;
    const s = XLSX.utils.aoa_to_sheet([[c.title], [], [head, valueLabel(c, t)], ...items.map((x) => [x.long || x.label, x.value])]);
    s["!cols"] = [{ wch: 28 }, { wch: 16 }];
    XLSX.utils.book_append_sheet(wb, s, sheetName(c.title));
  }
  const out = XLSX.write(wb, { type: "array", bookType: "xlsx", compression: true });
  const base = (dash.title || ctx.app.def.title || "Dashboard").replace(/[^\p{L}\p{N} _-]+/gu, "").trim() || "Dashboard";
  download(`${base}.xlsx`, new Blob([out], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
}
