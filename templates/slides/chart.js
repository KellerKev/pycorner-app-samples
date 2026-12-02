// ```chart blocks: a few lines of CSV become an SVG bar or line chart.
//
//   ```chart
//   type: line            (optional: bar is the default)
//   title: Visitors       (optional)
//   unit: k               (optional, shown after the numbers)
//   Month, 2025, 2026     first row (the header): the label column, then one name per series
//   Jan, 12, 18
//   Feb, 14, 21
//   ```
//
// Colours come from the CSS variables --c1 … --c6 of the slide theme (--c1 is the accent).

import { esc } from "./lib/ui.js";

// The drawing size in slide pixels (a full-width chart); the SVG scales to its box.
const SIZE = { w: 1100, h: 430 };
const PAD = { top: 36, right: 28, bottom: 52, left: 64 };
const MAX_SERIES = 6;

/** Text of a chart block -> {type, title, unit, labels, series: [{name, values}]} */
export function parseChart(src) {
  const opts = { type: "bar", title: "", unit: "" };
  const rows = [];
  for (const raw of src.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(/^(type|title|unit)\s*:\s*(.*)$/i);
    if (m && !rows.length) { opts[m[1].toLowerCase()] = m[2].trim(); continue; }
    const delim = line.includes("\t") ? "\t" : line.includes(";") ? ";" : ",";
    rows.push(line.split(delim).map((c) => c.trim()));
  }
  if (!rows.length) return { ...opts, labels: [], series: [] };
  // The first row names the series. It is recognised by a word among its values, an empty first
  // cell, or years (Quarter, 2025, 2026); otherwise the series are called "Series 1", "Series 2".
  const isNum = (s) => s !== "" && !Number.isNaN(Number(String(s).replace(/[%\s]/g, "")));
  const isYear = (s) => /^(19|20)\d\d$/.test(s);
  const first = rows[0];
  const looksLikeHeader = rows.length > 1 && (first.slice(1).some((c) => !isNum(c)) || first[0] === "" ||
    (first.slice(1).every(isYear) && !rows.slice(1).every((r) => r.slice(1).every(isYear))));
  const header = looksLikeHeader ? rows.shift() : null;
  const width = Math.max(...rows.map((r) => r.length));
  const names = Array.from({ length: Math.max(width - 1, 1) }, (_, i) => (header && header[i + 1]) || `Series ${i + 1}`);
  return {
    ...opts,
    type: /^line/i.test(opts.type) ? "line" : "bar",
    labels: rows.map((r) => r[0]),
    series: names.slice(0, MAX_SERIES).map((name, i) => ({
      name,
      values: rows.map((r) => { const v = Number(String(r[i + 1] ?? "").replace(/[%\s]/g, "")); return Number.isFinite(v) ? v : null; }),
    })),
  };
}

/** A tidy axis: 0 … a round maximum, 4–6 steps. */
function niceScale(min, max) {
  if (max === min) max = min + 1;
  const span = max - min;
  const raw = span / 5;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= raw);
  return { lo: Math.floor(min / step) * step, hi: Math.ceil(max / step) * step, step };
}

const fmt = (n) => new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(n);

/** The SVG for one chart block. */
export function renderChart(src, { w = SIZE.w, h = SIZE.h } = {}) {
  const W = w, H = h;
  const c = parseChart(src);
  if (!c.labels.length || !c.series.length) return `<div class="chart-empty">${esc("This chart has no rows yet.")}</div>`;
  const all = c.series.flatMap((s) => s.values).filter((v) => v != null);
  const { lo, hi, step } = niceScale(Math.min(0, ...all), Math.max(0, ...all));
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const y = (v) => PAD.top + plotH - ((v - lo) / (hi - lo)) * plotH;
  const unit = c.unit ? ` ${c.unit}` : "";
  const parts = [];

  // grid and y axis
  for (let v = lo; v <= hi + step / 2; v += step) {
    const yy = y(v).toFixed(1);
    parts.push(`<line class="grid${Math.abs(v) < 1e-9 ? " zero" : ""}" x1="${PAD.left}" x2="${W - PAD.right}" y1="${yy}" y2="${yy}"/>`);
    parts.push(`<text class="tick" x="${PAD.left - 12}" y="${yy}" text-anchor="end" dominant-baseline="middle">${esc(fmt(v))}</text>`);
  }

  // x labels
  const band = plotW / c.labels.length;
  const cx = (i) => PAD.left + band * i + band / 2;
  const every = Math.ceil(c.labels.length / 12);
  c.labels.forEach((l, i) => {
    if (i % every) return;
    parts.push(`<text class="tick x" x="${cx(i).toFixed(1)}" y="${H - PAD.bottom + 30}" text-anchor="middle">${esc(l)}</text>`);
  });

  if (c.type === "bar") parts.push(bars(c, { band, cx, y, lo, unit, W }));
  else parts.push(lines(c, { cx, y, unit }));

  // title and legend on one line above the plot
  const legend = c.series.length > 1 ? c.series.map((s, i) => `<span class="key"><i style="background:var(--c${i + 1})"></i>${esc(s.name)}</span>`).join("") : "";
  const title = c.title || (c.series.length === 1 ? c.series[0].name : "");
  return `<figure class="chart chart-${c.type}">
    ${title || legend ? `<figcaption><span class="chart-title">${esc(title)}</span><span class="legend">${legend}</span></figcaption>` : ""}
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title || "Chart")}" preserveAspectRatio="xMidYMid meet">${parts.join("")}</svg>
    ${dataTable(c)}
  </figure>`;
}

