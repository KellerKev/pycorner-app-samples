// Requests & approvals: people send requests (leave, purchases, IT access, or any type defined in
// app.config.json) and follow their status; approvers decide with a comment.
//
// Who may do what comes from tables.json:
//   requests     everyone signed in adds; each person reads their own; editors (the approvers) read
//                all and change them (status, comment, decided_at, decided_by)
//   withdrawals  everyone signed in adds and reads their own: a requester can't change a request,
//                so "withdraw" adds a row here; both sides then show the request as withdrawn, and
//                the approvers' screen writes the status into the request too.

import { loadSdk } from "./lib/sdk-loader.js";
import { applyBrand } from "./lib/brand.js";
import { esc, toast, showError, formatDate, download, toCsv } from "./lib/ui.js";

// ─── state ──────────────────────────────────────────────────────────────────

const main = document.getElementById("main");
const tabsBar = document.getElementById("tabs");
const dialog = document.getElementById("dialog");

let sdk = null;
let config = {};
let texts = {};

const state = {
  signedIn: false,
  canAdd: false,
  isEditor: false,
  mine: [],          // my own requests
  myWithdrawals: [], // my own withdrawals
  all: [],           // every request (editors)
  withdrawals: [],   // every withdrawal (editors)
  filters: { type: "", status: "submitted", q: "" },
  justSent: "",
};

// ─── small helpers ──────────────────────────────────────────────────────────

/** A text from app.config.json ("texts"), with {placeholders} filled in. */
function t(key, vars = {}) {
  const s = texts[key] ?? key;
  return String(s).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));
}

const nowIso = () => new Date().toISOString();
const types = () => config.types || [];
const typeOf = (key) => types().find((ty) => ty.key === key);
const statusLabel = (s) => config.statuses?.[s] || s;

function money(v) {
  const n = Number(v);
  if (v === "" || v === undefined || !Number.isFinite(n)) return "";
  try { return new Intl.NumberFormat(undefined, { style: "currency", currency: config.currency || "EUR" }).format(n); }
  catch { return n.toFixed(2); }
}

/** A field's value as text for people. */
function show(field, v) {
  if (v === undefined || v === null || v === "") return "";
  if (field?.type === "money") return money(v);
  if (field?.type === "date") return formatDate(`${v}T12:00:00`);
  if (field?.type === "bool") return v ? "✓" : "–";
  return String(v);
}

/** A form's input by name (form.elements.item would be a method, not the "item" field). */
const control = (form, name) => form.querySelector(`[name="${CSS.escape(name)}"]`);

/** Remembers small things on this device (your name), per app. */
const prefs = {
  get(key) { try { return localStorage.getItem(`${location.pathname}:${key}`) || ""; } catch { return ""; } },
  set(key, value) { try { localStorage.setItem(`${location.pathname}:${key}`, value); } catch { /* private mode */ } },
};

function errText(err) {
  return (err?.status && texts[`err_${err.status}`]) || err?.message || t("err_generic");
}

async function listAll(table, opts = {}) {
  const rows = [];
  let after = null;
  do {
    const page = await table.list({ limit: 100, after, ...opts });
    rows.push(...page.rows);
    after = page.next;
  } while (after);
  return rows;
}

