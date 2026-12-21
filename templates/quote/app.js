// Quote calculator: pick products from a price list, see subtotal, discounts, VAT and total as
// you type, then print the quote, copy it as text or save it into the shared table "quotes".
// Editors see every saved quote, set its status and export them as CSV.

import { loadSdk } from "./lib/sdk-loader.js";
import { applyBrand } from "./lib/brand.js";
import { esc, toast, showError, formatDate, download, toCsv } from "./lib/ui.js";
import { makeMoney, calculate, nextTier } from "./calc.js";

const $ = (sel) => document.querySelector(sel);

// ─── start ──────────────────────────────────────────────────────────────────

const sdk = await loadSdk();
const settings = await sdk.settings();
const brand = applyBrand(settings);
const config = settings.config || {};
const T = { ...(config.texts || {}) };
const t = (key, fallback = "") => T[key] ?? fallback;
aboutFooter(T.about);

const locale = config.locale || undefined;
const money = makeMoney(config.currency || "EUR", locale);
const rates = config.vat_rates?.length ? config.vat_rates : [{ name: "VAT", rate: 0 }];
const statuses = config.statuses?.length ? config.statuses : ["Draft", "Sent", "Won", "Lost"];
const customerFields = config.customer_fields || [];
const table = sdk.table("quotes");

let products = [];            // [{name, unit, price_minor, category, rate, options: [{name, price_minor}]}]
let quote = null;             // the quote being edited (see blankQuote)
let result = null;            // the last calculation
let access = { signed_in: false, can: { add: false, read: false, change: false } };
let editor = false;
let saved = [];               // saved quotes shown in the list
let view = "build";

// (the screen starts at the end of this file, once every function below is defined)

// ─── texts from app.config.json ─────────────────────────────────────────────

function fillTexts() {
  for (const el of document.querySelectorAll("[data-text]")) {
    const v = T[el.dataset.text];
    if (v) el.textContent = v;
  }
  $("#q-notes").placeholder = t("notes_placeholder");
  $("#search").placeholder = t("search", "Search quotes");
  $("#search").setAttribute("aria-label", t("search", "Search quotes"));
}

// ─── the price list: app.config.json, or data/prices.csv when the app has one ─

async function loadPriceList() {
  let list = config.products || [];
  if (config.price_list_csv) {
    try {
      const r = await fetch(config.price_list_csv, { cache: "no-store" });
      if (r.ok) {
        const rows = parseCsv(await r.text());
        if (rows.length) list = rows;
      }
    } catch { /* no CSV: use the list in app.config.json */ }
  }
  const rateOf = (name) => {
    const byName = rates.find((r) => r.name === (name || config.default_vat));
    if (byName) return Number(byName.rate);
    if (name !== undefined && name !== "" && !Number.isNaN(Number(name))) return Number(name);
    return Number(rates[0].rate);
  };
  return list
    .filter((p) => p && p.name)
    .map((p) => ({
      name: String(p.name),
      unit: String(p.unit || ""),
      price_minor: money.toMinor(parseNumber(p.price)),
      category: String(p.category || ""),
      rate: rateOf(p.vat),
      options: (p.options || []).map((o) => ({ name: String(o.name), price_minor: money.toMinor(parseNumber(o.price)) })),
    }));
}

/** CSV text (comma, semicolon or tab separated) -> [{name, unit, price, category, vat, options}] */
function parseCsv(text) {
  text = text.replace(/^﻿/, "");
  const first = text.split(/\r?\n/, 1)[0] || "";
  const delim = [";", "\t", ","].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === "") quoted = true;
    else if (c === delim) { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const head = (rows.shift() || []).map((h) => h.trim().toLowerCase());
  const col = (...names) => head.findIndex((h) => names.includes(h));
  const ix = { name: col("name", "product", "item", "service"), unit: col("unit"), price: col("price", "unit price", "unit_price"),
               category: col("category", "group"), vat: col("vat", "vat rate"), options: col("options") };
  if (ix.name < 0 || ix.price < 0) return [];
  return rows
    .filter((r) => (r[ix.name] || "").trim())
    .map((r) => ({
      name: r[ix.name].trim(),
      unit: ix.unit >= 0 ? (r[ix.unit] || "").trim() : "",
      price: r[ix.price],
      category: ix.category >= 0 ? (r[ix.category] || "").trim() : "",
      vat: ix.vat >= 0 ? (r[ix.vat] || "").trim().replace("%", "") || undefined : undefined,
      // options: "3-year warranty=89|Docking station=149"
      options: ix.options >= 0 ? (r[ix.options] || "").split("|").filter((s) => s.includes("="))
        .map((s) => ({ name: s.split("=")[0].trim(), price: s.split("=").slice(1).join("=") })) : [],
    }));
}

