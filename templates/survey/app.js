// Survey & feedback: a form that collects answers into the shared table "responses", and a
// "Results" view for the people who may edit the app (charts, a date filter, CSV export).
// Everything a non-programmer changes lives in app.config.json.

import { loadSdk } from "./lib/sdk-loader.js";
import { applyBrand } from "./lib/brand.js";
import { esc, toast, showError, formatDate, download, toCsv } from "./lib/ui.js";

const app = document.getElementById("app");
const modeSwitch = document.getElementById("modeSwitch");

// ─── defaults (used when app.config.json leaves something out) ─────────────

const DEFAULT_TEXTS = {
  form: "Form", results: "Results", start: "Start", next: "Next", back: "Back", send: "Send", sending: "Sending…",
  question_of: "Question {n} of {total}", questions_count: "{n} questions", required_mark: "Required",
  required: "Please answer this question.", invalid_email: "Please enter a valid e-mail address.",
  nothing_answered: "Please answer at least one question.",
  send_failed: "Your answers could not be sent. Please try again.",
  queued: "You are offline: your answers are saved on this device and sent as soon as there is a connection. Keep this page open, or open it again later.", closed: "This form is not taking answers right now.", full: "This form has all the answers it can take. Thank you for your interest.",
  enter_hint: "Press Enter to continue", nps_low: "Not at all likely", nps_high: "Extremely likely",
  rating_labels: ["Poor", "Fair", "Good", "Very good", "Excellent"],
};
const TYPES = ["text", "longtext", "rating", "choice", "multi", "nps", "email"];
const MAX_LENGTH = { text: 500, email: 254, longtext: 5000 };

function readConfig(raw) {
  const questions = (Array.isArray(raw.questions) ? raw.questions : []).map((q, i) => ({
    id: String(q.id || `q${i + 1}`),
    type: TYPES.includes(q.type) ? q.type : "text",
    label: String(q.label || `Question ${i + 1}`),
    help: String(q.help || ""),
    required: q.required === true,
    options: Array.isArray(q.options) ? q.options.map(String) : [],
  }));
  return {
    title: raw.title || "Survey",
    layout: raw.layout === "single-page" ? "single-page" : "one-per-screen",
    intro: { title: "", text: "", button: "", ...(raw.intro || {}) },
    thanks: { title: "Thank you!", text: "", again: "Send another answer", allow_again: true, ...(raw.thanks || {}) },
    texts: { ...DEFAULT_TEXTS, ...(raw.texts || {}) },
    questions,
  };
}

// ─── start ──────────────────────────────────────────────────────────────────

const sdk = await loadSdk();
const settings = await sdk.settings();
applyBrand(settings);
const config = readConfig(settings.config || {});
const T = config.texts;
aboutFooter(T.about);
const responses = sdk.table("responses");

const state = {
  mode: "form",            // "form" | "results"
  step: -1,                // -1 = intro screen, 0..n-1 = question (one-per-screen layout)
  answers: {},             // question id -> value
  errors: {},              // question id -> message
  sending: false,
  sendError: "",
  done: false,
  closed: false,
  rows: [],                // all responses (results view)
  from: "", to: "",        // date filter (YYYY-MM-DD)
};

let editor = false;
try {
  const info = await responses.info();
  editor = !!(info.can.read && info.can.change);
  state.closed = !info.can.add;
} catch (err) {
  showError(err);
}

if (editor) {
  modeSwitch.hidden = false;
  modeSwitch.querySelector('[data-mode="form"]').textContent = T.form;
  modeSwitch.querySelector('[data-mode="results"]').textContent = T.results;
  modeSwitch.addEventListener("click", (e) => {
    const b = e.target.closest("[data-mode]");
    if (b) setMode(b.dataset.mode);
  });
  if (location.hash === "#results") state.mode = "results";
}
setMode(state.mode);

function setMode(mode) {
  state.mode = editor && mode === "results" ? "results" : "form";
  for (const b of modeSwitch.querySelectorAll("[data-mode]")) b.setAttribute("aria-pressed", String(b.dataset.mode === state.mode));
  history.replaceState(null, "", state.mode === "results" ? "#results" : location.pathname + location.search);
  if (state.mode === "results") loadResults(); else renderForm();
}

