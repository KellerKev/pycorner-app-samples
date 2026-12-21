// Event registration: a sign-up form with a seat limit and a waitlist, an "Add to calendar" file,
// and an "Attendees" view for the people who may edit the app (search, check-in, CSV export,
// moving people up from the waitlist). Everything a non-programmer changes is in app.config.json;
// the number of seats is the "limit" of the attendees table in tables.json.

import { loadSdk } from "./lib/sdk-loader.js";
import { applyBrand } from "./lib/brand.js";
import { esc, toast, showError, formatDate, download, toCsv } from "./lib/ui.js";

const app = document.getElementById("app");
const modeSwitch = document.getElementById("modeSwitch");

// ─── defaults (used when app.config.json leaves something out) ─────────────

const DEFAULT_TEXTS = {
  form: "Registration", attendees: "Attendees", register_title: "Register", register: "Register",
  join_waitlist: "Join the waitlist", sending: "Sending…", seats_left: "{n} seats left", one_seat_left: "1 seat left",
  full_badge: "Fully booked", full_text: "All seats are taken. Join the waitlist and we will let you know when a seat becomes free.",
  became_full: "The last seat was just taken. Would you like to join the waitlist instead?",
  closed: "Registration is closed.", required: "Please fill this in.", required_check: "Please tick this box to continue.",
  invalid_email: "Please enter a valid e-mail address.", send_failed: "Your registration could not be sent. Please try again.",
  done_title: "You are registered, {name}!", done_text: "We look forward to seeing you.",
  waitlist_title: "You are on the waitlist, {name}", waitlist_text: "We will e-mail you as soon as a seat becomes free.",
  add_to_calendar: "Add to calendar", register_another: "Register someone else",
  when: "When", where: "Where", organiser: "Organiser",
};
const FIELD_TYPES = ["text", "email", "tel", "longtext", "select", "checkbox"];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const CALENDAR_ICON = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>`;

function readConfig(raw) {
  const fields = (Array.isArray(raw.fields) ? raw.fields : []).map((f, i) => ({
    name: String(f.name || `field${i + 1}`),
    label: String(f.label || f.name || `Field ${i + 1}`),
    type: FIELD_TYPES.includes(f.type) ? f.type : "text",
    required: f.required === true,
    help: String(f.help || ""),
    text: String(f.text || ""),
    autocomplete: String(f.autocomplete || ""),
    options: Array.isArray(f.options) ? f.options.map(String) : [],
  }));
  return {
    event: { title: raw.title || "Event", start: "", end: "", timezone: "", place: "", description: "", organiser: "", organiser_email: "", ...(raw.event || {}) },
    showSeatsLeft: raw.show_seats_left !== false,
    texts: { ...DEFAULT_TEXTS, ...(raw.texts || {}) },
    fields,
  };
}

// ─── start ──────────────────────────────────────────────────────────────────

const sdk = await loadSdk();
const settings = await sdk.settings();
applyBrand(settings);
const config = readConfig(settings.config || {});
const T = config.texts;
aboutFooter(T.about);
const E = config.event;
const attendees = sdk.table("attendees");
const waitlist = sdk.table("waitlist");

const nameField = config.fields.find((f) => f.name === "name") || config.fields.find((f) => f.type === "text");
const emailField = config.fields.find((f) => f.type === "email");
const when = eventTimes();

const state = {
  mode: "form",              // "form" | "attendees"
  values: {}, errors: {},
  seats: null,               // attendees.info()
  waitlistMode: false,       // the form adds to the waitlist
  becameFull: false,         // the last seat went while this person was typing
  sending: false, sendError: "",
  done: null,                // {kind: "attendee" | "waitlist", row}
  people: [], waiting: [],   // the attendees view
  tab: "attendees", search: "",
};

let editor = false;
try {
  const info = await attendees.info();
  editor = !!(info.can.read && info.can.change);
} catch (err) {
  showError(err);
}

if (editor) {
  modeSwitch.hidden = false;
  modeSwitch.querySelector('[data-mode="form"]').textContent = T.form;
  modeSwitch.querySelector('[data-mode="attendees"]').textContent = T.attendees;
  modeSwitch.addEventListener("click", (e) => {
    const b = e.target.closest("[data-mode]");
    if (b) setMode(b.dataset.mode);
  });
  if (location.hash === "#attendees") state.mode = "attendees";
}
setMode(state.mode);

function setMode(mode) {
  state.mode = editor && mode === "attendees" ? "attendees" : "form";
  for (const b of modeSwitch.querySelectorAll("[data-mode]")) b.setAttribute("aria-pressed", String(b.dataset.mode === state.mode));
  history.replaceState(null, "", state.mode === "attendees" ? "#attendees" : location.pathname + location.search);
  if (state.mode === "attendees") loadPeople(); else loadSeats();
}

function fill(text, values) { return String(text).replace(/\{(\w+)\}/g, (_, k) => values[k] ?? ""); }
function paragraphs(text) { return String(text || "").split(/\n+/).filter(Boolean).map((p) => `<p>${esc(p)}</p>`).join(""); }

// ─── event times ────────────────────────────────────────────────────────────
// "start" and "end" are written as local times of the event ("2027-03-18 18:00") in "timezone"
// (like "Europe/Amsterdam"). A time with its own offset ("…T18:00:00+01:00" or "…Z") also works.

function eventTimes() {
  const tz = validZone(E.timezone);
  const start = parseEventTime(E.start, tz);
  let end = parseEventTime(E.end, tz);
  if (start && (!end || end <= start)) end = new Date(start.getTime() + 60 * 60 * 1000);
  return { start, end, tz };
}

function validZone(tz) {
  if (!tz) return undefined;
  try { new Intl.DateTimeFormat("en", { timeZone: tz }); return tz; } catch { return undefined; }
}

function parseEventTime(text, tz) {
  if (!text) return null;
  const s = String(text).trim();
  if (/(Z|[+-]\d\d:?\d\d)$/i.test(s)) { const d = new Date(s); return isNaN(d) ? null : d; }
  const m = s.match(/^(\d{4})-(\d\d)-(\d\d)(?:[ T](\d\d):(\d\d))?/);
  if (!m) return null;
  const [y, mo, d, h = 0, mi = 0] = m.slice(1).map((x) => Number(x || 0));
  if (!tz) return new Date(y, mo - 1, d, h, mi);
  // The wall-clock time in the zone: start from UTC and correct by the zone's offset (twice, for DST edges).
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  let utc = wall;
  for (let i = 0; i < 2; i++) utc = wall - zoneOffset(utc, tz);
  return new Date(utc);
}

function zoneOffset(utcMs, tz) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(new Date(utcMs)).map((p) => [p.type, p.value]));
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour % 24, +parts.minute, +parts.second);
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

function fmt(date, options) {
  return new Intl.DateTimeFormat(undefined, { ...options, timeZone: when.tz }).format(date);
}

function whenText() {
  if (!when.start) return "";
  const day = { weekday: "long", day: "numeric", month: "long", year: "numeric" };
  const time = { hour: "2-digit", minute: "2-digit" };
  const sameDay = fmt(when.start, day) === fmt(when.end, day);
  const zone = when.tz ? ` (${fmt(when.end, { timeZoneName: "short" }).split(" ").pop()})` : "";
  return sameDay
    ? { day: fmt(when.start, day), time: `${fmt(when.start, time)} – ${fmt(when.end, time)}${zone}` }
    : { day: `${fmt(when.start, day)} ${fmt(when.start, time)}`, time: `until ${fmt(when.end, day)} ${fmt(when.end, time)}${zone}` };
}

// ─── the "Add to calendar" file (iCalendar, RFC 5545) ───────────────────────

function icsText(value) {
  return String(value ?? "").replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
}
function icsTime(date) {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");   // 20270318T170000Z (UTC)
}
// Lines longer than 75 bytes are folded: CRLF plus one space, never inside a character.
function icsFold(line) {
  const enc = new TextEncoder();
  const parts = [];
  let current = "", bytes = 0;
  for (const ch of line) {
    const size = enc.encode(ch).length;
    if (bytes + size > (parts.length ? 74 : 75)) { parts.push(current); current = ""; bytes = 0; }
    current += ch; bytes += size;
  }
  parts.push(current);
  return parts.join("\r\n ");
}

function buildIcs(uid) {
  const organiser = E.organiser_email && EMAIL_RE.test(E.organiser_email)
    ? `ORGANIZER;CN="${String(E.organiser || E.organiser_email).replace(/["\r\n]/g, "")}":mailto:${E.organiser_email}` : null;
  const description = [E.description, E.organiser ? `${T.organiser}: ${E.organiser}` : ""].filter(Boolean).join("\n\n");
  const lines = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Event registration template//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${String(uid).replace(/[^\w.-]/g, "")}@event-registration`,
    `DTSTAMP:${icsTime(new Date())}`,
    `DTSTART:${icsTime(when.start)}`,
    `DTEND:${icsTime(when.end)}`,
    `SUMMARY:${icsText(E.title)}`,
    E.place ? `LOCATION:${icsText(E.place)}` : null,
    description ? `DESCRIPTION:${icsText(description)}` : null,
    organiser,
    /^https?:/.test(location.href) ? `URL:${location.origin}${location.pathname}` : null,
    "END:VEVENT", "END:VCALENDAR",
  ].filter(Boolean);
  return lines.map(icsFold).join("\r\n") + "\r\n";
}