/** "1.234,50", "1,234.50", "€ 24,5", 24.5 -> a number */
function parseNumber(value) {
  if (typeof value === "number") return value;
  let s = String(value ?? "").replace(/[^\d.,-]/g, "");
  const lastComma = s.lastIndexOf(","), lastDot = s.lastIndexOf(".");
  if (lastComma > lastDot) s = s.replace(/\./g, "").replace(",", ".");
  else s = s.replace(/,/g, "");
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : 0;
}

// ─── the quote being built ──────────────────────────────────────────────────

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function newNumber() {
  const d = today().replace(/-/g, "");
  const rnd = Math.random().toString(36).slice(2, 6).toUpperCase().padEnd(4, "0");
  return `${config.number_prefix ?? "Q-"}${d}-${rnd}`;
}

function blankQuote() {
  return { id: null, number: newNumber(), date: today(), customer: {}, items: [newItem()], extra_percent: 0, notes: "", status: statuses[0] };
}

function newItem() {
  return { key: Math.random().toString(36).slice(2), product: "", qty: 1, options: [], note: "" };
}

function validUntil(dateIso) {
  const d = new Date(`${dateIso || today()}T12:00:00`);
  d.setDate(d.getDate() + Number(config.validity_days ?? 30));
  return d.toISOString().slice(0, 10);
}

const productOf = (name) => products.find((p) => p.name === name);

/** The unit price of an item with its chosen options, in minor units. */
function unitPrice(item) {
  const p = productOf(item.product);
  if (!p) return 0;
  return p.price_minor + p.options.filter((o) => item.options.includes(o.name)).reduce((s, o) => s + o.price_minor, 0);
}

function recalc() {
  const items = quote.items.filter((i) => productOf(i.product));
  const extraMax = Number(config.extra_discount?.max_percent ?? 100);
  const extra = config.extra_discount?.enabled === false ? 0 : Math.min(Math.max(Number(quote.extra_percent) || 0, 0), extraMax);
  result = calculate(
    items.map((i) => ({ unit_minor: unitPrice(i), qty: Math.max(Number(i.qty) || 0, 0), rate: productOf(i.product).rate })),
    { volume: config.volume_discount || {}, extra_percent: extra, toMajor: (m) => m / 10 ** money.digits },
  );
  result.items = items;
  saveDraft();
  return result;
}

// Keep the quote being built in this browser, so a reload doesn't lose it.
const draftKey = `quote-draft:${location.pathname}`;
function saveDraft() { try { localStorage.setItem(draftKey, JSON.stringify(quote)); } catch { /* storage off */ } }
function restoreDraft() {
  try {
    const q = JSON.parse(localStorage.getItem(draftKey) || "null");
    return q && Array.isArray(q.items) ? q : null;
  } catch { return null; }
}

// ─── building screen ────────────────────────────────────────────────────────

function setupBuild() {
  $("#q-date").addEventListener("input", (e) => { quote.date = e.target.value || today(); renderHead(); saveDraft(); });
  $("#q-notes").addEventListener("input", (e) => { quote.notes = e.target.value; saveDraft(); });
  $("#q-extra").addEventListener("input", (e) => { quote.extra_percent = e.target.value; renderTotals(); });
  if (config.extra_discount?.enabled === false) $("#extra-wrap").hidden = true;
  else $("#q-extra").max = config.extra_discount?.max_percent ?? 100;
  $("#add-item").addEventListener("click", () => {
    quote.items.push(newItem());
    renderItems();
    $("#items li:last-child select")?.focus();
  });
  $("#save").addEventListener("click", saveQuote);
  $("#print").addEventListener("click", () => { renderDoc(); window.print(); });
  $("#copy").addEventListener("click", copyText);
  $("#new-quote").addEventListener("click", () => { quote = blankQuote(); renderAll(); window.scrollTo({ top: 0, behavior: "smooth" }); });
  window.addEventListener("beforeprint", renderDoc);
}

