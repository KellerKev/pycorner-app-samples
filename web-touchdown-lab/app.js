// Touchdown Lab: the page. Python (worker.js → sim/*.py) computes; this file shows and steers.
import { Scene } from "./scene.js";
import { lineChart, scatter, PALETTE } from "./charts.js";
import { makeEditor } from "./editor.js";

const $ = (s) => document.querySelector(s);
const el = (tag, attrs = {}, html = "") => Object.assign(document.createElement(tag), attrs, html ? { innerHTML: html } : {});
const KEY = (k) => "touchdown-lab:" + k;
const store = {
  get: (k, d = null) => { try { return localStorage.getItem(KEY(k)) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(KEY(k), v); } catch {} },
  del: (k) => { try { localStorage.removeItem(KEY(k)); } catch {} },
};
const fmt = (v, d = 1) => (v == null || !isFinite(v) ? "–" : Number(v).toFixed(d));

// ---- PyCorner services, when the app runs there ---------------------------------------
let pc = null;
try {
  const mod = await import("/pycorner.js");
  if (mod.default && mod.default.token) pc = mod.default;
} catch { /* not on PyCorner: those features say so */ }
for (const id of ["#ai-only", "#hw-only"]) $(id).textContent = pc ? "PyCorner" : "on PyCorner";

// ---- Python in a worker ----------------------------------------------------------------
const worker = new Worker("./worker.js");
let nextId = 1;
const pending = new Map();
worker.onmessage = (e) => {
  const { id, result, error, progress } = e.data;
  const p = pending.get(id);
  if (!p) return;
  if (progress) { p.onProgress && p.onProgress(progress); return; }
  pending.delete(id);
  error ? p.reject(new Error(error)) : p.resolve(result);
};
const rpc = (op, cfg, onProgress) => new Promise((resolve, reject) => {
  const id = nextId++;
  pending.set(id, { resolve, reject, onProgress });
  worker.postMessage({ id, op, cfg });
});

// ---- project files ---------------------------------------------------------------------
const text = async (f) => (await fetch("./" + f, { cache: "no-store" })).text();
const original = {
  controller: await text("controller.py"),
  dashboard: await text("dashboard.json"),
  wiring: await text("wiring.json"),
};
let wiring = JSON.parse(store.get("wiring") || original.wiring);
let dashboard = JSON.parse(store.get("dashboard") || original.dashboard);

// ---- tabs ------------------------------------------------------------------------------
const tabs = {};
document.querySelectorAll("#tabs button").forEach((b) => {
  tabs[b.dataset.tab] = b;
  b.onclick = () => show(b.dataset.tab);
});
function show(name) {
  for (const [k, b] of Object.entries(tabs)) {
    b.classList.toggle("on", k === name);
    $("#tab-" + k).classList.toggle("on", k === name);
  }
  if (name === "system") drawDiagram();
  if (name === "verify") drawScatter();
  if (name === "learn" && lastFit) drawFit(lastFit);
  if (name === "bench" && report) renderFrame(true);
}

// ---- boot ------------------------------------------------------------------------------
let catalogue = null;
rpc("hello").then((info) => {
  catalogue = info.catalogue;
  $("#pydot").className = "dot ok";
  $("#pystatus").textContent = `Python ready · Pyodide ${info.version}`;
  buildFaults();
  fly();
}).catch((err) => {
  $("#pydot").className = "dot bad";
  $("#pystatus").textContent = "Python did not start: " + err.message;
});

// =========================================================================================
// BENCH
// =========================================================================================
const scene = new Scene($("#scene"));
scene.draw(null, { snap: true });
let report = null, cols = {}, rows = [], tEnd = 1;
let tPlay = 0, playing = false, speed = 1, lastIdx = -1, eventsShown = 0, lastFrame = 0;

const faultState = JSON.parse(store.get("faults") || "{}");
function buildFaults() {
  const box = $("#faults");
  box.innerHTML = "";
  for (const [type, f] of Object.entries(catalogue.faults)) {
    const st = faultState[type] || (faultState[type] = { on: false, t: 20, value: f.default });
    const row = el("div", { className: "fault" });
    row.innerHTML = `<input type="checkbox" ${st.on ? "checked" : ""}>
      <div class="name">${f.label}<small>${f.help}</small></div>
      <label class="inline" title="When it starts">at <input type="number" class="t" value="${st.t}" min="0" max="170" step="0.5"></label>
      <span class="row" style="gap:4px">${f.unit && type !== "altimeter_dropout" ? `<input type="number" class="v" value="${st.value}" step="any"><span class="u">${f.unit}</span>` : ""}</span>`;
    row.querySelector("input[type=checkbox]").onchange = (e) => { st.on = e.target.checked; saveFaults(); };
    row.querySelector(".t").onchange = (e) => { st.t = +e.target.value; saveFaults(); };
    const v = row.querySelector(".v");
    if (v) v.onchange = (e) => { st.value = +e.target.value; saveFaults(); };
    box.append(row);
  }
}
const saveFaults = () => store.set("faults", JSON.stringify(faultState));
const activeFaults = () => Object.entries(faultState).filter(([, s]) => s.on).map(([type, s]) => ({ type, t: s.t, value: s.value }));
function setFaults(list) {
  for (const s of Object.values(faultState)) s.on = false;
  for (const f of list) faultState[f.type] = { on: true, t: f.t, value: f.value };
  saveFaults(); buildFaults();
}

