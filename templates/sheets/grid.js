// The grid: column letters, row numbers and cells, drawn only where the screen shows them
// (so 2,000 rows scroll as smoothly as 20). Selection, keyboard, mouse and touch, the cell
// editor, and column widths live here. What a cell holds comes from the app through `api`.

import { colName } from "./formula.js";
import { esc } from "./lib/ui.js";

export const ROW_H = 26;          // every row has the same height
const HEAD_H = 26;                // the row of column letters
const ROWHEAD_W = 52;             // the column of row numbers
const OVERSCAN = 6;               // extra rows drawn above and below the screen

/**
 * api = {
 *   sheet()                     the sheet shown: {rows, cols, widths}
 *   defaultWidth                width of a column nobody resized
 *   display(r, c)               -> null | {text, cls}     what the cell shows
 *   input(r, c)                 -> the text typed into the cell ("=SUM(A1:A3)")
 *   readOnly()                  -> true when changes are not allowed
 *   commit(r, c, text)          store a typed value
 *   clear(rect)                 empty the cells of a rectangle
 *   grow(rows, cols)            make the sheet at least this big
 *   setWidth(c, px)             a column was resized
 *   onSelect(sel)               the selection changed
 *   onEditText(text)            the cell editor's text changed (formula bar follows)
 *   shortcut(name, event)       ctrl+z, ctrl+y, ctrl+b, ctrl+d ... -> true when handled
 *   notice(text)                tell the person something (read-only, ...)
 * }
 */
