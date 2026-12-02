// The demo SDK: the same calls as the platform's /sdk.js, with everything kept in this browser.
// Used when the app is opened outside the platform (a local server, a file share). Shared tables
// become this browser's own copy, so nothing is shared with anybody.
//
// Add ?demo=visitor to the address to see the app as a visitor who is not signed in, or
// ?demo=member for somebody signed in who is not an editor (the tables.json rules then apply as
// they would for them); the default is an editor.

const scope = location.pathname.replace(/[^/]*$/, "");          // this app's folder
const viewer = ["visitor", "member"].includes(new URLSearchParams(location.search).get("demo"))
  ? new URLSearchParams(location.search).get("demo") : "editor";
const signedIn = viewer !== "visitor";

export class SdkError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// ─── settings ───────────────────────────────────────────────────────────────

let settingsPromise = null;
function settings() {
  settingsPromise ??= fetch("app.config.json", { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : {}))
    .catch(() => ({}))
    .then((config) => ({ config, brand: {} }));
  return settingsPromise;
}

// ─── shared tables (here: this browser's own copy) ──────────────────────────

let rulesPromise = null;
function rules() {
  rulesPromise ??= fetch("tables.json", { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : {}))
    .catch(() => ({}));
  return rulesPromise;
}

const store = (name) => `demo-table:${scope}:${name}`;
const load = (name) => { try { return JSON.parse(localStorage.getItem(store(name)) || "[]"); } catch { return []; } };
const keep = (name, rows) => localStorage.setItem(store(name), JSON.stringify(rows));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));

function allowed(rule, kind) {
  if (viewer === "editor") return true;
  const open = signedIn ? ["anyone", "signed_in"] : ["anyone"];
  if (kind === "add") return open.includes(rule.add);
  if (kind === "read") return open.includes(rule.read);
  return false;                                             // change: editors, or "own" per row
}

function table(name) {
  const ruleOf = async () => {
    const all = await rules();
    if (!all[name]) throw new SdkError(404, `There is no table "${name}" in tables.json.`);
    return all[name];
  };
  const shape = ({ owner, ...r }) => ({ ...r, mine: signedIn && owner === viewer, author: viewer === "editor" ? (owner === viewer ? "You" : owner ? `Demo ${owner}` : null) : null });
  return {
    async info() {
      const rule = await ruleOf();
      const rows = load(name);
      const limit = rule.limit ?? null;
      return { count: rows.length, limit, full: limit != null && rows.length >= limit, signed_in: signedIn,
               can: { add: allowed(rule, "add"), read: allowed(rule, "read"), change: allowed(rule, "change") } };
    },
    async add(data) {
      const rule = await ruleOf();
      if (!allowed(rule, "add")) throw new SdkError(403, "You can't add here.");
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new SdkError(400, "A row is an object.");
      if (JSON.stringify(data).length > 65536) throw new SdkError(413, "That is too big (64 KB at most).");
      const rows = load(name);
      if (rule.limit != null && rows.length >= rule.limit) throw new SdkError(409, "It's full.");
      if (rule.once && !signedIn) throw new SdkError(401, "Please sign in first.");
      if (rule.once && rows.some((r) => r.owner === viewer)) throw new SdkError(409, "You have already sent this.");
      const now = new Date().toISOString();
      const row = { id: uid(), data, created: now, updated: now, owner: signedIn ? viewer : null };
      rows.push(row);
      keep(name, rows);
      return shape(row);
    },
    async addMany(rows, { onProgress } = {}) {
      if (viewer !== "editor") throw new SdkError(403, "Only the app's editors add many rows at once.");
      let added = 0;
      for (const data of rows) { await this.add(data); added += 1; if (onProgress && added % 100 === 0) onProgress(added, rows.length); }
      if (onProgress) onProgress(added, rows.length);
      return { added };
    },
    async list({ limit = 100, after = null, mine = false, order = "new" } = {}) {
      const rule = await ruleOf();
      let rows = load(name);
      const canRead = allowed(rule, "read") || (rule.read === "own");
      if (!canRead) throw new SdkError(403, "You can't read this table.");
      if (rule.read === "own" && !signedIn) throw new SdkError(401, "Please sign in first.");
      if (mine || (rule.read === "own" && viewer !== "editor")) rows = rows.filter((r) => r.owner === viewer);
      rows.sort((a, b) => (order === "old" ? a.created.localeCompare(b.created) : b.created.localeCompare(a.created)));
      const start = after ? rows.findIndex((r) => r.id === after) + 1 : 0;
      const page = rows.slice(start, start + limit);
      const next = start + limit < rows.length ? page[page.length - 1].id : null;
      return { rows: page.map(shape), next, count: load(name).length, limit: rule.limit ?? null,
               full: rule.limit != null && load(name).length >= rule.limit };
    },
    async get(id) {
      const row = load(name).find((r) => r.id === id);
      if (!row) throw new SdkError(404, "That row is gone.");
      return shape(row);
    },
    async update(id, patch) {
      const rule = await ruleOf();
      const rows = load(name);
      const row = rows.find((r) => r.id === id);
      if (!row) throw new SdkError(404, "That row is gone.");
      if (!(allowed(rule, "change") || (rule.change === "own" && signedIn && row.owner === viewer))) throw new SdkError(403, "You can't change this.");
      for (const [k, v] of Object.entries(patch || {})) { if (v === null) delete row.data[k]; else row.data[k] = v; }
      row.updated = new Date().toISOString();
      keep(name, rows);
      return shape(row);
    },
    async remove(id) {
      const rule = await ruleOf();
      const rows = load(name);
      const row = rows.find((r) => r.id === id);
      if (!row) return true;
      if (!(allowed(rule, "change") || (rule.change === "own" && signedIn && row.owner === viewer))) throw new SdkError(403, "You can't remove this.");
      keep(name, rows.filter((r) => r.id !== id));
      return true;
    },
  };
}