$("#seed").value = store.get("seed", "1");
$("#dispersed").checked = store.get("dispersed") === "1";
$("#seed").onchange = () => store.set("seed", $("#seed").value);
$("#dispersed").onchange = () => store.set("dispersed", $("#dispersed").checked ? "1" : "0");
$("#reseed").onclick = () => { $("#seed").value = Math.floor(Math.random() * 99999); $("#seed").onchange(); fly(); };

function engineWiring() {
  return { models: wiring.models.map(({ id, kind, rate_hz }) => ({ id, kind, rate_hz })) };
}

async function fly(extra = {}) {
  if (!catalogue) return;
  $("#fly").disabled = true;
  $("#statline").innerHTML = `<span class="faint">Simulating…</span>`;
  const cfg = {
    seed: +$("#seed").value || 0, dispersed: $("#dispersed").checked, faults: activeFaults(),
    controller: fcCode(), wiring: engineWiring(), ...extra,
  };
  try {
    const rep = await rpc("run", cfg);
    $("#fly").disabled = false;
    if (rep.outcome && rep.outcome.status === "error" && !rep.rows.length) {
      showFcError(rep.outcome.traceback || rep.outcome.text);
      $("#statline").innerHTML = `<span class="chip bad">controller.py did not load</span> <span class="faint">See Flight computer.</span>`;
      return null;
    }
    showFcError(rep.outcome && rep.outcome.traceback);
    setReport(rep);
    play(0);
    return rep;
  } catch (err) {
    $("#fly").disabled = false;
    $("#statline").innerHTML = `<span class="chip bad">${err.message}</span>`;
    return null;
  }
}
$("#fly").onclick = () => fly();
$("#pause").onclick = () => { playing ? pause() : play(tPlay >= tEnd ? 0 : tPlay); };
document.querySelectorAll("#speed button").forEach((b) => b.onclick = () => {
  speed = +b.dataset.s;
  document.querySelectorAll("#speed button").forEach((x) => x.classList.toggle("on", x === b));
});
$("#scrub").oninput = (e) => { pause(); tPlay = (+e.target.value / 1000) * tEnd; renderFrame(true); };

function setReport(rep) {
  report = rep;
  rows = rep.rows;
  cols = Object.fromEntries(rep.columns.map((c, i) => [c, i]));
  tEnd = rows.length ? rows[rows.length - 1][0] : 1;
  scene.reset();
  eventsShown = 0;
  $("#events").innerHTML = "";
  $("#verdict").classList.add("hidden");
  $("#banner").classList.add("hidden");
  $("#scrub").disabled = false; $("#pause").disabled = false;
  const st = rep.stats;
  const x = st.wall_ms > 0 ? (st.sim_time * 1000) / st.wall_ms : 0;
  $("#statline").innerHTML =
    `<span>Simulated <b>${fmt(st.sim_time, 1)} s</b> in <b>${fmt(st.wall_ms, 0)} ms</b></span>` +
    `<span><b>${Math.round(x).toLocaleString()}×</b> faster than real time</span>` +
    `<span><b>${st.events.toLocaleString()}</b> events</span>` +
    `<span>digest <b>${rep.digest}</b></span>`;
  buildWidgets();
  $("#dash-cols").innerHTML = "Columns in the last flight: " + rep.columns.map((c) => `<code class="num">${c}</code>`).join(" ");
}

function idxAt(t) {
  let lo = 0, hi = rows.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (rows[m][0] <= t) lo = m; else hi = m - 1; }
  return lo;
}
function sampleAt(t) {
  const i = idxAt(t), a = rows[i], b = rows[Math.min(i + 1, rows.length - 1)];
  const f = b[0] > a[0] ? Math.min(1, Math.max(0, (t - a[0]) / (b[0] - a[0]))) : 0;
  const s = {};
  for (const [c, j] of Object.entries(cols)) {
    const va = a[j], vb = b[j];
    s[c] = typeof va === "number" && typeof vb === "number" ? va + (vb - va) * f : va;
  }
  return { s, i };
}

