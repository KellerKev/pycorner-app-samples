// Live poll: people vote on their phones, the results update while the votes come in.
//
// Polls are rows in the shared table "polls" (only editors add and change them), votes are rows
// in "votes" ({poll, round, choices}). Views:
//   (default)            the voting page; editors also get "Results" and "Manage"
//   ?poll=<id>           vote in that poll instead of the active one
//   ?present=1           presenter view for a projector: big question, live bars, QR code
//   ?poll=<id>&embed=1   minimal live results to show inside slides
// Everything a non-programmer changes is in app.config.json.

import { loadSdk } from "./lib/sdk-loader.js";
import { applyBrand } from "./lib/brand.js";
import { esc, toast, showError } from "./lib/ui.js";

const app = document.getElementById("app");
const modeSwitch = document.getElementById("modeSwitch");
const params = new URLSearchParams(location.search);
const pollParam = params.get("poll");
const presenting = params.get("present") === "1";
const embedded = params.get("embed") === "1";

// ─── defaults (used when app.config.json leaves something out) ─────────────

const DEFAULT_TEXTS = {
  vote_tab: "Vote", results_tab: "Results", manage_tab: "Manage", vote: "Vote", sending: "Sending…",
  vote_queued: "You are offline: your vote is saved and counted as soon as there is a connection.",
  choose_one: "Choose one answer", choose_many: "Choose one or more answers", thanks: "Thank you, your vote is in.",
  already: "You have voted in this poll.", closed: "Voting has closed.", no_poll: "No poll is open right now.",
  about: ["Vote on a phone or scan a QR code", "Results update live", "Presenter view for the projector", "Embed the results in slides"],
  waiting: "This page updates by itself when the next poll starts.", votes: "{n} votes", one_vote: "1 vote",
  scan: "Scan to vote", live: "Live", vote_failed: "Your vote could not be sent. Please try again.",
};
const MAX_OPTIONS = 12;

// ─── start ──────────────────────────────────────────────────────────────────

const sdk = await loadSdk();
const settings = await sdk.settings();
applyBrand(settings);
const raw = settings.config || {};
const T = { ...DEFAULT_TEXTS, ...(raw.texts || {}) };
const showResultsAfterVote = raw.show_results_after_vote !== false;
const refreshMs = Math.max(2, Number(raw.refresh_seconds) || 3) * 1000;
const pollsTable = sdk.table("polls");
const votesTable = sdk.table("votes");

const state = {
  mode: "vote",          // "vote" | "results" | "manage" (normal page)
  polls: [],             // rows of "polls", newest first
  votes: [],             // rows of "votes"
  picked: [],            // option ids chosen on the voting page
  sending: false,
  editing: null,         // the poll being created or edited: {id, question, options: [{id, text}], multiple}
  resultsPoll: null,     // the poll picked on the Results tab
  failures: 0,
};
let busy = false;          // a refresh is running

let editor = false;
try {
  const info = await pollsTable.info();
  editor = !!(info.can.read && info.can.change);
} catch (err) {
  showError(err);
}

if (presenting || embedded) {
  document.body.classList.add(presenting ? "present" : "embed");
  app.className = presenting ? "present-wrap" : "embed-wrap";
} else if (editor) {
  modeSwitch.hidden = false;
  for (const b of modeSwitch.querySelectorAll("[data-mode]")) b.textContent = T[`${b.dataset.mode}_tab`];
  modeSwitch.addEventListener("click", (e) => {
    const b = e.target.closest("[data-mode]");
    if (b) setMode(b.dataset.mode);
  });
  const fromHash = location.hash.slice(1);
  if (["results", "manage"].includes(fromHash)) state.mode = fromHash;
  window.addEventListener("hashchange", () => setMode(["results", "manage"].includes(location.hash.slice(1)) ? location.hash.slice(1) : "vote"));
}

app.addEventListener("click", onClick);
app.addEventListener("input", onInput);
app.addEventListener("change", onInput);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") refresh(); });
setInterval(() => { if (document.visibilityState === "visible" && state.mode !== "manage") refresh(); }, refreshMs);