function fill(text, values) { return String(text).replace(/\{(\w+)\}/g, (_, k) => values[k] ?? ""); }
function paragraphs(text) { return String(text || "").split(/\n+/).filter(Boolean).map((p) => `<p>${esc(p)}</p>`).join(""); }

// ─── the form: screens ──────────────────────────────────────────────────────

function renderForm() {
  app.className = "container narrow";
  if (state.closed) { app.innerHTML = `<div class="card empty">${esc(state.sendError || T.closed)}</div>`; return; }
  if (!config.questions.length) { app.innerHTML = `<div class="card empty">There are no questions yet: add them to app.config.json.</div>`; return; }
  if (state.done) return renderThanks();
  if (config.layout === "single-page") return renderSinglePage();
  if (state.step < 0) return renderIntro();
  renderStep();
}

function renderIntro() {
  const n = config.questions.length;
  app.innerHTML = `
    <section class="card intro">
      <h1>${esc(config.intro.title || config.title)}</h1>
      <div class="muted">${paragraphs(config.intro.text)}</div>
      <p class="faint small">${esc(fill(T.questions_count, { n }))}</p>
      <button type="button" class="btn primary big" data-action="start">${esc(config.intro.button || T.start)}</button>
    </section>`;
  app.querySelector("[data-action=start]").addEventListener("click", () => { state.step = 0; renderStep(); focusFirst(); });
}

function renderStep() {
  const total = config.questions.length;
  const q = config.questions[state.step];
  const last = state.step === total - 1;
  const pct = Math.round(((state.step + 1) / total) * 100);
  app.innerHTML = `
    <div class="progress-line">
      <span class="small muted">${esc(fill(T.question_of, { n: state.step + 1, total }))}</span>
      <div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${state.step + 1}">
        <span style="width:${pct}%"></span>
      </div>
    </div>
    <form class="card step" novalidate>
      ${questionHtml(q)}
      ${sendErrorHtml()}
      <div class="step-nav">
        <button type="button" class="btn ghost" data-action="back">← ${esc(T.back)}</button>
        <span class="spacer"></span>
        <span class="faint small enter-hint">${esc(T.enter_hint)} ↵</span>
        <button type="submit" class="btn primary" ${state.sending ? "disabled" : ""}>
          ${esc(last ? (state.sending ? T.sending : T.send) : T.next)}${last ? "" : " →"}
        </button>
      </div>
    </form>`;
  const form = app.querySelector("form");
  wireForm(form, () => (last ? send() : next()));
  form.querySelector("[data-action=back]").addEventListener("click", back);
}

function renderSinglePage() {
  const intro = config.intro.title || config.intro.text
    ? `<header class="page-intro"><h1>${esc(config.intro.title || config.title)}</h1><div class="muted">${paragraphs(config.intro.text)}</div></header>` : "";
  app.innerHTML = `
    ${intro}
    <form class="card single" novalidate>
      ${config.questions.map(questionHtml).join("")}
      ${sendErrorHtml()}
      <button type="submit" class="btn primary big block" ${state.sending ? "disabled" : ""}>${esc(state.sending ? T.sending : T.send)}</button>
    </form>`;
  wireForm(app.querySelector("form"), send);
}

function renderThanks() {
  app.innerHTML = `
    <section class="card thanks">
      <div class="check" aria-hidden="true">✓</div>
      <h1>${esc(config.thanks.title)}</h1>
      ${state.queued ? `<p class="banner warn">${esc(T.queued)}</p>` : `<div class="muted">${paragraphs(config.thanks.text)}</div>`}
      ${config.thanks.allow_again !== false ? `<button type="button" class="btn" data-action="again">${esc(config.thanks.again)}</button>` : ""}
    </section>`;
  app.querySelector("[data-action=again]")?.addEventListener("click", () => {
    Object.assign(state, { answers: {}, errors: {}, done: false, step: -1, sendError: "" });
    renderForm();
  });
}

function sendErrorHtml() {
  return state.sendError ? `<div class="send-error" role="alert">${esc(state.sendError)}</div>` : "";
}