function play(from) {
  tPlay = from; playing = true; lastFrame = performance.now();
  if (from === 0) { eventsShown = 0; $("#events").innerHTML = ""; scene.reset(); $("#verdict").classList.add("hidden"); }
  $("#pause").innerHTML = `<svg viewBox="0 0 16 16" fill="currentColor"><path d="M4 3h3v10H4zM9 3h3v10H9z"/></svg>`;
  requestAnimationFrame(tick);
}
function pause() {
  playing = false;
  $("#pause").innerHTML = `<svg viewBox="0 0 16 16" fill="currentColor"><path d="M4 2.5v11l9-5.5z"/></svg>`;
}
function tick(now) {
  if (!playing) return;
  const dt = Math.min(0.1, (now - lastFrame) / 1000);
  lastFrame = now;
  tPlay = Math.min(tEnd, tPlay + dt * speed);
  renderFrame(false);
  if (tPlay >= tEnd) { pause(); showVerdict(); return; }
  requestAnimationFrame(tick);
}

let bannerTimer = 0;
function renderFrame(snap) {
  if (!rows.length) return;
  const { s, i } = sampleAt(tPlay);
  scene.draw(s, { snap, padHalf: catalogue?.vehicle.pad_half_width });
  $("#clock").textContent = `${fmt(tPlay, 1)} / ${fmt(tEnd, 1)} s`;
  $("#scrub").value = Math.round((tPlay / tEnd) * 1000);
  $("#hud").innerHTML =
    `<b>ALT</b><span>${fmt(s.y, 1)} m</span><b>VY</b><span>${fmt(s.vy, 2)} m/s</span>` +
    `<b>VX</b><span>${fmt(s.vx, 2)} m/s</span><b>TILT</b><span>${fmt(s.theta_deg, 1)}°</span>` +
    `<b>PHASE</b><span>${s.phase || "–"}</span>`;
  if (i !== lastIdx || snap) {
    lastIdx = i;
    updateWidgets(i);
    hwSend(rows[i]);
  }
  // events up to now
  const evs = report.events || [];
  if (snap) { eventsShown = 0; $("#events").innerHTML = ""; }
  while (eventsShown < evs.length && evs[eventsShown].t <= tPlay + 1e-9) {
    const e = evs[eventsShown++];
    $("#events").prepend(el("div", { className: e.kind }, `<span>${fmt(e.t, 2)}</span><span>${e.text}</span>`));
    if (e.kind === "fault" && !snap) {
      const b = $("#banner"); b.textContent = "⚠ " + e.text; b.classList.remove("hidden");
      clearTimeout(bannerTimer); bannerTimer = setTimeout(() => b.classList.add("hidden"), 2600);
    }
  }
  if (snap && tPlay >= tEnd) showVerdict();
}

function showVerdict() {
  const o = report.outcome || {};
  const v = $("#verdict");
  const ok = o.status === "landed";
  v.className = "verdict " + (ok ? "ok" : "bad");
  const checks = (o.checks || []).map((c) =>
    `<li class="${c.ok ? "ok" : "bad"}"><span>${c.label}</span><span>${fmt(c.value, c.id === "miss" ? 1 : 2)} / ${c.limit} ${c.unit}</span></li>`).join("");
  const best = +store.get("best", "0");
  v.innerHTML = `<div class="big">${ok ? "Landed" : o.status === "timeout" ? "Out of time" : o.status === "error" ? "Software error" : "Crashed"}</div>
    <div class="muted" style="font-size:12px">${o.text || ""}</div><ul>${checks}</ul>
    ${ok ? `<div class="row" style="margin-top:10px;justify-content:space-between"><span class="num">Score <b>${o.score}</b>${best ? ` <span class="faint">· best ${best}</span>` : ""}</span>
      ${pc ? `<button class="btn" id="post">Leaderboard</button>` : ""}</div>` : ""}`;
  if (ok && o.score > best) store.set("best", String(o.score));
  const post = v.querySelector("#post");
  if (post) post.onclick = async () => {
    post.disabled = true;
    try {
      const r = await pc.board("touchdown").submit(o.score, { top: 5 });
      post.outerHTML = `<span class="note">${r.me ? `You are #${r.me.rank}` : "Sent"}</span>`;
    } catch (err) {
      post.outerHTML = `<span class="note">${err.status === 401 ? "Sign in to post" : err.message}</span>`;
    }
  };
}

