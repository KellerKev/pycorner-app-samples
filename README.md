# App bundle samples for PyCorner and eutonomous

Client-side apps you can upload as they are to [PyCorner](https://pycorner.dev) or
[eutonomous](https://csr.eutonomous.eu): zip a folder, import it, done. Each folder here is
one app.

| Folder | What it is | Type |
|---|---|---|
| [`streamlit-pandas/`](streamlit-pandas/) | A Streamlit data explorer with pandas, on the platform's Streamlit | `stlite` |
| [`web-stlite-duckdb/`](web-stlite-duckdb/) | Streamlit + DuckDB on a Streamlit runtime the app brings itself | `web` |
| [`web-duckdb-wasm/`](web-duckdb-wasm/) | DuckDB-Wasm in plain JavaScript: drop a CSV/Parquet file, query it | `web` |
| [`web-pyodide-duckdb/`](web-pyodide-duckdb/) | An app that brings its own runtime: boots Pyodide, installs DuckDB, runs `analysis.py` | `web` |
| [`web-custom-wasm/`](web-custom-wasm/) | Ships its own `.wasm` (with its source) and uses `/pycorner.js` | `web` |
| [`web-touchdown-lab/`](web-touchdown-lab/) | A closed-loop lander test bench: deterministic multi-rate simulation in Pyodide, editable flight computer, fault injection, Monte Carlo verification, a learned engine model; AI, leaderboard, save and tunnel through `/pycorner.js` | `web` |

## Templates: internal apps and office tools

Ready-to-use apps to copy, change and rebrand, in [`templates/`](templates/). Plain HTML and
JavaScript, no build step; texts, fields, colours and logo live in each one's `app.config.json`,
and an install from a marketplace picks up the storefront's brand. Opened outside the platform
they run in demo mode, with everything kept in the browser. How they are built: [`templates/SPEC.md`](templates/SPEC.md).

| Template | Replaces | Data |
|---|---|---|
| [`survey/`](templates/survey/) | Google Forms, SurveyMonkey: questions from the config, one per screen, results with charts and NPS, CSV | shared table |
| [`registration/`](templates/registration/) | Event sign-up with a capacity, waitlist, calendar file, check-in | shared tables |
| [`poll/`](templates/poll/) | Live polls for meetings: vote on a phone, live bars, presenter view with a QR code | shared tables |
| [`inventory/`](templates/inventory/) | The stock spreadsheet: items, low stock, check-out and check-in, CSV, QR labels | shared tables |
| [`requests/`](templates/requests/) | Leave, purchase and access requests with an approvals queue | shared tables |
| [`inspection/`](templates/inspection/) | Paper checklists: site walks and vehicle checks on a phone, photos, signature, works offline | browser + shared table |
| [`quote/`](templates/quote/) | The pricing spreadsheet: line items, discounts, VAT, a printable quote | shared table |
| [`slides/`](templates/slides/) | PowerPoint for people who write: Markdown to slides, charts, live polls, speaker view | the app's file + votes |
| [`docs/`](templates/docs/) | Word, Google Docs: rich text, .docx import, export, AI help | shared table or browser |
| [`sheets/`](templates/sheets/) | Excel, Google Sheets: formulas, several sheets, .xlsx import and export, charts | browser or shared table |
| [`records/`](templates/records/) | MS Access, Airtable: tables, forms, links, views, reports, import from Excel | browser, shared or the app's files |

## Upload one

**In the browser:** zip the folder and use **New project → Import an app**.

```bash
cd streamlit-pandas && zip -r ../streamlit-pandas.zip . && cd ..
# or all of them at once:
./make-zips.sh            # → dist/*.zip
```

**From a terminal:** get the command-line tool under **Account → Command line** (`pycorner`
on PyCorner, `eutonomous-apps` on eutonomous), then:

```bash
./pycorner login
./pycorner import ./streamlit-pandas      # a folder or a .zip becomes a new app
cd streamlit-pandas && ../pycorner push   # later: send your changes
```

Importing, exporting and the command line come with a paid plan.

## What a bundle is

A folder (or a zip of it) of your app's files, nothing else:

- **Type.** Recognised from the files: `app.py` with Streamlit → `stlite`, `import marimo` →
  `marimo`, an `.ipynb` → `jupyterlite`, `index.html` → `web`. Or say it in `pycorner.json`.
- **`pycorner.json`** (optional) at the top: `{"project": {"name", "type", "description"}}`.
  Without it, a web app takes its name from `<title>` in `index.html`, else from the folder.
- **`requirements.txt`** for Python apps: packages Pyodide can install (pure-Python wheels and
  the ones Pyodide ships, such as `pandas`, `numpy`, `scipy`, `scikit-learn`).
- **Binary files** (images, fonts, `.wasm`) come along: up to **10 MB each, 40 MB per app**.
  Larger ones are left out and listed when you import.
- **Paths:** in a web app, reference your files relatively (`./app.js`, `fetch("./data.json")`).
  A zip with one folder around everything is fine; it's taken off.
- `.git`, `node_modules`, `__pycache__` and virtual environments are skipped.

## Your vibe-coded DuckDB + Streamlit + Pyodide app

Two ways, depending on how it's built:

1. **A Streamlit app** (`app.py` + `requirements.txt`): upload it as `stlite`, like
   [`streamlit-pandas/`](streamlit-pandas/). The platform runs Streamlit in Pyodide for you.
   Its Pyodide (0.29) has no DuckDB build yet, so for DuckDB use option 2.
2. **A page that runs everything itself** (its own `index.html` loading a pinned stlite,
   Pyodide, DuckDB-Wasm…): upload it as `web`, like [`web-stlite-duckdb/`](web-stlite-duckdb/)
   (Streamlit + DuckDB on stlite 0.80, Pyodide 0.27) or [`web-pyodide-duckdb/`](web-pyodide-duckdb/).
   It's served as it is, cross-origin isolated (`SharedArrayBuffer` and wasm threads work), on
   an origin of its own, and you choose every version.

### Your own DuckDB-Wasm build

DuckDB-Wasm's engine is a 30–40 MB `.wasm`, more than one project file may hold. Load it from a
public address instead: put the build (`duckdb-eh.wasm`, `duckdb-browser-eh.worker.js`, and the
`mvp` pair) in a public storage bucket (eutonomous storage works), and point the app at it —
see `BUNDLE_BASE` in [`web-duckdb-wasm/app.js`](web-duckdb-wasm/app.js). Smaller wasm modules
just ship with the app, like [`web-custom-wasm/`](web-custom-wasm/).

## Databases, APIs, AI and tunnels

Apps reach the resources you set up under **Resources** without any key in the code:

- **Python** (Streamlit, marimo, Jupyter, PyScript): `import pycorner`, then
  `pycorner.connect(name)`, `pycorner.api(name)`, `pycorner.ai(name)`.
- **JavaScript** (web apps): `import pycorner from "/pycorner.js"`, then
  `pycorner.db(name).query(sql)`, `pycorner.api(name).get(path)`, `pycorner.ai().chat(text)`,
  `pycorner.tunnel(name)`.

## Before you share

Every app is checked when it's imported and before it's shared: keys anybody could read,
crypto mining, password forms that post to another site and fake sign-ins keep it private
until fixed. Never put an API key in an app; make a resource and call it through `pycorner`.

## License

MIT, see [LICENSE](LICENSE). Use the samples as the start of your own apps.