function renderAll() {
  renderHead();
  renderCustomer();
  renderItems();
  $("#q-notes").value = quote.notes || "";
  $("#q-extra").value = quote.extra_percent || "";
}

function renderHead() {
  $("#q-number").textContent = quote.number;
  $("#q-date").value = quote.date;
  $("#q-valid").textContent = formatDate(validUntil(quote.date));
  const saveBtn = $("#save");
  saveBtn.textContent = quote.id ? (canChange(quote) ? t("update", "Save changes") : t("save_as_new", "Save as a new quote")) : t("save", "Save quote");
}

function canChange(q) { return !!q.id && !!access.can.change; }

function renderCustomer() {
  const box = $("#customer");
  box.innerHTML = customerFields.map((f) => {
    const id = `c-${esc(f.name)}`;
    const label = `<label for="${id}">${esc(f.label || f.name)}${f.required ? ' <span class="hint">*</span>' : ""}</label>`;
    const value = esc(quote.customer[f.name] || "");
    const input = f.type === "longtext"
      ? `<textarea id="${id}" data-field="${esc(f.name)}" rows="2">${value}</textarea>`
      : `<input type="${f.type === "email" ? "email" : "text"}" id="${id}" data-field="${esc(f.name)}" value="${value}" autocomplete="off">`;
    return `<div class="field ${f.type === "longtext" ? "wide" : ""}">${label}${input}</div>`;
  }).join("");
  box.oninput = (e) => {
    const name = e.target.dataset.field;
    if (name) { quote.customer[name] = e.target.value; saveDraft(); }
  };
}

/** The <option>s of the product picker, grouped by category. */
function productOptions(selected) {
  const groups = new Map();
  for (const p of products) {
    if (!groups.has(p.category)) groups.set(p.category, []);
    groups.get(p.category).push(p);
  }
  const opt = (p) => `<option value="${esc(p.name)}" ${p.name === selected ? "selected" : ""}>${esc(p.name)} · ${esc(money.format(p.price_minor))}${p.unit ? ` / ${esc(p.unit)}` : ""}</option>`;
  let html = `<option value="">${esc(t("pick_product", "Choose…"))}</option>`;
  for (const [cat, list] of groups) html += cat ? `<optgroup label="${esc(cat)}">${list.map(opt).join("")}</optgroup>` : list.map(opt).join("");
  return html;
}

function renderItems() {
  const list = $("#items");
  list.innerHTML = quote.items.map((item, n) => {
    const p = productOf(item.product);
    const k = esc(item.key);
    const options = p?.options.length
      ? `<div class="choices item-options" role="group" aria-label="${esc(t("options", "Options"))}">${p.options.map((o) => `
          <label class="choice small"><input type="checkbox" data-option="${esc(o.name)}" ${item.options.includes(o.name) ? "checked" : ""}>
            ${esc(o.name)} <span class="faint">+${esc(money.format(o.price_minor))}</span></label>`).join("")}</div>`
      : "";
    return `<li class="item" data-key="${k}">
      <div class="item-main">
        <div class="item-product">
          <label class="sr-only" for="p-${k}">${esc(t("product", "Product"))} ${n + 1}</label>
          <select id="p-${k}" data-role="product">${productOptions(item.product)}</select>
        </div>
        <div class="item-qty">
          <label class="sr-only" for="q-${k}">${esc(t("quantity", "Quantity"))}</label>
          <input type="number" id="q-${k}" data-role="qty" min="0" step="any" inputmode="decimal" value="${esc(item.qty)}">
          <span class="unit faint small">${esc(p?.unit || "")}</span>
        </div>
        <div class="num item-unit" data-role="unit"></div>
        <div class="num item-amount" data-role="amount"></div>
        <button type="button" class="btn ghost small icon" data-role="remove" title="${esc(t("remove", "Remove"))}" aria-label="${esc(t("remove", "Remove"))} ${n + 1}">✕</button>
      </div>
      ${options}
      <div class="item-note">
        <label class="sr-only" for="n-${k}">${esc(t("note", "Note"))}</label>
        <input type="text" id="n-${k}" data-role="note" placeholder="${esc(t("note_placeholder", "Note"))}" value="${esc(item.note || "")}">
      </div>
    </li>`;
  }).join("");
  $("#items-empty").hidden = quote.items.length > 0;
  list.oninput = onItemInput;
  list.onchange = onItemInput;
  list.onclick = (e) => {
    const btn = e.target.closest("[data-role=remove]");
    if (!btn) return;
    const key = btn.closest(".item").dataset.key;
    quote.items = quote.items.filter((i) => i.key !== key);
    renderItems();
  };
  renderTotals();
}