// ---- dashboard widgets (dashboard.json) ------------------------------------------------
let widgetEls = [];
function buildWidgets() {
  const box = $("#widgets");
  box.innerHTML = "";
  widgetEls = (dashboard.widgets || []).map((w) => {
    const node = el("div", { className: "w" + (w.type === "chart" || w.type === "text" ? " wide" : "") });
    if (w.type === "chart") {
      const sigs = (w.signals || []).filter((s) => s in cols);
      node.innerHTML = `<div class="row" style="justify-content:space-between"><span class="k">${w.label}</span><span class="legend">${sigs.map((s, i) => `<span><i style="background:${PALETTE[i]}"></i>${s}</span>`).join("")}</span></div><canvas></canvas>`;
      const t = rows.map((r) => r[0]);
      const series = sigs.map((s, i) => {
        let v = rows.map((r) => r[cols[s]]);
        if (w.normalise) { const m = Math.max(1e-9, ...v.map((x) => Math.abs(x || 0))); v = v.map((x) => (x == null ? x : x / m)); }
        return { t, v, color: PALETTE[i], dash: i > 0 && /ref|alt$/.test(s) };
      });
      return { w, node, canvas: node.querySelector("canvas"), series };
    }
    node.innerHTML = `<div class="k">${w.label}</div><div class="v"></div>${w.type === "bar" ? `<div class="bar"><i></i></div>` : ""}`;
    return { w, node, v: node.querySelector(".v"), bar: node.querySelector(".bar i") };
  });
  widgetEls.forEach((x) => box.append(x.node));
}
function updateWidgets(i) {
  const r = rows[i];
  for (const x of widgetEls) {
    const { w } = x;
    if (w.type === "chart") { lineChart(x.canvas, x.series, { tMax: tEnd, cursor: r[0], compact: true }); continue; }
    const val = w.signal in cols ? r[cols[w.signal]] : null;
    const warn = typeof val === "number" && ((w.warn_below != null && val < w.warn_below) || (w.warn_above != null && val > w.warn_above));
    x.node.classList.toggle("warn", !!warn);
    if (w.type === "text") x.v.textContent = val || "–";
    else if (w.type === "bar") {
      const lo = w.min ?? 0, hi = w.max ?? 1;
      x.v.innerHTML = `${fmt(val, w.digits ?? (hi <= 1 ? 2 : 0))}<small>${w.unit || ""}</small>`;
      x.bar.style.width = `${Math.max(0, Math.min(100, ((val - lo) / (hi - lo)) * 100))}%`;
    } else x.v.innerHTML = `${fmt(val, w.digits ?? 1)}<small>${w.unit || ""}</small>`;
  }
}

// =========================================================================================
// FLIGHT COMPUTER
// =========================================================================================
const fcEd = makeEditor($("#fc-editor"), { value: store.get("controller") || original.controller, onRun: () => applyFc() });
const fcCode = () => fcEd.value;
function showFcError(tb) {
  const box = $("#fc-err");
  if (!tb) { box.classList.add("hidden"); return; }
  box.textContent = tb; box.classList.remove("hidden");
}
async function applyFc() {
  store.set("controller", fcEd.value);
  const rep = await fly();
  if (rep) show("bench");
  else show("fc");
}
$("#fc-apply").onclick = applyFc;
$("#fc-reset").onclick = () => { if (confirm("Put back the original flight computer?")) { fcEd.value = original.controller; store.del("controller"); } };
$("#fc-download").onclick = () => {
  const a = el("a", { href: URL.createObjectURL(new Blob([fcEd.value], { type: "text/x-python" })), download: "controller.py" });
  a.click(); URL.revokeObjectURL(a.href);
};
$("#fc-save").disabled = !pc;
$("#fc-note").textContent = pc ? "Save writes controller.py into this project, as a new version." : "Your edits stay in this browser. On PyCorner, Save writes them into the project.";
$("#fc-save").onclick = async () => {
  try { await pc.files.write("controller.py", fcEd.value); $("#fc-note").textContent = "Saved to the project."; }
  catch (err) { $("#fc-note").textContent = err.message; }
};