function downloadIcs(uid) {
  const slug = String(E.title).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "event";
  download(`${slug}.ics`, buildIcs(uid), "text/calendar;charset=utf-8");
}

// ─── the registration page ──────────────────────────────────────────────────

async function loadSeats() {
  try {
    state.seats = await attendees.info();
    state.waitlistMode = !!state.seats.full;
  } catch (err) {
    state.seats = null;
    showError(err);
  }
  renderForm();
}

function eventCard() {
  const w = whenText();
  const month = when.start ? fmt(when.start, { month: "short" }) : "";
  const day = when.start ? fmt(when.start, { day: "numeric" }) : "";
  return `
    <section class="card event">
      ${when.start ? `<div class="date-tile" aria-hidden="true"><span>${esc(month)}</span><b>${esc(day)}</b></div>` : ""}
      <h1>${esc(E.title)}</h1>
      <dl class="facts">
        ${w ? `<div><dt>${esc(T.when)}</dt><dd>${esc(w.day)}<br><span class="muted">${esc(w.time)}</span></dd></div>` : ""}
        ${E.place ? `<div><dt>${esc(T.where)}</dt><dd>${esc(E.place)}</dd></div>` : ""}
        ${E.organiser ? `<div><dt>${esc(T.organiser)}</dt><dd>${esc(E.organiser)}</dd></div>` : ""}
      </dl>
      <div class="description">${paragraphs(E.description)}</div>
    </section>`;
}