/** Grouped bars with a 4px round top and a small gap between neighbours. */
function bars(c, { band, cx, y, lo, unit }) {
  const n = c.series.length;
  const groupW = Math.min(band * 0.7, 72 * n + 4 * (n - 1));
  const gap = n > 1 ? 4 : 0;
  const barW = (groupW - gap * (n - 1)) / n;
  const base = y(Math.max(lo, 0));
  const out = [];
  c.labels.forEach((label, i) => {
    c.series.forEach((s, k) => {
      const v = s.values[i];
      if (v == null) return;
      const x = cx(i) - groupW / 2 + k * (barW + gap);
      const top = y(v);
      const h = Math.abs(base - top);
      const r = Math.min(4, barW / 2, h);
      const up = v >= 0;
      const d = up
        ? `M${x},${base} V${top + r} Q${x},${top} ${x + r},${top} H${x + barW - r} Q${x + barW},${top} ${x + barW},${top + r} V${base} Z`
        : `M${x},${base} V${top - r} Q${x},${top} ${x + r},${top} H${x + barW - r} Q${x + barW},${top} ${x + barW},${top - r} V${base} Z`;
      out.push(`<path class="bar" style="fill:var(--c${k + 1})" d="${d}"><title>${esc(`${label} · ${s.name}: ${fmt(v)}${unit}`)}</title></path>`);
      if (n === 1) out.push(`<text class="value" x="${(x + barW / 2).toFixed(1)}" y="${(up ? top - 12 : top + 26).toFixed(1)}" text-anchor="middle">${esc(fmt(v) + unit)}</text>`);
    });
  });
  return out.join("");
}

/** Lines with round markers; each line is named at its last point. */
function lines(c, { cx, y, unit }) {
  const out = [];
  c.series.forEach((s, k) => {
    const pts = s.values.map((v, i) => (v == null ? null : [cx(i), y(v), v, c.labels[i]])).filter(Boolean);
    if (!pts.length) return;
    out.push(`<path class="line" style="stroke:var(--c${k + 1})" d="${pts.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ")}"/>`);
    for (const [x, yy, v, label] of pts) {
      out.push(`<circle class="dot" style="fill:var(--c${k + 1})" cx="${x.toFixed(1)}" cy="${yy.toFixed(1)}" r="6"><title>${esc(`${label} · ${s.name}: ${fmt(v)}${unit}`)}</title></circle>`);
    }
    const [lx, ly, lv] = pts[pts.length - 1];
    out.push(`<text class="value end" x="${(lx - 4).toFixed(1)}" y="${(ly - 18).toFixed(1)}" text-anchor="end">${esc(fmt(lv) + unit)}</text>`);
  });
  return out.join("");
}

/** The same numbers as a table, for screen readers. */
function dataTable(c) {
  const head = `<tr><th></th>${c.series.map((s) => `<th>${esc(s.name)}</th>`).join("")}</tr>`;
  const rows = c.labels.map((l, i) => `<tr><th>${esc(l)}</th>${c.series.map((s) => `<td>${esc(s.values[i] ?? "")}</td>`).join("")}</tr>`).join("");
  return `<table class="sr-only">${head}${rows}</table>`;
}
