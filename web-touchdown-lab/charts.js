// Small canvas charts: time series up to a cursor, and a scatter plot. No library needed.

export const PALETTE = ["#35d0ba", "#a78bfa", "#ff8a3d", "#60a5fa", "#f472b6", "#fbbf24"];

export function prep(canvas) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const { width, height } = canvas.getBoundingClientRect();
  if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
    canvas.width = Math.round(width * dpr); canvas.height = Math.round(height * dpr);
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  return { ctx, w: width, h: height };
}

function niceTicks(lo, hi, n = 4) {
  const span = hi - lo || 1;
  const step0 = span / n;
  const mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= step0) || mag * 10;
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(+v.toFixed(10));
  return out;
}

const fmt = (v) => (Math.abs(v) >= 1000 ? (v / 1000).toFixed(1) + "k" : Math.abs(v) >= 10 ? v.toFixed(0) : +v.toFixed(2) + "");

/** series: [{t: [], v: [], color, label, dash}], opts: {tMax, cursor, marks: [{t, color, label}], band: [lo, hi], shade: [t0, t1]} */
export function lineChart(canvas, series, opts = {}) {
  const { ctx, w, h } = prep(canvas);
  const L = opts.compact ? 34 : 44, R = 8, T = 8, B = opts.compact ? 16 : 22;
  const tMax = opts.tMax || Math.max(1, ...series.map((s) => s.t[s.t.length - 1] || 0));
  let lo = Infinity, hi = -Infinity;
  for (const s of series) for (const v of s.v) if (v != null && isFinite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; }
  if (opts.band) { lo = Math.min(lo, opts.band[0]); hi = Math.max(hi, opts.band[1]); }
  if (!isFinite(lo)) { lo = 0; hi = 1; }
  if (hi - lo < 1e-6) { hi += 1; lo -= 1; }
  const pad = (hi - lo) * 0.08; lo -= pad; hi += pad;
  const X = (t) => L + (t / tMax) * (w - L - R);
  const Y = (v) => T + (1 - (v - lo) / (hi - lo)) * (h - T - B);

  ctx.font = "10px ui-monospace, monospace"; ctx.fillStyle = "#5c6879"; ctx.strokeStyle = "#1a2230"; ctx.lineWidth = 1;
  for (const v of niceTicks(lo, hi, opts.compact ? 3 : 4)) {
    const y = Math.round(Y(v)) + 0.5;
    ctx.beginPath(); ctx.moveTo(L, y); ctx.lineTo(w - R, y); ctx.stroke();
    ctx.textAlign = "right"; ctx.fillText(fmt(v), L - 6, y + 3);
  }
  ctx.textAlign = "center";
  for (const t of niceTicks(0, tMax, opts.compact ? 4 : 6)) ctx.fillText(t + (opts.compact ? "" : " s"), X(t), h - 4);

  if (opts.shade) {
    ctx.fillStyle = "#35d0ba10"; ctx.fillRect(X(opts.shade[0]), T, X(opts.shade[1]) - X(opts.shade[0]), h - T - B);
  }
  if (opts.band) {
    ctx.fillStyle = "#fbbf2412"; ctx.fillRect(L, Y(opts.band[1]), w - L - R, Y(opts.band[0]) - Y(opts.band[1]));
    ctx.strokeStyle = "#fbbf2455"; ctx.setLineDash([3, 4]);
    for (const b of opts.band) { ctx.beginPath(); ctx.moveTo(L, Y(b)); ctx.lineTo(w - R, Y(b)); ctx.stroke(); }
    ctx.setLineDash([]);
  }

  const cursor = opts.cursor ?? Infinity;
  series.forEach((s, i) => {
    ctx.strokeStyle = s.color || PALETTE[i % PALETTE.length]; ctx.lineWidth = s.width || 1.6;
    ctx.setLineDash(s.dash ? [4, 3] : []);
    ctx.beginPath(); let pen = false;
    for (let j = 0; j < s.t.length; j++) {
      if (s.t[j] > cursor) break;
      const v = s.v[j];
      if (v == null || !isFinite(v)) { pen = false; continue; }
      const x = X(s.t[j]), y = Y(v);
      pen ? ctx.lineTo(x, y) : ctx.moveTo(x, y); pen = true;
    }
    ctx.stroke();
  });
  ctx.setLineDash([]); ctx.lineWidth = 1;

  (opts.marks || []).forEach((m, k) => {
    ctx.strokeStyle = m.color; ctx.setLineDash([2, 3]);
    ctx.beginPath(); ctx.moveTo(X(m.t), T); ctx.lineTo(X(m.t), h - B); ctx.stroke(); ctx.setLineDash([]);
    if (m.label) { ctx.fillStyle = m.color; ctx.textAlign = "left"; ctx.fillText(m.label, X(m.t) + 4, T + 10 + k * 13); }
  });
  if (isFinite(cursor) && cursor < tMax) {
    ctx.strokeStyle = "#ffffff30"; ctx.beginPath(); ctx.moveTo(X(cursor), T); ctx.lineTo(X(cursor), h - B); ctx.stroke();
  }
}