function onItemInput(e) {
  const li = e.target.closest(".item");
  if (!li) return;
  const item = quote.items.find((i) => i.key === li.dataset.key);
  const role = e.target.dataset.role;
  if (role === "product" && e.type === "change") {
    item.product = e.target.value;
    item.options = [];
    renderItems();
    return;
  }
  if (role === "qty") item.qty = e.target.value;
  if (role === "note") item.note = e.target.value;
  if (e.target.dataset.option !== undefined) {
    const name = e.target.dataset.option;
    item.options = e.target.checked ? [...new Set([...item.options, name])] : item.options.filter((o) => o !== name);
  }
  renderTotals();
}

function renderTotals() {
  recalc();
  // the amounts on each line
  for (const li of document.querySelectorAll("#items .item")) {
    const item = quote.items.find((i) => i.key === li.dataset.key);
    const at = result.items.indexOf(item);
    const line = at >= 0 ? result.lines[at] : null;
    li.querySelector("[data-role=unit]").textContent = item.product ? money.format(unitPrice(item)) : "";
    li.querySelector("[data-role=amount]").innerHTML = line
      ? `${esc(money.format(line.amount))}${line.discount_percent ? `<span class="badge accent">−${esc(line.discount_percent)}%</span>` : ""}`
      : "";
  }
  // the summary
  const rows = [[t("subtotal", "Subtotal"), money.format(result.subtotal)]];
  if (result.volume_discount) rows.push([`${t("volume_discount", "Volume discount")} (${pct(result.volume_percent)})`, `−${money.format(result.volume_discount)}`, "discount"]);
  if (result.extra_discount) rows.push([`${t("extra_discount", "Extra discount")} (${pct(result.extra_percent)})`, `−${money.format(result.extra_discount)}`, "discount"]);
  if (result.volume_discount || result.extra_discount) rows.push([t("net", "Total excl. VAT"), money.format(result.net), "strong"]);
  for (const v of result.vat) rows.push([`${esc(t("vat", "VAT"))} ${esc(pct(v.rate))} <span class="faint">${esc(t("on", "on"))} ${esc(money.format(v.base))}</span>`, money.format(v.amount), "", true]);
  $("#totals").innerHTML = rows.map(([k, v, cls = "", raw]) => `<div class="${cls}"><dt>${raw ? k : esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("");
  $("#grand-total").textContent = money.format(result.total);

  // how far to the next volume tier
  const hint = $("#tier-hint");
  const vol = config.volume_discount || {};
  const next = vol.applies_to === "quantity" ? null : nextTier(vol.tiers, result.subtotal / 10 ** money.digits);
  hint.hidden = !(next && result.subtotal > 0);
  if (!hint.hidden) {
    const missing = money.toMinor(next.from) - result.subtotal;
    hint.textContent = t("next_tier", "Add {amount} more for {percent}% volume discount")
      .replace("{amount}", money.format(missing)).replace("{percent}", next.percent);
  }
}

const pct = (n) => `${new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(n)}%`;

// ─── saving ─────────────────────────────────────────────────────────────────

/** The quote as one row of the shared table: every amount in minor units. */
function quoteRecord() {
  recalc();
  return {
    number: quote.number,
    date: quote.date,
    valid_until: validUntil(quote.date),
    status: quote.status || statuses[0],
    customer: { ...quote.customer },
    currency: money.currency,
    items: result.items.map((i, n) => ({
      product: i.product,
      unit: productOf(i.product).unit,
      qty: Number(i.qty) || 0,
      options: i.options,
      note: i.note || "",
      unit_price: unitPrice(i),
      discount_percent: result.lines[n].discount_percent,
      amount: result.lines[n].amount,
      vat_rate: result.lines[n].rate,
    })),
    extra_percent: result.extra_percent,
    subtotal: result.subtotal,
    volume_discount: result.volume_discount,
    extra_discount: result.extra_discount,
    net: result.net,
    vat: result.vat,
    total: result.total,
    notes: quote.notes || "",
  };
}

async function saveQuote() {
  const note = $("#signin-note");
  note.hidden = true;
  if (!access.signed_in) {
    note.textContent = t("sign_in_to_save", "Sign in to save quotes.");
    note.hidden = false;
    note.setAttribute("role", "status");
    return;
  }
  const missing = customerFields.find((f) => f.required && !String(quote.customer[f.name] || "").trim());
  if (missing) { toast(t("contact_required", `Please fill in ${missing.label}.`), "bad"); $(`#c-${CSS.escape(missing.name)}`)?.focus(); return; }
  if (!quote.items.some((i) => productOf(i.product))) { toast(t("need_items", "Add at least one item first."), "bad"); return; }
  const btn = $("#save");
  btn.disabled = true;
  try {
    if (quote.id && canChange(quote)) {
      await table.update(quote.id, quoteRecord());
    } else {
      if (quote.id) quote.number = newNumber();     // saving somebody else's quote as a new one
      const row = await table.add(quoteRecord());
      quote.id = row.id;
    }
    saveDraft();
    renderHead();
    toast(`${t("saved", "Quote saved")}: ${quote.number}`);
    if (view !== "build") await loadQuotes();
  } catch (err) {
    showError(err);
  } finally {
    btn.disabled = false;
  }
}

// ─── copy as text ───────────────────────────────────────────────────────────

function quoteText() {
  const r = recalc();
  const c = config.company || {};
  const lines = [];
  const pad = (s, n) => String(s).padEnd(n);
  const lpad = (s, n) => String(s).padStart(n);
  lines.push(`${t("quote", "Quote")} ${quote.number}`);
  lines.push(`${t("date", "Date")}: ${formatDate(quote.date)}   ${t("valid_until", "Valid until")}: ${formatDate(validUntil(quote.date))}`);
  lines.push("");
  lines.push(c.name || brand.name);
  const cust = customerFields.map((f) => quote.customer[f.name]).filter(Boolean);
  if (cust.length) { lines.push(""); lines.push(`${t("customer", "Customer")}:`); for (const v of cust) lines.push(`  ${String(v).replace(/\n/g, ", ")}`); }
  lines.push("");
  r.items.forEach((i, n) => {
    const p = productOf(i.product);
    const l = r.lines[n];
    lines.push(`${pad(`${new Intl.NumberFormat(locale).format(Number(i.qty) || 0)} × ${p.name}${i.options.length ? ` (${i.options.join(", ")})` : ""}`, 46)} ${lpad(money.format(l.amount), 14)}`);
    lines.push(`    ${money.format(unitPrice(i))}${p.unit ? ` / ${p.unit}` : ""}${l.discount_percent ? `, −${pct(l.discount_percent)}` : ""}${i.note ? ` · ${i.note}` : ""}`);
  });
  lines.push("-".repeat(61));
  const row = (k, v) => lines.push(`${pad(k, 46)} ${lpad(v, 14)}`);
  row(t("subtotal", "Subtotal"), money.format(r.subtotal));
  if (r.volume_discount) row(`${t("volume_discount", "Volume discount")} (${pct(r.volume_percent)})`, `−${money.format(r.volume_discount)}`);
  if (r.extra_discount) row(`${t("extra_discount", "Extra discount")} (${pct(r.extra_percent)})`, `−${money.format(r.extra_discount)}`);
  if (r.volume_discount || r.extra_discount) row(t("net", "Total excl. VAT"), money.format(r.net));
  for (const v of r.vat) row(`${t("vat", "VAT")} ${pct(v.rate)}`, money.format(v.amount));
  row(t("total_incl", "Total incl. VAT"), money.format(r.total));
  if (quote.notes) { lines.push(""); lines.push(quote.notes); }
  if (config.terms) { lines.push(""); lines.push(config.terms); }
  return lines.join("\n");
}

async function copyText() {
  const text = quoteText();
  try {
    await navigator.clipboard.writeText(text);
    toast(t("copied", "Copied to the clipboard"));
  } catch {
    download(`${quote.number}.txt`, text);     // no clipboard access: offer it as a file instead
  }
}

// ─── the printed document ───────────────────────────────────────────────────

function renderDoc() {
  const r = recalc();
  const c = config.company || {};
  const br = (s) => esc(s || "").replace(/\n/g, "<br>");
  const custLines = customerFields.filter((f) => quote.customer[f.name])
    .map((f) => f.name === "email" || f.name === "reference"
      ? `<div class="faint-doc">${esc(f.label)}: ${esc(quote.customer[f.name])}</div>`
      : `<div>${br(quote.customer[f.name])}</div>`).join("");
  const lineDiscounts = r.lines.some((l) => l.discount_percent);
  const itemRows = r.items.map((i, n) => {
    const p = productOf(i.product);
    const l = r.lines[n];
    const detail = [i.options.length ? i.options.join(", ") : "", i.note].filter(Boolean).map(esc).join(" · ");
    return `<tr>
      <td><strong>${esc(p.name)}</strong>${detail ? `<div class="doc-detail">${detail}</div>` : ""}</td>
      <td class="num">${esc(new Intl.NumberFormat(locale).format(Number(i.qty) || 0))} ${esc(p.unit)}</td>
      <td class="num">${esc(money.format(unitPrice(i)))}</td>
      ${lineDiscounts ? `<td class="num">${l.discount_percent ? `−${esc(pct(l.discount_percent))}` : ""}</td>` : ""}
      <td class="num">${esc(pct(l.rate))}</td>
      <td class="num">${esc(money.format(l.amount))}</td>
    </tr>`;
  }).join("");
  const sums = [[t("subtotal", "Subtotal"), money.format(r.subtotal)]];
  if (r.volume_discount) sums.push([`${t("volume_discount", "Volume discount")} (${pct(r.volume_percent)})`, `−${money.format(r.volume_discount)}`]);
  if (r.extra_discount) sums.push([`${t("extra_discount", "Extra discount")} (${pct(r.extra_percent)})`, `−${money.format(r.extra_discount)}`]);
  sums.push([t("net", "Total excl. VAT"), money.format(r.net)]);
  for (const v of r.vat) sums.push([`${t("vat", "VAT")} ${pct(v.rate)} (${money.format(v.base)})`, money.format(v.amount)]);
  const contact = [c.email, c.phone, c.website].filter(Boolean).map(esc).join(" · ");

  $("#doc").innerHTML = `
    <header class="doc-head">
      <div class="doc-from">
        ${brand.logo ? `<img class="doc-logo" src="${esc(brand.logo)}" alt="${esc(brand.name)}">` : ""}
        <div class="doc-company">${esc(c.name || brand.name)}</div>
        <div class="doc-address">${br(c.address)}</div>
        ${contact ? `<div class="doc-address">${contact}</div>` : ""}
      </div>
      <div class="doc-title">
        <h1>${esc(t("quote", "Quote"))}</h1>
        <table class="doc-meta">
          <tr><th>${esc(t("quote_number", "Quote number"))}</th><td>${esc(quote.number)}</td></tr>
          <tr><th>${esc(t("date", "Date"))}</th><td>${esc(formatDate(quote.date))}</td></tr>
          <tr><th>${esc(t("valid_until", "Valid until"))}</th><td>${esc(formatDate(validUntil(quote.date)))}</td></tr>
        </table>
      </div>
    </header>
    <section class="doc-to">
      <div class="doc-label">${esc(t("customer", "Customer"))}</div>
      ${custLines || "<div>—</div>"}
    </section>
    <table class="doc-items">
      <thead><tr>
        <th>${esc(t("product", "Product or service"))}</th><th class="num">${esc(t("quantity", "Quantity"))}</th>
        <th class="num">${esc(t("unit_price", "Unit price"))}</th>${lineDiscounts ? `<th class="num">%</th>` : ""}
        <th class="num">${esc(t("vat", "VAT"))}</th><th class="num">${esc(t("line_total", "Amount"))}</th>
      </tr></thead>
      <tbody>${itemRows || `<tr><td colspan="6">—</td></tr>`}</tbody>
    </table>
    <div class="doc-sums">
      <table>
        ${sums.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join("")}
        <tr class="doc-total"><th>${esc(t("total_incl", "Total incl. VAT"))}</th><td>${esc(money.format(r.total))}</td></tr>
      </table>
    </div>
    ${quote.notes ? `<section class="doc-notes">${br(quote.notes)}</section>` : ""}
    ${config.terms ? `<section class="doc-terms"><div class="doc-label">${esc(t("terms", "Terms"))}</div>${br(config.terms)}</section>` : ""}
    <footer class="doc-foot">${[c.name, c.vat_id, c.bank].filter(Boolean).map(esc).join(" · ")}</footer>`;
}

// ─── tabs ───────────────────────────────────────────────────────────────────

function setupTabs() {
  $("#tab-mine").hidden = !access.signed_in || editor;
  $("#tab-all").hidden = !editor;
  if (access.signed_in) { $("#who").hidden = false; $("#who").textContent = editor ? t("role_editor", "Editor") : t("role_signed_in", "Signed in"); }
  $("#tabs").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-view]");
    if (btn) show(btn.dataset.view);
  });
}

