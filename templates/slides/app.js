// Slides: a Markdown file (slides.md) shown as a presentation. Arrow keys, overview, full
// screen, a speaker window, charts and live polls, printing one slide per page, and an Edit
// panel with a live preview. The same page is the speaker view (?speaker) and the print view
// (?print-pdf).

import { loadSdk } from "./lib/sdk-loader.js";
import { applyBrand } from "./lib/brand.js";
import { esc, toast, showError, download } from "./lib/ui.js";
import { parseDeck, renderDeck, renderPoll } from "./deck.js";

const $ = (sel) => document.querySelector(sel);
const params = new URLSearchParams(location.search);
const MODE = params.has("speaker") ? "speaker" : params.has("print-pdf") ? "print" : "main";
const LOCAL_DECK = "deck.md";          // a deck opened or edited in this browser (sdk.local)
const LOCAL_META = "deck.json";        // {name} of that deck
const SIZES = { "16:9": { w: 1280, h: 720 }, "4:3": { w: 960, h: 720 } };

// ─── state ──────────────────────────────────────────────────────────────────

const sdk = await loadSdk();
const settings = await sdk.settings();
const brand = applyBrand(settings);
const config = settings.config || {};
const T = config.texts || {};
const t = (key, fallback = "") => T[key] ?? fallback;
if (MODE === "main") aboutFooter(T.about);      // not in the speaker or print view
const deckFile = config.deck || "slides.md";
const votesTable = sdk.table("votes");
const channel = "BroadcastChannel" in window ? new BroadcastChannel(`slides:${location.pathname}`) : null;

let appSource = "";          // the app's own deck
let source = "";             // the Markdown being shown
let localName = "";          // file name when the deck comes from this browser
let deck = { meta: {}, slides: [] };
let index = 0;
let size = SIZES["16:9"];
let canEditApp = false;      // an editor of the app (may save slides.md into it)
let votes = new Map();       // poll id -> [count per option]
let canReadVotes = true;

// (everything starts at the end of this file, once the functions below exist)

// ─── texts ──────────────────────────────────────────────────────────────────

function fillTexts() {
  for (const el of document.querySelectorAll("[data-text]")) {
    const v = T[el.dataset.text];
    if (v) el.textContent = v;
  }
  $("#prev").setAttribute("aria-label", t("previous", "Previous slide"));
  $("#next").setAttribute("aria-label", t("next", "Next slide"));
  $("#btn-more").setAttribute("aria-label", t("more", "More"));
  $("#e-close").setAttribute("aria-label", t("close", "Close"));
}

// ─── loading the deck ───────────────────────────────────────────────────────

async function loadSources() {
  try { appSource = await sdk.files.read(deckFile); }
  catch (err) { appSource = `# ${t("deck_missing", "The deck file could not be loaded.")}\n\n${deckFile}`; console.warn(err); }
  source = appSource;
  try {
    const local = await sdk.local.file(LOCAL_DECK);
    if (local) {
      source = await local.text();
      const meta = await sdk.local.file(LOCAL_META);
      localName = meta ? (JSON.parse(await meta.text()).name || LOCAL_DECK) : LOCAL_DECK;
    }
  } catch (err) { console.warn(err); }
}

/** Parse and render the current source, then show it. */
function rebuild({ keepIndex = true } = {}) {
  const parsed = parseDeck(source);
  size = SIZES[parsed.meta.aspect] || SIZES[config.aspect] || SIZES["16:9"];
  deck = { meta: parsed.meta, slides: renderDeck(parsed, T, size.w) };
  const theme = ["light", "dark", "brand"].includes(parsed.meta.theme) ? parsed.meta.theme : (config.theme || "light");
  const root = document.documentElement;
  root.dataset.deckTheme = theme;
  root.dataset.transition = config.transition || "slide";
  root.style.setProperty("--slide-w", `${size.w}px`);
  root.style.setProperty("--slide-h", `${size.h}px`);
  root.style.setProperty("--ratio", String(size.w / size.h));
  setPageSize();
  const title = deckTitle();
  $("#deck-title").textContent = title && title !== brand.name ? title : "";
  document.title = title || config.title || brand.name;
  if (!keepIndex) index = 0;
  index = Math.min(index, Math.max(deck.slides.length - 1, 0));
  if (MODE === "speaker") renderSpeaker();
  else renderMain();
  showLocalState();
}