const ICONS = {
  calendar: '<path d="M4 6h16v14H4zM4 10h16M8 3v4M16 3v4"/>',
  cart: '<path d="M3 4h2l2.2 10.5a1 1 0 0 0 1 .8h8.9a1 1 0 0 0 1-.8L20 8H6.2M9 20h.01M17 20h.01"/>',
  key: '<path d="M14.5 9.5a4 4 0 1 1-1.2-2.8 4 4 0 0 1 1.2 2.8zM13.3 12.3 20 19M17 16l2-2M15.5 14.5l1.5-1.5"/>',
  doc: '<path d="M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  download: '<path d="M12 4v11m0 0-4-4m4 4 4-4M5 19h14"/>',
  lock: '<path d="M6 11h12v9H6zM8 11V8a4 4 0 0 1 8 0v3"/>',
  back: '<path d="M15 6l-6 6 6 6"/>',
  inbox: '<path d="M4 13l2-8h12l2 8v6H4zM4 13h5l1 2h4l1-2h5"/>',
  search: '<path d="M11 18a7 7 0 1 1 0-14 7 7 0 0 1 0 14zM20 20l-4-4"/>',
  chevron: '<path d="M9 6l6 6-6 6"/>',
};
const icon = (name) => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] || ICONS.doc}</svg>`;

// ─── requests: status and summary ───────────────────────────────────────────

/** A withdrawal counts when it belongs to the request and comes from the same person. */
function withdrawalFor(req, list) {
  return list.find((w) => w.data.request_id === req.id && (!w.author || !req.author || w.author === req.author));
}

/** The status to show: "submitted" becomes "withdrawn" once the requester withdrew it. */
function statusOf(req, withdrawals) {
  const s = req.data.status || "submitted";
  return s === "submitted" && withdrawalFor(req, withdrawals) ? "withdrawn" : s;
}

function badge(status) {
  const tone = { submitted: "accent", approved: "ok", rejected: "bad", withdrawn: "" }[status] ?? "";
  return `<span class="badge ${tone}">${esc(statusLabel(status))}</span>`;
}

/** One line that says what the request is about, from the type's "summary" fields
    ("from..to" shows two fields as a range). */
function summary(req) {
  const ty = typeOf(req.data.type);
  const values = req.data.fields || {};
  const fieldOf = (n) => ty?.fields.find((f) => f.name === n);
  const names = ty?.summary || (ty?.fields || []).slice(0, 2).map((f) => f.name);
  return names.map((n) => {
    const [a, b] = n.split("..");
    if (!b) return show(fieldOf(a), values[a]);
    return [show(fieldOf(a), values[a]), show(fieldOf(b), values[b])].filter(Boolean).join(" – ");
  }).filter(Boolean).join(" · ");
}

function detailsList(req) {
  const ty = typeOf(req.data.type);
  const values = req.data.fields || {};
  const rows = (ty?.fields || []).filter((f) => values[f.name] !== undefined && values[f.name] !== "");
  return `<dl class="facts">${rows.map((f) => {
    const v = show(f, values[f.name]);
    const safeLink = f.type === "url" && /^https?:\/\//i.test(v);
    return `<div class="${f.type === "longtext" ? "wide" : ""}"><dt>${esc(f.label)}</dt><dd>${safeLink ? `<a href="${esc(v)}" target="_blank" rel="noopener noreferrer">${esc(v)}</a>` : esc(v)}</dd></div>`;
  }).join("")}</dl>`;
}

// ─── start ──────────────────────────────────────────────────────────────────

start().catch((err) => {
  main.innerHTML = `<div class="card empty">${esc(t("error_load"))}</div>`;
  showError(err);
});

async function start() {
  sdk = await loadSdk();
  const settings = await sdk.settings();
  config = settings.config || {};
  texts = config.texts || {};
  applyBrand(settings);

  const info = await sdk.table("requests").info();
  state.signedIn = !!info.signed_in;
  state.canAdd = info.can.add;
  state.isEditor = info.can.read && info.can.change;
  if (state.signedIn) await reload();

  main.addEventListener("click", onClick);
  main.addEventListener("input", onInput);
  main.addEventListener("change", onChange);
  main.addEventListener("submit", onSubmit);
  window.addEventListener("hashchange", () => { route(); window.scrollTo(0, 0); });
  route();
}

async function reload() {
  const requests = sdk.table("requests");
  const withdrawals = sdk.table("withdrawals");
  [state.mine, state.myWithdrawals] = await Promise.all([listAll(requests, { mine: true }), listAll(withdrawals, { mine: true })]);
  if (state.isEditor) {
    [state.all, state.withdrawals] = await Promise.all([listAll(requests), listAll(withdrawals)]);
    await applyWithdrawals();
  }
}

/** Approvers' side: write "withdrawn" into requests that their requester withdrew. */
async function applyWithdrawals() {
  for (const req of state.all) {
    const w = (req.data.status || "submitted") === "submitted" && withdrawalFor(req, state.withdrawals);
    if (!w) continue;
    try {
      const row = await sdk.table("requests").update(req.id, { status: "withdrawn", decided_at: w.created });
      Object.assign(req, row);
    } catch (err) { console.warn(err); }
  }
}

// ─── routing: #/new, #/new/<type>, #/mine, #/approvals ─────────────────────

function route() {
  const [, view = "", key = ""] = location.hash.split("/");
  renderTabs(view);
  if (!state.signedIn) return renderSignIn();
  if (view === "mine") return renderMine();
  if (view === "approvals" && state.isEditor) return renderApprovals();
  if (view === "new" && key && typeOf(key)) return renderForm(typeOf(key));
  return renderTypes();
}

function renderTabs(view) {
  tabsBar.hidden = !state.signedIn;
  if (!state.signedIn) return;
  const open = state.all.filter((r) => statusOf(r, state.withdrawals) === "submitted").length;
  const tab = (href, key, active, extra = "") => `<a href="${href}"${active ? ' aria-current="page"' : ""}>${esc(t(key))}${extra}</a>`;
  tabsBar.innerHTML = `<div class="tabs-inner">
    ${tab("#/new", "tab_new", view === "new" || view === "")}
    ${tab("#/mine", "tab_mine", view === "mine")}
    ${state.isEditor ? tab("#/approvals", "tab_approvals", view === "approvals", open ? ` <span class="count">${open}</span>` : "") : ""}
  </div>`;
}

// ─── screen: not signed in ──────────────────────────────────────────────────

// What the app does: the "about" texts as a short list, on the screen a visitor who isn't signed
// in sees (and a search engine, which sees only that screen).
function aboutList(items) {
  const list = (Array.isArray(items) ? items : String(items || "").split("\n")).filter(Boolean);
  return list.length ? `<ul class="about-list">${list.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : "";
}