export function createGrid(el, api) {
  el.innerHTML = `
    <div class="g-inner">
      <div class="g-colheads"><div class="g-corner" title="Select all"></div><div class="g-coltrack"></div></div>
      <div class="g-rowheads"></div>
      <div class="g-cells">
        <div class="g-lines"></div><div class="g-content"></div>
        <div class="g-copy" hidden></div><div class="g-sel" hidden></div><div class="g-active"></div>
        <textarea class="g-editor" hidden spellcheck="false" aria-label="Cell editor"></textarea>
      </div>
    </div>`;
  const $ = (s) => el.querySelector(s);
  const inner = $(".g-inner"), coltrack = $(".g-coltrack"), rowheads = $(".g-rowheads"), cellsEl = $(".g-cells");
  const lines = $(".g-lines"), content = $(".g-content"), selEl = $(".g-sel"), activeEl = $(".g-active");
  const copyEl = $(".g-copy"), editor = $(".g-editor"), corner = $(".g-corner");

  let colX = [0];                         // left edge of every column (prefix sums of the widths)
  let sel = { ar: 0, ac: 0, fr: 0, fc: 0 }; // active cell (ar, ac) and the other corner (fr, fc)
  let editing = null;                     // {r, c, typed: bool}
  let frame = 0;

  // ─── sizes ────────────────────────────────────────────────────────────────

  const widthOf = (c) => api.sheet().widths?.[c] || api.defaultWidth;
  function layout() {
    const s = api.sheet();
    if (!s) return;
    colX = [0];
    for (let c = 0; c < s.cols; c++) colX.push(colX[c] + widthOf(c));
    inner.style.width = ROWHEAD_W + colX[s.cols] + "px";
    inner.style.height = HEAD_H + s.rows * ROW_H + "px";
    rowheads.style.height = s.rows * ROW_H + "px";
    cellsEl.style.width = colX[s.cols] + "px";
    cellsEl.style.height = s.rows * ROW_H + "px";
  }
  function colAt(x) {                      // binary search: the column under x
    let lo = 0, hi = colX.length - 2;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (colX[mid] <= x) lo = mid; else hi = mid - 1; }
    return Math.max(0, lo);
  }
  const rect = () => ({ r1: Math.min(sel.ar, sel.fr), c1: Math.min(sel.ac, sel.fc), r2: Math.max(sel.ar, sel.fr), c2: Math.max(sel.ac, sel.fc) });

  // ─── drawing ──────────────────────────────────────────────────────────────

  let measureCtx = null;
  function textWidth(text, bold) {
    measureCtx ??= document.createElement("canvas").getContext("2d");
    const cs = getComputedStyle(content);
    measureCtx.font = `${bold ? 650 : 400} ${cs.fontSize} ${cs.fontFamily}`;
    return measureCtx.measureText(text).width;
  }

  function render() {
    frame = 0;
    const s = api.sheet();
    if (!s) return;
    const r0 = Math.max(0, Math.floor(el.scrollTop / ROW_H) - OVERSCAN);
    const r1 = Math.min(s.rows - 1, Math.ceil((el.scrollTop + el.clientHeight) / ROW_H) + OVERSCAN);
    const c0 = Math.max(0, colAt(el.scrollLeft) - 1);
    const c1 = Math.min(s.cols - 1, colAt(el.scrollLeft + el.clientWidth) + 1);
    const R = rect();

    let h = "";
    for (let c = c0; c <= c1; c++) {
      const on = c >= R.c1 && c <= R.c2 ? " on" : "";
      h += `<div class="g-colhead${on}" data-c="${c}" style="left:${colX[c]}px;width:${widthOf(c)}px">${colName(c)}<span class="g-resize" data-c="${c}"></span></div>`;
    }
    coltrack.innerHTML = h;

    h = "";
    for (let r = r0; r <= r1; r++) {
      const on = r >= R.r1 && r <= R.r2 ? " on" : "";
      h += `<div class="g-rowhead${on}" data-r="${r}" style="top:${r * ROW_H}px">${r + 1}</div>`;
    }
    rowheads.innerHTML = h;

    h = "";
    for (let c = c0; c <= c1 + 1 && c <= s.cols; c++) h += `<div class="g-vline" style="left:${colX[c] - 1}px"></div>`;
    lines.innerHTML = h;

    h = "";
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const d = api.display(r, c);
        if (!d || d.text === "") continue;
        let w = widthOf(c);
        let cls = d.cls;
        // left-aligned text may run on into empty cells to its right, as elsewhere
        if (d.flow) {
          const need = textWidth(d.text, d.cls.includes(" b")) + 10;
          let k = c + 1;
          while (w < need && k < s.cols && !api.display(r, k)?.text) { w += widthOf(k); k++; }
          if (k > c + 1) cls += " ov";
        }
        h += `<div class="${cls}" style="top:${r * ROW_H}px;left:${colX[c]}px;width:${w}px">${esc(d.text)}</div>`;
      }
    }
    content.innerHTML = h;
    drawSelection();
    if (r1 >= s.rows - OVERSCAN - 2) api.grow(s.rows + 50, s.cols);   // near the bottom: more rows
    if (c1 >= s.cols - 2 && el.scrollLeft > 0) api.grow(s.rows, s.cols + 5);
  }
  const schedule = () => { if (!frame) frame = requestAnimationFrame(render); };

  function box(r1, c1, r2, c2) {
    return { left: colX[c1], top: r1 * ROW_H, width: colX[c2 + 1] - colX[c1], height: (r2 - r1 + 1) * ROW_H };
  }
  function place(node, b) {
    Object.assign(node.style, { left: b.left + "px", top: b.top + "px", width: b.width + "px", height: b.height + "px" });
  }
  function drawSelection() {
    const R = rect();
    const multi = R.r1 !== R.r2 || R.c1 !== R.c2;
    selEl.hidden = !multi;
    if (multi) place(selEl, box(R.r1, R.c1, R.r2, R.c2));
    place(activeEl, box(sel.ar, sel.ac, sel.ar, sel.ac));
  }

  // ─── selection and moving around ──────────────────────────────────────────

  function select(next, { scroll = true } = {}) {
    const s = api.sheet();
    const fit = (r, c) => [Math.max(0, r), Math.max(0, c)];
    [next.ar, next.ac] = fit(next.ar, next.ac);
    [next.fr, next.fc] = fit(next.fr, next.fc);
    const needRows = Math.max(next.ar, next.fr) + 1, needCols = Math.max(next.ac, next.fc) + 1;
    if (needRows > s.rows || needCols > s.cols) api.grow(Math.max(s.rows, needRows + 20), Math.max(s.cols, needCols));
    sel = next;
    if (scroll) ensureVisible(sel.fr, sel.fc);
    render();
    api.onSelect(rect(), { r: sel.ar, c: sel.ac });
  }

  function ensureVisible(r, c) {
    const top = r * ROW_H, bottom = top + ROW_H;
    const viewH = el.clientHeight - HEAD_H, viewW = el.clientWidth - ROWHEAD_W;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (bottom > el.scrollTop + viewH) el.scrollTop = bottom - viewH;
    const left = colX[c], right = colX[c + 1] ?? left;
    if (left < el.scrollLeft) el.scrollLeft = left;
    else if (right > el.scrollLeft + viewW) el.scrollLeft = right - viewW;
  }

  const hasText = (r, c) => !!api.display(r, c)?.text;
  // ctrl+arrow: to the edge of the data block, as elsewhere
  function jump(r, c, dr, dc) {
    const s = api.sheet();
    const inside = (rr, cc) => rr >= 0 && cc >= 0 && rr < s.rows && cc < s.cols;
    let nr = r + dr, nc = c + dc;
    if (!inside(nr, nc)) return [r, c];
    if (hasText(r, c) && hasText(nr, nc)) {
      while (inside(nr + dr, nc + dc) && hasText(nr + dr, nc + dc)) { nr += dr; nc += dc; }
    } else {
      while (inside(nr + dr, nc + dc) && !hasText(nr, nc)) { nr += dr; nc += dc; }
    }
    return [nr, nc];
  }

  function move(dr, dc, extend = false, toEdge = false) {
    const fromR = extend ? sel.fr : sel.ar, fromC = extend ? sel.fc : sel.ac;
    let [r, c] = toEdge ? jump(fromR, fromC, dr, dc) : [fromR + dr, fromC + dc];
    r = Math.max(0, r); c = Math.max(0, c);
    if (extend) select({ ...sel, fr: r, fc: c });
    else select({ ar: r, ac: c, fr: r, fc: c });
  }

  // ─── editing a cell ───────────────────────────────────────────────────────

  function startEdit(initial = null) {
    if (api.readOnly()) { api.notice("read-only"); return; }
    editing = { r: sel.ar, c: sel.ac, typed: initial != null };
    ensureVisible(sel.ar, sel.ac);
    const b = box(sel.ar, sel.ac, sel.ar, sel.ac);
    Object.assign(editor.style, { left: b.left + "px", top: b.top + "px", minWidth: b.width + "px", minHeight: b.height + "px",
                                  width: b.width + "px", height: b.height + "px" });
    editor.value = initial ?? api.input(sel.ar, sel.ac);
    editor.hidden = false;
    fitEditor();
    editor.focus({ preventScroll: true });
    editor.setSelectionRange(editor.value.length, editor.value.length);
    api.onEditText(editor.value, true);
  }
  function fitEditor() {
    editor.style.width = "0px";
    editor.style.width = Math.min(Math.max(editor.scrollWidth + 4, parseFloat(editor.style.minWidth)), 640) + "px";
    editor.style.height = "0px";
    editor.style.height = Math.max(editor.scrollHeight, ROW_H) + "px";
  }
  function finishEdit(save, dr = 0, dc = 0) {
    if (!editing) return;
    const { r, c } = editing;
    const text = editor.value;
    editing = null;
    editor.hidden = true;
    if (save) api.commit(r, c, text);
    el.focus({ preventScroll: true });
    if (dr || dc) move(dr, dc); else { render(); api.onSelect(rect(), { r: sel.ar, c: sel.ac }); }
  }

  editor.addEventListener("input", () => { fitEditor(); api.onEditText(editor.value, false); });
  editor.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter" && !e.altKey) { e.preventDefault(); finishEdit(true, e.shiftKey ? -1 : 1, 0); }
    else if (e.key === "Enter" && e.altKey) {                              // a line break in the cell
      e.preventDefault();
      const p = editor.selectionStart;
      editor.setRangeText("\n", p, editor.selectionEnd, "end");
      fitEditor(); api.onEditText(editor.value, false);
    }
    else if (e.key === "Tab") { e.preventDefault(); finishEdit(true, 0, e.shiftKey ? -1 : 1); }
    else if (e.key === "Escape") { e.preventDefault(); finishEdit(false); }
    else if (editing?.typed && !editor.value.startsWith("=") && e.key.startsWith("Arrow")) {
      e.preventDefault();
      const d = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[e.key];
      finishEdit(true, d[0], d[1]);
    }
  });
  editor.addEventListener("blur", () => { if (editing) finishEdit(true); });

  // ─── keyboard on the grid ─────────────────────────────────────────────────

  el.addEventListener("keydown", (e) => {
    if (e.target !== el) return;
    const ctrl = e.ctrlKey || e.metaKey;
    const page = Math.max(1, Math.floor((el.clientHeight - HEAD_H) / ROW_H) - 1);
    const arrows = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    if (arrows[e.key]) { e.preventDefault(); move(...arrows[e.key], e.shiftKey, ctrl); return; }
    if (ctrl && api.shortcut(e.key.toLowerCase(), e)) { e.preventDefault(); return; }
    switch (e.key) {
      case "Tab": e.preventDefault(); move(0, e.shiftKey ? -1 : 1); return;
      case "Enter": e.preventDefault(); move(e.shiftKey ? -1 : 1, 0); return;
      case "F2": e.preventDefault(); startEdit(); return;
      case "Delete": case "Backspace":
        e.preventDefault();
        if (api.readOnly()) api.notice("read-only"); else api.clear(rect());
        return;
      case "Escape": showCopy(null); return;
      case "PageDown": e.preventDefault(); move(page, 0, e.shiftKey); return;
      case "PageUp": e.preventDefault(); move(-page, 0, e.shiftKey); return;
      case "Home": e.preventDefault(); ctrl ? select({ ar: 0, ac: 0, fr: 0, fc: 0 }) : move(0, -sel.ac, e.shiftKey); return;
    }
    if (ctrl && e.key.toLowerCase() === "a") { e.preventDefault(); selectAll(); return; }
    if (e.key.length === 1 && !ctrl && !e.altKey) { e.preventDefault(); startEdit(e.key); }
  });

  function selectAll() { const s = api.sheet(); select({ ar: 0, ac: 0, fr: s.rows - 1, fc: s.cols - 1 }, { scroll: false }); }

  // ─── mouse and touch ──────────────────────────────────────────────────────

  function cellFromPoint(x, y) {
    const b = cellsEl.getBoundingClientRect();
    const s = api.sheet();
    return { r: Math.min(s.rows - 1, Math.max(0, Math.floor((y - b.top) / ROW_H))), c: Math.min(s.cols - 1, colAt(x - b.left)) };
  }

  let drag = null;
  cellsEl.addEventListener("pointerdown", (e) => {
    if (e.target === editor || e.button > 0) return;
    const { r, c } = cellFromPoint(e.clientX, e.clientY);
    if (e.pointerType === "touch") { drag = { touch: true, x: e.clientX, y: e.clientY, r, c }; return; }   // a tap selects, a swipe scrolls
    e.preventDefault();
    if (editing) finishEdit(true);
    el.focus({ preventScroll: true });
    if (e.shiftKey) select({ ...sel, fr: r, fc: c }, { scroll: false });
    else select({ ar: r, ac: c, fr: r, fc: c }, { scroll: false });
    drag = { kind: "cells" };
  });
  cellsEl.addEventListener("dblclick", (e) => { if (e.target !== editor) startEdit(); });

  coltrack.addEventListener("pointerdown", (e) => {
    const handle = e.target.closest(".g-resize");
    if (handle) { e.preventDefault(); e.stopPropagation(); startResize(+handle.dataset.c, e); return; }
    const head = e.target.closest(".g-colhead");
    if (!head || e.pointerType === "touch" && e.isPrimary === false) return;
    e.preventDefault();
    if (editing) finishEdit(true);
    el.focus({ preventScroll: true });
    const c = +head.dataset.c, last = api.sheet().rows - 1;
    if (e.shiftKey) select({ ar: 0, ac: sel.ac, fr: last, fc: c }, { scroll: false });
    else select({ ar: 0, ac: c, fr: last, fc: c }, { scroll: false });
    drag = { kind: "cols" };
  });
  rowheads.addEventListener("pointerdown", (e) => {
    const head = e.target.closest(".g-rowhead");
    if (!head) return;
    e.preventDefault();
    if (editing) finishEdit(true);
    el.focus({ preventScroll: true });
    const r = +head.dataset.r, last = api.sheet().cols - 1;
    if (e.shiftKey) select({ ar: sel.ar, ac: 0, fr: r, fc: last }, { scroll: false });
    else select({ ar: r, ac: 0, fr: r, fc: last }, { scroll: false });
    drag = { kind: "rows" };
  });
  corner.addEventListener("pointerdown", (e) => { e.preventDefault(); el.focus({ preventScroll: true }); selectAll(); });

  window.addEventListener("pointermove", (e) => {
    if (!drag || drag.touch) return;
    const { r, c } = cellFromPoint(e.clientX, e.clientY);
    const b = el.getBoundingClientRect();           // drag past the edge: scroll along
    if (e.clientY > b.bottom - 8) el.scrollTop += ROW_H;
    else if (e.clientY < b.top + HEAD_H) el.scrollTop -= ROW_H;
    if (e.clientX > b.right - 8) el.scrollLeft += 40;
    else if (e.clientX < b.left + ROWHEAD_W) el.scrollLeft -= 40;
    if (drag.kind === "cells" && (r !== sel.fr || c !== sel.fc)) select({ ...sel, fr: r, fc: c }, { scroll: false });
    if (drag.kind === "cols" && c !== sel.fc) select({ ...sel, fc: c }, { scroll: false });
    if (drag.kind === "rows" && r !== sel.fr) select({ ...sel, fr: r }, { scroll: false });
  });
  window.addEventListener("pointerup", (e) => {
    if (drag?.touch) {
      const moved = Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y) > 10;
      if (!moved) {
        const { r, c } = drag;
        if (editing) finishEdit(true);
        if (r === sel.ar && c === sel.ac && sel.ar === sel.fr && sel.ac === sel.fc) startEdit();   // tap again to edit
        else { el.focus({ preventScroll: true }); select({ ar: r, ac: c, fr: r, fc: c }, { scroll: false }); }
      }
    }
    drag = null;
  });

  function startResize(c, e) {
    const startX = e.clientX, startW = widthOf(c);
    const s = api.sheet();
    const moveFn = (ev) => {
      s.widths = s.widths || {};
      s.widths[c] = Math.max(32, Math.round(startW + ev.clientX - startX));
      layout(); render();
    };
    const up = () => {
      window.removeEventListener("pointermove", moveFn);
      window.removeEventListener("pointerup", up);
      api.setWidth(c, widthOf(c));
    };
    window.addEventListener("pointermove", moveFn);
    window.addEventListener("pointerup", up);
  }
  coltrack.addEventListener("dblclick", (e) => {     // double-click a column edge: fit the widest text
    const handle = e.target.closest(".g-resize");
    if (!handle) return;
    const c = +handle.dataset.c, s = api.sheet();
    let w = 40;
    for (let r = 0; r < s.rows; r++) { const d = api.display(r, c); if (d?.text) w = Math.max(w, textWidth(d.text, d.cls.includes(" b")) + 16); }
    s.widths = s.widths || {};
    s.widths[c] = Math.min(480, Math.ceil(w));
    layout(); render(); api.setWidth(c, s.widths[c]);
  });

  el.addEventListener("scroll", schedule, { passive: true });
  new ResizeObserver(schedule).observe(el);

  // the dashed border around copied cells
  function showCopy(r) {
    copyEl.hidden = !r;
    if (r) place(copyEl, box(r.r1, r.c1, r.r2, r.c2));
  }

  return {
    refresh() { layout(); render(); },
    render: schedule,
    rect,
    active: () => ({ r: sel.ar, c: sel.ac }),
    select(r1, c1, r2 = r1, c2 = c1) { select({ ar: r1, ac: c1, fr: r2, fc: c2 }); },
    startEdit,
    isEditing: () => !!editing,
    editorText(text) { if (editing) { editor.value = text; fitEditor(); } },
    finishEdit,
    showCopy,
    focus: () => el.focus({ preventScroll: true }),
    resetScroll() { el.scrollTop = 0; el.scrollLeft = 0; },
  };
}
