// Where the data lives. records.json says, per table, one of three kinds of storage:
//   shared  rows in the app's shared table (sdk.table), the same for everybody
//   local   rows in this browser (sdk.local, file "<name>.json"), first filled from data/<name>.json
//   file    rows in the app itself (data/<name>.json), read-only for visitors; editors save
//           changes back into the app (sdk.files.write)
// Every store gives the same calls: load(), add(), update(), remove(), addMany(), canEdit(row).

import { calculator } from "./formula.js";

// ─── the app's own files ────────────────────────────────────────────────────

/** Text of one of the app's files, or null when the app has no such file. */
export async function readAppFile(sdk, path) {
  try {
    return await sdk.files.read(path);
  } catch (err) {
    if (err && (err.status === 404 || err.status === 0)) return null;
    try {                                         // some hosts only serve files over plain HTTP
      const r = await fetch(path, { cache: "no-store" });
      return r.ok ? await r.text() : null;
    } catch { return null; }
  }
}

async function readAppJson(sdk, path) {
  const text = await readAppFile(sdk, path);
  if (text == null) return null;
  try { return JSON.parse(text); } catch { throw new Error(`${path} is not valid JSON.`); }
}

const DESIGN_KEY = "records.design.json";   // demo mode keeps a changed design here

// ─── the definition (records.json) ──────────────────────────────────────────