function renderSignIn() {
  main.innerHTML = `<div class="card notice">
    <div class="notice-icon">${icon("lock")}</div>
    <h1>${esc(t("signin_title"))}</h1>
    <p class="muted">${esc(t("signin_text"))}</p>
    ${aboutList(texts.about)}
  </div>`;
}

// ─── screen: pick a request type ────────────────────────────────────────────

function renderTypes() {
  main.innerHTML = `
    <div class="page-head"><div><h1>${esc(t("new_title"))}</h1><p class="muted">${esc(t("new_intro"))}</p></div></div>
    <div class="type-grid">
      ${types().map((ty) => `<a class="type-card" href="#/new/${encodeURIComponent(ty.key)}">
        <span class="type-icon">${icon(ty.icon)}</span>
        <span class="type-text"><span class="type-label">${esc(ty.label)}</span><span class="muted small">${esc(ty.description || "")}</span></span>
        <span class="chev">${icon("chevron")}</span>
      </a>`).join("")}
    </div>`;
}

// ─── screen: the form of one type ───────────────────────────────────────────

function fieldInput(f, value = "") {
  const id = `fld-${f.name}`;
  const attrs = `id="${esc(id)}" name="${esc(f.name)}"${f.required ? " required" : ""}`;
  let input;
  if (f.type === "longtext") input = `<textarea ${attrs} rows="4" maxlength="4000">${esc(value)}</textarea>`;
  else if (f.type === "select") {
    input = `<select ${attrs}><option value=""></option>${(f.options || []).map((o) => `<option value="${esc(o)}"${o === value ? " selected" : ""}>${esc(o)}</option>`).join("")}</select>`;
  } else if (f.type === "money") {
    input = `<div class="money"><span class="currency">${esc(config.currency || "")}</span><input type="number" step="0.01" min="0" inputmode="decimal" ${attrs} value="${esc(value)}"></div>`;
  } else if (f.type === "number") input = `<input type="number" step="any" inputmode="decimal" ${attrs} value="${esc(value)}">`;
  else if (f.type === "bool") input = `<input type="checkbox" ${attrs}${value ? " checked" : ""}>`;
  else {
    const type = { date: "date", email: "email", url: "url", phone: "tel" }[f.type] || "text";
    input = `<input type="${type}" ${attrs} value="${esc(value)}" maxlength="500"${f.type === "url" ? ' placeholder="https://"' : ""}>`;
  }
  const half = ["date", "money", "number", "select"].includes(f.type) ? "" : " span-2";
  return `<div class="field${half}"><label for="${esc(id)}">${esc(f.label)}${f.required ? " *" : ""}${f.hint ? ` <span class="hint">${esc(f.hint)}</span>` : ""}</label>${input}</div>`;
}