// AI through the app owner's PyCorner account
const SYSTEM = `You write the flight computer for Touchdown Lab, a lander simulation. Reply with the complete new controller.py in one \`\`\`python block, then at most three short sentences on what changed.
Keep the interface exactly: RATE_HZ, class FlightComputer with __init__(self, params) and step(self, t, s) returning {"throttle": 0..1, "torque": -1..1} plus optional extra numbers for telemetry, and self.phase.
params: gravity, max_thrust, mass_full, dry_mass, fuel, pad_half_width, rate_hz.
s: alt (radar, m, None in a dropout), nav_alt (m, ±3 m noise), x (m from the pad), vx, vy (m/s, negative is down), theta (rad, positive tilts right, positive torque increases it), omega (rad/s), accel (m/s² along the engine axis).
Landing limits: |vy| ≤ 2 m/s, |vx| ≤ 1 m/s, tilt ≤ 8°, |x| ≤ 12 m. Only the math module is available.`;
$("#ai-go").disabled = !pc;
$("#ai-note").textContent = pc ? "" : "Runs on the app owner's AI on PyCorner.";
let undoCode = null;
$("#ai-go").onclick = async () => {
  const ask = $("#ai-prompt").value.trim();
  if (!ask) { $("#ai-prompt").focus(); return; }
  const o = report?.outcome || {};
  const last = report ? `Last flight: ${o.status} (${o.text}); checks ${JSON.stringify(o.checks || [])}; faults ${JSON.stringify(report.faults || [])}.` : "";
  $("#ai-go").disabled = true; $("#ai-note").textContent = "Thinking…";
  try {
    const reply = await pc.ai().chat([
      { role: "system", content: SYSTEM },
      { role: "user", content: `${ask}\n\n${last}\n\nCurrent controller.py:\n\`\`\`python\n${fcEd.value}\n\`\`\`` },
    ], { temperature: 0.2 });
    const m = reply.match(/```(?:python)?\n([\s\S]*?)```/);
    if (!m) throw new Error("The answer had no code in it.");
    undoCode = fcEd.value;
    fcEd.value = m[1].trimEnd() + "\n";
    const why = reply.replace(m[0], "").trim().slice(0, 300);
    $("#ai-note").innerHTML = `${why ? why + " " : ""}<a href="#" id="ai-undo">Undo</a> · review it, then Apply.`;
    $("#ai-undo").onclick = (e) => { e.preventDefault(); if (undoCode != null) fcEd.value = undoCode; $("#ai-note").textContent = "Put back."; };
  } catch (err) {
    $("#ai-note").textContent = err.message;
  } finally { $("#ai-go").disabled = false; }
};

// =========================================================================================
// VERIFY
// =========================================================================================
let campaign = [], stopCampaign = false, selected = null, hitTest = null;
$("#v-fault").oninput = (e) => ($("#v-fault-v").textContent = e.target.value + "%");
$("#v-go").onclick = async () => {
  campaign = []; stopCampaign = false; selected = null;
  $("#v-table tbody").innerHTML = "";
  $("#v-go").classList.add("hidden"); $("#v-stop").classList.remove("hidden");
  const n = Math.max(1, Math.min(1000, +$("#v-runs").value || 1));
  const seed0 = +$("#v-seed").value || 0;
  const rate = (+$("#v-fault").value || 0) / 100;
  const started = performance.now();
  for (let k = 0; k < n && !stopCampaign; k++) {
    let r;
    try {
      r = await rpc("run", { seed: seed0 + k, dispersed: true, summary_only: true, fault_rate: rate, controller: fcCode(), wiring: engineWiring() });
    } catch (err) { $("#v-note").textContent = err.message; break; }
    if (r.status === "error" && r.traceback && !r.stats?.events) { showFcError(r.traceback); $("#v-note").textContent = "controller.py did not load."; break; }
    r.i = campaign.length;
    campaign.push(r);
    addRow(r);
    $("#v-bar").style.width = `${((k + 1) / n) * 100}%`;
    const secs = (performance.now() - started) / 1000;
    $("#v-note").textContent = `${k + 1}/${n} · ${secs.toFixed(1)} s`;
    if (k % 3 === 0 || k === n - 1) { drawScatter(); kpis(); }
  }
  drawScatter(); kpis();
  $("#v-go").classList.remove("hidden"); $("#v-stop").classList.add("hidden");
};
$("#v-stop").onclick = () => (stopCampaign = true);

