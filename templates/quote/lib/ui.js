// Small helpers every template uses: safe HTML, toasts, dates, downloads.

/** Escape text for innerHTML. Use it for EVERYTHING that came from a person or a table. */
export function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

/** A short message at the bottom of the page; kind "bad" for errors. */
export function toast(message, kind = "") {
  let box = document.querySelector(".toasts");
  if (!box) { box = Object.assign(document.createElement("div"), { className: "toasts" }); box.setAttribute("aria-live", "polite"); document.body.append(box); }
  const t = Object.assign(document.createElement("div"), { className: `toast ${kind}`, textContent: message });
  box.append(t);
  setTimeout(() => t.remove(), kind === "bad" ? 6000 : 3500);
}

/** Show an SDK error in plain words. */
export function showError(err) {
  const words = { 401: "Please sign in first.", 403: "You aren't allowed to do that here.", 409: err?.message || "That isn't possible any more.",
                  413: "That is too big.", 429: "Too many at once; try again in a minute." };
  toast(words[err?.status] || err?.message || "Something went wrong.", "bad");
  console.error(err);
}

export function formatDate(iso, withTime = false) {
  if (!iso) return "";
  const d = new Date(iso);
  return withTime ? d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : d.toLocaleDateString(undefined, { dateStyle: "medium" });
}

/** Offer text or a Blob as a file to save. */
export function download(name, data, type = "text/plain") {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Rows of objects as CSV (Excel opens it). `columns`: the keys, in order; `labels`: the header
 *  for each (defaults to the keys). Text that a spreadsheet would run as a formula (starting with
 *  = + - @) gets a leading apostrophe. */
export function toCsv(rows, columns, labels) {
  const cols = columns || [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const cell = (v) => {
    let s = v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
    if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = (labels || cols).map((l) => cell(String(l ?? "")));
  return [head.join(","), ...rows.map((r) => cols.map((c) => cell(r[c])).join(","))].join("\n");
}