function renderForm(ty) {
  main.innerHTML = `
    <a class="back" href="#/new">${icon("back")}${esc(t("back_types"))}</a>
    <form class="card request-form" id="request-form" data-type="${esc(ty.key)}" novalidate>
      <div class="form-head">
        <span class="type-icon">${icon(ty.icon)}</span>
        <div><h1>${esc(ty.label)}</h1><p class="muted small">${esc(ty.description || "")}</p></div>
      </div>
      <div class="form-grid">
        ${ty.fields.map((f) => fieldInput(f)).join("")}
        <div class="field span-2"><label for="fld-requester">${esc(t("your_name"))} *</label>
          <input type="text" id="fld-requester" name="requester" required maxlength="100" autocomplete="name" value="${esc(prefs.get("name"))}"></div>
      </div>
      <p class="form-error" role="alert" hidden></p>
      <div class="form-foot"><button type="submit" class="btn primary">${esc(t("submit"))}</button></div>
    </form>`;
  main.querySelector("input,select,textarea")?.focus();
}

function readForm(form, ty) {
  const fields = {};
  for (const f of ty.fields) {
    const el = control(form, f.name);
    let v = f.type === "bool" ? el.checked : el.value.trim();
    if (f.required && (v === "" || v === false)) throw new Error(t("required", { field: f.label }));
    if ((f.type === "money" || f.type === "number") && v !== "") {
      v = Number(v);
      if (!Number.isFinite(v)) throw new Error(t("bad_number", { field: f.label }));
    }
    if (f.type === "url" && v && !/^https?:\/\/\S+$/i.test(v)) throw new Error(t("bad_url", { field: f.label }));
    if (v !== "") fields[f.name] = v;
  }
  for (const f of ty.fields) {
    const other = f.not_before && ty.fields.find((o) => o.name === f.not_before);
    if (other && fields[f.name] && fields[other.name] && fields[f.name] < fields[other.name]) {
      throw new Error(t("not_before", { field: f.label, other: other.label }));
    }
  }
  const requester = form.elements.requester.value.trim();
  if (!requester) throw new Error(t("required", { field: t("your_name") }));
  return { fields, requester };
}

async function sendRequest(form) {
  const ty = typeOf(form.dataset.type);
  const errorBox = form.querySelector(".form-error");
  const button = form.querySelector("button[type=submit]");
  errorBox.hidden = true;
  try {
    const { fields, requester } = readForm(form, ty);
    button.disabled = true;
    prefs.set("name", requester);
    const row = await sdk.table("requests").add({ type: ty.key, fields, requester, status: "submitted" });
    state.mine.unshift(row);
    if (state.isEditor) state.all.unshift(row);
    state.justSent = row.id;
    toast(t("submitted_ok"));
    location.hash = "#/mine";
  } catch (err) {
    errorBox.textContent = errText(err);
    errorBox.hidden = false;
    button.disabled = false;
  }
}

// ─── screen: my requests ────────────────────────────────────────────────────

function renderMine() {
  const list = state.mine;
  if (!list.length) {
    main.innerHTML = `<div class="card notice">
      <div class="notice-icon">${icon("inbox")}</div>
      <h1>${esc(t("mine_title"))}</h1>
      <p class="muted">${esc(t("mine_empty"))}</p>
      <div class="row center"><a class="btn primary" href="#/new">${icon("plus")}${esc(t("mine_new"))}</a></div>
    </div>`;
    return;
  }
  main.innerHTML = `
    <div class="page-head"><h1>${esc(t("mine_title"))}</h1>
      <a class="btn primary" href="#/new">${icon("plus")}${esc(t("mine_new"))}</a></div>
    <div class="req-list">${list.map(myCard).join("")}</div>`;
  state.justSent = "";
}