const deckTitle = () => deck.meta.title || config.title || brand.name;

// ─── slides to HTML ─────────────────────────────────────────────────────────

/** One slide. Its HTML comes from markdown-it with raw HTML switched off, so it is safe. */
function slideHtml(s, i) {
  const total = deck.slides.length;
  const footText = [deckTitle(), deck.meta.author].filter(Boolean).map(esc).join(" · ");
  const footer = config.show_footer !== false && !["title", "image"].includes(s.layout)
    ? `<footer class="slide-foot"><span>${footText}</span><span>${i + 1} / ${total}</span></footer>` : "";
  const logo = s.layout === "title" && brand.logo ? `<img class="slide-logo" src="${esc(brand.logo)}" alt="${esc(brand.name)}">` : "";
  const sectionNo = s.layout === "section"
    ? `<div class="section-no" aria-hidden="true">${String(deck.slides.slice(0, i + 1).filter((x) => x.layout === "section").length).padStart(2, "0")}</div>` : "";
  return `<section class="slide layout-${s.layout}" data-index="${i}" aria-roledescription="slide" aria-label="${esc(`${t("slide", "Slide")} ${i + 1} ${t("of", "of")} ${total}`)}">
    ${sectionNo}<div class="slide-inner">${logo}${s.html}</div>${footer}
  </section>`;
}

/** After slides are in the page: QR codes and poll results. */
function hydrate(container) {
  for (const el of container.querySelectorAll("[data-qr]")) {
    const slide = el.closest(".slide");
    if (!slide || config.show_qr === false) { el.closest(".poll-qr")?.remove(); continue; }
    el.innerHTML = qrSvg(deckUrl(Number(slide.dataset.index)));
  }
  updatePolls();
}

/** Scale a box of slides (design size) to fit its frame. */
function fit(frame, inner, pad = 0) {
  if (!frame || !inner) return;
  const s = Math.min((frame.clientWidth - pad * 2) / size.w, (frame.clientHeight - pad * 2) / size.h) || 0.1;
  inner.style.transform = `translate(-50%, -50%) scale(${s})`;
}

function setPageSize() {
  let style = document.getElementById("page-size");
  if (!style) { style = Object.assign(document.createElement("style"), { id: "page-size" }); document.head.append(style); }
  style.textContent = `@page { size: ${size.w}px ${size.h}px; margin: 0; }`;
}

// ─── the main view ──────────────────────────────────────────────────────────

function renderMain() {
  const box = $("#slides");
  box.innerHTML = deck.slides.map(slideHtml).join("");
  hydrate(box);
  refit();
  if (!$("#overview").hidden) renderOverview();
  go(index, { broadcast: false });
}

/** Show slide i. */
function go(i, { broadcast = true } = {}) {
  const n = deck.slides.length;
  index = Math.max(0, Math.min(i, n - 1));
  if (MODE === "speaker") { renderSpeaker(); if (broadcast) post({ type: "go", index }); return; }
  for (const el of document.querySelectorAll("#slides > .slide")) {
    const k = Number(el.dataset.index);
    el.classList.toggle("present", k === index);
    el.classList.toggle("past", k < index);
    el.classList.toggle("future", k > index);
    el.inert = k !== index;
  }
  $("#progress-bar").style.width = `${n > 1 ? (index / (n - 1)) * 100 : 100}%`;
  $("#counter").textContent = n ? `${index + 1} / ${n}` : "";
  $("#prev").disabled = index === 0;
  $("#next").disabled = index >= n - 1;
  if (MODE === "main" && n) history.replaceState(null, "", `#${index + 1}`);
  for (const th of document.querySelectorAll(".thumb")) th.classList.toggle("current", Number(th.dataset.index) === index);
  renderAudience();
  if (broadcast) post({ type: "go", index });
  if (currentHasPoll()) refreshVotes();
}

const next = () => go(index + 1);
const prev = () => go(index - 1);
const currentHasPoll = () => !!deck.slides[index]?.polls.length;