function seatsBadge() {
  const s = state.seats;
  if (!s || s.limit == null || !config.showSeatsLeft) return "";
  const left = Math.max(0, s.limit - s.count);
  if (left === 0) return `<span class="badge warn">${esc(T.full_badge)}</span>`;
  const tone = left <= Math.max(3, Math.round(s.limit * 0.1)) ? "warn" : "ok";
  return `<span class="badge ${tone}">${esc(left === 1 ? T.one_seat_left : fill(T.seats_left, { n: left }))}</span>`;
}

function renderForm() {
  app.className = "container";
  if (state.done) return renderDone();
  const closed = !state.seats || !state.seats.can?.add;
  let notice = "";
  if (state.becameFull) notice = `<div class="notice warn" role="alert">${esc(T.became_full)}</div>`;
  else if (state.waitlistMode) notice = `<div class="notice">${esc(T.full_text)}</div>`;
  const button = state.sending ? T.sending : state.waitlistMode ? T.join_waitlist : T.register;
  app.innerHTML = `
    <div class="layout">
      ${eventCard()}
      <section class="card signup">
        <div class="signup-head"><h2>${esc(state.waitlistMode ? T.join_waitlist : T.register_title)}</h2>${seatsBadge()}</div>
        ${closed ? `<p class="muted">${esc(T.closed)}</p>` : `
        ${notice}
        <form novalidate>
          ${config.fields.map(fieldHtml).join("")}
          ${state.sendError ? `<div class="notice bad" role="alert">${esc(state.sendError)}</div>` : ""}
          <button type="submit" class="btn primary big block" ${state.sending ? "disabled" : ""}>${esc(button)}</button>
        </form>`}
      </section>
    </div>`;
  const form = app.querySelector("form");
  if (!form) return;
  form.addEventListener("input", (e) => readValue(e.target));
  form.addEventListener("change", (e) => readValue(e.target));
  form.addEventListener("submit", (e) => { e.preventDefault(); register(); });
}