function myCard(req) {
  const ty = typeOf(req.data.type);
  const status = statusOf(req, state.myWithdrawals);
  const d = req.data;
  return `<article class="card req ${req.id === state.justSent ? "is-new" : ""}">
    <div class="req-head">
      <span class="type-icon small">${icon(ty?.icon)}</span>
      <div class="req-title">
        <div class="row tight"><strong>${esc(ty?.label || d.type)}</strong>${badge(status)}</div>
        <div class="req-summary">${esc(summary(req))}</div>
        <div class="muted small">${esc(t("sent_on", { date: formatDate(req.created, true) }))}</div>
      </div>
      ${status === "submitted" ? `<button class="btn small" data-action="withdraw" data-id="${esc(req.id)}">${esc(t("withdraw"))}</button>` : ""}
    </div>
    ${d.comment || (d.decided_at && status !== "withdrawn") ? `<div class="decision ${status}">
      <div class="small muted">${esc(statusLabel(status))} · ${esc(t("decided_on", { who: d.decided_by || "", date: formatDate(d.decided_at, true) }))}</div>
      ${d.comment ? `<div class="decision-text">${esc(d.comment)}</div>` : ""}
    </div>` : ""}
    <details><summary>${esc(t("details"))}</summary>${detailsList(req)}</details>
  </article>`;
}

async function withdraw(id) {
  const ok = await confirmDialog(t("withdraw"), t("withdraw_confirm"), t("withdraw"));
  if (!ok) return;
  const row = await sdk.table("withdrawals").add({ request_id: id });
  state.myWithdrawals.push(row);
  if (state.isEditor) {
    state.withdrawals.push(row);
    await applyWithdrawals();
  }
  toast(t("withdrawn_ok"));
  route();
}

// ─── screen: approvals (editors) ────────────────────────────────────────────

function approvalRows() {
  const f = state.filters;
  const q = f.q.trim().toLowerCase();
  return state.all.filter((req) => {
    const status = statusOf(req, state.withdrawals);
    if (f.type && req.data.type !== f.type) return false;
    if (f.status && status !== f.status) return false;
    if (!q) return true;
    const text = [req.data.requester, req.author, ...Object.values(req.data.fields || {}), req.data.comment].join(" ").toLowerCase();
    return text.includes(q);
  });
}

function renderApprovals() {
  const month = new Date().toISOString().slice(0, 7);
  const statusNow = (r) => statusOf(r, state.withdrawals);
  const open = state.all.filter((r) => statusNow(r) === "submitted").length;
  const approvedMonth = state.all.filter((r) => statusNow(r) === "approved" && String(r.data.decided_at || "").startsWith(month));
  const amount = approvedMonth.reduce((sum, r) => {
    const field = typeOf(r.data.type)?.amount_field;
    return sum + (field ? Number(r.data.fields?.[field]) || 0 : 0);
  }, 0);
  const f = state.filters;
  const opt = (v, cur, text) => `<option value="${esc(v)}"${v === cur ? " selected" : ""}>${esc(text)}</option>`;

  main.innerHTML = `
    <div class="page-head"><h1>${esc(t("approvals_title"))}</h1>
      <button class="btn" data-action="export">${icon("download")}${esc(t("export_csv"))}</button></div>
    <div class="stats">
      <button class="stat clickable ${open ? "is-accent" : ""}" data-action="show-open"><div class="label">${esc(t("stat_open"))}</div><div class="value">${open}</div></button>
      <div class="stat"><div class="label">${esc(t("stat_approved_month"))}</div><div class="value">${approvedMonth.length}</div></div>
      <div class="stat"><div class="label">${esc(t("stat_amount_month"))}</div><div class="value">${esc(money(amount))}</div></div>
    </div>
    <div class="filters">
      <div class="search">${icon("search")}<label class="sr-only" for="q">${esc(t("search"))}</label>
        <input type="search" id="q" placeholder="${esc(t("search"))}" value="${esc(f.q)}" autocomplete="off"></div>
      <label class="sr-only" for="f-type">${esc(t("filter_type"))}</label>
      <select id="f-type">${opt("", f.type, t("all_types"))}${types().map((ty) => opt(ty.key, f.type, ty.label)).join("")}</select>
      <label class="sr-only" for="f-status">${esc(t("filter_status"))}</label>
      <select id="f-status">${opt("", f.status, t("all_statuses"))}${Object.keys(config.statuses || {}).map((s) => opt(s, f.status, statusLabel(s))).join("")}</select>
    </div>
    <div class="card flat name-line">
      <label for="approver">${esc(t("your_name"))}</label>
      <input type="text" id="approver" maxlength="100" autocomplete="name" value="${esc(prefs.get("name"))}">
    </div>
    <p class="muted small" id="shown"></p>
    <div id="approval-list" class="req-list"></div>`;
  renderApprovalList();
}