// ─── the form: one question ─────────────────────────────────────────────────

function questionHtml(q) {
  const id = `q-${esc(q.id)}`;
  const req = q.required ? `&nbsp;<span class="req" title="${esc(T.required_mark)}">*</span><span class="sr-only"> (${esc(T.required_mark)})</span>` : "";
  const help = q.help ? `<p class="hint q-help" id="${id}-help">${esc(q.help)}</p>` : "";
  const error = `<p class="q-error" id="${id}-error" role="alert">${esc(state.errors[q.id] || "")}</p>`;
  const describedBy = `${q.help ? `${id}-help ` : ""}${id}-error`;
  const invalid = state.errors[q.id] ? ' aria-invalid="true"' : "";
  const value = state.answers[q.id];

  if (q.type === "text" || q.type === "email" || q.type === "longtext") {
    const common = `id="${id}" name="${esc(q.id)}" maxlength="${MAX_LENGTH[q.type]}" aria-describedby="${describedBy}"${invalid}${q.required ? " required" : ""}`;
    const control = q.type === "longtext"
      ? `<textarea ${common} rows="5">${esc(value || "")}</textarea>`
      : `<input type="${q.type === "email" ? "email" : "text"}" ${common} value="${esc(value || "")}"${q.type === "email" ? ' autocomplete="email" inputmode="email"' : ""}>`;
    return `<div class="q" data-q="${esc(q.id)}"><label class="q-label" for="${id}">${esc(q.label)}${req}</label>${help}${control}${error}</div>`;
  }
  return `
    <fieldset class="q" data-q="${esc(q.id)}" aria-describedby="${describedBy}"${invalid}>
      <legend class="q-label">${esc(q.label)}${req}</legend>${help}
      ${groupHtml(q, value)}
      ${error}
    </fieldset>`;
}

function groupHtml(q, value) {
  const name = esc(q.id);
  if (q.type === "rating") {
    const labels = Array.isArray(T.rating_labels) ? T.rating_labels : [];
    const stars = [1, 2, 3, 4, 5].map((n) => `
      <label class="star ${value >= n ? "on" : ""}">
        <input type="radio" name="${name}" value="${n}" ${value === n ? "checked" : ""}>
        <span aria-hidden="true">★</span><span class="sr-only">${n} / 5 ${esc(labels[n - 1] || "")}</span>
      </label>`).join("");
    return `<div class="stars" role="radiogroup">${stars}<span class="star-caption muted small">${value ? esc(labels[value - 1] || `${value} / 5`) : ""}</span></div>`;
  }
  if (q.type === "nps") {
    const cells = Array.from({ length: 11 }, (_, n) => `
      <label class="nps-cell"><input type="radio" name="${name}" value="${n}" ${value === n ? "checked" : ""}><span>${n}</span></label>`).join("");
    return `<div class="nps" role="radiogroup">${cells}</div>
      <div class="nps-ends faint small"><span>${esc(T.nps_low)}</span><span>${esc(T.nps_high)}</span></div>`;
  }
  const multi = q.type === "multi";
  const picked = multi ? (Array.isArray(value) ? value : []) : [value];
  return `<div class="options">${q.options.map((opt) => `
    <label class="option"><input type="${multi ? "checkbox" : "radio"}" name="${name}" value="${esc(opt)}" ${picked.includes(opt) ? "checked" : ""}>
      <span>${esc(opt)}</span></label>`).join("")}</div>`;
}

// Keep state.answers up to date while the person types or clicks, and handle Enter.
function wireForm(form, onSubmit) {
  form.addEventListener("input", (e) => readAnswer(e.target));
  form.addEventListener("change", (e) => readAnswer(e.target));
  form.addEventListener("submit", (e) => { e.preventDefault(); onSubmit(); });
  form.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.isComposing) return;
    const t = e.target;
    const isChoice = t.type === "radio" || t.type === "checkbox";
    const isTextarea = t.tagName === "TEXTAREA";
    if (isChoice || (isTextarea && (e.ctrlKey || e.metaKey))) { e.preventDefault(); form.requestSubmit(); }
  });
}