await refresh();
if (editor && !presenting && !embedded && !state.polls.length && state.mode === "vote") setMode("manage");
else if (!presenting && !embedded) setMode(state.mode, false);

function setMode(mode, reload = true) {
  state.mode = editor ? mode : "vote";
  for (const b of modeSwitch.querySelectorAll("[data-mode]")) b.setAttribute("aria-pressed", String(b.dataset.mode === state.mode));
  history.replaceState(null, "", state.mode === "vote" ? location.pathname + location.search : `#${state.mode}`);
  app.className = state.mode === "vote" ? "container narrow" : "container";
  app.dataset.sig = "";
  if (reload) refresh(); else render();
}

// ─── loading ────────────────────────────────────────────────────────────────

async function listAll(table) {
  const rows = [];
  let after = null;
  do {
    const page = await table.list({ limit: 200, after, order: "new" });
    rows.push(...page.rows);
    after = page.next;
  } while (after && rows.length < 100000);
  return rows;
}

async function refresh() {
  if (busy) return;
  busy = true;
  try {
    state.polls = await listAll(pollsTable);
    state.votes = await listAll(votesTable);
    state.failures = 0;
    render();
  } catch (err) {
    state.failures += 1;
    if (state.failures === 1) showError(err);          // say it once, keep trying quietly
    if (!state.polls.length) app.innerHTML = `<div class="card empty">The poll could not be loaded. It tries again by itself.</div>`;
  } finally {
    busy = false;
  }
}

// ─── polls and votes ────────────────────────────────────────────────────────

function pollById(id) { return state.polls.find((p) => p.id === id) || null; }
function activePoll() { return state.polls.find((p) => p.data?.active) || null; }
function currentPoll() { return pollParam ? pollById(pollParam) : activePoll(); }
function roundOf(poll) { return Number(poll.data?.round) || 0; }
function optionsOf(poll) { return Array.isArray(poll.data?.options) ? poll.data.options : []; }

// Counts the votes of one poll: only the current round, only known options, one answer for a
// single-answer poll, and nothing sent after the poll was closed.
function tally(poll) {
  const known = new Set(optionsOf(poll).map((o) => o.id));
  const closedAt = poll.data?.closed && poll.data.closed_at ? poll.data.closed_at : null;
  const counts = new Map(optionsOf(poll).map((o) => [o.id, 0]));
  let total = 0;
  for (const v of state.votes) {
    const d = v.data || {};
    if (d.poll !== poll.id || (Number(d.round) || 0) !== roundOf(poll)) continue;
    if (closedAt && v.created > closedAt) continue;
    let choices = [...new Set((Array.isArray(d.choices) ? d.choices : []).filter((c) => known.has(c)))];
    if (!poll.data?.multiple) choices = choices.slice(0, 1);
    if (!choices.length) continue;
    total += 1;
    for (const c of choices) counts.set(c, counts.get(c) + 1);
  }
  return { total, counts };
}

function votesText(n) { return n === 1 ? T.one_vote : T.votes.replace("{n}", n); }

// "One vote per browser": remembered in this browser only. A light guard, not proof.
function votedKey(poll) { return `poll-voted:${location.pathname}:${poll.id}:${roundOf(poll)}`; }
function hasVoted(poll) { try { return !!localStorage.getItem(votedKey(poll)); } catch { return false; } }
function rememberVote(poll, choices) { try { localStorage.setItem(votedKey(poll), JSON.stringify(choices)); } catch { /* private mode */ } }

