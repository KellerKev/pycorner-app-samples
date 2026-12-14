// #/check — "Check against the old file": the last step of a migration. Pick the workbook (or CSV)
// the app replaced, for the same period, and the app compares itself with it: per table the rows in
// both, the rows that differ, and the totals of every number field (reconcile.js). Everything runs
// in this browser; the file is never uploaded. "Keep the result" stores counts and totals only (no
// row values) in this person's app save, where the IT partner's migration project reads it.

import { esc, toast } from "./lib/ui.js";
import { icon } from "./icons.js";
import { valueOf } from "./store.js";
import { readTableFile } from "./transfer.js";
import { compareTable, allMatch, summary, pickSheet } from "./reconcile.js";
import { formatMoney, formatNumber } from "./fields.js";

const SAVE_KEY = "migration_check";

export async function renderCheck(main, { app, ensure, sdk }) {
  const tables = app.def.tables;
  let sheets = [], fileName = "", chosen = new Map(), results = null;

  main.innerHTML = `
    <section class="check" aria-labelledby="check-title">
      <div class="list-head"><div class="lh-title"><h1 id="check-title">Check against the old file</h1></div></div>
      <p class="muted">Choose the file this app replaced, with the same rows (the same period). The app compares
        itself with it here in your browser: rows, differences and totals. The file is not uploaded.</p>
      <label class="drop card" for="chk-file">
        ${icon("upload", "big")}<strong>Choose the old file</strong>
        <span class="muted small">Excel (.xlsx, .xls) or CSV, with the results Excel saved.</span>
        <input type="file" id="chk-file" accept=".xlsx,.xls,.xlsm,.ods,.csv,.tsv,.txt">
      </label>
      <div id="chk-out"></div>
    </section>`;
  const out = main.querySelector("#chk-out");

  main.querySelector("#chk-file").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    out.innerHTML = `<div class="loading" aria-busy="true"><span class="spinner"></span> Reading ${esc(file.name)}…</div>`;
    try {
      sheets = await readTableFile(file);
      if (!sheets.length) throw new Error("This file has no rows.");
      fileName = file.name;
      chosen = new Map(tables.map((t) => [t.name, pickSheet(sheets, t)]));
      await run();
    } catch (err) {
      out.innerHTML = "";
      toast(`This file can't be read: ${err.message}`, "bad");
    }
  });

  async function run() {
    out.innerHTML = `<div class="loading" aria-busy="true"><span class="spinner"></span> Comparing…</div>`;
    await Promise.all(tables.map((t) => ensure(t.name).catch(() => {})));
    results = tables.filter((t) => chosen.get(t.name) >= 0).map((t) => {
      const rows = (app.stores.get(t.name)?.rows || []).map((r) => Object.fromEntries(t.fields.map((f) => [f.name, valueOf(r, f)])));
      const res = compareTable(t, sheets[chosen.get(t.name)].rows, rows, t.title_field || "");
      res.sheet = sheets[chosen.get(t.name)].name;
      return res;
    });
    render();
  }

  const fmt = (f, n) => (app.def.tables.some((t) => t.fields.some((x) => x.name === f.name && x.type === "money")) ? formatMoney(n) : formatNumber(n));

  function render() {
    const ok = allMatch(results);
    const sheetSelect = (t) => `<select data-table="${esc(t.name)}" class="chk-sheet">
        <option value="-1">not in this file</option>
        ${sheets.map((s, i) => `<option value="${i}" ${chosen.get(t.name) === i ? "selected" : ""}>${esc(s.name)}</option>`).join("")}
      </select>`;
    out.innerHTML = `
      <div class="card ${ok ? "chk-ok" : "chk-diff"}"><h2>${icon(ok ? "check" : "info")} ${ok
        ? "Everything matches: the same rows and the same totals as the old file."
        : "There are differences: each one is a mistake or a rule nobody wrote down. Look at them with your IT partner."}</h2>
        <p class="muted small">${esc(fileName)}</p></div>
      ${tables.map((t) => {
        const r = results.find((x) => x.name === t.name);
        return `<div class="card chk-table"><h2>${esc(t.label)}</h2>
          <label class="chk-pick muted small">Sheet in the old file ${sheetSelect(t)}</label>
          ${!r ? `<p class="muted">Not compared.</p>` : r.header < 0 ? `<p class="muted">No row in that sheet names this table's columns.</p>` : `
          <p>${r.new_rows} rows in the app, ${r.old_rows} in the old file.
             ${r.matched} found in both${r.differ ? `, <strong>${r.differ} differ</strong>` : ""}${r.only_old ? `, <strong>${r.only_old} only in the old file</strong>` : ""}${r.only_new ? `, <strong>${r.only_new} only in the app</strong>` : ""}.</p>
          ${r.fields.length ? `<table class="chk-totals"><thead><tr><th>Total of</th><th class="num">Old file</th><th class="num">App</th><th></th></tr></thead><tbody>
            ${r.fields.map((f) => `<tr><td>${esc(f.label)}</td><td class="num">${esc(fmt(f, f.old))}</td><td class="num">${esc(fmt(f, f.new))}</td>
              <td>${Math.abs(f.old - f.new) < 0.005 ? icon("check") : `<strong>${esc(fmt(f, f.new - f.old))}</strong>`}</td></tr>`).join("")}
            </tbody></table>` : ""}
          ${r.examples.length ? `<details><summary>Rows that differ (first ${r.examples.length})</summary><ul>
            ${r.examples.map((x) => `<li>${esc(x.key)}: ${x.fields.map(esc).join(", ")}</li>`).join("")}</ul></details>` : ""}`}
        </div>`;
      }).join("")}
      <div class="card"><p>Keep the result for your IT partner: rows and totals only, never the values of a row.</p>
        <button type="button" class="btn primary" id="chk-keep">${icon("check")} Keep the result</button></div>`;
    out.querySelectorAll(".chk-sheet").forEach((s) => s.addEventListener("change", () => { chosen.set(s.dataset.table, Number(s.value)); run(); }));
    out.querySelector("#chk-keep").addEventListener("click", keep);
  }

  async function keep() {
    const token = typeof sdk.token === "function" ? await sdk.token() : sdk.token;
    if (!token || sdk.temporary) { toast("The result can only be kept in the app itself, not in a preview copy.", "bad"); return; }
    const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
    try {
      const now = await fetch("/api/v1/data/x/saves/", { headers }).then((r) => r.json());
      if (!now.signed_in) throw new Error("sign in first");
      const values = { ...(now.values || {}), [SAVE_KEY]: summary(fileName, results) };
      const r = await fetch("/api/v1/data/x/saves/", { method: "PUT", headers, body: JSON.stringify({ values }) });
      if (!r.ok) throw new Error(`the server answered ${r.status}`);
      toast("Kept. Your IT partner sees the rows and totals now.");
    } catch (err) {
      toast(`The result couldn't be kept: ${err.message}`, "bad");
    }
  }
}