function readAnswer(el) {
  const block = el.closest("[data-q]");
  if (!block) return;
  const q = config.questions.find((x) => x.id === block.dataset.q);
  if (!q) return;
  if (q.type === "multi") {
    state.answers[q.id] = [...block.querySelectorAll("input:checked")].map((i) => i.value);
  } else if (q.type === "rating" || q.type === "nps") {
    const checked = block.querySelector("input:checked");
    state.answers[q.id] = checked ? Number(checked.value) : undefined;
    if (q.type === "rating") paintStars(block, state.answers[q.id]);
  } else if (q.type === "choice") {
    state.answers[q.id] = block.querySelector("input:checked")?.value;
  } else {
    state.answers[q.id] = el.value;
  }
  if (state.errors[q.id]) setError(q, "");
}

function paintStars(block, value) {
  block.querySelectorAll(".star").forEach((s, i) => s.classList.toggle("on", value >= i + 1));
  const labels = Array.isArray(T.rating_labels) ? T.rating_labels : [];
  block.querySelector(".star-caption").textContent = value ? labels[value - 1] || `${value} / 5` : "";
}

function setError(q, message) {
  state.errors[q.id] = message;
  const block = app.querySelector(`[data-q="${CSS.escape(q.id)}"]`);
  if (!block) return;
  block.querySelector(".q-error").textContent = message;
  block.toggleAttribute("aria-invalid", !!message);
  block.querySelector("input, textarea")?.toggleAttribute("aria-invalid", !!message);
}

function focusFirst(selector = ".q") {
  const block = app.querySelector(selector);
  const target = block?.querySelector("input:checked, input:not([type=radio]):not([type=checkbox]), textarea") || block?.querySelector("input");
  target?.focus();
}

// ─── the form: checking and sending ─────────────────────────────────────────

function isEmpty(value) {
  return value == null || value === "" || (typeof value === "string" && !value.trim()) || (Array.isArray(value) && !value.length);
}

function problemWith(q) {
  const v = state.answers[q.id];
  if (isEmpty(v)) return q.required ? T.required : "";
  if (q.type === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(v).trim())) return T.invalid_email;
  return "";
}

function next() {
  const q = config.questions[state.step];
  const problem = problemWith(q);
  setError(q, problem);
  if (problem) { focusFirst(); return; }
  state.step += 1;
  renderStep();
  focusFirst();
}

function back() {
  state.step -= 1;
  state.sendError = "";
  renderForm();
  if (state.step >= 0) focusFirst();
}

// Only answered questions are kept; text is trimmed; choices are checked against the options.
function cleanAnswers() {
  const out = {};
  for (const q of config.questions) {
    let v = state.answers[q.id];
    if (isEmpty(v)) continue;
    if (typeof v === "string") v = v.trim().slice(0, MAX_LENGTH[q.type] || 500);
    if (q.type === "multi") v = v.filter((x) => q.options.includes(x));
    if (q.type === "choice" && !q.options.includes(v)) continue;
    out[q.id] = v;
  }
  return out;
}

async function send() {
  if (state.sending) return;
  let firstBad = -1;
  config.questions.forEach((q, i) => {
    const problem = problemWith(q);
    state.errors[q.id] = problem;
    if (problem && firstBad < 0) firstBad = i;
  });
  if (firstBad >= 0) {
    if (config.layout === "one-per-screen") { state.step = firstBad; renderStep(); focusFirst(); }
    else { renderSinglePage(); focusFirst(".q[aria-invalid]"); app.querySelector(".q[aria-invalid]")?.scrollIntoView({ block: "center" }); }
    return;
  }
  const data = cleanAnswers();
  if (!Object.keys(data).length) { toast(T.nothing_answered, "bad"); return; }

  state.sending = true;
  state.sendError = "";
  renderForm();
  try {
    const row = await responses.add(data);
    state.done = true;
    state.queued = !!row?.queued;
  } catch (err) {
    if (err?.status === 409) { state.sendError = T.full; state.closed = true; }
    else { state.sendError = err?.status === 429 || err?.status === 413 ? "" : T.send_failed; showError(err); }
  } finally {
    state.sending = false;
    renderForm();
  }
}