function votingAddress(poll) {
  const base = location.origin + location.pathname;
  return poll && !poll.data?.active ? `${base}?poll=${encodeURIComponent(poll.id)}` : base;
}
function shortAddress(url) { return url.replace(/^https?:\/\//, "").replace(/\/$/, ""); }

// ─── shared pieces: the bars ────────────────────────────────────────────────
// The bars are drawn once and then only their widths and numbers change, so they glide.

function barsHtml(poll) {
  return `<div class="bars" data-sig="${esc(barsSig(poll))}">${optionsOf(poll).map((o) => `
    <div class="bar-row" data-opt="${esc(o.id)}">
      <div class="bar-top"><span class="bar-label">${esc(o.text)}</span><span class="bar-value"></span></div>
      <div class="bar-track"><span class="bar-fill" style="width:0%"></span></div>
    </div>`).join("")}</div>`;
}
function barsSig(poll) { return JSON.stringify([poll.id, roundOf(poll), optionsOf(poll)]); }

function paintBars(scope, poll) {
  const holder = scope.querySelector("[data-bars]");
  if (!holder) return;
  if (holder.firstElementChild?.dataset.sig !== barsSig(poll)) holder.innerHTML = barsHtml(poll);
  const { total, counts } = tally(poll);
  const max = Math.max(0, ...counts.values());
  for (const row of holder.querySelectorAll(".bar-row")) {
    const n = counts.get(row.dataset.opt) || 0;
    const pct = total ? Math.round((n / total) * 100) : 0;
    row.querySelector(".bar-fill").style.width = `${pct}%`;
    row.querySelector(".bar-value").innerHTML = `<b>${pct}%</b> <span class="faint">(${n})</span>`;
    row.classList.toggle("lead", n > 0 && n === max);
  }
  for (const el of scope.querySelectorAll("[data-total]")) el.textContent = votesText(total);
}

// Draws the page only when what it shows changed; otherwise just repaints the numbers.
function show(sig, html, after) {
  if (app.dataset.sig !== sig) {
    app.innerHTML = html;
    app.dataset.sig = sig;
  }
  after?.();
}

function qrSvg(text) {
  if (typeof window.qrcode !== "function") return "";
  window.qrcode.stringToBytes = window.qrcode.stringToBytesFuncs["UTF-8"];
  const qr = window.qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  let d = "";
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + 3} ${r + 3}h1v1h-1z`;
  return `<svg class="qr" viewBox="0 0 ${n + 6} ${n + 6}" role="img" aria-label="QR code: ${esc(text)}" shape-rendering="crispEdges">
    <rect width="100%" height="100%" fill="#fff"/><path d="${d}" fill="#111"/></svg>`;
}

// ─── which view ─────────────────────────────────────────────────────────────

function render() {
  if (presenting) return renderPresent();
  if (embedded) return renderEmbed();
  if (state.mode === "results") return renderResults();
  if (state.mode === "manage") { if (!state.editing) renderManage(); return; }   // never redraw a half-written poll
  renderVote();
}

// What the app does: the "about" texts as a short list, on the screen a visitor who isn't signed
// in sees (and a search engine, which sees only that screen).
function aboutList(items) {
  const list = (Array.isArray(items) ? items : String(items || "").split("\n")).filter(Boolean);
  return list.length ? `<ul class="about-list">${list.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : "";
}

function emptyState() {
  const sample = editor && !state.polls.length
    ? `<div class="row center"><button type="button" class="btn primary" data-action="sample">Create the sample poll</button>
         <button type="button" class="btn" data-action="new">Create your own</button></div>` : "";
  return `<section class="card empty-state">
      <div class="pulse" aria-hidden="true"></div>
      <h2>${esc(editor && !state.polls.length ? "No polls yet" : T.no_poll)}</h2>
      <p class="muted">${esc(editor && !state.polls.length ? "Start with the sample poll, or write your own question." : T.waiting)}</p>
      ${sample}
      ${editor ? "" : aboutList(T.about)}
    </section>`;
}

// ─── the voting page ────────────────────────────────────────────────────────

function renderVote() {
  const poll = currentPoll();
  if (!poll) return show("vote:none:" + state.polls.length, emptyState());
  const voted = hasVoted(poll);
  const closed = !!poll.data?.closed;
  const multiple = !!poll.data?.multiple;
  const sig = `vote:${barsSig(poll)}:${poll.data.question}:${multiple}:${closed}:${voted}`;
  if (app.dataset.sig !== sig) state.picked = [];

  if (voted || closed) {
    const note = closed ? `<p class="status-note">${esc(T.closed)}</p>` : `<p class="status-note ok">✓ ${esc(voted ? T.thanks : T.already)}</p>`;
    const results = showResultsAfterVote || closed || editor
      ? `<div data-bars></div><p class="faint small total"><span data-total></span>${closed ? "" : ` · <span class="live-dot"></span> ${esc(T.live)}`}</p>` : "";
    return show(sig, `<section class="card voter">
        <h1 class="question">${esc(poll.data.question)}</h1>${note}${results}</section>`, () => paintBars(app, poll));
  }

  show(sig, `
    <section class="card voter">
      <p class="eyebrow"><span class="live-dot"></span> ${esc(T.live)}</p>
      <h1 class="question">${esc(poll.data.question)}</h1>
      <p class="muted">${esc(multiple ? T.choose_many : T.choose_one)}</p>
      <div class="vote-options" role="group" aria-label="${esc(poll.data.question)}">
        ${optionsOf(poll).map((o) => `
          <button type="button" class="vote-option ${multiple ? "multi" : ""}" data-action="pick" data-opt="${esc(o.id)}" aria-pressed="false">
            <span class="mark" aria-hidden="true"></span><span class="text">${esc(o.text)}</span></button>`).join("")}
      </div>
      <button type="button" class="btn primary big block" data-action="vote" disabled>${esc(T.vote)}</button>
    </section>`);
}

function pick(button) {
  const poll = currentPoll();
  if (!poll) return;
  const id = button.dataset.opt;
  if (poll.data.multiple) state.picked = state.picked.includes(id) ? state.picked.filter((x) => x !== id) : [...state.picked, id];
  else state.picked = [id];
  for (const b of app.querySelectorAll("[data-action=pick]")) b.setAttribute("aria-pressed", String(state.picked.includes(b.dataset.opt)));
  app.querySelector("[data-action=vote]").disabled = !state.picked.length;
}

async function vote() {
  const poll = currentPoll();
  if (!poll || state.sending || !state.picked.length) return;
  const known = new Set(optionsOf(poll).map((o) => o.id));
  let choices = state.picked.filter((id) => known.has(id));
  if (!poll.data.multiple) choices = choices.slice(0, 1);
  const button = app.querySelector("[data-action=vote]");
  state.sending = true;
  button.disabled = true;
  button.textContent = T.sending;
  try {
    const row = await votesTable.add({ poll: poll.id, round: roundOf(poll), choices });
    rememberVote(poll, choices);
    state.picked = [];
    state.sending = false;
    if (row?.queued) { toast(T.vote_queued); render(); }
    else await refresh();
  } catch (err) {
    state.sending = false;
    button.disabled = false;
    button.textContent = T.vote;
    if (err?.status) showError(err); else toast(T.vote_failed, "bad");
  }
}

// ─── presenter view and embed ───────────────────────────────────────────────

function renderPresent() {
  const poll = currentPoll();
  const address = votingAddress(poll);
  const qr = `<aside class="present-qr">${qrSvg(address)}<p class="scan">${esc(T.scan)}</p><p class="url">${esc(shortAddress(address))}</p></aside>`;
  const tools = `<button type="button" class="btn small ghost fs" data-action="fullscreen" title="Full screen"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg> Full screen</button>`;
  if (!poll) return show(`present:none:${address}`, `<div class="present-main"><h1 class="present-q muted">${esc(T.no_poll)}</h1><p class="muted">${esc(T.waiting)}</p></div>${qr}${tools}`);
  const closed = !!poll.data?.closed;
  show(`present:${barsSig(poll)}:${poll.data.question}:${closed}:${address}`, `
    <div class="present-main">
      <p class="eyebrow">${closed ? esc(T.closed) : `<span class="live-dot"></span> ${esc(T.live)}`} · <span data-total></span></p>
      <h1 class="present-q">${esc(poll.data.question)}</h1>
      <div data-bars></div>
    </div>${qr}${tools}`, () => paintBars(app, poll));
}

function renderEmbed() {
  const poll = currentPoll();
  if (!poll) return show("embed:none", `<p class="muted embed-empty">${esc(T.no_poll)}</p>`);
  const address = votingAddress(poll);
  show(`embed:${barsSig(poll)}:${poll.data.question}`, `
    <h2 class="embed-q">${esc(poll.data.question)}</h2>
    <div data-bars></div>
    <p class="embed-foot"><span data-total></span> · ${esc(shortAddress(address))}</p>`, () => paintBars(app, poll));
}

// ─── results tab (editors) ──────────────────────────────────────────────────

function renderResults() {
  if (!state.polls.length) return show("results:none", emptyState());
  const poll = pollById(state.resultsPoll) || activePoll() || state.polls[0];
  const base = location.origin + location.pathname;
  const links = {
    vote: votingAddress(poll),
    present: `${base}?present=1${poll.data?.active ? "" : `&poll=${encodeURIComponent(poll.id)}`}`,
    embed: `${base}?poll=${encodeURIComponent(poll.id)}&embed=1`,
  };
  const iframe = `<iframe src="${links.embed}" width="640" height="360" style="border:0" title="Live poll"></iframe>`;
  show(`results:${barsSig(poll)}:${poll.data.question}:${!!poll.data.closed}:${!!poll.data.active}:${state.polls.length}`, `
    <div class="results-head">
      <label class="inline" for="pollPick">Poll</label>
      <select id="pollPick">${state.polls.map((p) => `<option value="${esc(p.id)}" ${p.id === poll.id ? "selected" : ""}>${esc(p.data?.question || "(no question)")}${p.data?.active ? " (active)" : ""}</option>`).join("")}</select>
    </div>
    <section class="card results-card">
      <div class="results-title">
        <h1 class="question">${esc(poll.data.question)}</h1>
        <div class="row">${statusBadges(poll)}<span class="badge" data-total></span></div>
      </div>
      <div data-bars></div>
    </section>
    <section class="card share">
      <h2>Share</h2>
      ${shareRow("Voting address", links.vote)}
      ${shareRow("Presenter view", links.present, true)}
      ${shareRow("Embed in slides", iframe)}
    </section>`, () => paintBars(app, poll));
}

function shareRow(label, value, open = false) {
  return `<div class="share-row"><span class="share-label">${esc(label)}</span><code>${esc(value)}</code>
    <span class="row">${open ? `<a class="btn small" href="${esc(value)}" target="_blank" rel="noopener">Open</a>` : ""}
    <button type="button" class="btn small" data-action="copy" data-text="${esc(value)}">Copy</button></span></div>`;
}

function statusBadges(poll) {
  return [
    poll.data?.active ? `<span class="badge accent">Active</span>` : "",
    poll.data?.closed ? `<span class="badge">Closed</span>` : `<span class="badge ok">Open</span>`,
    poll.data?.multiple ? `<span class="badge">Several answers</span>` : "",
  ].join("");
}

// ─── manage tab (editors): create, edit, close, reset, choose the active poll ─

function renderManage() {
  app.dataset.sig = "";
  if (state.editing) { app.innerHTML = editorHtml(); app.querySelector("#question")?.focus(); return; }
  if (!state.polls.length) { app.innerHTML = emptyState(); return; }
  app.innerHTML = `
    <div class="manage-head"><h1>Polls</h1><button type="button" class="btn primary" data-action="new">+ New poll</button></div>
    <div class="poll-list">${state.polls.map(pollCard).join("")}</div>`;
}

function pollCard(poll) {
  const { total } = tally(poll);
  const id = esc(poll.id);
  return `
    <section class="card poll-card ${poll.data?.active ? "is-active" : ""}">
      <div class="poll-card-main">
        <h2>${esc(poll.data?.question || "(no question)")}</h2>
        <div class="row small">${statusBadges(poll)}<span class="muted">${esc(votesText(total))} · ${optionsOf(poll).length} options</span></div>
      </div>
      <div class="poll-actions">
        ${poll.data?.active ? "" : `<button type="button" class="btn small primary" data-action="activate" data-id="${id}">Make active</button>`}
        <a class="btn small" href="?present=1&poll=${encodeURIComponent(poll.id)}" target="_blank" rel="noopener">Present ↗</a>
        <button type="button" class="btn small" data-action="edit" data-id="${id}">Edit</button>
        <button type="button" class="btn small" data-action="${poll.data?.closed ? "reopen" : "close"}" data-id="${id}">${poll.data?.closed ? "Reopen" : "Close"}</button>
        <button type="button" class="btn small" data-action="reset" data-id="${id}" ${total ? "" : "disabled"}>Reset votes</button>
        <button type="button" class="btn small ghost danger" data-action="delete" data-id="${id}">Delete</button>
      </div>
    </section>`;
}

function editorHtml() {
  const e = state.editing;
  const hasVotes = e.id && tally(pollById(e.id) || { id: e.id, data: {} }).total > 0;
  return `
    <form class="card poll-editor" data-form="poll" novalidate>
      <h1>${e.id ? "Edit poll" : "New poll"}</h1>
      <div class="field"><label for="question">Question</label>
        <input type="text" id="question" maxlength="200" value="${esc(e.question)}" placeholder="What would you like to ask?"></div>
      <fieldset class="field options-edit"><legend>Answers</legend>
        ${e.options.map((o, i) => `
          <div class="option-edit">
            <span class="opt-num">${i + 1}</span>
            <input type="text" maxlength="120" data-opt-index="${i}" value="${esc(o.text)}" aria-label="Answer ${i + 1}" placeholder="Answer ${i + 1}">
            <button type="button" class="btn small ghost" data-action="remove-option" data-index="${i}" aria-label="Remove answer ${i + 1}" ${e.options.length <= 2 ? "disabled" : ""}>✕</button>
          </div>`).join("")}
        <button type="button" class="btn small" data-action="add-option" ${e.options.length >= MAX_OPTIONS ? "disabled" : ""}>+ Add an answer</button>
        ${hasVotes ? `<p class="hint">Changing the wording keeps the votes; votes for a removed answer no longer count.</p>` : ""}
      </fieldset>
      <label class="check"><input type="checkbox" id="multiple" ${e.multiple ? "checked" : ""}> Allow several answers</label>
      <div class="row editor-actions">
        <button type="button" class="btn ghost" data-action="cancel">Cancel</button>
        <span class="spacer"></span>
        <button type="submit" class="btn primary" data-action="save">${e.id ? "Save" : "Create poll"}</button>
      </div>
    </form>`;
}

function newOptionId() { return "o" + Math.random().toString(36).slice(2, 8); }

function startEditing(poll) {
  state.editing = poll
    ? { id: poll.id, question: poll.data?.question || "", options: optionsOf(poll).map((o) => ({ ...o })), multiple: !!poll.data?.multiple }
    : { id: null, question: "", options: [{ id: newOptionId(), text: "" }, { id: newOptionId(), text: "" }], multiple: false };
  if (state.mode !== "manage") setMode("manage", false);
  renderManage();
}

async function savePoll() {
  const e = state.editing;
  const question = e.question.trim();
  const options = e.options.map((o) => ({ id: o.id, text: o.text.trim() })).filter((o) => o.text);
  if (!question) { toast("Please write a question.", "bad"); app.querySelector("#question").focus(); return; }
  if (options.length < 2) { toast("A poll needs at least two answers.", "bad"); return; }
  try {
    if (e.id) {
      await pollsTable.update(e.id, { question, options, multiple: e.multiple });
      toast("Poll saved.");
    } else {
      const first = !activePoll();
      await pollsTable.add({ question, options, multiple: e.multiple, closed: false, active: first, round: 0 });
      toast(first ? "Poll created. It is the active poll now." : "Poll created.");
    }
    state.editing = null;
    await refresh();
  } catch (err) {
    showError(err);
  }
}

async function createSample() {
  const s = raw.sample_poll || {};
  const options = (Array.isArray(s.options) ? s.options : []).slice(0, MAX_OPTIONS).map((text) => ({ id: newOptionId(), text: String(text) }));
  if (!s.question || options.length < 2) { toast("app.config.json has no sample_poll with a question and two answers.", "bad"); return; }
  try {
    await pollsTable.add({ question: String(s.question), options, multiple: !!s.multiple, closed: false, active: true, round: 0 });
    toast("The sample poll is ready and active.");
    await refresh();
  } catch (err) {
    showError(err);
  }
}

// Only one poll is active: switch this one on and the others off.
async function activate(id) {
  try {
    for (const p of state.polls) if (p.data?.active && p.id !== id) await pollsTable.update(p.id, { active: false });
    await pollsTable.update(id, { active: true });
    toast("This is the active poll now. Phones on the voting page switch to it.");
    await refresh();
  } catch (err) {
    showError(err);
  }
}

async function setClosed(id, closed) {
  try {
    await pollsTable.update(id, closed ? { closed: true, closed_at: new Date().toISOString() } : { closed: false, closed_at: null });
    await refresh();
  } catch (err) {
    showError(err);
  }
}

// Removes the poll's votes; the next round lets every browser vote again.
async function removeVotesOf(poll) {
  const mine = state.votes.filter((v) => v.data?.poll === poll.id);
  for (let i = 0; i < mine.length; i += 10) await Promise.all(mine.slice(i, i + 10).map((v) => votesTable.remove(v.id)));
  return mine.length;
}

async function resetVotes(id) {
  const poll = pollById(id);
  if (!poll || !confirm(`Remove all votes of "${poll.data.question}"? Everybody can vote again.`)) return;
  try {
    const n = await removeVotesOf(poll);
    await pollsTable.update(id, { round: roundOf(poll) + 1 });
    toast(`${votesText(n)} removed.`);
    await refresh();
  } catch (err) {
    showError(err);
    refresh();
  }
}

async function deletePoll(id) {
  const poll = pollById(id);
  if (!poll || !confirm(`Delete the poll "${poll.data.question}" and its votes?`)) return;
  try {
    await removeVotesOf(poll);
    await pollsTable.remove(id);
    toast("Poll deleted.");
    await refresh();
  } catch (err) {
    showError(err);
    refresh();
  }
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = Object.assign(document.createElement("textarea"), { value: text });
    document.body.append(area); area.select(); document.execCommand("copy"); area.remove();
  }
  toast("Copied.");
}

// ─── clicks and typing (one listener for the whole page) ────────────────────

function onClick(e) {
  const el = e.target.closest("[data-action]");
  if (!el || el.disabled) return;
  const id = el.dataset.id;
  const actions = {
    pick: () => pick(el),
    vote: () => vote(),
    sample: () => createSample(),
    new: () => startEditing(null),
    edit: () => startEditing(pollById(id)),
    cancel: () => { state.editing = null; renderManage(); },
    save: () => { e.preventDefault(); savePoll(); },
    "add-option": () => { state.editing.options.push({ id: newOptionId(), text: "" }); renderManage(); app.querySelector(`[data-opt-index="${state.editing.options.length - 1}"]`)?.focus(); },
    "remove-option": () => { state.editing.options.splice(Number(el.dataset.index), 1); renderManage(); },
    activate: () => activate(id),
    close: () => setClosed(id, true),
    reopen: () => setClosed(id, false),
    reset: () => resetVotes(id),
    delete: () => deletePoll(id),
    copy: () => copyText(el.dataset.text),
    fullscreen: () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.()),
  };
  actions[el.dataset.action]?.();
}

function onInput(e) {
  const t = e.target;
  if (t.id === "pollPick") { state.resultsPoll = t.value; render(); return; }
  if (!state.editing) return;
  if (t.id === "question") state.editing.question = t.value;
  else if (t.id === "multiple") state.editing.multiple = t.checked;
  else if (t.dataset.optIndex != null) state.editing.options[Number(t.dataset.optIndex)].text = t.value;
}

// Enter in the poll editor saves.
app.addEventListener("submit", (e) => { e.preventDefault(); if (state.editing) savePoll(); });