function fieldHtml(f, i) {
  const id = `f${i}`;
  const value = state.values[f.name];
  const error = state.errors[f.name] || "";
  const req = f.required ? `&nbsp;<span class="req" aria-hidden="true">*</span>` : "";
  const help = f.help ? `<p class="hint" id="${id}-help">${esc(f.help)}</p>` : "";
  const aria = `aria-describedby="${f.help ? `${id}-help ` : ""}${id}-error"${error ? ' aria-invalid="true"' : ""}${f.required ? " required" : ""}`;
  const errorHtml = `<p class="field-error" id="${id}-error" role="alert">${esc(error)}</p>`;
  const auto = f.autocomplete ? ` autocomplete="${esc(f.autocomplete)}"` : "";
  let control;
  if (f.type === "checkbox") {
    return `<div class="field" data-field="${esc(f.name)}">
      <span class="field-label">${esc(f.label)}${req}</span>
      <label class="check"><input type="checkbox" id="${id}" ${value ? "checked" : ""} ${aria}><span>${esc(f.text || f.label)}</span></label>
      ${errorHtml}</div>`;
  }
  if (f.type === "select") {
    control = `<select id="${id}" ${aria}><option value="">Choose…</option>${f.options.map((o) => `<option ${value === o ? "selected" : ""}>${esc(o)}</option>`).join("")}</select>`;
  } else if (f.type === "longtext") {
    control = `<textarea id="${id}" maxlength="2000" ${aria}>${esc(value || "")}</textarea>`;
  } else {
    const type = f.type === "email" ? "email" : f.type === "tel" ? "tel" : "text";
    control = `<input type="${type}" id="${id}" maxlength="300" value="${esc(value || "")}"${auto} ${aria}>`;
  }
  return `<div class="field" data-field="${esc(f.name)}"><label for="${id}">${esc(f.label)}${req}</label>${help}${control}${errorHtml}</div>`;
}

function readValue(el) {
  const box = el.closest("[data-field]");
  if (!box) return;
  const f = config.fields.find((x) => x.name === box.dataset.field);
  state.values[f.name] = f.type === "checkbox" ? el.checked : el.value;
  if (state.errors[f.name]) showFieldError(f, "");
}

function showFieldError(f, message) {
  state.errors[f.name] = message;
  const box = app.querySelector(`[data-field="${CSS.escape(f.name)}"]`);
  if (!box) return;
  box.querySelector(".field-error").textContent = message;
  box.querySelector("input, select, textarea").toggleAttribute("aria-invalid", !!message);
}

function problemWith(f) {
  const v = state.values[f.name];
  if (f.type === "checkbox") return f.required && !v ? T.required_check : "";
  const s = String(v ?? "").trim();
  if (!s) return f.required ? T.required : "";
  if (f.type === "email" && !EMAIL_RE.test(s)) return T.invalid_email;
  return "";
}

// ─── sending a registration ─────────────────────────────────────────────────

async function register() {
  if (state.sending) return;
  let first = null;
  for (const f of config.fields) {
    const p = problemWith(f);
    showFieldError(f, p);
    if (p && !first) first = f;
  }
  if (first) { app.querySelector(`[data-field="${CSS.escape(first.name)}"] input, [data-field="${CSS.escape(first.name)}"] select, [data-field="${CSS.escape(first.name)}"] textarea`)?.focus(); return; }

  const data = {};
  for (const f of config.fields) {
    const v = state.values[f.name];
    if (f.type === "checkbox") { if (v) data[f.name] = true; continue; }
    const s = String(v ?? "").trim();
    if (s) data[f.name] = f.type === "email" ? s.toLowerCase() : s;
  }

  const kind = state.waitlistMode ? "waitlist" : "attendee";
  state.sending = true; state.sendError = "";
  renderForm();
  try {
    const row = await (kind === "waitlist" ? waitlist : attendees).add(data, { queue: false });   // a seat is confirmed now, or not
    state.done = { kind, row };
    state.becameFull = false;
  } catch (err) {
    if (err?.status === 409 && kind === "attendee") {
      state.waitlistMode = true;       // the last seat went: offer the waitlist with the same details
      state.becameFull = true;
      if (state.seats) { state.seats.full = true; state.seats.count = state.seats.limit; }
    } else {
      state.sendError = T.send_failed;
      showError(err);
    }
  } finally {
    state.sending = false;
    renderForm();
  }
}