// ─── results (editors only) ─────────────────────────────────────────────────

async function loadResults() {
  app.className = "container";
  app.innerHTML = `<p class="empty">Loading the responses…</p>`;
  try {
    const rows = [];
    let after = null;
    do {
      const page = await responses.list({ limit: 100, after, order: "new" });
      rows.push(...page.rows);
      after = page.next;
    } while (after && rows.length < 50000);
    state.rows = rows;
    renderResults();
  } catch (err) {
    showError(err);
    app.innerHTML = `<div class="card empty">The responses could not be loaded. <button type="button" class="btn small" data-action="retry">Try again</button></div>`;
    app.querySelector("[data-action=retry]").addEventListener("click", loadResults);
  }
}

function filteredRows() {
  const from = state.from ? new Date(`${state.from}T00:00:00`) : null;
  const to = state.to ? new Date(`${state.to}T00:00:00`) : null;
  if (to) to.setDate(to.getDate() + 1);
  return state.rows.filter((r) => {
    const d = new Date(r.created);
    return (!from || d >= from) && (!to || d < to);
  });
}

function renderResults() {
  const rows = filteredRows();
  const rating = config.questions.find((q) => q.type === "rating");
  const nps = config.questions.find((q) => q.type === "nps");
  const filtered = state.from || state.to;
  app.innerHTML = `
    <div class="results-head">
      <h1>${esc(T.results)}</h1>
      <div class="row filters">
        <label class="inline">From <input type="date" id="from" value="${esc(state.from)}"></label>
        <label class="inline">To <input type="date" id="to" value="${esc(state.to)}"></label>
        ${filtered ? `<button type="button" class="btn small ghost" data-action="clear">Show all</button>` : ""}
        <span class="spacer"></span>
        <button type="button" class="btn small" data-action="refresh">↻ Refresh</button>
        <button type="button" class="btn small primary" data-action="csv" ${rows.length ? "" : "disabled"}>Export CSV</button>
      </div>
    </div>
    <div class="stats">
      <div class="stat"><div class="label">Responses</div><div class="value">${rows.length}</div>
        ${filtered ? `<div class="faint small">of ${state.rows.length} in all</div>` : ""}</div>
      ${rating ? `<div class="stat"><div class="label">Average rating</div><div class="value">${fmtAvg(ratingSummary(rating, rows).avg)}<span class="unit"> / 5</span></div></div>` : ""}
      ${nps ? `<div class="stat"><div class="label">NPS</div><div class="value">${fmtNps(npsSummary(nps, rows))}</div></div>` : ""}
      <div class="stat"><div class="label">Latest</div><div class="value value-sm">${rows[0] ? esc(formatDate(rows[0].created, true)) : "–"}</div></div>
    </div>
    ${rows.length ? config.questions.map((q) => summaryCard(q, rows)).join("") + responsesTable(rows)
                  : `<div class="card empty">${state.rows.length ? "No responses in these dates." : "No responses yet. Share the form's address to start collecting answers."}</div>`}`;

  app.querySelector("#from").addEventListener("change", (e) => { state.from = e.target.value; renderResults(); });
  app.querySelector("#to").addEventListener("change", (e) => { state.to = e.target.value; renderResults(); });
  app.querySelector("[data-action=clear]")?.addEventListener("click", () => { state.from = state.to = ""; renderResults(); });
  app.querySelector("[data-action=refresh]").addEventListener("click", loadResults);
  app.querySelector("[data-action=csv]").addEventListener("click", () => exportCsv(rows));
  app.querySelectorAll("[data-delete]").forEach((b) => b.addEventListener("click", () => deleteResponse(b.dataset.delete)));
}

// One card per question, with a chart or a list that fits its type.
function summaryCard(q, rows) {
  const answers = rows.map((r) => r.data?.[q.id]).filter((v) => !isEmpty(v));
  let body;
  if (!answers.length) body = `<p class="faint">No answers yet.</p>`;
  else if (q.type === "choice" || q.type === "multi") body = choiceBars(q, answers);
  else if (q.type === "rating") body = ratingBlock(q, rows);
  else if (q.type === "nps") body = npsBlock(q, rows);
  else body = textList(q, rows);
  return `
    <section class="card summary">
      <div class="summary-head"><h2>${esc(q.label)}</h2><span class="badge">${answers.length} ${answers.length === 1 ? "answer" : "answers"}</span></div>
      ${body}
    </section>`;
}