/** points: [{x, y, ok, i}], box: [xMax, yMax]. Returns a hit-test function. */
export function scatter(canvas, points, { box, xLabel, yLabel, selected } = {}) {
  const { ctx, w, h } = prep(canvas);
  const L = 46, R = 12, T = 12, B = 34;
  const xMax = Math.max(box[0] * 2.2, ...points.map((p) => Math.min(p.x, box[0] * 12)), 1);
  const yMax = Math.max(box[1] * 2.2, ...points.map((p) => Math.min(p.y, box[1] * 8)), 1);
  const X = (x) => L + Math.min(1, x / xMax) * (w - L - R);
  const Y = (y) => T + (1 - Math.min(1, y / yMax)) * (h - T - B);
  ctx.font = "10px ui-monospace, monospace"; ctx.fillStyle = "#5c6879"; ctx.strokeStyle = "#1a2230";
  for (const v of niceTicks(0, yMax)) { const y = Y(v) + 0.5; ctx.beginPath(); ctx.moveTo(L, y); ctx.lineTo(w - R, y); ctx.stroke(); ctx.textAlign = "right"; ctx.fillText(fmt(v), L - 6, y + 3); }
  ctx.textAlign = "center";
  for (const v of niceTicks(0, xMax, 6)) ctx.fillText(fmt(v), X(v), h - 18);
  ctx.fillStyle = "#8a96a8"; ctx.fillText(xLabel || "", (L + w - R) / 2, h - 3);
  ctx.save(); ctx.translate(11, (T + h - B) / 2); ctx.rotate(-Math.PI / 2); ctx.fillText(yLabel || "", 0, 0); ctx.restore();
  ctx.fillStyle = "#ffffff0c"; ctx.strokeStyle = "#ffffff40"; ctx.setLineDash([4, 4]);
  ctx.fillRect(L, Y(box[1]), X(box[0]) - L, h - B - Y(box[1])); ctx.strokeRect(L + 0.5, Y(box[1]) + 0.5, X(box[0]) - L, h - B - Y(box[1]));
  ctx.setLineDash([]);
  for (const p of points) {
    ctx.fillStyle = p.ok ? "#34d399" : "#f87171"; ctx.globalAlpha = 0.85;
    ctx.beginPath(); ctx.arc(X(p.x), Y(p.y), p.i === selected ? 6 : 3.6, 0, Math.PI * 2); ctx.fill();
    if (p.i === selected) { ctx.globalAlpha = 1; ctx.strokeStyle = "#fff"; ctx.lineWidth = 1.5; ctx.stroke(); ctx.lineWidth = 1; }
  }
  ctx.globalAlpha = 1;
  return (mx, my) => {
    let best = null, bd = 100;
    for (const p of points) { const d = (X(p.x) - mx) ** 2 + (Y(p.y) - my) ** 2; if (d < bd) { bd = d; best = p; } }
    return best;
  };
}