/** The address of slide i, for the QR code. */
function deckUrl(i) {
  const u = new URL(location.href);
  u.searchParams.delete("speaker");
  u.searchParams.delete("print-pdf");
  u.hash = `#${i + 1}`;
  return u.toString();
}

function indexFromHash() {
  const m = location.hash.match(/^#(\d+)$/);
  return m ? Number(m[1]) - 1 : 0;
}

// ─── keys, swipes and buttons ───────────────────────────────────────────────

function setupControls() {
  document.addEventListener("keydown", onKey);
  $("#prev").addEventListener("click", prev);
  $("#next").addEventListener("click", next);
  $("#btn-overview").addEventListener("click", toggleOverview);
  $("#btn-speaker").addEventListener("click", openSpeaker);
  $("#m-speaker").addEventListener("click", () => { closeMenu(); openSpeaker(); });
  $("#btn-present").addEventListener("click", togglePresent);
  $("#btn-edit").addEventListener("click", () => toggleEditor());
  $("#btn-more").addEventListener("click", (e) => { e.stopPropagation(); toggleMenu(); });
  document.addEventListener("click", (e) => { if (!e.target.closest(".menu-wrap")) closeMenu(); });
  $("#m-download").addEventListener("click", () => { closeMenu(); downloadDeck(); });
  $("#m-open").addEventListener("click", () => { closeMenu(); openFile(); });
  $("#m-print").addEventListener("click", () => { closeMenu(); window.print(); });
  $("#m-revert").addEventListener("click", () => { closeMenu(); useAppDeck(); });
  $("#m-keys").addEventListener("click", () => { closeMenu(); $("#keys").hidden = false; $("#keys-close").focus(); });
  $("#local-chip").addEventListener("click", (e) => { e.stopPropagation(); toggleMenu(); });
  $("#keys-close").addEventListener("click", () => { $("#keys").hidden = true; });
  $("#keys").addEventListener("click", (e) => { if (e.target.id === "keys") $("#keys").hidden = true; });
  $("#overview-grid").addEventListener("click", (e) => {
    const th = e.target.closest(".thumb");
    if (th) { go(Number(th.dataset.index)); toggleOverview(false); }
  });
  $("#overview").addEventListener("click", (e) => { if (e.target.id === "overview") toggleOverview(false); });
  window.addEventListener("hashchange", () => { if (indexFromHash() !== index) go(indexFromHash()); });
  window.addEventListener("resize", refit);
  document.addEventListener("fullscreenchange", () => {
    document.documentElement.classList.toggle("presenting", !!document.fullscreenElement);
    requestAnimationFrame(refit);
  });
  setupSwipe($("#viewport"));
}

function onKey(e) {
  if (e.target.closest("input, textarea, select, [contenteditable=true]") || e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key;
  if (k === "Escape") { closeOverlays(); return; }
  if (!$("#keys").hidden) return;
  const forward = ["ArrowRight", "ArrowDown", "PageDown", "n"].includes(k) || (k === " " && !e.shiftKey);
  const back = ["ArrowLeft", "ArrowUp", "PageUp", "p"].includes(k) || (k === " " && e.shiftKey);
  if (forward) { e.preventDefault(); next(); }
  else if (back) { e.preventDefault(); prev(); }
  else if (k === "Home") { e.preventDefault(); go(0); }
  else if (k === "End") { e.preventDefault(); go(deck.slides.length - 1); }
  else if (MODE === "speaker") return;
  else if (k === "Enter" && !$("#overview").hidden) { e.preventDefault(); toggleOverview(false); }
  else if (k === "o") toggleOverview();
  else if (k === "f") togglePresent();
  else if (k === "s") openSpeaker();
  else if (k === "e") { e.preventDefault(); toggleEditor(); }
  else if (k === "?") { $("#keys").hidden = false; }
}

function closeOverlays() {
  if (!$("#keys").hidden) { $("#keys").hidden = true; return; }
  if (!$("#overview").hidden) { toggleOverview(false); return; }
  closeMenu();
  if (document.documentElement.classList.contains("presenting") && !document.fullscreenElement) {
    document.documentElement.classList.remove("presenting");
    refit();
  }
}

function setupSwipe(el) {
  let x0 = null, y0 = null;
  el.addEventListener("touchstart", (e) => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });
  el.addEventListener("touchend", (e) => {
    if (x0 == null) return;
    const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0;
    if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.3) (dx < 0 ? next : prev)();
    x0 = null;
  }, { passive: true });
}