function renderApprovalList() {
  const rows = approvalRows();
  document.getElementById("shown").textContent = t("shown", { n: rows.length, total: state.all.length });
  const box = document.getElementById("approval-list");
  box.innerHTML = rows.length ? rows.map(approvalCard).join("") : `<div class="card flat empty">${esc(t("approvals_empty"))}</div>`;
}

function approvalCard(req) {
  const ty = typeOf(req.data.type);
  const d = req.data;
  const status = statusOf(req, state.withdrawals);
  const who = d.requester || req.author || t("unknown_person");
  return `<article class="card req" data-id="${esc(req.id)}">
    <div class="req-head">
      <span class="type-icon small">${icon(ty?.icon)}</span>
      <div class="req-title">
        <div class="row tight"><strong>${esc(ty?.label || d.type)}</strong>${badge(status)}</div>
        <div class="req-summary">${esc(summary(req))}</div>
        <div class="muted small">${esc(t("from_person", { name: who }))} · ${esc(formatDate(req.created, true))}</div>
      </div>
    </div>
    ${status === "submitted" ? detailsList(req) : ""}
    ${status === "submitted" ? `<div class="decide">
      <div class="field"><label for="c-${esc(req.id)}">${esc(t("comment"))} <span class="hint">${esc(t("comment_hint"))}</span></label>
        <textarea id="c-${esc(req.id)}" rows="2" maxlength="2000" data-comment></textarea></div>
      <p class="form-error" role="alert" hidden></p>
      <div class="row">
        <button class="btn primary approve" data-action="decide" data-status="approved" data-id="${esc(req.id)}">${icon("check")}${esc(t("approve"))}</button>
        <button class="btn danger" data-action="decide" data-status="rejected" data-id="${esc(req.id)}">${icon("x")}${esc(t("reject"))}</button>
      </div>
    </div>` : d.decided_at ? `<div class="decision ${status}">
      <div class="small muted">${esc(statusLabel(status))} · ${esc(t("decided_on", { who: d.decided_by || who, date: formatDate(d.decided_at, true) }))}</div>
      ${d.comment ? `<div class="decision-text">${esc(d.comment)}</div>` : ""}
    </div>` : ""}
    ${status !== "submitted" ? `<details><summary>${esc(t("details"))}</summary>${detailsList(req)}</details>` : ""}
  </article>`;
}