const FAULT_SHORT = (f) => (f && f.length ? catalogue.faults[f[0].type].label + ` @${f[0].t}s` : "–");
function addRow(r) {
  const req = Object.fromEntries(catalogue.requirements.map((q) => [q.id, q.limit]));
  const c = r.checks || {};
  const cell = (id, d) => `<td class="${c[id] > req[id] ? "over" : ""}">${fmt(c[id], d)}</td>`;
  const tr = el("tr", {}, `<td>${r.seed}</td><td>${FAULT_SHORT(r.faults)}</td>
    <td><span class="${r.status === "landed" ? "ok" : "bad"}">${r.status}</span></td>
    ${cell("vy", 2)}${cell("vx", 2)}${cell("tilt", 1)}${cell("miss", 1)}<td>${fmt(r.fuel_left, 0)}</td>`);
  tr.onclick = () => replay(r);
  r.tr = tr;
  $("#v-table tbody").append(tr);
}
function kpis() {
  const n = campaign.length;
  const ok = campaign.filter((r) => r.status === "landed").length;
  const worst = Math.max(0, ...campaign.map((r) => r.checks?.vy || 0));
  const fuel = Math.min(...campaign.filter((r) => r.fuel_left != null).map((r) => r.fuel_left), Infinity);
  const tile = (k, v, cls = "") => `<div class="panel kpi"><div class="k">${k}</div><div class="v ${cls}">${v}</div></div>`;
  $("#v-kpis").innerHTML = n ? [
    tile("Pass rate", `${Math.round((ok / n) * 100)}%`, ok === n ? "ok" : "bad"),
    tile("Landed", ok, "ok"), tile("Failed", n - ok, n - ok ? "bad" : ""),
    tile("Worst touchdown", `${fmt(worst, 2)}<small style="font-size:12px"> m/s</small>`),
    tile("Least fuel left", `${isFinite(fuel) ? fmt(fuel, 0) : "–"}<small style="font-size:12px"> kg</small>`),
  ].join("") : "";
}
function drawScatter() {
  if (!catalogue) return;
  const canvas = $("#v-scatter");
  if (!canvas.offsetParent) return;
  const pts = campaign.filter((r) => r.checks && r.checks.miss != null).map((r) => ({ x: r.checks.miss, y: r.checks.vy, ok: r.status === "landed", i: r.i }));
  hitTest = scatter(canvas, pts, { box: [catalogue.vehicle.pad_half_width, 2.0], xLabel: "miss distance (m)", yLabel: "touchdown speed (m/s)", selected });
}
$("#v-scatter").onclick = (e) => {
  if (!hitTest) return;
  const b = e.target.getBoundingClientRect();
  const p = hitTest(e.clientX - b.left, e.clientY - b.top);
  if (p) replay(campaign[p.i]);
};
function replay(r) {
  selected = r.i;
  campaign.forEach((x) => x.tr && x.tr.classList.toggle("sel", x === r));
  drawScatter();
  $("#seed").value = r.seed; $("#seed").onchange();
  $("#dispersed").checked = true; $("#dispersed").onchange();
  setFaults(r.faults || []);
  show("bench");
  fly();
}

// =========================================================================================
// LEARN
// =========================================================================================
let lastFit = null;
async function fit() {
  if (!report || !report.rows.length) { $("#l-note").textContent = "Fly once on the bench first."; return; }
  $("#l-go").disabled = true; $("#l-note").textContent = "Fitting…";
  try {
    lastFit = await rpc("fit", { report, fit_until: +$("#l-until").value || 15 }, (p) => p.note && ($("#l-note").textContent = p.note));
    if (lastFit.error) throw new Error(lastFit.error);
    $("#l-note").textContent = "";
    drawFit(lastFit);
  } catch (err) { $("#l-note").textContent = err.message; }
  finally { $("#l-go").disabled = false; }
}
$("#l-go").onclick = fit;
$("#l-demo").onclick = async () => {
  setFaults([{ type: "engine_loss", t: 25, value: catalogue.faults.engine_loss.default }]);
  $("#l-note").textContent = "Flying with an engine fault at 25 s…";
  const rep = await fly();
  show("learn");
  if (rep) fit();
};
function drawFit(f) {
  const s = f.series;
  lineChart($("#l-chart"), [
    { t: s.t, v: s.measured, color: "#35d0ba", label: "measured" },
    { t: s.t, v: s.predicted, color: "#a78bfa", dash: true, label: "model" },
  ], {
    shade: [0, f.trained_until],
    marks: [
      ...f.injected.map((x) => ({ t: x.t, color: "#f87171", label: "fault injected" })),
      ...(f.alarm_at != null ? [{ t: f.alarm_at, color: "#fbbf24", label: "detected" }] : []),
    ],
  });
  $("#l-legend").innerHTML = `<span><i style="background:#35d0ba"></i>thrust from the IMU (N)</span><span><i style="background:#a78bfa"></i>the learned model</span><span><i style="background:#35d0ba40;height:8px"></i>what it learned from</span>`;
  lineChart($("#l-resid"), [{ t: s.t, v: s.residual, color: "#ff8a3d" }], {
    band: [-f.threshold, f.threshold],
    marks: f.alarm_at != null ? [{ t: f.alarm_at, color: "#fbbf24" }] : [],
  });
  const inj = f.injected[0];
  const det = f.alarm_at != null
    ? (inj ? `<div class="callout ok">Fault injected at <b class="num">${fmt(inj.t, 1)} s</b>, flagged at <b class="num">${fmt(f.alarm_at, 2)} s</b>: ${fmt(f.alarm_at - inj.t, 2)} s later, from the engine's behaviour alone.</div>`
           : `<div class="callout">The engine left the model at <b class="num">${fmt(f.alarm_at, 2)} s</b>.</div>`)
    : (inj ? `<div class="callout">The fault at ${fmt(inj.t, 1)} s stayed under the threshold.</div>` : `<div class="callout ok">No anomaly: the engine matched the model all the way down.</div>`);
  const box = $("#l-result");
  box.classList.remove("hidden");
  box.innerHTML = `<h3>Learned</h3><div class="pad stack">
    <table class="params"><thead><tr><th style="text-align:left"></th><th>learned</th><th>true</th></tr></thead><tbody>
      <tr><td style="text-align:left;font-family:var(--sans)">Time constant</td><td>${fmt(f.tau, 3)} s</td><td class="faint">${fmt(f.truth.tau, 3)} s</td></tr>
      <tr><td style="text-align:left;font-family:var(--sans)">Full thrust</td><td>${fmt(f.gain, 0)} N</td><td class="faint">${fmt(f.truth.gain, 0)} N</td></tr>
      <tr><td style="text-align:left;font-family:var(--sans)">Fit error</td><td>${fmt(f.rmse_train, 0)} N</td><td></td></tr>
    </tbody></table>${det}</div>`;
}