function renderDone() {
  const { kind, row } = state.done;
  const name = nameField ? row.data?.[nameField.name] || "" : "";
  const first = String(name).split(/\s+/)[0];
  const attendee = kind === "attendee";
  const w = whenText();
  let title = fill(attendee ? T.done_title : T.waitlist_title, { name: first });
  if (!first) title = title.replace(/,\s*([!.]?)$/, "$1");     // no name given: "You are registered!"
  app.innerHTML = `
    <section class="card done">
      <div class="done-icon ${attendee ? "ok" : "warn"}" aria-hidden="true">${attendee ? "✓" : "…"}</div>
      <h1>${esc(title)}</h1>
      <p class="muted">${esc(attendee ? T.done_text : T.waitlist_text)}</p>
      <div class="done-event">
        <b>${esc(E.title)}</b>
        ${w ? `<span>${esc(w.day)} · ${esc(w.time)}</span>` : ""}
        ${E.place ? `<span>${esc(E.place)}</span>` : ""}
      </div>
      <div class="row center">
        ${attendee && when.start ? `<button type="button" class="btn primary" data-action="ics">${CALENDAR_ICON} ${esc(T.add_to_calendar)}</button>` : ""}
        <button type="button" class="btn" data-action="another">${esc(T.register_another)}</button>
      </div>
    </section>`;
  app.querySelector("[data-action=ics]")?.addEventListener("click", () => downloadIcs(row.id));
  app.querySelector("[data-action=another]").addEventListener("click", () => {
    Object.assign(state, { done: null, values: {}, errors: {}, sendError: "", becameFull: false });
    loadSeats();
  });
}

// ─── attendees (editors only) ───────────────────────────────────────────────

async function listAll(table) {
  const rows = [];
  let after = null;
  do {
    const page = await table.list({ limit: 100, after, order: "old" });
    rows.push(...page.rows);
    after = page.next;
  } while (after && rows.length < 20000);
  return rows;
}

async function loadPeople() {
  app.className = "container wide";
  if (!state.people.length && !state.waiting.length) app.innerHTML = `<p class="empty">Loading the attendees…</p>`;
  try {
    [state.people, state.waiting, state.seats] = await Promise.all([listAll(attendees), listAll(waitlist), attendees.info()]);
    renderPeople();
  } catch (err) {
    showError(err);
    app.innerHTML = `<div class="card empty">The attendees could not be loaded. <button type="button" class="btn small" data-action="retry">Try again</button></div>`;
    app.querySelector("[data-action=retry]").addEventListener("click", loadPeople);
  }
}

function nameOf(row) { return (nameField && row.data?.[nameField.name]) || (emailField && row.data?.[emailField.name]) || "(no name)"; }
function emailOf(row) { return emailField ? String(row.data?.[emailField.name] || "") : ""; }

function matches(row) {
  const q = state.search.trim().toLowerCase();
  if (!q) return true;
  return Object.values(row.data || {}).some((v) => typeof v === "string" && v.toLowerCase().includes(q));
}

function seatsLeft() {
  const s = state.seats;
  return s && s.limit != null ? Math.max(0, s.limit - state.people.length) : Infinity;
}