function toggleMenu() {
  const menu = $("#menu");
  menu.hidden = !menu.hidden;
  $("#btn-more").setAttribute("aria-expanded", String(!menu.hidden));
  if (!menu.hidden) menu.querySelector("button:not([hidden])")?.focus();
}
function closeMenu() { $("#menu").hidden = true; $("#btn-more").setAttribute("aria-expanded", "false"); }

/** The space around the slide in the normal view (none while presenting or printing). */
function stagePad() {
  if (document.documentElement.classList.contains("presenting") || MODE === "print") return 0;
  return window.innerWidth < 700 ? 10 : 28;
}

function refit() {
  if (MODE === "print") { $("#slides").style.transform = ""; return; }
  fit($("#viewport"), $("#slides"), stagePad());
  if (!$("#overview").hidden) fitThumbs();
  if (MODE === "speaker") { fit($("#sp-current"), $("#sp-current .slides")); fit($("#sp-next"), $("#sp-next .slides")); }
}

/** Full screen (f); where the browser has none, the page simply hides its controls. */
async function togglePresent() {
  const root = document.documentElement;
  if (document.fullscreenElement) { await document.exitFullscreen(); return; }
  try { await root.requestFullscreen(); }
  catch { root.classList.toggle("presenting"); refit(); }
}

// ─── overview (o) ───────────────────────────────────────────────────────────

function toggleOverview(force) {
  const box = $("#overview");
  const show = force ?? box.hidden;
  box.hidden = !show;
  if (show) { renderOverview(); box.querySelector(".thumb.current")?.scrollIntoView({ block: "center" }); box.querySelector(".thumb.current")?.focus(); }
}

function renderOverview() {
  $("#overview-grid").innerHTML = deck.slides.map((s, i) => `
    <div class="thumb${i === index ? " current" : ""}" data-index="${i}" role="button" tabindex="0" aria-label="${esc(`${i + 1}. ${s.title}`)}">
      <div class="thumb-frame"><div class="slides" inert>${slideHtml(s, i).replace('class="slide ', 'class="slide present ')}</div></div>
      <div class="thumb-caption"><b>${i + 1}</b> ${esc(s.title)}</div>
    </div>`).join("");
  hydrate($("#overview-grid"));
  fitThumbs();
  for (const th of document.querySelectorAll(".thumb")) {
    th.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); go(Number(th.dataset.index)); toggleOverview(false); } });
  }
}

function fitThumbs() {
  for (const frame of document.querySelectorAll(".thumb-frame")) fit(frame, frame.firstElementChild);
}

// ─── speaker view (s) ───────────────────────────────────────────────────────

function openSpeaker() {
  const u = new URL(location.href);
  u.searchParams.set("speaker", "1");
  u.hash = `#${index + 1}`;
  const w = window.open(u.toString(), "slides-speaker", "popup,width=1200,height=760");
  if (!w) toast(t("popup_blocked", "Your browser blocked the speaker window."), "bad");
}

function post(msg) { try { channel?.postMessage(msg); } catch { /* window closed */ } }

function setupChannel() {
  if (!channel) return;
  channel.onmessage = ({ data }) => {
    if (!data || typeof data !== "object") return;
    if (data.type === "go" && Number.isInteger(data.index) && data.index !== index) go(data.index, { broadcast: false });
    if (MODE === "main" && data.type === "hello") post({ type: "deck", text: source, index });
    if (MODE === "speaker" && data.type === "deck" && typeof data.text === "string") {
      if (data.text !== source) { source = data.text; index = data.index ?? index; rebuild(); }
      else go(data.index ?? index, { broadcast: false });
    }
  };
}

let timer = { start: Date.now(), paused: 0, running: true };