async function show(name) {
  view = name;
  for (const b of document.querySelectorAll("#tabs button")) b.setAttribute("aria-selected", String(b.dataset.view === name));
  $("#view-build").hidden = name !== "build";
  $("#view-list").hidden = name === "build";
  if (name !== "build") await loadQuotes();
}

// ─── saved quotes ───────────────────────────────────────────────────────────

function setupList() {
  $("#filter-status").innerHTML = `<option value="">${esc(t("all_statuses", "All statuses"))}</option>` +
    statuses.map((s) => `<option>${esc(s)}</option>`).join("");
  $("#search").addEventListener("input", renderList);
  $("#filter-status").addEventListener("change", renderList);
  $("#export").addEventListener("click", exportCsv);
  $("#quotes-table").addEventListener("change", async (e) => {
    const sel = e.target.closest("select[data-status]");
    if (!sel) return;
    try {
      const row = await table.update(sel.dataset.status, { status: sel.value });
      const at = saved.findIndex((q) => q.id === row.id);
      if (at >= 0) saved[at] = row;
      renderStats();
      sel.className = `status-select ${statusClass(sel.value)}`;
    } catch (err) { showError(err); }
  });
  $("#quotes-table").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-open]");
    if (btn) openQuote(saved.find((q) => q.id === btn.dataset.open));
  });
}