function renderPeople() {
  const checkedIn = state.people.filter((r) => r.data?.checked_in).length;
  const limit = state.seats?.limit;
  const left = seatsLeft();
  const list = (state.tab === "attendees" ? state.people : state.waiting).filter(matches);
  app.innerHTML = `
    <div class="stats">
      <div class="stat"><div class="label">Registered</div><div class="value">${state.people.length}${limit != null ? `<span class="unit"> / ${limit}</span>` : ""}</div></div>
      <div class="stat"><div class="label">Checked in</div><div class="value">${checkedIn}</div>
        ${state.people.length ? `<div class="meter"><span style="width:${Math.round((checkedIn / state.people.length) * 100)}%"></span></div>` : ""}</div>
      <div class="stat"><div class="label">Waitlist</div><div class="value">${state.waiting.length}</div></div>
      <div class="stat"><div class="label">Seats left</div><div class="value">${left === Infinity ? "∞" : left}</div></div>
    </div>
    <div class="card people">
      <div class="tabs" role="tablist">
        <button type="button" role="tab" data-tab="attendees" aria-selected="${state.tab === "attendees"}">Attendees <span class="badge">${state.people.length}</span></button>
        <button type="button" role="tab" data-tab="waitlist" aria-selected="${state.tab === "waitlist"}">Waitlist <span class="badge">${state.waiting.length}</span></button>
      </div>
      <div class="toolbar">
        <input type="search" id="search" placeholder="Search name, e-mail, organisation…" aria-label="Search" value="${esc(state.search)}">
        <div class="row tools">
          <button type="button" class="btn small" data-action="copy" ${list.some(emailOf) ? "" : "disabled"}>Copy e-mail<span class="hide-sm"> addresses</span></button>
          <button type="button" class="btn small" data-action="csv" ${list.length ? "" : "disabled"}>Export CSV</button>
          <button type="button" class="btn small ghost" data-action="refresh" aria-label="Refresh">↻</button>
        </div>
      </div>
      ${list.length ? `<ul class="people-list">${list.map(state.tab === "attendees" ? personHtml : waitingHtml).join("")}</ul>`
                    : `<p class="empty">${state.search ? "Nobody matches your search." : state.tab === "attendees" ? "Nobody has registered yet." : "The waitlist is empty."}</p>`}
    </div>`;

  const search = app.querySelector("#search");
  search.addEventListener("input", () => { state.search = search.value; renderPeopleKeepFocus(); });
  app.querySelectorAll("[data-tab]").forEach((b) => b.addEventListener("click", () => { state.tab = b.dataset.tab; renderPeople(); }));
  app.querySelector("[data-action=copy]").addEventListener("click", () => copyEmails(list));
  app.querySelector("[data-action=csv]").addEventListener("click", () => exportCsv(list));
  app.querySelector("[data-action=refresh]").addEventListener("click", loadPeople);
  app.querySelectorAll("[data-checkin]").forEach((b) => b.addEventListener("click", () => toggleCheckIn(b.dataset.checkin)));
  app.querySelectorAll("[data-move]").forEach((b) => b.addEventListener("click", () => moveUp(b.dataset.move)));
  app.querySelectorAll("[data-remove]").forEach((b) => b.addEventListener("click", () => removePerson(b.dataset.remove, b.dataset.from)));
}

// Re-render while typing in the search box without losing the cursor.
function renderPeopleKeepFocus() {
  const pos = app.querySelector("#search").selectionStart;
  renderPeople();
  const search = app.querySelector("#search");
  search.focus();
  search.setSelectionRange(pos, pos);
}

function details(row) {
  return config.fields
    .filter((f) => f !== nameField && f !== emailField && f.type !== "checkbox" && row.data?.[f.name])
    .map((f) => `<span title="${esc(f.label)}">${esc(row.data[f.name])}</span>`).join("");
}

function duplicateEmail(row) {
  const e = emailOf(row).toLowerCase();
  return e && state.people.filter((r) => emailOf(r).toLowerCase() === e).length > 1;
}

function personHtml(row) {
  const on = !!row.data?.checked_in;
  const at = on && row.data.checked_in_at ? new Date(row.data.checked_in_at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }) : "";
  return `
    <li class="person ${on ? "is-in" : ""}">
      <div class="who">
        <div class="who-name">${esc(nameOf(row))} ${duplicateEmail(row) ? `<span class="badge warn">Same e-mail twice</span>` : ""}</div>
        <div class="who-meta">${emailOf(row) ? `<span>${esc(emailOf(row))}</span>` : ""}${details(row)}<span class="faint">Registered ${esc(formatDate(row.created, true))}</span></div>
      </div>
      <div class="person-actions">
        <button type="button" class="checkin ${on ? "on" : ""}" data-checkin="${esc(row.id)}" aria-pressed="${on}">
          ${on ? `✓ In${at ? ` <span class="small">${esc(at)}</span>` : ""}` : "Check in"}</button>
        <button type="button" class="btn small ghost danger" data-remove="${esc(row.id)}" data-from="attendees" aria-label="Remove ${esc(nameOf(row))}">Remove</button>
      </div>
    </li>`;
}