function bars(items, total) {
  return `<div class="bars">${items.map(({ label, count, tone }) => {
    const pct = total ? Math.round((count / total) * 100) : 0;
    return `<div class="bar-row">
      <span class="bar-label">${esc(label)}</span>
      <span class="bar-track"><span class="bar-fill ${tone || ""}" style="width:${pct}%"></span></span>
      <span class="bar-value">${count} <span class="faint">· ${pct}%</span></span>
    </div>`;
  }).join("")}</div>`;
}

function choiceBars(q, answers) {
  const counts = new Map(q.options.map((o) => [o, 0]));
  for (const a of answers) for (const v of Array.isArray(a) ? a : [a]) counts.set(String(v), (counts.get(String(v)) || 0) + 1);
  const items = [...counts].map(([label, count]) => ({ label, count }));
  return bars(items, answers.length) + (q.type === "multi" ? `<p class="faint small">Percent of the people who answered; several answers each.</p>` : "");
}

function ratingSummary(q, rows) {
  const values = rows.map((r) => Number(r.data?.[q.id])).filter((v) => v >= 1 && v <= 5);
  const avg = values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
  return { values, avg };
}
function fmtAvg(avg) { return avg == null ? "–" : avg.toFixed(1); }

function ratingBlock(q, rows) {
  const { values, avg } = ratingSummary(q, rows);
  const full = Math.round(avg || 0);
  const items = [5, 4, 3, 2, 1].map((n) => ({ label: `${n} ★`, count: values.filter((v) => v === n).length }));
  return `<div class="split">
    <div class="big-number"><span class="num">${fmtAvg(avg)}</span>
      <span class="stars-static" aria-label="${fmtAvg(avg)} of 5">${"★".repeat(full)}<span class="off">${"★".repeat(5 - full)}</span></span>
      <span class="faint small">average of ${values.length}</span></div>
    ${bars(items, values.length)}
  </div>`;
}

// NPS: promoters answered 9–10, passives 7–8, detractors 0–6. Score = % promoters − % detractors.
function npsSummary(q, rows) {
  const values = rows.map((r) => r.data?.[q.id]).filter((v) => Number.isInteger(v) && v >= 0 && v <= 10);
  const promoters = values.filter((v) => v >= 9).length;
  const detractors = values.filter((v) => v <= 6).length;
  const passives = values.length - promoters - detractors;
  const score = values.length ? Math.round(((promoters - detractors) / values.length) * 100) : null;
  return { values, promoters, passives, detractors, score };
}
function fmtNps(s) { return s.score == null ? "–" : `${s.score > 0 ? "+" : ""}${s.score}`; }

function npsBlock(q, rows) {
  const s = npsSummary(q, rows);
  const n = s.values.length;
  const pct = (x) => (n ? Math.round((x / n) * 100) : 0);
  const max = Math.max(1, ...Array.from({ length: 11 }, (_, i) => s.values.filter((v) => v === i).length));
  const columns = Array.from({ length: 11 }, (_, i) => {
    const c = s.values.filter((v) => v === i).length;
    const tone = i >= 9 ? "ok" : i >= 7 ? "mid" : "bad";
    return `<div class="col" title="${i}: ${c}"><span class="col-count">${c || ""}</span><span class="col-bar ${c ? tone : "zero"}" style="height:${Math.round((c / max) * 100)}%"></span><span class="col-label">${i}</span></div>`;
  }).join("");
  return `<div class="split">
    <div class="big-number"><span class="num ${s.score >= 30 ? "good" : s.score < 0 ? "poor" : ""}">${fmtNps(s)}</span>
      <span class="faint small">NPS from ${n} ${n === 1 ? "answer" : "answers"}</span></div>
    <div>
      <div class="segbar" role="img" aria-label="Promoters ${pct(s.promoters)}%, passives ${pct(s.passives)}%, detractors ${pct(s.detractors)}%">
        <span class="ok" style="width:${pct(s.promoters)}%"></span><span class="mid" style="width:${pct(s.passives)}%"></span><span class="bad" style="width:${pct(s.detractors)}%"></span>
      </div>
      <ul class="legend small">
        <li><i class="ok"></i>Promoters (9–10) <b>${s.promoters}</b> · ${pct(s.promoters)}%</li>
        <li><i class="mid"></i>Passives (7–8) <b>${s.passives}</b> · ${pct(s.passives)}%</li>
        <li><i class="bad"></i>Detractors (0–6) <b>${s.detractors}</b> · ${pct(s.detractors)}%</li>
      </ul>
      <div class="columns" aria-hidden="true">${columns}</div>
    </div>
  </div>`;
}