function setupSpeaker() {
  document.body.classList.add("speaker-mode");
  $("#speaker").hidden = false;
  $("#sp-toggle").addEventListener("click", () => {
    if (timer.running) { timer.paused = Date.now() - timer.start; timer.running = false; }
    else { timer.start = Date.now() - timer.paused; timer.running = true; }
    $("#sp-toggle").textContent = timer.running ? t("timer_pause", "Pause") : t("timer_start", "Start");
  });
  $("#sp-reset").addEventListener("click", () => { timer.start = Date.now(); timer.paused = 0; });
  const tick = () => {
    const ms = timer.running ? Date.now() - timer.start : timer.paused;
    const s = Math.floor(ms / 1000);
    const hh = Math.floor(s / 3600);
    $("#sp-timer").textContent = `${hh ? `${hh}:` : ""}${String(Math.floor(s / 60) % 60).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
    $("#sp-clock").textContent = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  };
  tick();
  setInterval(tick, 500);
  $("#sp-current").parentElement.addEventListener("click", (e) => { if (!e.target.closest(".poll, a")) next(); });
  document.addEventListener("keydown", onKey);
  window.addEventListener("resize", refit);
  setupSwipe($("#speaker"));
  post({ type: "hello" });
}

function renderSpeaker() {
  const n = deck.slides.length;
  const cur = deck.slides[index];
  const nxt = deck.slides[index + 1];
  $("#sp-current").innerHTML = cur ? `<div class="slides">${slideHtml(cur, index).replace('class="slide ', 'class="slide present ')}</div>` : "";
  $("#sp-next").innerHTML = nxt
    ? `<div class="slides" inert>${slideHtml(nxt, index + 1).replace('class="slide ', 'class="slide present ')}</div>`
    : `<div class="sp-end">${esc(t("end_of_deck", "End of the deck"))}</div>`;
  $("#sp-notes").innerHTML = cur?.notesHtml || `<p class="faint">${esc(t("no_notes", "No notes for this slide."))}</p>`;
  $("#sp-count").textContent = `${index + 1} / ${n}`;
  hydrate($("#speaker"));
  refit();
  if (currentHasPoll()) refreshVotes();
}

// ─── polls ──────────────────────────────────────────────────────────────────

const votedKey = (id) => `slides-vote:${location.pathname}:${id}`;
function myVote(id) { try { const v = localStorage.getItem(votedKey(id)); return v == null ? null : Number(v); } catch { return null; } }

/** All votes from the shared table, counted per poll. */
let loading = null;
async function refreshVotes() {
  if (loading || !canReadVotes) return loading;
  loading = (async () => {
    try {
      const counts = new Map();
      let after = null, pages = 0;
      do {
        const page = await votesTable.list({ limit: 100, after, order: "old" });
        for (const r of page.rows) {
          const { poll, option } = r.data || {};
          if (typeof poll !== "string" || !Number.isInteger(option) || option < 0 || option > 50) continue;
          const arr = counts.get(poll) || [];
          arr[option] = (arr[option] || 0) + 1;
          counts.set(poll, arr);
        }
        after = page.next;
      } while (after && ++pages < 100);
      votes = counts;
      updatePolls();
    } catch (err) {
      if (err?.status === 403) canReadVotes = false;
      else console.warn(err);
    } finally {
      loading = null;
    }
  })();
  return loading;
}

/** Paint the result bars of every poll on the page. */
function updatePolls() {
  for (const el of document.querySelectorAll(".poll[data-poll]")) {
    const id = el.dataset.poll;
    const counts = votes.get(id) || [];
    const buttons = el.querySelectorAll(".poll-opt");
    const total = [...buttons].reduce((s, _, i) => s + (counts[i] || 0), 0);
    const mine = myVote(id);
    buttons.forEach((b, i) => {
      const c = counts[i] || 0;
      const pct = total ? Math.round((c / total) * 100) : 0;
      b.querySelector(".poll-bar").style.width = `${pct}%`;
      b.querySelector(".poll-count b").textContent = String(c);
      b.querySelector(".poll-count small").textContent = `${pct}%`;
      b.classList.toggle("chosen", mine === i);
      b.setAttribute("aria-pressed", String(mine === i));
    });
    el.classList.toggle("voted", mine != null);
    el.querySelector("[data-total]").textContent = String(total);
    el.querySelector("[data-word]").textContent = total === 1 ? t("vote_one", "vote") : t("votes", "votes");
    el.querySelector(".poll-mine").hidden = mine == null;
  }
}

async function vote(id, option, label) {
  if (myVote(id) != null) { toast(t("already_voted", "You have already voted on this question.")); return; }
  try {
    const row = await votesTable.add({ poll: id, option, label: label.slice(0, 200) });
    try { localStorage.setItem(votedKey(id), String(option)); } catch { /* storage off: the vote still counts */ }
    const arr = votes.get(id) || [];
    arr[option] = (arr[option] || 0) + 1;
    votes.set(id, arr);
    updatePolls();
    if (row?.queued) { toast(t("vote_queued", "You are offline: your vote is saved and counted as soon as there is a connection.")); return; }
    toast(t("thanks_for_voting", "Thanks for voting!"));
    refreshVotes();
  } catch (err) { showError(err); }
}

function setupPolls() {
  document.addEventListener("click", (e) => {
    const btn = e.target.closest(".poll-opt");
    if (!btn || btn.closest("[inert]")) return;
    const poll = btn.closest(".poll[data-poll]");
    vote(poll.dataset.poll, Number(btn.dataset.opt), btn.querySelector(".poll-label").textContent.trim());
  });
  const every = Math.max(2, Number(config.poll_refresh_seconds) || 4) * 1000;
  setInterval(() => { if (document.visibilityState === "visible" && currentHasPoll()) refreshVotes(); }, every);
}

/** On a phone the slide is small: the poll of the current slide is repeated below it. */
function renderAudience() {
  const box = $("#audience");
  const polls = deck.slides[index]?.polls || [];
  box.hidden = !polls.length;
  box.innerHTML = polls.map((p) => renderPoll(p, T)).join("");
  box.querySelectorAll(".poll-qr").forEach((q) => q.remove());
  updatePolls();
}

/** A QR code as SVG (black on white, so every phone camera reads it). */
function qrSvg(text) {
  try {
    const qr = window.qrcode(0, "M");
    qr.addData(text);
    qr.make();
    const n = qr.getModuleCount();
    let d = "";
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + 2} ${r + 2}h1v1h-1z`;
    return `<svg viewBox="0 0 ${n + 4} ${n + 4}" shape-rendering="crispEdges" role="img" aria-label="QR"><rect width="${n + 4}" height="${n + 4}" fill="#fff"/><path d="${d}" fill="#111"/></svg>`;
  } catch {
    return "";
  }
}