async function loadQuotes() {
  try {
    const all = [];
    let after = null;
    do {
      const page = await table.list({ limit: 100, after, mine: view === "mine" });
      all.push(...page.rows);
      after = page.next;
    } while (after && all.length < 5000);
    saved = all;
  } catch (err) {
    saved = [];
    showError(err);
  }
  $("#export").hidden = !editor;
  renderStats();
  renderList();
}

const statusClass = (s) => ({ [statuses[1]]: "accent", [statuses[2]]: "ok", [statuses[3]]: "bad" })[s] || "";

function filtered() {
  const q = $("#search").value.trim().toLowerCase();
  const st = $("#filter-status").value;
  return saved.filter((r) => {
    const d = r.data || {};
    if (st && d.status !== st) return false;
    if (!q) return true;
    return [d.number, ...Object.values(d.customer || {}), ...(d.items || []).map((i) => i.product)].join(" ").toLowerCase().includes(q);
  });
}

function renderStats() {
  const box = $("#stats");
  box.hidden = !editor || view !== "all";
  if (box.hidden) return;
  const sum = (list) => list.reduce((s, r) => s + (Number(r.data.total) || 0), 0);
  const won = saved.filter((r) => r.data.status === statuses[2]);
  const lost = saved.filter((r) => r.data.status === statuses[3]);
  const open = saved.filter((r) => r.data.status === statuses[0] || r.data.status === statuses[1]);
  const rate = won.length + lost.length ? Math.round((won.length / (won.length + lost.length)) * 100) : null;
  box.innerHTML = [
    [t("stat_count", "Quotes"), String(saved.length)],
    [t("stat_open", "Open value"), money.format(sum(open))],
    [t("stat_won", "Won value"), money.format(sum(won))],
    [t("stat_rate", "Win rate"), rate == null ? "—" : `${rate}%`],
  ].map(([k, v]) => `<div class="stat"><div class="label">${esc(k)}</div><div class="value">${esc(v)}</div></div>`).join("");
}

