// Design mode (editors only): tables, fields, choices, the title field and saved views.
// Works on a copy of the design; nothing changes until "Save design". On the platform it saves
// records.json into the app (and adds new shared tables to tables.json); in demo mode the design
// is kept in this browser.

import { esc, toast, showError } from "./lib/ui.js";
import { icon, typeIcon } from "./icons.js";
import { FIELD_TYPES, describe } from "./fields.js";
import { slug, saveDefinition, forgetBrowserDesign, DEFAULT_RULES, RESULT_TYPES } from "./store.js";
import { checkFormula } from "./formula.js";
import { confirmDialog } from "./widgets.js";

const STORAGE = {
  local: ["In this browser", "Each person keeps their own rows on their device. Works everywhere, nothing is shared."],
  shared: ["Shared", "Everybody who opens the app sees and changes the same rows (rules in tables.json)."],
  file: ["In the app", "Rows are part of the app's files: visitors read them, editors save changes into the app."],
};

let draft = null;          // the design being changed
let selected = null;       // the table being changed
let dirty = false;

/** Shows design mode in `main`. app: {sdk, def, from, links, onSaved(def, where), demo}. */
export function renderDesign(main, app, tableName) {
  if (!draft) { draft = structuredClone(app.def); dirty = false; }
  if (tableName && draft.tables.some((t) => t.name === tableName)) selected = tableName;
  if (!draft.tables.some((t) => t.name === selected)) selected = draft.tables[0]?.name || null;
  const table = draft.tables.find((t) => t.name === selected);

  main.innerHTML = `
    <section class="design">
      <div class="page-head">
        <div><h1>${icon("design")} Design</h1>
          <p class="muted">Tables, fields and views of this app. Nothing changes until you save.</p></div>
        <div class="row">
          <button type="button" class="btn" data-act="discard"${dirty ? "" : " disabled"}>Discard changes</button>
          <button type="button" class="btn primary" data-act="save"${dirty ? "" : " disabled"}>${icon("save")} Save design</button>
        </div>
      </div>
      ${app.demo ? `<div class="banner">${icon("info")}<div><strong>Demo mode:</strong> your design is kept in this browser.
          On the platform, saving writes <code>records.json</code> into the app as a new version.
          ${app.from === "browser" ? ` <button type="button" class="linklike" data-act="reset">Go back to the app's own design</button>` : ""}</div></div>`
        : `<div class="banner">${icon("info")}<div>Saving writes <code>records.json</code> into the app (a new version). Only the app's editors can save.</div></div>`}
      <div class="design-cols">
        <aside class="design-tables card flat">
          <div class="field"><label for="d-title">Name of this database</label>
            <input type="text" id="d-title" data-k="db-title" value="${esc(draft.title)}" placeholder="e.g. Equipment"></div>
          <div class="side-label">Tables</div>
          <ul class="d-tables">${draft.tables.map((t, i) => `
            <li class="${t.name === selected ? "on" : ""}">
              <button type="button" class="d-table-pick" data-pick="${esc(t.name)}">${icon("table")}<span>${esc(t.label)}</span>
                <span class="faint small">${t.fields.length}</span></button>
              <span class="d-move">
                <button type="button" class="btn ghost icon-btn small" data-tmove="${i}:-1" aria-label="Move ${esc(t.label)} up"${i === 0 ? " disabled" : ""}>${icon("up")}</button>
                <button type="button" class="btn ghost icon-btn small" data-tmove="${i}:1" aria-label="Move ${esc(t.label)} down"${i === draft.tables.length - 1 ? " disabled" : ""}>${icon("down")}</button>
              </span>
            </li>`).join("")}</ul>
          <button type="button" class="btn block" data-act="add-table">${icon("plus")} Add a table</button>
        </aside>
        <div class="design-main">${table ? tableEditor(table) : `<div class="card empty">Add a table to start.</div>`}</div>
      </div>
    </section>`;
  wire(main, main.querySelector(".design"), app);
}

function tableEditor(t) {
  const others = draft.tables.filter((x) => x.name !== t.name);
  return `
    <div class="card d-card">
      <div class="d-grid2">
        <div class="field"><label for="d-label">Table name</label>
          <input type="text" id="d-label" data-k="label" value="${esc(t.label)}"></div>
        <div class="field"><label for="d-name">Short name <span class="hint">${t._new ? "a-z, 0-9 and dashes" : "fixed once saved"}</span></label>
          <input type="text" id="d-name" data-k="name" value="${esc(t.name)}" class="mono" ${t._new ? "" : "readonly"} pattern="[a-z0-9][a-z0-9-]*"></div>
      </div>
      <fieldset class="field storage-pick"><legend>Where the rows are kept</legend>
        <div class="choice-cards">${Object.entries(STORAGE).map(([k, [title, text]]) => `
          <label class="choice-card${t.storage === k ? " on" : ""}"><input type="radio" name="d-storage" value="${k}" data-k="storage"${t.storage === k ? " checked" : ""}>
            <strong>${esc(title)}</strong><span>${esc(text)}</span></label>`).join("")}</div>
        ${t.storage === "shared" ? `<p class="hint">New shared tables are added to tables.json with: add ${DEFAULT_RULES.add.replace("_", " ")}, read ${DEFAULT_RULES.read.replace("_", " ")}, change editors. Rows already kept elsewhere don't move by themselves: an empty shared table offers to copy them in.</p>` : ""}
      </fieldset>
      <div class="field"><label for="d-titlefield">Title field <span class="hint">names a row in lists and links</span></label>
        <select id="d-titlefield" data-k="title_field">${t.fields.map((f) => `<option value="${esc(f.name)}"${f.name === t.title_field ? " selected" : ""}>${esc(f.label)}</option>`).join("")}</select></div>

      <h3 class="d-sub">Fields</h3>
      <ol class="d-fields">${t.fields.map((f, i) => fieldEditor(t, f, i, others)).join("")}</ol>
      <button type="button" class="btn" data-act="add-field">${icon("plus")} Add a field</button>

      <h3 class="d-sub">Saved views</h3>
      ${t.views.length ? `<ul class="d-views">${t.views.map((v, i) => `
        <li><input type="text" value="${esc(v.name)}" data-view="${i}" aria-label="View name">
          <span class="small muted">${esc(viewSummary(t, v))}</span>
          <button type="button" class="btn ghost icon-btn small danger" data-vdel="${i}" aria-label="Remove view ${esc(v.name)}">${icon("trash")}</button></li>`).join("")}</ul>`
        : `<p class="muted small">No saved views yet. In the table, set a search, filters and a sort, then choose “Save view”.</p>`}

      <div class="d-danger">
        <button type="button" class="btn danger" data-act="remove-table">${icon("trash")} Remove this table</button>
        <span class="hint">Its rows are not deleted; they come back if you add a table with the same short name.</span>
      </div>
    </div>`;
}

/** Is the formula fine? "" or what is wrong (shown under the formula as it is typed). */
function formulaProblem(t, f) {
  if (!f.formula.trim()) return "Write the formula, for example [qty] * [price].";
  return checkFormula(f.formula, t, new Map(draft.tables.map((x) => [x.name, x])), f);
}

/** The fields a formula may use, as buttons that put [name] into it. */
function formulaChips(t, f) {
  const chips = [];
  for (const x of t.fields) {
    if (x === f) continue;
    chips.push([`[${x.name}]`, x.label]);
    if (x.type === "link") {
      const target = draft.tables.find((y) => y.name === x.table);
      for (const y of (target?.fields || []).slice(0, 12)) chips.push([`[${x.name}.${y.name}]`, `${x.label} → ${y.label}`]);
    }
  }
  return chips.slice(0, 60).map(([ins, label]) => `<button type="button" class="chip-btn" data-ins="${esc(ins)}" title="${esc(ins)}">${esc(label)}</button>`).join("");
}

function fieldEditor(t, f, i, others) {
  const calc = typeof f.formula === "string";
  const types = calc ? FIELD_TYPES.filter(([k]) => RESULT_TYPES.has(k)) : FIELD_TYPES;
  const problem = calc ? formulaProblem(t, f) : "";
  return `
    <li class="d-field" data-field="${i}">
      <div class="d-field-row">
        <span class="d-move">
          <button type="button" class="btn ghost icon-btn small" data-fmove="${i}:-1" aria-label="Move ${esc(f.label)} up"${i === 0 ? " disabled" : ""}>${icon("up")}</button>
          <button type="button" class="btn ghost icon-btn small" data-fmove="${i}:1" aria-label="Move ${esc(f.label)} down"${i === t.fields.length - 1 ? " disabled" : ""}>${icon("down")}</button>
        </span>
        <span class="d-ico">${typeIcon(f.type)}</span>
        <input type="text" value="${esc(f.label)}" data-f="label" aria-label="Field label" class="d-flabel">
        <select data-f="type" aria-label="${calc ? "Result of" : "Type of"} ${esc(f.label)}">${types.map(([k, l]) => `<option value="${k}"${k === f.type ? " selected" : ""}>${esc(l)}</option>`).join("")}</select>
        ${calc ? "" : `<label class="d-req"><input type="checkbox" data-f="required"${f.required ? " checked" : ""}> Required</label>`}
        <label class="d-req" title="Worked out from other fields, like a spreadsheet formula"><input type="checkbox" data-f="calc"${calc ? " checked" : ""}> Calculated</label>
        <button type="button" class="btn ghost icon-btn small danger" data-fdel="${i}" aria-label="Remove ${esc(f.label)}">${icon("trash")}</button>
      </div>
      <div class="d-field-more">
        <span class="mono faint small" title="Short name (kept in the data)">${esc(f.name)}${f.name === t.title_field ? ' · <span class="badge accent">title</span>' : ""}</span>
        ${calc ? `<div class="d-formula">
          <label>Formula <span class="hint">fields in [ ], numbers, + − * / ^ &amp;, and IF, ROUND, SUM, DAYS…</span>
            <textarea data-f="formula" rows="2" class="mono" spellcheck="false">${esc(f.formula)}</textarea></label>
          <div class="d-calc-msg small${problem ? " bad" : " ok"}" role="status">${esc(problem || "The formula reads fine.")}</div>
          <div class="d-chips" aria-label="Fields to use">${formulaChips(t, f)}</div>
        </div>` : ""}
        ${!calc && f.type === "select" ? `<label class="d-opts">Choices <span class="hint">one per line</span>
          <textarea data-f="options" rows="3">${esc((f.options || []).join("\n"))}</textarea></label>` : ""}
        ${!calc && f.type === "link" ? `<label class="d-linkto">Links to
          <select data-f="table">${others.length ? others.map((o) => `<option value="${esc(o.name)}"${o.name === f.table ? " selected" : ""}>${esc(o.label)}</option>`).join("") : '<option value="">Add another table first</option>'}</select></label>` : ""}
      </div>
    </li>`;
}

function viewSummary(t, v) {
  const parts = [];
  for (const [name, cond] of Object.entries(v.filter || {})) {
    const f = t.fields.find((x) => x.name === name);
    if (f) parts.push(describe(f, cond, null));
  }
  if (v.search) parts.push(`search “${v.search}”`);
  const sorts = [].concat(v.sort || []);
  for (const s of sorts) {
    const f = t.fields.find((x) => x.name === String(s).replace(/^-/, ""));
    if (f) parts.push(`sorted by ${f.label}${String(s).startsWith("-") ? " (descending)" : ""}`);
  }
  return parts.join(" · ") || "all rows";
}

// ─── changes ────────────────────────────────────────────────────────────────

function wire(main, root, app) {
  const t = draft.tables.find((x) => x.name === selected);
  const again = () => renderDesign(main, app);
  const touch = (rerender = false) => {
    dirty = true;
    for (const b of root.querySelectorAll('[data-act="save"], [data-act="discard"]')) b.disabled = false;
    if (rerender) again();
  };

  root.addEventListener("input", (e) => {
    const el = e.target;
    if (el.dataset.k === "db-title") { draft.title = el.value; touch(); return; }
    if (!t) return;
    if (el.dataset.k === "label") {
      t.label = el.value;
      if (t._new) { renameTable(t, uniqueTable(slug(el.value) || "table", t)); root.querySelector("#d-name").value = t.name; }
      const pick = root.querySelector(".d-tables li.on .d-table-pick");
      if (pick) { pick.dataset.pick = t.name; pick.querySelector("span").textContent = el.value; }
      touch();
    } else if (el.dataset.k === "name" && t._new) {
      renameTable(t, el.value);
      const pick = root.querySelector(".d-tables li.on .d-table-pick");
      if (pick) pick.dataset.pick = t.name;
      touch();
    } else if (el.dataset.view !== undefined) {
      t.views[Number(el.dataset.view)].name = el.value;
      touch();
    } else if (el.dataset.f) {
      const f = t.fields[Number(el.closest("[data-field]").dataset.field)];
      if (el.dataset.f === "label") {
        f.label = el.value;
        if (f._new) f.name = uniqueField(slug(el.value, "_") || "field", t, f);
        touch();
      } else if (el.dataset.f === "options") {
        f.options = el.value.split("\n").map((s) => s.trim()).filter(Boolean);
        touch();
      } else if (el.dataset.f === "formula") {
        f.formula = el.value;
        showFormulaProblem(el.closest("[data-field]"), t, f);
        touch();
      }
    }
  });

  root.addEventListener("change", (e) => {
    const el = e.target;
    if (!t) return;
    if (el.dataset.k === "storage") { t.storage = el.value; touch(true); }
    else if (el.dataset.k === "title_field") { t.title_field = el.value; touch(true); }
    else if (el.dataset.k === "name" && t._new) { renameTable(t, uniqueTable(slug(el.value) || "table", t)); touch(true); }
    else if (el.dataset.f === "calc") {
      const f = t.fields[Number(el.closest("[data-field]").dataset.field)];
      if (el.checked) {
        f.formula = f.formula || "";
        if (!RESULT_TYPES.has(f.type)) f.type = "number";
        delete f.required;
      } else delete f.formula;
      touch(true);
      if (el.checked) main.querySelector(`[data-field="${t.fields.indexOf(f)}"] [data-f="formula"]`)?.focus();
    }
    else if (el.dataset.f === "type" || el.dataset.f === "required" || el.dataset.f === "table") {
      const f = t.fields[Number(el.closest("[data-field]").dataset.field)];
      if (el.dataset.f === "type") {
        f.type = el.value;
        if (f.type === "select" && !Array.isArray(f.options)) f.options = [];
        if (f.type === "link" && !f.table) f.table = draft.tables.find((x) => x.name !== t.name)?.name || "";
      } else if (el.dataset.f === "required") f.required = el.checked;
      else f.table = el.value;
      touch(true);
    } else if (el.dataset.f === "label") {
      const f = t.fields[Number(el.closest("[data-field]").dataset.field)];
      if (f._new) touch(true);    // show the new short name
    }
  });

  root.addEventListener("click", async (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.pick) { selected = b.dataset.pick; again(); return; }
    if (b.dataset.ins) {                      // put [field] into the formula where the cursor is
      const box = b.closest("[data-field]");
      const area = box.querySelector('[data-f="formula"]');
      const f = t.fields[Number(box.dataset.field)];
      const at = area.selectionStart ?? area.value.length, end = area.selectionEnd ?? at;
      area.value = area.value.slice(0, at) + b.dataset.ins + area.value.slice(end);
      area.focus();
      area.selectionStart = area.selectionEnd = at + b.dataset.ins.length;
      f.formula = area.value;
      showFormulaProblem(box, t, f);
      touch();
      return;
    }
    if (b.dataset.tmove) { const [i, d] = b.dataset.tmove.split(":").map(Number); move(draft.tables, i, d); touch(true); return; }
    if (b.dataset.fmove) { const [i, d] = b.dataset.fmove.split(":").map(Number); move(t.fields, i, d); touch(true); return; }
    if (b.dataset.vdel) { t.views.splice(Number(b.dataset.vdel), 1); touch(true); return; }
    if (b.dataset.fdel) {
      const f = t.fields[Number(b.dataset.fdel)];
      if (t.fields.length === 1) { toast("A table needs at least one field.", "bad"); return; }
      if (!f._new && !(await confirmDialog(`Remove the field “${f.label}”? Values already entered stay in the rows, hidden, and come back if you add a field with the short name “${f.name}” again.`, { yes: "Remove", danger: true }))) return;
      t.fields.splice(Number(b.dataset.fdel), 1);
      if (t.title_field === f.name) t.title_field = t.fields[0].name;
      for (const v of t.views) if (v.filter) delete v.filter[f.name];
      touch(true);
      return;
    }
    switch (b.dataset.act) {
      case "add-field": {
        const f = { name: uniqueField("field", t), label: "New field", type: "text", _new: true };
        t.fields.push(f);
        touch(true);
        main.querySelector(`[data-field="${t.fields.length - 1}"] .d-flabel`)?.select();
        break;
      }
      case "add-table": {
        const name = uniqueTable("table");
        draft.tables.push({ name, label: "New table", storage: "local", _new: true, title_field: "name", views: [],
                            fields: [{ name: "name", label: "Name", type: "text", required: true }] });
        selected = name;
        touch(true);
        main.querySelector("#d-label")?.select();
        break;
      }
      case "remove-table": {
        if (!(await confirmDialog(`Remove the table “${t.label}” from the design? Its rows are kept and come back if you add a table with the short name “${t.name}” again.`, { yes: "Remove table", danger: true }))) return;
        draft.tables = draft.tables.filter((x) => x !== t);
        selected = draft.tables[0]?.name || null;
        touch(true);
        break;
      }
      case "discard":
        draft = null;
        again();
        break;
      case "reset":
        if (!(await confirmDialog("Forget the design changes kept in this browser and use the app's own records.json again?", { yes: "Use the app's design" }))) return;
        await forgetBrowserDesign(app.sdk);
        draft = null;
        await app.onSaved(null, "reset");
        break;
      case "save": await save(app, b); break;
    }
  });
}

async function save(app, button) {
  const problem = check(draft);
  if (problem) { toast(problem, "bad"); return; }
  button.disabled = true;
  try {
    const clean = structuredClone(draft);
    for (const t of clean.tables) { delete t._new; for (const f of t.fields) delete f._new; }
    const where = await saveDefinition(app.sdk, clean);
    toast(where === "browser" ? "Design saved in this browser (demo mode)." : "Design saved into the app.");
    draft = null;
    dirty = false;
    await app.onSaved(clean, where);
  } catch (err) {
    button.disabled = false;
    showError(err.status === 403 ? Object.assign(new Error("Only the app's editors can save the design. Your changes are still here."), { status: 0 }) : err);
  }
}

function showFormulaProblem(box, t, f) {
  const msg = box.querySelector(".d-calc-msg");
  if (!msg) return;
  const problem = formulaProblem(t, f);
  msg.textContent = problem || "The formula reads fine.";
  msg.classList.toggle("bad", !!problem);
  msg.classList.toggle("ok", !problem);
}

/** A plain-words problem with the design, or "" when it can be saved. */
function check(def) {
  if (!def.tables.length) return "Add at least one table.";
  const names = new Set();
  for (const t of def.tables) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(t.name)) return `The short name “${t.name}” can only have small letters, digits and dashes.`;
    if (names.has(t.name)) return `Two tables have the short name “${t.name}”.`;
    names.add(t.name);
    if (!t.label.trim()) return "Every table needs a name.";
    if (!t.fields.length) return `“${t.label}” needs at least one field.`;
    const fnames = new Set();
    for (const f of t.fields) {
      if (!f.label.trim()) return `A field in “${t.label}” has no label.`;
      if (fnames.has(f.name)) return `Two fields in “${t.label}” have the short name “${f.name}”.`;
      fnames.add(f.name);
      if (typeof f.formula === "string") {
        const problem = f.formula.trim() ? checkFormula(f.formula, t, new Map(def.tables.map((x) => [x.name, x])), f) : "Write its formula.";
        if (problem) return `“${f.label}” in “${t.label}”: ${problem}`;
        continue;
      }
      if (f.type === "link" && !def.tables.some((x) => x.name === f.table && x !== t)) return `Choose which table “${f.label}” links to.`;
      if (f.type === "select" && !(f.options || []).length) return `Give “${f.label}” at least one choice.`;
    }
  }
  if (def.tables.filter((t) => t.storage === "shared").length > 10) return "An app can have at most 10 shared tables.";
  return "";
}

/** A new table's short name changes: links to it follow. */
function renameTable(t, name) {
  for (const x of draft.tables) for (const f of x.fields) if (f.type === "link" && f.table === t.name) f.table = name;
  t.name = name;
  selected = name;
}

function move(list, i, d) {
  const j = i + d;
  if (j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j], list[i]];
}
function uniqueTable(base, self) {
  let name = base, n = 2;
  while (draft.tables.some((t) => t.name === name && t !== self)) name = `${base}-${n++}`;
  return name;
}
function uniqueField(base, t, self) {
  let name = base, n = 2;
  while (t.fields.some((f) => f.name === name && f !== self)) name = `${base}_${n++}`;
  return name;
}

/** Leaving design mode with unsaved changes? */
export const designDirty = () => dirty;
export function forgetDraft() { draft = null; dirty = false; }

/** Adds a saved view to the design and saves it (used by the table's "Save view"). */
export async function saveView(app, tableName, view) {
  const def = structuredClone(app.def);
  const t = def.tables.find((x) => x.name === tableName);
  const i = t.views.findIndex((v) => v.name === view.name);
  if (i >= 0) t.views[i] = view; else t.views.push(view);
  const where = await saveDefinition(app.sdk, def);
  await app.onSaved(def, where, { quiet: true });
  return where;
}
