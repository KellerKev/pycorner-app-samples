// Field types: how a value is shown, typed in, checked, converted from a file, sorted and
// filtered. Everything that depends on a field's "type" lives here, so adding a type means
// adding it in this one file.

import { esc } from "./lib/ui.js";

export const FIELD_TYPES = [
  ["text", "Text"], ["longtext", "Long text"], ["number", "Number"], ["money", "Money"],
  ["date", "Date"], ["datetime", "Date and time"], ["bool", "Yes / no"], ["select", "Choice"],
  ["email", "Email"], ["url", "Web address"], ["phone", "Phone"], ["link", "Link to another table"],
];
export const typeLabel = (type) => (FIELD_TYPES.find(([t]) => t === type) || [type, type])[1];

// Types whose words the search box looks through.
export const SEARCHABLE = new Set(["text", "longtext", "email", "url", "phone", "select", "link"]);
export const NUMERIC = new Set(["number", "money"]);

// ─── formats (currency and locale come from app.config.json) ────────────────

const formats = { currency: "EUR", locale: undefined, dateOrder: "dmy" };
let moneyFormat = null;
let numberFormat = null;

export function setFormats({ currency, locale, date_order } = {}) {
  if (currency) formats.currency = currency;
  formats.locale = locale || undefined;
  if (date_order === "mdy" || date_order === "dmy") formats.dateOrder = date_order;
  try {
    moneyFormat = new Intl.NumberFormat(formats.locale, { style: "currency", currency: formats.currency });
  } catch {
    moneyFormat = new Intl.NumberFormat(formats.locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  numberFormat = new Intl.NumberFormat(formats.locale, { maximumFractionDigits: 6 });
}
setFormats();

export function currencySymbol() {
  try {
    const part = moneyFormat.formatToParts(0).find((p) => p.type === "currency");
    return part ? part.value : formats.currency;
  } catch { return formats.currency; }
}

export const formatMoney = (n) => moneyFormat.format(n);
export const formatNumber = (n) => numberFormat.format(n);

/** A big number made short for a figure: 12.9K, €4.2M (in full under 10,000). */
export function formatCompact(n, money = false) {
  if (Math.abs(n) < 10000) return money ? formatMoney(n) : formatNumber(Math.round(n * 100) / 100);
  try {
    return new Intl.NumberFormat(formats.locale, { notation: "compact", maximumFractionDigits: 1,
      ...(money ? { style: "currency", currency: formats.currency } : {}) }).format(n);
  } catch { return money ? formatMoney(n) : formatNumber(n); }
}

// ─── empty values and plain text ─────────────────────────────────────────────

export const isEmpty = (v) => v === undefined || v === null || v === "" || (typeof v === "number" && Number.isNaN(v));

/** A value as plain words (lists, search, CSV, the report). `links` resolves link fields. */
export function displayText(field, value, links) {
  if (isEmpty(value)) return "";
  switch (field.type) {
    case "number": { const n = toNumber(value); return n == null ? String(value) : formatNumber(n); }
    case "money": { const n = toNumber(value); return n == null ? String(value) : formatMoney(n); }
    case "date": { const d = toDate(value); return d ? new Date(`${d}T00:00:00`).toLocaleDateString(formats.locale, { dateStyle: "medium" }) : String(value); }
    case "datetime": { const d = toDateTime(value); return d ? new Date(d).toLocaleString(formats.locale, { dateStyle: "medium", timeStyle: "short" }) : String(value); }
    case "bool": return toBool(value) ? "Yes" : "No";
    case "link": return links ? links.titleOfValue(field.table, value) : String(value);
    default: return String(value);
  }
}

// ─── a value in a grid cell (HTML, escaped) ─────────────────────────────────

const OPTION_HUES = [217, 152, 32, 340, 268, 190, 12, 95, 300, 48];

/** The colour of a choice: the same option always gets the same colour. */
export function optionHue(field, value) {
  const i = (field.options || []).indexOf(value);
  if (i >= 0) return OPTION_HUES[i % OPTION_HUES.length];
  let h = 0;
  for (const c of String(value)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return OPTION_HUES[h % OPTION_HUES.length];
}

export function pillHtml(field, value) {
  return `<span class="pill" style="--h:${optionHue(field, value)}">${esc(value)}</span>`;
}

export function cellHtml(field, value, links) {
  if (field.type === "bool") return toBool(value) ? '<span class="bool-yes" aria-label="Yes">✓</span>' : '<span class="bool-no" aria-label="No"></span>';
  if (isEmpty(value)) return "";
  switch (field.type) {
    case "select": return pillHtml(field, String(value));
    case "link": {
      const title = links ? links.titleOfValue(field.table, value) : String(value);
      const missing = links && !links.resolve(field.table, value);
      return `<span class="chip${missing ? " missing" : ""}">${esc(title)}</span>`;
    }
    case "email": return `<a href="mailto:${esc(value)}" data-stop>${esc(value)}</a>`;
    case "url": return safeUrl(value) ? `<a href="${esc(safeUrl(value))}" target="_blank" rel="noopener noreferrer" data-stop>${esc(shortUrl(value))}</a>` : esc(value);
    case "phone": return `<a href="tel:${esc(String(value).replace(/[^\d+]/g, ""))}" data-stop>${esc(value)}</a>`;
    case "longtext": { const s = String(value); return esc(s.length > 90 ? s.slice(0, 90) + "…" : s); }
    default: return esc(displayText(field, value, links));
  }
}

/** Only http(s) addresses become links (never javascript: and friends). */
export function safeUrl(value) {
  try {
    const u = new URL(String(value));
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : "";
  } catch { return ""; }
}
const shortUrl = (v) => String(v).replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");

// ─── converting values (from forms, files and other apps) ───────────────────

export function toNumber(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (isEmpty(v)) return null;
  let s = String(v).trim().replace(/[\s  ']/g, "").replace(/[^\d.,+\-eE]/g, "");
  if (!s) return null;
  const lastDot = s.lastIndexOf("."), lastComma = s.lastIndexOf(",");
  if (lastDot >= 0 && lastComma >= 0) {
    // both: the later one is the decimal mark
    s = lastComma > lastDot ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  } else if (lastComma >= 0) {
    s = /^[-+]?\d{1,3}(,\d{3})+$/.test(s) ? s.replace(/,/g, "") : s.replace(",", ".");
  } else if (/^[-+]?\d{1,3}(\.\d{3}){2,}$/.test(s)) {
    s = s.replace(/\./g, "");
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

const pad = (n) => String(n).padStart(2, "0");
const localDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localDateTime = (d) => `${localDate(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** "YYYY-MM-DD" when that day exists (no 31 February), else null. */
function realDate(y, month, day) {
  const d = new Date(y, month - 1, day);
  return d.getFullYear() === y && d.getMonth() === month - 1 && d.getDate() === day ? `${y}-${pad(month)}-${pad(day)}` : null;
}

/** Any date-like value as "YYYY-MM-DD", or null. */
export function toDate(v) {
  if (isEmpty(v)) return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : localDate(v);
  if (typeof v === "number") {
    if (v > 20000 && v < 80000) return new Date(Math.round((v - 25569) * 86400000)).toISOString().slice(0, 10); // a spreadsheet day number
    return null;
  }
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:$|[T\s])/);
  if (m) {
    if (/[T\s]\d/.test(s) && /(Z|[+-]\d\d:?\d\d)$/.test(s)) { const d = new Date(s); if (!Number.isNaN(d.getTime())) return localDate(d); }
    return realDate(Number(m[1]), Number(m[2]), Number(m[3]));
  }
  m = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})/);
  if (m) {
    let [a, b, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (y < 100) y += y < 70 ? 2000 : 1900;
    let day = a, month = b;
    if (a > 12) { day = a; month = b; } else if (b > 12) { day = b; month = a; } else if (formats.dateOrder === "mdy") { day = b; month = a; }
    return realDate(y, month, day);
  }
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : localDate(new Date(t));
}

/** Any date-time value as local "YYYY-MM-DDTHH:MM", or null. */
export function toDateTime(v) {
  if (isEmpty(v)) return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : localDateTime(v);
  if (typeof v === "number" && v > 20000 && v < 80000) return new Date(Math.round((v - 25569) * 86400000)).toISOString().slice(0, 16);
  const s = String(v).trim();
  const m = s.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(:\d{2}(\.\d+)?)?$/);
  if (m) return `${m[1]}T${m[2]}`;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return `${s}T00:00`;
  const t = Date.parse(s);
  if (!Number.isNaN(t)) return localDateTime(new Date(t));
  const d = toDate(s);
  return d ? `${d}T00:00` : null;
}

const YES = new Set(["true", "1", "yes", "y", "x", "ja", "j", "oui", "si", "sí", "wahr", "vrai", "on", "✓", "✔", "checked"]);
const NO = new Set(["false", "0", "no", "n", "nein", "non", "falsch", "faux", "off", "-", "unchecked"]);
export function toBool(v) {
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  if (isEmpty(v)) return false;
  return YES.has(String(v).trim().toLowerCase());
}
const boolOrNull = (v) => {
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  if (isEmpty(v)) return null;
  const s = String(v).trim().toLowerCase();
  return YES.has(s) ? true : NO.has(s) ? false : null;
};

/**
 * A raw value (a spreadsheet cell, a CSV string) as this field's value.
 * Returns {value, problem}: problem is a short text when the cell could not be read.
 */
export function coerce(field, raw, links) {
  if (isEmpty(raw) || (typeof raw === "string" && raw.trim() === "")) return { value: null, problem: "" };
  switch (field.type) {
    case "number": case "money": {
      const n = toNumber(raw);
      return n == null ? { value: null, problem: "not a number" } : { value: n, problem: "" };
    }
    case "date": { const d = toDate(raw); return d ? { value: d, problem: "" } : { value: null, problem: "not a date" }; }
    case "datetime": { const d = toDateTime(raw); return d ? { value: d, problem: "" } : { value: null, problem: "not a date" }; }
    case "bool": { const b = boolOrNull(raw); return b == null ? { value: null, problem: "not yes or no" } : { value: b, problem: "" }; }
    case "link": {
      const row = links ? links.resolve(field.table, raw) : null;
      return row ? { value: row.id, problem: "" } : { value: null, problem: "no matching row" };
    }
    case "select": {
      const s = String(raw).trim();
      const hit = (field.options || []).find((o) => o.toLowerCase() === s.toLowerCase());
      return { value: hit || s, problem: hit || !(field.options || []).length ? "" : "not one of the choices" };
    }
    case "url": return { value: normalizeUrl(raw), problem: "" };
    default: return { value: raw instanceof Date ? localDate(raw) : String(raw).trim(), problem: "" };
  }
}

export function normalizeUrl(v) {
  const s = String(v ?? "").trim();
  if (!s) return "";
  return /^[a-z][a-z0-9+.-]*:/i.test(s) ? s : /^[\w-]+(\.[\w-]+)+/.test(s) ? `https://${s}` : s;
}

// ─── checking a value before it is saved ────────────────────────────────────

/** An error message for a form value, or "" when it is fine. */
export function validate(field, value) {
  if (field.type === "bool") return "";
  if (isEmpty(value)) return field.required ? "Please fill this in." : "";
  switch (field.type) {
    case "number": case "money": return toNumber(value) == null ? "Enter a number." : "";
    case "email": return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(value)) ? "" : "Enter an email address like name@example.com.";
    case "url": return safeUrl(value) ? "" : "Enter a full web address, like https://example.com.";
    case "phone": return /^\+?[\d\s().\/-]{5,24}$/.test(String(value)) && String(value).replace(/\D/g, "").length >= 5 ? "" : "Enter a phone number (digits, spaces, + and -).";
    case "date": return toDate(value) ? "" : "Enter a date.";
    case "datetime": return toDateTime(value) ? "" : "Enter a date and time.";
    default: return "";
  }
}

// ─── sorting ────────────────────────────────────────────────────────────────

/** A value to sort by (numbers stay numbers, everything else becomes comparable text). */
export function sortKey(field, value, links) {
  if (isEmpty(value)) return null;
  switch (field.type) {
    case "number": case "money": return toNumber(value);
    case "bool": return toBool(value) ? 1 : 0;
    case "date": return toDate(value) || String(value);
    case "datetime": return toDateTime(value) || String(value);
    case "link": return links ? links.titleOfValue(field.table, value).toLowerCase() : String(value);
    default: return String(value).toLowerCase();
  }
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
export function compareKeys(a, b) {
  if (a === b) return 0;
  if (a == null) return 1;                 // empty values go last
  if (b == null) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return collator.compare(String(a), String(b));
}

// ─── filtering ──────────────────────────────────────────────────────────────
//
// A filter is {fieldName: condition}. The same shape is used by the filter panel and by the
// "views" in records.json:
//   "Ordered"                    equals (a link: the row's id or its title)
//   ["Ordered", "In stock"]      any of these
//   true / false                 a yes/no field
//   {"min": 10, "max": 99}       a number or money range (either end may be left out)
//   {"from": "2026-01-01", "to": "2026-03-31"}   a date range
//   {"contains": "laptop"}       text that contains these letters

export function matches(field, value, cond, links) {
  if (cond === undefined || cond === null || cond === "") return true;
  if (Array.isArray(cond)) return cond.length === 0 || cond.some((c) => equals(field, value, c, links));
  if (typeof cond === "boolean") return toBool(value) === cond;
  if (typeof cond === "object") {
    if ("contains" in cond) {
      if (!cond.contains) return true;
      return displayText(field, value, links).toLowerCase().includes(String(cond.contains).toLowerCase());
    }
    if ("min" in cond || "max" in cond) {
      const n = toNumber(value);
      if (n == null) return isEmpty(cond.min) && isEmpty(cond.max);
      if (!isEmpty(cond.min) && n < Number(cond.min)) return false;
      if (!isEmpty(cond.max) && n > Number(cond.max)) return false;
      return true;
    }
    if ("from" in cond || "to" in cond) {
      const d = field.type === "datetime" ? (toDateTime(value) || "").slice(0, 10) : toDate(value);
      if (!d) return !cond.from && !cond.to;
      if (cond.from && d < cond.from) return false;
      if (cond.to && d > cond.to) return false;
      return true;
    }
    return true;
  }
  return equals(field, value, cond, links);
}

function equals(field, value, cond, links) {
  if (field.type === "bool") return toBool(value) === toBool(cond);
  if (NUMERIC.has(field.type)) return toNumber(value) === toNumber(cond);
  if (field.type === "link") {
    if (isEmpty(value)) return isEmpty(cond);
    if (String(value) === String(cond)) return true;
    const row = links && links.resolve(field.table, value);
    const target = links && links.resolve(field.table, cond);
    return !!row && row === target;
  }
  if (field.type === "date") return toDate(value) === toDate(cond);
  return String(value ?? "").toLowerCase() === String(cond ?? "").toLowerCase();
}

/** Is a filter condition doing anything? */
export function isActive(cond) {
  if (cond === undefined || cond === null || cond === "") return false;
  if (Array.isArray(cond)) return cond.length > 0;
  if (typeof cond === "object") return Object.values(cond).some((v) => !isEmpty(v));
  return true;
}

/** A filter condition in words ("Status is Lent or Repair"). */
export function describe(field, cond, links) {
  const label = field.label;
  if (Array.isArray(cond)) return `${label}: ${cond.map((c) => field.type === "link" && links ? links.titleOfValue(field.table, c) : c).join(" or ")}`;
  if (typeof cond === "boolean") return `${label}: ${cond ? "yes" : "no"}`;
  if (cond && typeof cond === "object") {
    if ("contains" in cond) return `${label} contains “${cond.contains}”`;
    const show = (v) => (field.type === "money" ? formatMoney(Number(v)) : NUMERIC.has(field.type) ? formatNumber(Number(v)) : displayText({ type: "date" }, v));
    const lo = cond.min ?? cond.from, hi = cond.max ?? cond.to;
    if (!isEmpty(lo) && !isEmpty(hi)) return `${label}: ${show(lo)} – ${show(hi)}`;
    if (!isEmpty(lo)) return `${label} from ${show(lo)}`;
    return `${label} up to ${show(hi)}`;
  }
  return `${label}: ${field.type === "link" && links ? links.titleOfValue(field.table, cond) : cond}`;
}