function renderList() {
  const rows = filtered();
  const showBy = editor;
  $("#quotes-table thead").innerHTML = `<tr>
    <th>${esc(t("quote_number", "Quote number"))}</th><th>${esc(t("date", "Date"))}</th>
    <th>${esc(t("customer_col", "Customer"))}</th><th class="num">${esc(t("total", "Total"))}</th>
    <th>${esc(t("status", "Status"))}</th>${showBy ? `<th>${esc(t("created_by", "By"))}</th>` : ""}<th></th></tr>`;
  $("#quotes-table tbody").innerHTML = rows.map((r) => {
    const d = r.data || {};
    const cust = d.customer?.company || d.customer?.contact || "—";
    const status = editor
      ? `<select class="status-select ${statusClass(d.status)}" data-status="${esc(r.id)}" aria-label="${esc(t("status", "Status"))} ${esc(d.number)}">
          ${statuses.map((s) => `<option ${s === d.status ? "selected" : ""}>${esc(s)}</option>`).join("")}</select>`
      : `<span class="badge ${statusClass(d.status)}">${esc(d.status || statuses[0])}</span>`;
    const total = d.currency && d.currency !== money.currency
      ? `${esc((Number(d.total) / 10 ** money.digits).toFixed(money.digits))} ${esc(d.currency)}` : esc(money.format(Number(d.total) || 0));
    return `<tr>
      <td class="mono" data-label="${esc(t("quote_number", "Quote number"))}">${esc(d.number)}</td>
      <td data-label="${esc(t("date", "Date"))}">${esc(formatDate(d.date))}</td>
      <td data-label="${esc(t("customer_col", "Customer"))}">${esc(cust)}${d.customer?.company && d.customer?.contact ? `<div class="faint small">${esc(d.customer.contact)}</div>` : ""}</td>
      <td class="num" data-label="${esc(t("total", "Total"))}">${total}</td>
      <td data-label="${esc(t("status", "Status"))}">${status}</td>
      ${showBy ? `<td class="muted" data-label="${esc(t("created_by", "By"))}">${esc(r.author || "—")}</td>` : ""}
      <td class="num actions-cell"><button type="button" class="btn small" data-open="${esc(r.id)}">${esc(t("open", "Open"))}</button></td>
    </tr>`;
  }).join("");
  const empty = $("#list-empty");
  empty.hidden = rows.length > 0;
  empty.textContent = t("empty_quotes", "No quotes yet.");
  $("#quotes-table").closest(".table-wrap").hidden = rows.length === 0;
}