async function decide(button) {
  const card = button.closest(".req");
  const errorBox = card.querySelector(".form-error");
  const comment = card.querySelector("[data-comment]").value.trim();
  const status = button.dataset.status;
  const approver = document.getElementById("approver").value.trim();
  errorBox.hidden = true;
  try {
    if (!approver) { document.getElementById("approver").focus(); throw new Error(t("name_needed")); }
    if (status === "rejected" && config.reject_needs_comment && !comment) throw new Error(t("comment_needed"));
    prefs.set("name", approver);
    card.querySelectorAll("button").forEach((b) => { b.disabled = true; });
    const row = await sdk.table("requests").update(button.dataset.id, { status, comment, decided_at: nowIso(), decided_by: approver });
    for (const list of [state.all, state.mine]) {
      const i = list.findIndex((r) => r.id === row.id);
      if (i >= 0) list[i] = row;
    }
    toast(status === "approved" ? t("approved_ok") : t("rejected_ok"));
    renderTabs("approvals");
    renderApprovals();
  } catch (err) {
    errorBox.textContent = errText(err);
    errorBox.hidden = false;
    card.querySelectorAll("button").forEach((b) => { b.disabled = false; });
  }
}

function exportCsv() {
  const fieldCols = [];
  for (const ty of types()) for (const f of ty.fields) if (!fieldCols.some((c) => c.name === f.name)) fieldCols.push(f);
  const head = ["col_id", "col_type", "col_requester", "col_sent", "col_status", "col_decided", "col_decided_by", "col_comment"].map((k) => t(k));
  const cols = [...head, ...fieldCols.map((f) => f.label)];
  const rows = approvalRows().map((r) => {
    const d = r.data;
    const out = {
      [head[0]]: r.id, [head[1]]: typeOf(d.type)?.label || d.type, [head[2]]: d.requester || r.author || "",
      [head[3]]: r.created, [head[4]]: statusLabel(statusOf(r, state.withdrawals)), [head[5]]: d.decided_at || "",
      [head[6]]: d.decided_by || "", [head[7]]: d.comment || "",
    };
    for (const f of fieldCols) out[f.label] = d.fields?.[f.name] ?? "";
    return out;
  });
  download(`requests-${new Date().toISOString().slice(0, 10)}.csv`, "﻿" + toCsv(rows, cols), "text/csv;charset=utf-8");
}

// ─── events ─────────────────────────────────────────────────────────────────

async function onClick(e) {
  const el = e.target.closest("[data-action]");
  if (!el) return;
  try {
    switch (el.dataset.action) {
      case "withdraw": return await withdraw(el.dataset.id);
      case "decide": return await decide(el);
      case "export": return exportCsv();
      case "show-open": state.filters.status = "submitted"; return renderApprovals();
    }
  } catch (err) {
    showError(err);
  }
}

function onInput(e) {
  if (e.target.id === "q") { state.filters.q = e.target.value; renderApprovalList(); }
}

function onChange(e) {
  const el = e.target;
  if (el.id === "f-type") { state.filters.type = el.value; renderApprovalList(); }
  if (el.id === "f-status") { state.filters.status = el.value; renderApprovalList(); }
  if (el.id === "approver") prefs.set("name", el.value.trim());
}

function onSubmit(e) {
  if (e.target.id === "request-form") { e.preventDefault(); sendRequest(e.target); }
}

// ─── a yes/no dialog ────────────────────────────────────────────────────────

function confirmDialog(title, text, yes) {
  return new Promise((resolve) => {
    const form = document.getElementById("dialog-form");
    document.getElementById("dialog-title").textContent = title;
    document.getElementById("dialog-body").innerHTML = `<p>${esc(text)}</p>`;
    document.getElementById("dialog-cancel").textContent = t("cancel");
    const button = document.getElementById("dialog-submit");
    button.textContent = yes;
    button.className = "btn danger-fill";
    const onSubmitEvent = (e) => { e.preventDefault(); finish(true); };
    const onClickEvent = (e) => { if (e.target.closest("[data-close]")) dialog.close(); };
    const onClose = () => finish(false);
    function finish(ok) {
      form.removeEventListener("submit", onSubmitEvent);
      dialog.removeEventListener("click", onClickEvent);
      dialog.removeEventListener("close", onClose);
      if (dialog.open) dialog.close();
      resolve(ok);
    }
    form.addEventListener("submit", onSubmitEvent);
    dialog.addEventListener("click", onClickEvent);
    dialog.addEventListener("close", onClose);
    dialog.showModal();
    button.focus();
  });
}