// =========================================================================================
// SYSTEM
// =========================================================================================
const GROUP = { plant: "#ff8a3d", sensor: "#35d0ba", control: "#a78bfa", world: "#60a5fa", test: "#8a96a8" };
function drawDiagram() {
  const svg = $("#diagram");
  const W = 170, H = 64, gx = 270, gy = 130, ox = 20, oy = 40;
  const pos = {};
  for (const m of wiring.models) pos[m.id] = { x: ox + m.col * gx, y: oy + m.row * gy };
  const fcRate = (fcCode().match(/^RATE_HZ\s*=\s*([\d.]+)/m) || [])[1];
  const bottom = oy + 3 * gy - 10, top = 14;
  let out = `<defs><marker id="arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 1L9 5L0 9z" fill="#64748b"/></marker>
    <marker id="arrb" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 1L9 5L0 9z" fill="#a78bfa"/></marker></defs>`;
  const label = (x, y, t, color = "#64748b") =>
    `<text x="${x}" y="${y}" fill="${color}" font-size="10.5" font-family="ui-monospace,monospace" text-anchor="middle" paint-order="stroke" stroke="#0e131d" stroke-width="5" stroke-linejoin="round">${t}</text>`;
  for (const [a, b, text] of wiring.links || []) {
    const p = pos[a], q = pos[b];
    if (!p || !q) continue;
    if (q.x < p.x) {
      // feedback from the flight computer: over the top to a box in the top row, under the bottom otherwise
      const tx = q.x + W / 2;
      if (q.y === oy) {
        const sx = p.x + W / 2;
        out += `<path d="M${sx} ${p.y} V${top} H${tx} V${q.y}" fill="none" stroke="#a78bfa88" stroke-width="1.4" marker-end="url(#arrb)"/>`;
        out += label((sx + tx) / 2, top + 4, text, "#a78bfa");
      } else {
        const sx = p.x - 22;
        out += `<path d="M${p.x} ${p.y + H - 14} H${sx} V${bottom} H${tx} V${q.y + H}" fill="none" stroke="#a78bfa88" stroke-width="1.4" marker-end="url(#arrb)"/>`;
        out += label((sx + tx) / 2, bottom + 4, text, "#a78bfa");
      }
      continue;
    }
    let d, lx, ly;
    if (q.x === p.x) {
      const x = p.x + W / 2, y1 = p.y + (q.y > p.y ? H : 0), y2 = q.y + (q.y > p.y ? 0 : H);
      d = `M${x} ${y1} L${x} ${y2}`; lx = x; ly = (y1 + y2) / 2 + 4;
    } else {
      const x1 = p.x + W, y1 = p.y + H / 2, x2 = q.x, y2 = q.y + H / 2, mx = (x1 + x2) / 2;
      d = `M${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`; lx = mx; ly = (y1 + y2) / 2 + 4;
    }
    out += `<path d="${d}" fill="none" stroke="#334155" stroke-width="1.4" marker-end="url(#arr)"/>`;
    if (text) out += label(lx, ly, text);
  }
  for (const m of wiring.models) {
    const p = pos[m.id], c = GROUP[m.group] || "#8a96a8";
    const rate = m.kind === "FlightComputer" ? `${fcRate || m.rate_hz} Hz` : m.rate_hz ? `${m.rate_hz} Hz` : "on events";
    out += `<g><rect x="${p.x}" y="${p.y}" width="${W}" height="${H}" rx="10" fill="#0b1018" stroke="${c}" stroke-opacity=".7"/>
      <rect x="${p.x}" y="${p.y}" width="4" height="${H}" rx="2" fill="${c}"/>
      <text x="${p.x + 16}" y="${p.y + 27}" fill="#e6ebf3" font-size="14" font-weight="600" font-family="Inter,system-ui,sans-serif">${m.label}</text>
      <text x="${p.x + 16}" y="${p.y + 47}" fill="${c}" font-size="11" font-family="ui-monospace,monospace">${rate} · ${m.group}</text></g>`;
  }
  svg.innerHTML = out;
  // rates table
  const t = $("#rates");
  t.innerHTML = wiring.models.filter((m) => m.rate_hz && m.kind !== "FlightComputer")
    .map((m) => `<tr><td style="text-align:left;font-family:var(--sans)">${m.label}</td><td><input type="number" min="1" max="2000" value="${m.rate_hz}" data-id="${m.id}"> Hz</td></tr>`).join("");
  t.querySelectorAll("input").forEach((inp) => inp.onchange = () => {
    const m = wiring.models.find((x) => x.id === inp.dataset.id);
    m.rate_hz = Math.max(1, Math.min(2000, +inp.value || m.rate_hz));
    store.set("wiring", JSON.stringify(wiring));
    drawDiagram();
  });
}
$("#det-go").onclick = async () => {
  const out = $("#det-out");
  out.innerHTML = `<span class="note">Flying…</span>`;
  const seed = +$("#seed").value || 0;
  const cfg = { seed, dispersed: $("#dispersed").checked, faults: activeFaults(), controller: fcCode(), wiring: engineWiring() };
  const a = await rpc("run", cfg), b = await rpc("run", cfg), c = await rpc("run", { ...cfg, seed: seed + 1 });
  const same = a.digest === b.digest;
  out.innerHTML = `<div class="digest"><span>seed ${seed}, flight 1</span><b>${a.digest}</b></div>
    <div class="digest"><span>seed ${seed}, flight 2</span><b>${b.digest}</b></div>
    <div class="callout ${same ? "ok" : ""}">${same ? `Identical: ${a.rows.length.toLocaleString()} samples, bit for bit.` : "Different! Something in the code is not deterministic."}</div>
    <div class="digest faint"><span>seed ${seed + 1}</span><b>${c.digest}</b></div>`;
};

