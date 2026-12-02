# Templates: how they are built

Ready-to-use apps that people copy, change and rebrand. Each one runs in the browser, needs no
build step, and works in three places:

1. **On the platform** (PyCorner, a partner's white-label storefront, or any other storefront that
   runs this code): it uses the platform SDK at `/sdk.js` for shared tables, AI and files.
2. **Installed from the marketplace**: the same, plus the install's settings and the partner's
   brand arrive at run time (`sdk.settings()`).
3. **Anywhere else** (opened from this repository, a local server, a USB stick): it falls back to
   `lib/local-sdk.js`, which keeps everything in this browser and shows a small "Demo mode" note.

## Folder layout (one folder per template, self-contained)

```
templates/<slug>/
  index.html        the page; loads style.css and app.js (type="module")
  app.js            the app (plain ES modules, no framework required, no bundler)
  style.css         the app's own styles on top of lib/base.css
  app.config.json   EVERYTHING a non-programmer changes: title, texts, colours, logo, fields, options
  tables.json       the shared tables it uses, if any (see below)
  pycorner.json     {"project": {"name", "type": "web", "description"}}
  README.md         what it does, and "How to change it" in five lines: texts, fields, colours, logo
  lib/              copied from templates/_shared/ (base.css, brand.js, ui.js, sdk-loader.js, local-sdk.js)
                    plus any vendored library (minified, with its licence file next to it)
```

Copy `templates/_shared/*` into `lib/` of every template. Never import from outside the folder:
a copied app must keep working on its own.

## Rules every template follows

- **No brand names in the UI or code comments**: never write "PyCorner" or any platform name. The
  app's name, logo and colour come from `app.config.json`, overridden by the install's brand.
  Call `applyBrand(settings)` from `lib/brand.js` once at start.
- **Easy to change**: texts, labels, field lists, colours, currency, options all live in
  `app.config.json`. The README shows how to change them. Keep `app.js` readable: short functions,
  a comment above each section, no clever tricks.
- **White label**: the accent colour is the CSS variable `--accent` (set by `applyBrand`). Use it
  for primary buttons, links and highlights. Logo: `settings.brand.logo_url` if set, else
  `config.logo` (may be empty, then show the name only).
- **Design**: use `lib/base.css` (light and dark follow the system; tokens, buttons, inputs, cards,
  tables, badges, toasts). Calm, modern, generous spacing, Inter/system font. Responsive down to
  360 px wide. Keyboard usable, labels on every input, sufficient contrast.
- **Libraries**: vendor them into `lib/` (the minified file where the package ships one, else the plain file; plus its licence). Only permissive licences
  (MIT, BSD, Apache-2.0, ISC). No GPL/AGPL. Get them from `https://cdn.pycorner.dev/npm/<pkg>@<version>/<path>`
  (an npm mirror) and save the file into `lib/`; never link to a CDN at run time.
- **No external requests at run time** (no fonts, analytics, CDNs). Works offline once loaded.
- **Data you write into a template is fake and generic** (Acme, "Room 2", "Laptop 14"), never real
  people, companies or other projects.
- **Errors are shown to the person** in plain words (`showError(err)` / `toast()` from `lib/ui.js`),
  never only in the console.
- **Escape everything** that came from a person or a table before it goes into `innerHTML`
  (`esc()` from `lib/ui.js`), or use `textContent`.

## The SDK (what `const sdk = await loadSdk()` gives you)

```js
import { loadSdk } from "./lib/sdk-loader.js";
import { applyBrand } from "./lib/brand.js";
const sdk = await loadSdk();            // the platform's, or the in-browser demo one (sdk.demo === true)
const settings = await sdk.settings();  // {config: {...app.config.json, ...install config}, brand: {name, logo_url, accent}}
applyBrand(settings);
```

### Shared tables: `sdk.table(name)`

A small table of JSON rows kept on the platform, declared in `tables.json`. This is how a form
collects answers, a registration counts seats, a team shares an inventory, a manager approves a
request. Every person who opens the app talks to the same table.

```js
const t = sdk.table("responses");
await t.add({ name: "Ada", rating: 5 })        // -> row
await t.list({ limit: 100, after, mine, order }) // -> {rows: [row], next, count, limit, full}
                                                  //    order "new" (default) | "old"; mine: only my rows
await t.get(id)                                  // -> row
await t.update(id, { status: "approved" })       // merge; a key set to null is removed -> row
await t.remove(id)
await t.addMany(rows, { onProgress })            // editors only: an import (500 rows a request) -> {added}
await t.info()                                    // -> {count, limit, full, signed_in, can: {add, read, change}} (anybody who can open the app may call it)

row = { id, data: {...}, created, updated, mine: bool, author: "Name" | null }
```

Offline: `add`, `update` and `remove` keep what can't be sent and send it later (the row comes back
with `queued: true`; say so on the screen). Use `add(data, { queue: false })` where the answer must
be confirmed now (a seat). `sdk.outbox.on(fn)` reports "queued", "sent" and "failed"; lib/sdk-loader.js
already shows a note while changes wait and a toast when one is refused. For lists people keep
editing, `const copy = await t.mirror({ onChange })` keeps a synced copy (`copy.rows`,
`copy.add/update/remove`, offline too). The demo SDK has the same calls (nothing waits there).

`author` is only given to editors (people who may change the app). `mine` is true for rows the
signed-in viewer added. A visitor who is not signed in has no rows of their own.

`tables.json`:

```json
{
  "responses": { "add": "anyone", "read": "editors", "change": "editors" },
  "seats":     { "add": "anyone", "read": "editors", "change": "editors", "limit": 40 },
  "requests":  { "add": "signed_in", "read": "own", "change": "editors" },
  "inventory": { "add": "editors", "read": "anyone", "change": "editors" }
}
```