function waitingHtml(row, i) {
  const room = seatsLeft() > 0;
  return `
    <li class="person">
      <div class="position" aria-label="Position ${i + 1}">${i + 1}</div>
      <div class="who">
        <div class="who-name">${esc(nameOf(row))}</div>
        <div class="who-meta">${emailOf(row) ? `<span>${esc(emailOf(row))}</span>` : ""}${details(row)}<span class="faint">Joined ${esc(formatDate(row.created, true))}</span></div>
      </div>
      <div class="person-actions">
        <button type="button" class="btn small primary" data-move="${esc(row.id)}" ${room ? "" : 'disabled title="No seats left"'}>Move to attendees</button>
        <button type="button" class="btn small ghost danger" data-remove="${esc(row.id)}" data-from="waitlist" aria-label="Remove ${esc(nameOf(row))}">Remove</button>
      </div>
    </li>`;
}

async function toggleCheckIn(id) {
  const row = state.people.find((r) => r.id === id);
  if (!row) return;
  const on = !row.data?.checked_in;
  try {
    const updated = await attendees.update(id, { checked_in: on, checked_in_at: on ? new Date().toISOString() : null });
    Object.assign(row, updated);
    renderPeople();
  } catch (err) {
    showError(err);
  }
}

// Someone from the waitlist gets a seat: add them to the attendees, then take them off the waitlist.
async function moveUp(id) {
  const row = state.waiting.find((r) => r.id === id);
  if (!row) return;
  try {
    const added = await attendees.add({ ...row.data, moved_from_waitlist: new Date().toISOString() }, { queue: false });
    state.people.push(added);
    try {
      await waitlist.remove(id);
      state.waiting = state.waiting.filter((r) => r.id !== id);
    } catch (err) {
      showError(err);                                       // added, but still on the waitlist: say so
    }
    toast(`${nameOf(row)} now has a seat. Let them know by e-mail.`);
    loadPeople();
  } catch (err) {
    if (err?.status === 409) toast("There are no seats left.", "bad"); else showError(err);
    loadPeople();
  }
}

async function removePerson(id, from) {
  const list = from === "waitlist" ? state.waiting : state.people;
  const row = list.find((r) => r.id === id);
  if (!row || !confirm(`Remove ${nameOf(row)} from the ${from === "waitlist" ? "waitlist" : "attendees"}?`)) return;
  try {
    await (from === "waitlist" ? waitlist : attendees).remove(id);
    if (from === "waitlist") state.waiting = state.waiting.filter((r) => r.id !== id);
    else state.people = state.people.filter((r) => r.id !== id);
    renderPeople();
    toast(`${nameOf(row)} was removed.`);
  } catch (err) {
    showError(err);
  }
}

async function copyEmails(list) {
  const emails = [...new Set(list.map(emailOf).filter(Boolean))];
  const text = emails.join(", ");
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = Object.assign(document.createElement("textarea"), { value: text });
    document.body.append(area); area.select(); document.execCommand("copy"); area.remove();
  }
  toast(`${emails.length} e-mail ${emails.length === 1 ? "address" : "addresses"} copied.`);
}

function exportCsv(list) {
  const columns = [...config.fields.map((f) => f.name), "registered"];
  if (state.tab === "attendees") columns.push("checked_in", "checked_in_at");
  const rows = list.map((r) => {
    const line = { registered: new Date(r.created).toISOString() };
    for (const f of config.fields) line[f.name] = f.type === "checkbox" ? (r.data?.[f.name] ? "yes" : "no") : r.data?.[f.name] ?? "";
    if (state.tab === "attendees") { line.checked_in = r.data?.checked_in ? "yes" : "no"; line.checked_in_at = r.data?.checked_in_at || ""; }
    return line;
  });
  const day = new Date().toISOString().slice(0, 10);
  download(`${state.tab}-${day}.csv`, "\ufeff" + toCsv(rows, columns), "text/csv;charset=utf-8");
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
