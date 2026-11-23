// DuckDB-Wasm in plain JavaScript. The DuckDB engine (~30-40 MB of .wasm) loads from a CDN at a
// pinned version; to host it yourself, put the files somewhere public (e.g. a storage bucket)
// and set BUNDLE_BASE to that address (see README: "Your own DuckDB-Wasm build").
import * as duckdb from "https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm@1.29.0/+esm";

const BUNDLE_BASE = "";   // e.g. "https://s3.eutonomous.eu/my-bucket/duckdb-1.29.0/" for your own build

const status = document.getElementById("status");
const bundles = BUNDLE_BASE
  ? { eh: { mainModule: BUNDLE_BASE + "duckdb-eh.wasm", mainWorker: BUNDLE_BASE + "duckdb-browser-eh.worker.js" },
      mvp: { mainModule: BUNDLE_BASE + "duckdb-mvp.wasm", mainWorker: BUNDLE_BASE + "duckdb-browser-mvp.worker.js" } }
  : duckdb.getJsDelivrBundles();
const bundle = await duckdb.selectBundle(bundles);
const workerUrl = URL.createObjectURL(new Blob([`importScripts("${bundle.mainWorker}");`], { type: "text/javascript" }));
const db = new duckdb.AsyncDuckDB(new duckdb.ConsoleLogger(), new Worker(workerUrl));
await db.instantiate(bundle.mainModule, bundle.pthreadWorker);
const conn = await db.connect();
await conn.query(`CREATE TABLE data AS SELECT i AS id, ['north','south','east','west'][1 + i % 4] AS region,
                  round(100 + 50 * sin(i / 3.0) + i, 2) AS revenue FROM range(1, 49) t(i)`);
status.textContent = "Ready: table `data` loaded.";

const esc = (v) => String(v ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
async function run() {
  status.textContent = "Running…";
  try {
    const t = performance.now();
    const res = await conn.query(document.getElementById("sql").value);
    const cols = res.schema.fields.map((f) => f.name);
    const rows = res.toArray().map((r) => r.toJSON());
    document.getElementById("out").innerHTML = "<table><tr>" + cols.map((c) => `<th>${esc(c)}</th>`).join("") + "</tr>" +
      rows.map((r) => "<tr>" + cols.map((c) => `<td>${esc(typeof r[c] === "bigint" ? r[c].toString() : r[c])}</td>`).join("") + "</tr>").join("") + "</table>";
    status.textContent = `${rows.length} rows in ${Math.round(performance.now() - t)} ms`;
  } catch (e) {
    document.getElementById("out").innerHTML = `<pre>${esc(e.message)}</pre>`;
    status.textContent = "Error.";
  }
}
async function load(file) {
  await db.registerFileHandle(file.name, file, duckdb.DuckDBDataProtocol.BROWSER_FILEREADER, true);
  const reader = file.name.endsWith(".parquet") ? "read_parquet" : "read_csv_auto";
  await conn.query(`CREATE OR REPLACE TABLE data AS SELECT * FROM ${reader}('${file.name.replace(/'/g, "''")}')`);
  status.textContent = `Loaded ${file.name} as table \`data\`.`;
  document.getElementById("sql").value = "SELECT * FROM data LIMIT 20";
  run();
}
const runBtn = document.getElementById("run");
runBtn.disabled = false;
runBtn.onclick = run;
document.getElementById("file").onchange = (e) => e.target.files[0] && load(e.target.files[0]);
const drop = document.getElementById("drop");
drop.ondragover = (e) => { e.preventDefault(); drop.classList.add("over"); };
drop.ondragleave = () => drop.classList.remove("over");
drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove("over"); e.dataTransfer.files[0] && load(e.dataTransfer.files[0]); };
run();