// ─── browser storage (OPFS, or memory where the browser has none) ───────────

const memory = new Map();
async function dir() {
  try {
    const root = await navigator.storage.getDirectory();
    const safe = ("app" + scope).replace(/[^a-z0-9]+/gi, "-");
    return await root.getDirectoryHandle(safe, { create: true });
  } catch {
    return null;
  }
}

const local = {
  async pick({ accept = "", multiple = false } = {}) {
    const files = await new Promise((resolve) => {
      const input = Object.assign(document.createElement("input"), { type: "file", accept, multiple });
      input.addEventListener("change", () => resolve([...input.files]));
      input.addEventListener("cancel", () => resolve([]));
      input.click();
    });
    for (const f of files) await local.save(f.name, f);
    return files.map((f) => ({ name: f.name, size: f.size, type: f.type }));
  },
  async save(name, data) {
    const blob = data instanceof Blob ? data : new Blob([data]);
    const d = await dir();
    if (!d) { memory.set(name, new File([blob], name, { lastModified: Date.now() })); return true; }
    const handle = await d.getFileHandle(name, { create: true });
    const w = await handle.createWritable();
    await w.write(blob);
    await w.close();
    return true;
  },
  async file(name) {
    const d = await dir();
    if (!d) return memory.get(name) || null;
    try { return await (await d.getFileHandle(name)).getFile(); } catch { return null; }
  },
  async list() {
    const d = await dir();
    if (!d) return [...memory.values()].map((f) => ({ name: f.name, size: f.size, modified: new Date(f.lastModified).toISOString() }));
    const out = [];
    for await (const [name, handle] of d.entries()) {
      if (handle.kind !== "file") continue;
      const f = await handle.getFile();
      out.push({ name, size: f.size, modified: new Date(f.lastModified).toISOString() });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  },
  async remove(name) {
    const d = await dir();
    if (!d) { memory.delete(name); return true; }
    try { await d.removeEntry(name); } catch { /* already gone */ }
    return true;
  },
  async persist() {
    try { return await navigator.storage.persist(); } catch { return false; }
  },
};

// ─── the rest ───────────────────────────────────────────────────────────────

const ai = () => ({
  async chat() { throw new SdkError(0, "AI is available when the app runs on the platform."); },
});

const files = {
  async read(path) {
    const r = await fetch(String(path).replace(/^\/+/, ""), { cache: "no-store" });
    if (!r.ok) throw new SdkError(r.status, `Can't read ${path}.`);
    return r.text();
  },
  async write() { throw new SdkError(403, "Saving the app's own files works in the editor on the platform."); },
};

export default { demo: true, token: "", canEdit: viewer === "editor", signedIn, settings, table, local, ai, files, SdkError };