export const slug = (text, sep = "-") => String(text || "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "")
  .replace(/[^a-z0-9]+/g, sep).replace(new RegExp(`^\\${sep}+|\\${sep}+$`, "g"), "").slice(0, 40);

/** Fill in what records.json may leave out, so the rest of the app can rely on it. */
export function normalize(def) {
  const out = { title: def?.title || "", tables: [] };
  if (def?.dashboard && typeof def.dashboard === "object") out.dashboard = def.dashboard;     // dashboard.js reads it
  for (const t of Array.isArray(def?.tables) ? def.tables : []) {
    if (!t || !t.name) continue;
    const fields = (Array.isArray(t.fields) ? t.fields : []).filter((f) => f && f.name).map((f) => {
      const out = { ...f, label: f.label || f.name, type: f.type || "text",
        ...(f.type === "select" ? { options: Array.isArray(f.options) ? f.options.map(String) : [] } : {}) };
      if (typeof f.formula === "string") {        // calculated: the type says how the result looks
        if (!RESULT_TYPES.has(out.type)) out.type = "number";
        delete out.required;
        delete out.options;
        out._table = t.name;
      } else delete out.formula;
      return out;
    });
    out.tables.push({
      ...t, label: t.label || t.name,
      storage: ["shared", "local", "file"].includes(t.storage) ? t.storage : "local",
      fields,
      title_field: fields.some((f) => f.name === t.title_field) ? t.title_field : fields[0]?.name || "",
      views: Array.isArray(t.views) ? t.views.filter((v) => v && v.name) : [],
    });
  }
  return out;
}

/** The types a calculated field's result may have. */
export const RESULT_TYPES = new Set(["number", "money", "text", "date", "datetime", "bool"]);

/** records.json as saved (no defaults added that weren't there). */
export function serialize(def) {
  return JSON.stringify({ title: def.title, tables: def.tables.map((t) => {
    const out = { name: t.name, label: t.label, storage: t.storage, fields: t.fields.map((f) => {
      const o = { name: f.name, label: f.label, type: f.type };
      if (f.required) o.required = true;
      if (f.type === "select") o.options = f.options || [];
      if (f.type === "link") o.table = f.table;
      if (typeof f.formula === "string") o.formula = f.formula;
      for (const [k, v] of Object.entries(f)) if (!(k in o) && !k.startsWith("_") && !["required", "options", "table", "formula"].includes(k)) o[k] = v;
      return o;
    }), title_field: t.title_field };
    if (t.views?.length) out.views = t.views;
    for (const [k, v] of Object.entries(t)) if (!(k in out) && !k.startsWith("_") && k !== "views") out[k] = v;
    return out;
  }), ...(def.dashboard ? { dashboard: def.dashboard } : {}) }, null, 2) + "\n";
}

/**
 * Loads the design: in demo mode a design changed in this browser wins over the app's
 * records.json. Returns {def, from: "app" | "browser"}.
 */
export async function loadDefinition(sdk) {
  if (sdk.demo) {
    const f = await sdk.local.file(DESIGN_KEY);
    if (f) {
      try { return { def: normalize(JSON.parse(await f.text())), from: "browser" }; } catch { /* broken: use the app's */ }
    }
  }
  const def = await readAppJson(sdk, "records.json");
  if (!def) throw new Error("This app has no records.json yet.");
  return { def: normalize(def), from: "app" };
}

export async function forgetBrowserDesign(sdk) {
  await sdk.local.remove(DESIGN_KEY);
}

/** The new shared tables get these rules in tables.json. */
export const DEFAULT_RULES = { add: "signed_in", read: "signed_in", change: "editors" };

/**
 * Saves the design. On the platform: records.json, plus tables.json for shared tables that
 * aren't declared yet. In demo mode: in this browser. Returns "app" or "browser".
 */
export async function saveDefinition(sdk, def) {
  const text = serialize(def);
  if (sdk.demo) {
    await sdk.local.save(DESIGN_KEY, text);
    return "browser";
  }
  const shared = def.tables.filter((t) => t.storage === "shared").map((t) => t.name);
  if (shared.length) {
    const rules = (await readAppJson(sdk, "tables.json").catch(() => null)) || {};
    const missing = shared.filter((n) => !rules[n]);
    if (missing.length) {
      for (const n of missing) rules[n] = { ...DEFAULT_RULES };
      await sdk.files.write("tables.json", JSON.stringify(rules, null, 2) + "\n");
    }
  }
  await sdk.files.write("records.json", text);
  return "app";
}

/** tables.json (to know which shared tables let people change their own rows). */
export async function loadRules(sdk) {
  try { return (await readAppJson(sdk, "tables.json")) || {}; } catch { return {}; }
}

// ─── rows ───────────────────────────────────────────────────────────────────
//
// Inside the app a row is {id, data: {field: value}, created, updated, mine, author}.
// In data/<name>.json and the local copy, a row is a plain object of field values; an "id" key,
// when there is one, names the row (links point at it). Rows without one get an id on loading.

const newId = () => (crypto.randomUUID ? crypto.randomUUID() : `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`);

function fromObjects(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  return list.filter((o) => o && typeof o === "object" && !Array.isArray(o)).map((o) => {
    const { id, ...data } = o;
    let key = id == null || id === "" ? newId() : String(id);
    if (seen.has(key)) key = newId();
    seen.add(key);
    return { id: key, data, created: null, updated: null, mine: true, author: null };
  });
}
export const toObjects = (rows) => rows.map((r) => ({ id: r.id, ...r.data }));

/**
 * A field's value in a row (a field called "id" shows the row's id when the row has none of its
 * own). A calculated field is worked out from the row, every time: its inputs may just have changed.
 */
export function valueOf(row, field) {
  if (field.formula !== undefined) return calcOf(row, field).value;
  const v = row.data[field.name];
  return v === undefined && field.name === "id" ? row.id : v;
}

let calc = null;

/** Calculated fields read the app's tables and follow its links (app.js calls this once). */
export function useCalculator(app) {
  calc = calculator({
    tables: { get: (name) => app.def.tables.find((t) => t.name === name) },
    resolve: (table, value) => app.links.resolve(table, value),
    title: (table, value) => app.links.titleOfValue(table, value),
  });
}

/** A calculated field's {value, error}: error is a FormulaError (#DIV/0! and friends) or null. */
export function calcOf(row, field) {
  if (!calc || !field._table) return { value: null, error: null };
  return calc.value(field._table, row.data, field);
}

function cleanData(data) {
  const out = {};
  for (const [k, v] of Object.entries(data)) if (v !== null && v !== undefined && v !== "") out[k] = v;
  return out;
}

// ─── the stores ─────────────────────────────────────────────────────────────

class Store {
  constructor(table, env) {
    this.table = table;
    this.env = env;                 // {sdk, editor, rules, onChange}
    this.rows = [];
    this.loaded = false;
    this.version = 0;               // goes up on every change (caches use it)
    this.can = { read: true, add: false, change: false };
    this.notice = "";               // why something can't be done, in plain words
  }
  get sdk() { return this.env.sdk; }
  changed() { this.version++; this.env.onChange?.(this); }
  canEdit() { return this.can.change; }
  find(id) { return this.rows.find((r) => r.id === id) || null; }

  /** Adds many rows in batches; onProgress(done, total); stops at the first error. */
  async addMany(list, { onProgress, signal, batch = 25 } = {}) {
    let done = 0;
    for (let i = 0; i < list.length; i += batch) {
      if (signal?.aborted) break;
      const part = list.slice(i, i + batch);
      try {
        done += await this.addBatch(part, (n) => onProgress?.(done + n, list.length));
      } catch (err) {
        const e = err instanceof Error ? err : new Error(String(err));
        e.done = done + (e.added || 0);
        throw e;
      }
      onProgress?.(done, list.length);
    }
    return done;
  }
}

/** Rows in the app's shared table: everybody who opens the app sees the same rows. */
class SharedStore extends Store {
  constructor(table, env) {
    super(table, env);
    this.api = env.sdk.table(table.name);
    this.info = null;
    this.cantRead = false;
  }
  get rule() { return this.env.rules?.[this.table.name] || null; }

  async load() {
    this.info = await this.api.info();
    this.can = { read: !!this.info.can?.read, add: !!this.info.can?.add && !this.info.full, change: !!this.info.can?.change };
    const rows = [];
    this.cantRead = false;
    try {
      let after = null;
      do {
        const page = await this.api.list({ limit: 200, after, order: "old" });
        for (const r of page.rows || []) rows.push(shape(r));
        after = page.next || null;
      } while (after);
    } catch (err) {
      if (err?.status !== 403 && err?.status !== 401) throw err;
      this.cantRead = true;
    }
    this.rows = rows;
    this.notice = this.info.full ? `This table is full (${this.info.limit} rows at most).`
      : this.cantRead && this.info.signed_in === false && ["signed_in", "own"].includes(this.rule?.read) ? "Sign in to see these rows."
      : this.cantRead ? (this.can.add ? "You can add rows here, but only the app's editors can see the list." : "Only the app's editors can see this table.")
      : !this.can.add && !this.can.change ? "You can look at these rows; changing them is up to the app's editors." : "";
    this.loaded = true;
    this.changed();
  }
  canEdit(row) { return this.can.change || (!!row?.mine && this.rule?.change === "own"); }

  async add(data) {
    const row = shape(await this.api.add(cleanData(data)));
    this.rows.push(row);
    if (this.info) this.info.count = (this.info.count || 0) + 1;
    this.changed();
    return row;
  }
  async update(id, data) {
    const patch = {};
    for (const [k, v] of Object.entries(data)) patch[k] = v === "" || v === undefined ? null : v;
    const row = shape(await this.api.update(id, patch));
    this.rows = this.rows.map((r) => (r.id === id ? row : r));
    this.changed();
    return row;
  }
  async remove(id) {
    await this.api.remove(id);
    this.rows = this.rows.filter((r) => r.id !== id);
    this.changed();
  }
  async addBatch(part, tick) {
    // an editor on the platform sends the whole batch in one go
    if (this.env.editor && !this.env.sdk.demo && typeof this.api.addMany === "function") {
      try {
        const { added } = await this.api.addMany(part.map(cleanData));
        tick(added);
        await this.load();
        return added;
      } catch (err) {
        err.added = 0;
        throw err;
      }
    }
    // otherwise a few at a time: quick, without asking the server for too much at once
    let n = 0;
    for (let i = 0; i < part.length; i += 4) {
      const results = await Promise.allSettled(part.slice(i, i + 4).map((d) => this.api.add(cleanData(d))));
      for (const r of results) if (r.status === "fulfilled") { this.rows.push(shape(r.value)); n++; }
      const failed = results.find((r) => r.status === "rejected");
      if (failed) { this.changed(); const err = failed.reason; err.added = n; throw err; }
      tick(n);
    }
    this.changed();
    return n;
  }
}
const shape = (r) => ({ id: r.id, data: r.data || {}, created: r.created || null, updated: r.updated || null, mine: !!r.mine, author: r.author || null });

/** Rows kept in this browser only. */
class LocalStore extends Store {
  get file() { return `${this.table.name}.json`; }
  async load() {
    const f = await this.sdk.local.file(this.file);
    if (f) {
      try { this.rows = fromObjects(JSON.parse(await f.text())); } catch { throw new Error(`The saved rows of “${this.table.label}” in this browser can't be read.`); }
    } else {
      const seed = await readAppJson(this.sdk, `data/${this.table.name}.json`).catch(() => null);
      this.rows = fromObjects(seed || []);
      if (seed) await this.persist();
    }
    this.can = { read: true, add: true, change: true };
    this.notice = "";
    this.loaded = true;
    this.changed();
  }
  async persist() { await this.sdk.local.save(this.file, JSON.stringify(toObjects(this.rows))); }
  async add(data, id) {
    const now = new Date().toISOString();
    const key = id && !this.find(String(id)) ? String(id) : newId();
    const row = { id: key, data: cleanData(data), created: now, updated: now, mine: true, author: null };
    this.rows.push(row);
    await this.persist();
    this.changed();
    return row;
  }
  async update(id, data) {
    const row = this.find(id);
    if (!row) throw new Error("That row is gone.");
    row.data = cleanData({ ...row.data, ...data });
    row.updated = new Date().toISOString();
    await this.persist();
    this.changed();
    return row;
  }
  async remove(id) {
    this.rows = this.rows.filter((r) => r.id !== id);
    await this.persist();
    this.changed();
  }
  async addBatch(part, tick) {
    for (const d of part) {
      const { id, ...data } = d;
      this.rows.push({ id: id && !this.find(String(id)) ? String(id) : newId(), data: cleanData(data), created: null, updated: null, mine: true, author: null });
    }
    await this.persist();
    tick(part.length);
    this.changed();
    return part.length;
  }
  /** Starts again from the app's data/<name>.json. */
  async reset() {
    await this.sdk.local.remove(this.file);
    await this.load();
  }
}

/** Rows that are part of the app (data/<name>.json). Editors change a draft, then save it into the app. */
class FileStore extends LocalStore {
  get file() { return `${this.table.name}.draft.json`; }
  async load() {
    const draft = await this.sdk.local.file(this.file);
    this.dirty = false;
    if (draft) {
      this.rows = fromObjects(JSON.parse(await draft.text()));
      this.dirty = true;
    } else {
      this.rows = fromObjects((await readAppJson(this.sdk, `data/${this.table.name}.json`)) || []);
    }
    const editor = this.env.editor !== false;
    this.can = { read: true, add: editor, change: editor };
    this.notice = editor ? "" : "These rows are part of the app; only its editors change them.";
    this.loaded = true;
    this.changed();
  }
  async persist() {
    await super.persist();
    this.dirty = true;
  }
  /** Writes the rows into the app as data/<name>.json (a new version of the app). */
  async saveIntoApp() {
    await this.sdk.files.write(`data/${this.table.name}.json`, JSON.stringify(toObjects(this.rows), null, 2) + "\n");
    await this.sdk.local.remove(this.file);
    this.dirty = false;
    this.changed();
  }
  async discardDraft() {
    await this.sdk.local.remove(this.file);
    await this.load();
  }
}

export function createStore(table, env) {
  if (table.storage === "shared") return new SharedStore(table, env);
  if (table.storage === "file") return new FileStore(table, env);
  return new LocalStore(table, env);
}

/** Where a table's starting rows can come from, when a shared table is still empty. */
export async function seedSources(sdk, table) {
  const out = [];
  const app = await readAppJson(sdk, `data/${table.name}.json`).catch(() => null);
  if (Array.isArray(app) && app.length) out.push({ key: "app", label: "the app's data file", rows: app });
  const f = await sdk.local.file(`${table.name}.json`);
  if (f) {
    try {
      const mine = JSON.parse(await f.text());
      if (Array.isArray(mine) && mine.length) out.push({ key: "browser", label: "this browser's copy", rows: mine });
    } catch { /* not readable: skip */ }
  }
  return out;
}

// ─── links between tables ───────────────────────────────────────────────────

/**
 * Finds the row a link points at. A link's value is the other row's id; for rows that came from
 * a file it may also be the row's own "id" key or its title, so imported data links up too.
 */
export class Links {
  constructor(app) {
    this.app = app;                 // {def, stores}
    this.cache = new Map();         // table name -> {version, byKey, byTitle}
  }
  index(name) {
    const store = this.app.stores.get(name);
    if (!store) return null;
    let c = this.cache.get(name);
    if (c && c.version === store.version) return c;
    c = { version: store.version, byKey: new Map(), byTitle: new Map() };
    for (const r of store.rows) {
      c.byKey.set(r.id, r);
      if (r.data.id != null && !c.byKey.has(String(r.data.id))) c.byKey.set(String(r.data.id), r);
    }
    this.cache.set(name, c);
    const table = store.table;
    for (const r of store.rows) {
      const t = this.title(table, r, 1).toLowerCase();
      if (t && !c.byTitle.has(t)) c.byTitle.set(t, r);
    }
    return c;
  }
  resolve(name, value) {
    if (value === undefined || value === null || value === "") return null;
    const c = this.index(name);
    if (!c) return null;
    return c.byKey.get(String(value)) || c.byTitle.get(String(value).trim().toLowerCase()) || null;
  }
  /** The words that name a row (its title field). */
  title(table, row, depth = 0) {
    const f = table.fields.find((x) => x.name === table.title_field);
    if (!f) return row.id;
    const v = valueOf(row, f);
    if (v === undefined || v === null || v === "") return "";
    if (f.type === "link") {
      if (depth > 1) return String(v);
      const target = this.app.stores.get(f.table);
      const r = target && this.resolve(f.table, v);
      return r ? this.title(target.table, r, depth + 1) : String(v);
    }
    if (f.type === "bool") return v ? "Yes" : "No";
    return String(v);
  }
  titleOfValue(name, value) {
    const r = this.resolve(name, value);
    const store = this.app.stores.get(name);
    if (!r || !store) return String(value);
    return this.title(store.table, r) || "Untitled";
  }
}
