// Dialogs, menus and small questions, built on the browser's own <dialog> element.

import { esc } from "./lib/ui.js";
import { icon } from "./icons.js";

/**
 * Opens a dialog. `html` is the body (already escaped); returns the <dialog> element.
 * It is removed from the page when closed. Buttons with [data-close] close it.
 */
export function openDialog({ title, html, wide = false, onClose } = {}) {
  const d = document.createElement("dialog");
  d.className = `dlg${wide ? " wide" : ""}`;
  d.innerHTML = `
    <div class="dlg-head"><h2>${esc(title)}</h2>
      <button type="button" class="btn ghost icon-btn" data-close aria-label="Close">${icon("x")}</button></div>
    <div class="dlg-body">${html}</div>`;
  d.addEventListener("click", (e) => {
    if (e.target.closest("[data-close]")) d.close();
    else if (e.target === d) d.close();          // a click on the backdrop
  });
  d.addEventListener("close", () => { onClose?.(d); d.remove(); });
  document.body.append(d);
  d.showModal();
  return d;
}

/** Asks a yes/no question; resolves true or false. */
export function confirmDialog(message, { yes = "OK", danger = false, title = "Please confirm" } = {}) {
  return new Promise((resolve) => {
    let answer = false;
    const d = openDialog({
      title,
      html: `<p>${esc(message)}</p>
        <div class="dlg-actions"><button type="button" class="btn" data-close>Cancel</button>
        <button type="button" class="btn ${danger ? "danger-solid" : "primary"}" data-yes>${esc(yes)}</button></div>`,
      onClose: () => resolve(answer),
    });
    d.querySelector("[data-yes]").addEventListener("click", () => { answer = true; d.close(); });
    d.querySelector("[data-yes]").focus();
  });
}

/** Asks for one line of text; resolves the text or null. */
export function promptDialog(label, { value = "", title = "", ok = "OK", hint = "" } = {}) {
  return new Promise((resolve) => {
    let answer = null;
    const d = openDialog({
      title: title || label,
      html: `<form method="dialog" class="prompt-form">
        <div class="field"><label for="prompt-input">${esc(label)}</label>
        <input type="text" id="prompt-input" value="${esc(value)}" required autocomplete="off">
        ${hint ? `<div class="hint">${esc(hint)}</div>` : ""}</div>
        <div class="dlg-actions"><button type="button" class="btn" data-close>Cancel</button>
        <button type="submit" class="btn primary">${esc(ok)}</button></div></form>`,
      onClose: () => resolve(answer),
    });
    const input = d.querySelector("input");
    input.select();
    d.querySelector("form").addEventListener("submit", (e) => {
      e.preventDefault();
      if (!input.value.trim()) return;
      answer = input.value.trim();
      d.close();
    });
  });
}

/**
 * A small menu or panel under a button. `build(panel)` fills it. Closes on Escape, on a click
 * outside, or when build's content calls close(). On a phone it slides up from the bottom.
 */
let openPop = null;
export function popover(anchor, build, { className = "" } = {}) {
  if (openPop) { const same = openPop.anchor === anchor; openPop.close(); if (same) return null; }
  const panel = document.createElement("div");
  panel.className = `pop ${className}`;
  panel.setAttribute("role", "dialog");
  const close = () => {
    panel.remove();
    document.removeEventListener("pointerdown", outside, true);
    document.removeEventListener("keydown", onKey, true);
    anchor.setAttribute("aria-expanded", "false");
    if (openPop?.panel === panel) openPop = null;
  };
  const outside = (e) => { if (!panel.contains(e.target) && !anchor.contains(e.target)) close(); };
  const onKey = (e) => { if (e.key === "Escape") { close(); anchor.focus(); } };
  build(panel, close);
  document.body.append(panel);
  place(panel, anchor);
  anchor.setAttribute("aria-expanded", "true");
  setTimeout(() => {
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", onKey, true);
  });
  openPop = { anchor, panel, close };
  panel.querySelector("input, select, button")?.focus({ preventScroll: true });
  return { panel, close };
}

function place(panel, anchor) {
  if (window.matchMedia("(max-width: 640px)").matches) { panel.classList.add("sheet"); return; }
  const r = anchor.getBoundingClientRect();
  const w = panel.offsetWidth;
  let left = r.left + window.scrollX;
  if (left + w > window.scrollX + document.documentElement.clientWidth - 12) left = r.right + window.scrollX - w;
  panel.style.left = `${Math.max(12, left)}px`;
  panel.style.top = `${r.bottom + window.scrollY + 6}px`;
}

export function closePopover() { openPop?.close(); }