- `add`: `anyone` | `signed_in` | `editors`
- `read`: `anyone` | `signed_in` | `own` (each person their own rows; editors see all) | `editors`
- `change` (update and remove): `editors` | `own` (the author, plus editors)
- `limit`: most rows (a capacity); when reached `info().full` is true and `add` fails with status 409
- `once`: `true` = one row per signed-in person (a second `add` fails with 409)

Limits: a row's data is a JSON object up to 64 KB (UTF-8 bytes of the JSON); at most 10 tables per app and 25 MB per app in all (bigger documents: split them, or keep them in `sdk.local`). Errors throw
`sdk.SdkError` with `.status` (401 sign in needed, 403 not allowed, 409 full or once, 413 too
big, 429 too many). A visitor who isn't signed in and adds to an `anyone` table passes an
automatic bot check in the background (the SDK handles it; it takes a second).

Editors are the app's owner and the people who may edit it. They see every row, and an
editor-only screen (results, approvals, admin) shows when `info().can.read && info().can.change`
are both true. Normal visitors never see it.

### Browser storage: `sdk.local` (files never leave this device)

```js
const picked = await sdk.local.pick({ accept: ".xlsx,.csv", multiple: false }) // opens the file dialog, keeps the files -> [{name, size, type}]
await sdk.local.list()                // -> [{name, size, modified}]
await sdk.local.file(name)            // -> File | null
await sdk.local.save(name, data)      // Blob | ArrayBuffer | string
await sdk.local.remove(name)
await sdk.local.persist()             // asks the browser not to clear it -> bool
```

Kept in the browser's private storage for this app's address (OPFS). Survives reloads, not a
cleared browser and not another device: offer "Download a backup" where it matters.

### Also available

- `sdk.ai().chat(messagesOrText)` -> text (the platform's AI; throws in demo mode, so show the
  feature as unavailable then).
- `sdk.files.read(path)` / `sdk.files.write(path, text)`: the app's own files (write only works for
  editors in the editor; it saves a new version of the app).
- `sdk.demo`: true in the in-browser demo SDK.
- `sdk.canEdit`: the viewer may change the app (owner or editor): show editor screens and Design
  modes. `sdk.signedIn`: the viewer is signed in. (The server checks every call itself.)

## Testing (required before you report done)

Serve the template folder with `python3 -m http.server` (it then runs on the demo SDK) and check
with Playwright (`~/mambaforge/bin/python`, chromium installed), as editor (default), `?demo=member`
(signed in, not an editor) and `?demo=visitor` (not signed in): desktop 1366x900 and phone
390x844, light and dark (`color_scheme`), no page errors, the main flow works end to end (fill a
form, see it in results, etc.). Look at the screenshots yourself and fix what looks off.

## The records format (`records.json`): tables, fields and where the data lives

Used by the Records app (the database / Access alternative) and written by the platform's
"Import a file" (Excel, CSV, Access, SQLite). Other templates may read it too.

```json
{
  "title": "Equipment",
  "tables": [
    {
      "name": "items",                       // a-z, 0-9, dashes; also the shared table's name
      "label": "Items",
      "storage": "shared",                   // shared | local | file
      "fields": [
        {"name": "sku", "label": "SKU", "type": "text", "required": true},
        {"name": "qty", "label": "Quantity", "type": "number"},
        {"name": "status", "label": "Status", "type": "select", "options": ["In stock", "Ordered"]},
        {"name": "bought", "label": "Bought", "type": "date"},
        {"name": "notes", "label": "Notes", "type": "longtext"}
      ],
      "title_field": "sku",                  // what names a row in lists and links
      "views": [ {"name": "Ordered", "filter": {"status": "Ordered"}, "sort": "-bought"} ]
    }
  ]
}
```

Field types: `text`, `longtext`, `number`, `money`, `date`, `datetime`, `bool`, `select`,
`email`, `url`, `phone`, `link` (to a row of another table: `"table": "suppliers"`).

`storage`:
- `shared`: rows in `sdk.table(<name>)`, declared in `tables.json` (everyone shares them).
- `local`: rows in this browser (`sdk.local`, file `<name>.json`); on first open it starts from
  `data/<name>.json` when the app has one.
- `file`: rows read from `data/<name>.json` in the app itself, read-only for visitors; an editor
  can save changes back into the app (`sdk.files.write`).

`data/<name>.json` is a JSON array of row objects (`[{"sku": "A-1", "qty": 3}, ...]`); a row may
carry an `id`. A `link` field stores the other row's id (or, as a fallback, its title).

More details the Records app implements: a view's `filter` values may be a value, a list, `true`/`false`,
`{"min", "max"}`, `{"from", "to"}` or `{"contains"}`; `sort` may be a list (`"-bought"` = descending);
a view may have `search` and `fields` (the columns shown); a field may have a `hint`. New shared
tables get the rules add signed_in, read signed_in, change editors. The platform's "Import a file"
puts the rows of a `shared` table straight into the shared table.

## Notes from building the first templates

- A form field named `item` (or any name of a form method) breaks `form.elements.item`: use
  `form.querySelector('[name=...]')`.
- The SDK doesn't give the viewer's name; ask for "Your name" where a template needs it.
- Full-page Playwright screenshots draw a sticky header mid-page unless you scroll to the top first.
- `base.css` has generic class names (`.grid`, `.row`, `.stack`, `.seg`, `.spacer`): prefix your own.
- Re-copy `templates/_shared/*` into `lib/` before you report: the shared files may have changed.
