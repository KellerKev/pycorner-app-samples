// A simple bar or line chart (SVG) from a block of cells. The first column becomes the labels
// when it holds text, the first row the series names when it holds text.

import { esc } from "./lib/ui.js";

const W = 360, H = 230;
const M = { top: 12, right: 10, bottom: 34, left: 48 };

/** values: rows of cell values (numbers, text, null). Returns {categories, series:[{name, values}]} */
export function chartData(values) {
  const rows = values.filter((row) => row.some((v) => v !== null && v !== ""));
  if (!rows.length) return { categories: [], series: [] };
  const isText = (v) => typeof v === "string" && v.trim() !== "";
  const width = Math.max(...rows.map((r) => r.length));
  const hasHeader = rows.length > 1 && rows[0].slice(1).some(isText) && !rows[0].slice(1).some((v) => typeof v === "number");
  const body = hasHeader ? rows.slice(1) : rows;
  const hasLabels = width > 1 && body.some((r) => isText(r[0]));
  const firstSeries = hasLabels ? 1 : 0;
  const categories = body.map((r, i) => (hasLabels ? String(r[0] ?? "") : String(i + 1)));
  const series = [];
  for (let c = firstSeries; c < width; c++) {
    const vals = body.map((r) => (typeof r[c] === "number" ? r[c] : null));
    if (vals.every((v) => v === null)) continue;
    series.push({ name: hasHeader ? String(rows[0][c] ?? "") : `Series ${series.length + 1}`, values: vals });
  }
  return { categories, series: series.slice(0, 8) };   // eight colours at most; more becomes unreadable
}

function niceTicks(min, max, count = 4) {
  if (min === max) { max = min + 1; }
  const span = max - min;
  const raw = span / count;
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => span / s <= count) || 10 * pow;
  const lo = Math.floor(min / step) * step, hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Math.round(v / step) * step);
  return ticks;
}

/** The chart as SVG markup plus a legend. fmt(number) formats the numbers in tooltips. */
export function renderChart(values, { type = "bar", fmt = String, empty = "Select some numbers." } = {}) {
  const { categories, series } = chartData(values);
  if (!series.length) return `<p class="chart-empty">${esc(empty)}</p>`;
  const all = series.flatMap((s) => s.values).filter((v) => v !== null);
  const ticks = niceTicks(Math.min(0, ...all), Math.max(0, ...all));
  const lo = ticks[0], hi = ticks[ticks.length - 1];
  const pw = W - M.left - M.right, ph = H - M.top - M.bottom;
  const y = (v) => M.top + ph - ((v - lo) / (hi - lo)) * ph;
  const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
  const n = categories.length;
  const band = pw / n;
  const x = (i) => M.left + band * i + band / 2;

  let svg = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(type === "bar" ? "Bar chart" : "Line chart")}">`;
  for (const t of ticks) {
    svg += `<line class="grid${t === 0 ? " zero" : ""}" x1="${M.left}" x2="${W - M.right}" y1="${y(t)}" y2="${y(t)}"/>`;
    svg += `<text class="tick" x="${M.left - 6}" y="${y(t) + 4}" text-anchor="end">${esc(compact.format(t))}</text>`;
  }
  const every = Math.ceil(n / Math.max(1, Math.floor(pw / 46)));      // skip labels that would collide
  categories.forEach((label, i) => {
    if (i % every) return;
    const short = label.length > 9 ? label.slice(0, 8) + "…" : label;
    svg += `<text class="tick" x="${x(i)}" y="${H - M.bottom + 16}" text-anchor="middle">${esc(short)}</text>`;
  });

  const tip = (s, i) => esc(`${categories[i]} · ${s.name}: ${fmt(s.values[i])}`);
  if (type === "line") {
    series.forEach((s, k) => {
      const pts = s.values.map((v, i) => (v === null ? null : [x(i), y(v)]));
      let d = "", pen = false;
      for (const p of pts) { if (!p) { pen = false; continue; } d += `${pen ? "L" : "M"}${p[0].toFixed(1)},${p[1].toFixed(1)}`; pen = true; }
      svg += `<path class="line s${k + 1}" d="${d}"/>`;
      pts.forEach((p, i) => {
        if (!p) return;
        svg += `<circle class="dot s${k + 1}" cx="${p[0]}" cy="${p[1]}" r="4"/>`;
        svg += `<circle class="hit" cx="${p[0]}" cy="${p[1]}" r="11" data-tip="${tip(s, i)}"><title>${tip(s, i)}</title></circle>`;
      });
    });
  } else {
    const gap = 2;
    const groupW = Math.min(band * 0.78, 28 * series.length + gap * (series.length - 1));
    const barW = Math.max(2, (groupW - gap * (series.length - 1)) / series.length);
    const base = y(Math.max(lo, 0));
    series.forEach((s, k) => {
      s.values.forEach((v, i) => {
        if (v === null) return;
        const left = x(i) - groupW / 2 + k * (barW + gap);
        const top = y(v);
        const r = Math.min(4, barW / 2, Math.abs(base - top));
        // rounded only at the end away from the baseline
        const d = v >= 0
          ? `M${left},${base}V${top + r}Q${left},${top} ${left + r},${top}H${left + barW - r}Q${left + barW},${top} ${left + barW},${top + r}V${base}Z`
          : `M${left},${base}V${top - r}Q${left},${top} ${left + r},${top}H${left + barW - r}Q${left + barW},${top} ${left + barW},${top - r}V${base}Z`;
        svg += `<path class="bar s${k + 1}" d="${d}" data-tip="${tip(s, i)}"><title>${tip(s, i)}</title></path>`;
      });
    });
  }
  svg += `</svg>`;
  const legend = series.length > 1
    ? `<ul class="legend">${series.map((s, k) => `<li><span class="key s${k + 1}"></span>${esc(s.name)}</li>`).join("")}</ul>`
    : `<p class="legend single">${esc(series[0].name)}</p>`;
  return svg + legend;
}