// =========================================================================================
// DASHBOARD
// =========================================================================================
const dashEd = makeEditor($("#dash-editor"), { lang: "json", value: JSON.stringify(dashboard, null, 2), onRun: () => applyDash() });
function applyDash() {
  const err = $("#dash-err");
  try {
    const d = JSON.parse(dashEd.value);
    if (!Array.isArray(d.widgets)) throw new Error('It needs a "widgets" list.');
    for (const w of d.widgets) if (!["value", "bar", "text", "chart"].includes(w.type)) throw new Error(`Unknown widget type: ${w.type}`);
    dashboard = d; store.set("dashboard", JSON.stringify(d));
    err.classList.add("hidden");
    if (report) { buildWidgets(); updateWidgets(Math.max(0, lastIdx)); }
    show("bench");
  } catch (e) { err.textContent = e.message; err.classList.remove("hidden"); }
}
$("#dash-apply").onclick = applyDash;
$("#dash-reset").onclick = () => { dashEd.value = original.dashboard; store.del("dashboard"); };

// =========================================================================================
// HARDWARE (a PyCorner raw TCP tunnel)
// =========================================================================================
let hw = null;
const enc = new TextEncoder(), dec = new TextDecoder();
function hwLog(cls, msg) {
  const log = $("#hw-log");
  if (log.firstChild && log.firstChild.textContent.includes("Not connected")) log.innerHTML = "";
  log.prepend(el("div", { className: cls }, `<span>${new Date().toLocaleTimeString()}</span><span></span>`));
  log.firstChild.lastChild.textContent = msg;
  while (log.childElementCount > 200) log.lastChild.remove();
}
$("#hw-go").disabled = !pc;
$("#hw-note").textContent = pc ? "" : "Open the app from PyCorner to connect.";
$("#hw-go").onclick = () => {
  if (hw) { hw.close(); return; }
  try {
    hw = pc.tunnel($("#hw-name").value.trim() || "rig");
    $("#hw-go").textContent = "Connecting…";
    hw.onopen = () => { $("#hw-go").textContent = "Disconnect"; hwLog("touchdown", "Connected. Fly on the bench to stream."); };
    hw.onmessage = (e) => hwLog("phase", typeof e.data === "string" ? e.data : dec.decode(e.data));
    hw.onclose = () => { hw = null; $("#hw-go").textContent = "Connect"; hwLog("fault", "Disconnected."); };
    hw.onerror = () => hwLog("error", "The tunnel did not open (is it set up in Resources, and the agent running?).");
  } catch (err) { $("#hw-note").textContent = err.message; }
};
function hwSend(row) {
  if (!hw || hw.readyState !== 1 || !playing) return;
  const o = {};
  report.columns.forEach((c, j) => (o[c] = row[j]));
  hw.send(enc.encode(JSON.stringify(o) + "\n"));
}