// ─── editing ────────────────────────────────────────────────────────────────

function setupEditor() {
  const area = $("#source");
  let timerId = null;
  area.addEventListener("input", () => {
    clearTimeout(timerId);
    timerId = setTimeout(() => {
      source = area.value;
      if (!localName) localName = deckFile;
      rebuild();
      followCaret();
      keepLocal();
      post({ type: "deck", text: source, index });
    }, 200);
  });
  for (const ev of ["click", "keyup"]) area.addEventListener(ev, followCaret);
  $("#e-close").addEventListener("click", () => toggleEditor(false));
  $("#e-download").addEventListener("click", downloadDeck);
  $("#e-open").addEventListener("click", openFile);
  $("#e-save").addEventListener("click", saveToApp);
}

function toggleEditor(force) {
  const panel = $("#editor");
  const show = force ?? panel.hidden;
  panel.hidden = !show;
  document.body.classList.toggle("editing", show);
  $("#btn-edit").setAttribute("aria-pressed", String(show));
  $("#e-save").hidden = !canEditApp;
  if (show) {
    $("#source").value = source;
    $("#e-status").textContent = "";
    const start = deck.slides[index]?.start ?? 0;
    const pos = source.split("\n").slice(0, start).join("\n").length + (start ? 1 : 0);
    const area = $("#source");
    area.focus();
    area.setSelectionRange(pos, pos);
    area.scrollTop = Math.max(0, (start / Math.max(source.split("\n").length, 1)) * area.scrollHeight - 24);
  }
  requestAnimationFrame(refit);
}

/** While typing, show the slide the cursor is in. */
function followCaret() {
  const area = $("#source");
  const line = area.value.slice(0, area.selectionStart).split("\n").length - 1;
  let at = 0;
  deck.slides.forEach((s, i) => { if (s.start <= line) at = i; });
  if (at !== index) go(at);
}