function textList(q, rows) {
  const items = rows.filter((r) => !isEmpty(r.data?.[q.id]));
  return `<ul class="answers">${items.map((r) => `
    <li><div class="answer-text">${esc(r.data[q.id])}</div><div class="faint small">${esc(formatDate(r.created, true))}</div></li>`).join("")}</ul>`;
}

function cellText(q, v) {
  if (isEmpty(v)) return "";
  return Array.isArray(v) ? v.join("; ") : String(v);
}

function responsesTable(rows) {
  const cut = (s) => (s.length > 60 ? `${s.slice(0, 57)}…` : s);
  return `
    <section class="card summary">
      <div class="summary-head"><h2>All responses</h2><span class="badge">${rows.length}</span></div>
      <div class="table-wrap">
        <table class="data">
          <thead><tr><th>Sent</th>${config.questions.map((q) => `<th title="${esc(q.label)}">${esc(cut(q.label))}</th>`).join("")}<th><span class="sr-only">Actions</span></th></tr></thead>
          <tbody>${rows.map((r) => `
            <tr><td>${esc(formatDate(r.created, true))}</td>
              ${config.questions.map((q) => { const t = cellText(q, r.data?.[q.id]); return `<td title="${esc(t)}">${esc(cut(t))}</td>`; }).join("")}
              <td class="num"><button type="button" class="btn small ghost danger" data-delete="${esc(r.id)}" aria-label="Delete this response">Delete</button></td></tr>`).join("")}
          </tbody>
        </table>
      </div>
    </section>`;
}

async function deleteResponse(id) {
  if (!confirm("Delete this response? This cannot be undone.")) return;
  try {
    await responses.remove(id);
    state.rows = state.rows.filter((r) => r.id !== id);
    renderResults();
    toast("Response deleted.");
  } catch (err) {
    showError(err);
  }
}

// CSV: one line per response, the question labels as the header row.
function exportCsv(rows) {
  const keys = ["sent", ...config.questions.map((q) => q.id)];
  const lines = rows.map((r) => {
    const line = { sent: new Date(r.created).toISOString() };
    for (const q of config.questions) line[q.id] = cellText(q, r.data?.[q.id]);
    return line;
  });
  const labels = Object.fromEntries(keys.map((k, i) => [k, i ? config.questions[i - 1].label : "Sent"]));
  const withoutKeyLine = (csv) => csv.slice(csv.indexOf("\n") + 1);   // toCsv starts with the keys; we want labels
  const csv = withoutKeyLine(toCsv([labels], keys)) + "\n" + withoutKeyLine(toCsv(lines, keys));
  const day = new Date().toISOString().slice(0, 10);
  download(`responses-${day}.csv`, "\ufeff" + csv, "text/csv;charset=utf-8");   // the mark makes Excel read UTF-8
}

// What the app does, as one quiet line at the foot of the page ("about" in the texts of
// app.config.json): for visitors and for search engines. An empty "about" shows nothing.
function aboutFooter(items) {
  const list = (Array.isArray(items) ? items : String(items || "").split("\n")).filter(Boolean);
  if (!list.length || document.querySelector(".about-foot")) return;
  const foot = document.createElement("footer");
  foot.className = "about-foot";
  foot.innerHTML = list.map((x) => `<span>${esc(x)}</span>`).join("");
  document.body.append(foot);
}