/** Load a saved quote back into the building screen. */
function openQuote(row) {
  if (!row) return;
  const d = row.data || {};
  quote = {
    id: row.id,
    number: d.number || newNumber(),
    date: d.date || today(),
    status: d.status || statuses[0],
    customer: { ...(d.customer || {}) },
    items: (d.items || []).map((i) => ({ ...newItem(), product: i.product, qty: i.qty, options: i.options || [], note: i.note || "" })),
    extra_percent: d.extra_percent || 0,
    notes: d.notes || "",
  };
  const gone = quote.items.filter((i) => !productOf(i.product)).map((i) => i.product);
  if (gone.length) toast(`${t("not_in_list", "Not in the price list any more")}: ${gone.join(", ")}`, "bad");
  renderAll();
  show("build");
  window.scrollTo({ top: 0 });
}

function exportCsv() {
  const rows = filtered().map((r) => {
    const d = r.data || {};
    return {
      number: d.number, date: d.date, valid_until: d.valid_until, status: d.status,
      company: d.customer?.company, contact: d.customer?.contact, email: d.customer?.email, reference: d.customer?.reference,
      items: (d.items || []).map((i) => `${i.qty} x ${i.product}`).join("; "),
      currency: d.currency, net: money.plain(Number(d.net) || 0), vat: money.plain(Number(d.total || 0) - Number(d.net || 0)),
      total: money.plain(Number(d.total) || 0), created: r.created, by: r.author || "",
    };
  });
  download(`quotes-${today()}.csv`, toCsv(rows), "text/csv");
}

// ─── go ─────────────────────────────────────────────────────────────────────

fillTexts();
products = await loadPriceList();
try { access = await table.info(); } catch (err) { console.warn(err); /* no table: calculating and printing still work */ }
editor = !!(access.can.read && access.can.change);
quote = restoreDraft() || blankQuote();
setupTabs();
setupBuild();
setupList();
renderAll();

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