let keepTimer = null;
function keepLocal() {
  clearTimeout(keepTimer);
  keepTimer = setTimeout(async () => {
    try {
      await sdk.local.save(LOCAL_DECK, source);
      await sdk.local.save(LOCAL_META, JSON.stringify({ name: localName || deckFile }));
      $("#e-status").textContent = t("kept_local", "Your changes are kept in this browser.");
    } catch (err) { showError(err); }
  }, 400);
}

async function saveToApp() {
  const btn = $("#e-save");
  btn.disabled = true;
  try {
    await sdk.files.write(deckFile, source);
    appSource = source;
    await forgetLocal();
    $("#e-status").textContent = t("saved_to_app", "Saved into the app.");
    toast(t("saved_to_app", "Saved into the app."));
  } catch (err) {
    const why = String(err?.message || err).replace(/[.\s]+$/, "");
    const msg = `${t("save_failed", "Couldn't save into the app")}: ${why}. ${t("kept_local", "Your changes are kept in this browser.")}`;
    $("#e-status").textContent = msg;
    toast(msg, "bad");
    await sdk.local.save(LOCAL_DECK, source).catch(() => {});
  } finally {
    btn.disabled = false;
  }
}

function downloadDeck() {
  const name = (localName && localName !== LOCAL_DECK ? localName : deckFile).replace(/^.*\//, "");
  download(/\.(md|markdown|txt)$/i.test(name) ? name : `${name}.md`, source, "text/markdown");
}

async function openFile() {
  try {
    const picked = await sdk.local.pick({ accept: ".md,.markdown,.txt,text/markdown,text/plain" });
    if (!picked.length) return;
    const name = picked[0].name;
    const file = await sdk.local.file(name);
    if (!file) return;
    source = await file.text();
    localName = name;
    await sdk.local.save(LOCAL_DECK, source);
    await sdk.local.save(LOCAL_META, JSON.stringify({ name }));
    if (name !== LOCAL_DECK && name !== LOCAL_META) await sdk.local.remove(name);
    index = 0;
    rebuild({ keepIndex: false });
    if (!$("#editor").hidden) $("#source").value = source;
    post({ type: "deck", text: source, index });
    toast(`${t("opened", "Opened")}: ${name}`);
  } catch (err) { showError(err); }
}

async function forgetLocal() {
  localName = "";
  await sdk.local.remove(LOCAL_DECK).catch(() => {});
  await sdk.local.remove(LOCAL_META).catch(() => {});
  showLocalState();
}

async function useAppDeck() {
  await forgetLocal();
  source = appSource;
  rebuild();
  if (!$("#editor").hidden) $("#source").value = source;
  post({ type: "deck", text: source, index });
  toast(t("using_app_deck", "Back to the app's deck."));
}

function showLocalState() {
  const local = !!localName && source !== appSource;
  const chip = $("#local-chip");
  chip.hidden = !local;
  chip.textContent = local ? `${t("local_copy", "Your copy")}${localName && localName !== deckFile && localName !== LOCAL_DECK ? `: ${localName}` : ""}` : "";
  chip.title = t("local_copy_title", "");
  $("#m-revert").hidden = !local;
}

// ─── print view (?print-pdf) ────────────────────────────────────────────────

function setupPrint() {
  document.documentElement.classList.add("print-mode");
  $("#print-bar").hidden = false;
  $("#print-now").addEventListener("click", () => window.print());
  const back = new URL(location.href);
  back.searchParams.delete("print-pdf");
  $("#print-back").href = back.toString();
}

// ─── go ─────────────────────────────────────────────────────────────────────

fillTexts();
await loadSources();
try {
  const info = await votesTable.info();
  canEditApp = !!(info.can.read && info.can.change);
  canReadVotes = !!info.can.read;
} catch (err) { console.warn(err); canReadVotes = false; }
index = indexFromHash();
setupChannel();
setupPolls();
if (MODE === "speaker") setupSpeaker();
else { setupControls(); setupEditor(); }
if (MODE === "print") setupPrint();
rebuild();
if (MODE !== "speaker") post({ type: "deck", text: source, index });
if (deck.slides.some((s) => s.polls.length)) refreshVotes();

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
