# Records

A small database app for teams, an alternative to MS Access or a shared spreadsheet. You get
tables with typed fields, links between tables, search, filters, sorting, saved views, forms,
import from Excel/CSV, export, and printable reports. It runs in the browser and needs no build
step.

The example is **Equipment & loans**: *Items* (category, value, purchase date, status),
*People* (name, team, email) and *Loans* (which item, which person, from, due, returned). Open an
item to see its loans, or a person to see what they borrowed.

## How to change it

1. **Texts, name, currency**: edit `app.config.json` (`title`, `currency` such as `"EUR"` or `"USD"`, `locale`, `page_size`, and the button texts under `texts`).
2. **Tables and fields**: open **Design** (top right) and add, rename, reorder or remove fields and tables. Or edit `records.json` (see below).
3. **Colours**: set `accent` in `app.config.json` (for example `"#0f766e"`). Everything else follows light or dark mode.
4. **Logo**: put an image next to `index.html` and set `"logo": "logo.svg"` in `app.config.json`.
5. **Starting rows**: edit the files in `data/` (one JSON list of rows per table).

## Tables and fields (`records.json`)

The whole app is defined by `records.json`:

```json
{
  "title": "Equipment & loans",
  "tables": [
    {
      "name": "items", "label": "Items", "storage": "local",
      "fields": [
        {"name": "name", "label": "Name", "type": "text", "required": true},
        {"name": "status", "label": "Status", "type": "select", "options": ["Available", "On loan"]},
        {"name": "value", "label": "Value", "type": "money"}
      ],
      "title_field": "name",
      "views": [{"name": "Available", "filter": {"status": "Available"}, "sort": "name"}]
    }
  ]
}
```

- **Field types**: `text`, `longtext`, `number`, `money` (currency from `app.config.json`),
  `date`, `datetime`, `bool` (a yes/no switch), `select` (with `options`), `email`, `url`, `phone`,
  and `link` (a row of another table: `"table": "people"`).
- **title_field** names a row in lists and in links. It may be a link itself (a loan is named by its item).
- **Links**: a link stores the other row's `id`. Rows in `data/*.json` may carry their own `"id"`;
  when importing, a link may also be given by the other row's title (for example the item's name).
- **Views** (tabs above the list) have a `filter`, a `sort` and optionally `search` and `fields`
  (the columns shown). Filters: `"Ordered"` (equals), `["A", "B"]` (any of), `true` / `false`,
  `{"min": 10, "max": 99}`, `{"from": "2026-01-01", "to": "2026-03-31"}`, `{"contains": "laptop"}`.
  Sort: `"due"` (ascending), `"-due"` (descending), or a list such as `["team", "name"]`.
  The easiest way: set a search, filters and a sort in the list, then choose **Save view**.

## Calculated fields (`formula`)

A field with a `formula` is worked out from its row, so it is never typed in or out of date:

```json
{"name": "total", "label": "Total", "type": "money", "formula": "[qty] * [price]"},
{"name": "overdue", "label": "Overdue", "type": "bool", "formula": "AND(NOT([returned]), [due] < TODAY())"},
{"name": "item_value", "label": "Item value", "type": "money", "formula": "[item.value]"}
```

- `[field]` reads a field of the same row; `[link.field]` reads a field of the row a link points at.
- It reads like a spreadsheet: `+ - * / ^ % &`, comparisons, `IF`, `IFS`, `IFERROR`, `AND`, `OR`,
  `NOT`, `SUM`, `AVERAGE`, `MIN`, `MAX`, `ROUND`, text (`CONCAT`, `TEXTJOIN`, `LEFT`, `UPPER`, `TRIM`,
  `SUBSTITUTE`, …) and dates (`TODAY`, `DATE`, `YEAR`, `DATEDIF`, `EDATE`, `EOMONTH`, `NETWORKDAYS`, …).
  Dates count in days, as in Excel; `IF(…, "", …)` leaves the field empty.
- `type` is the result's: `number`, `money`, `text`, `date`, `datetime` or `bool`.
- Lists, filters, sorting, reports, the dashboard and exports use the result. Errors show as
  `#DIV/0!`, `#VALUE!` and so on, with the reason on hover.
- In **Design**, tick *Calculated*: the formula is checked as you type, and the field chips insert
  `[name]` for you. `formula.js` works formulas out (no `eval`); `tests/formula.test.mjs` tests it
  (`node tests/formula.test.mjs`).

## Dashboard (`dashboard`)

**Dashboard** in the sidebar shows figures and charts over the tables, with a date range (last 7,
30 or 90 days, this month, this year, or your own) and filters. Every chart has a table view, and
**Export** saves the figures as Excel. Without a `dashboard` in `records.json` the app chooses one
(row counts, money totals, rows over time, the most common choices); editors choose **Change**
to add, move or remove charts and filters, then save it into `records.json`:

```json
"dashboard": {
  "charts": [
    {"title": "Loans", "table": "loans", "kind": "number", "value": "count"},
    {"title": "Value by status", "table": "items", "kind": "bar", "value": "sum:value", "group": "status"},
    {"title": "Loans over time", "table": "loans", "kind": "line", "value": "count", "group": "from", "period": "month"}
  ],
  "filters": [{"table": "items", "field": "status"}]
}
```

`kind` is `number`, `bar` or `line`; `value` is `count`, or `sum:`, `avg:`, `min:` or `max:` and a
field; `group` is a field (a date field for lines, with `period` `day`, `week`, `month`, `quarter`,
`year` or `auto`); `date` picks the date field the range applies to.

## Where the rows are kept (`storage`)

| storage  | rows live in                               | who sees them |
|----------|--------------------------------------------|---------------|
| `local`  | this browser (first filled from `data/<name>.json`) | only the person on this device |
| `shared` | the app's shared table of the same name, declared in `tables.json` | everybody who opens the app, following the rules |
| `file`   | the app itself, `data/<name>.json`         | everybody reads them; editors change them and choose **Save changes into the app** |

The example uses `local`, so it works out of the box everywhere, also opened from a folder or a
USB stick (then a "Demo mode" note is shown).

**Switching a table to `shared`** (so a team works on the same rows): in **Design**, choose
*Shared* for the table and save. This adds the table to `tables.json` with the rules
`{"add": "signed_in", "read": "signed_in", "change": "editors"}`; change them there if you like
(`add`: anyone / signed_in / editors; `read`: anyone / signed_in / own / editors; `change`:
editors / own; `limit`: most rows). The empty shared table then offers to copy in the starting
rows from `data/<name>.json` or this browser's copy. Without Design, set `"storage": "shared"` in
`records.json` and add the table to `tables.json` yourself. An app has at most 10 shared tables;
a row is at most 64 KB.

`local` rows stay in one browser: use **Export → JSON** now and then as a backup (the file can be
imported again, or used as `data/<name>.json`).

## Importing from Excel, CSV and Access

- **Into an existing table**: open the table, choose **Import**, pick a `.xlsx`, `.xls`, `.csv`
  or `.json` file, check which column goes into which field (it guesses from the column names),
  look at the preview, and add the rows. Cells that can't be read stay empty and are shown in the
  preview; rows missing a required field are skipped. Link columns match the other table's rows
  by their name. Large files are added in batches with a progress bar and can be stopped.
- **A whole database** (Excel workbook, CSV, Access `.accdb`/`.mdb`, SQLite): use the platform's
  **Import a file**. It turns the file into a new copy of this app: one table per sheet or
  database table, written as `records.json`, `tables.json` and `data/<name>.json`. From a
  workbook it also carries over the formulas this app can work out (as calculated fields, a
  `VLOOKUP` as a link) and writes `findings.json`, which editors see as **What we found**: the
  formulas carried over and the ones left out (with the reason), and sheets that are forms or
  reports, totals rows, hidden sheets and columns, repeated rows. It names sheets, columns and
  counts only, never a row's values; `findings.js` puts it into words.
- **Check against the old file**: an app made by Import a file has an **Old file check** page
  for its editors. Pick the workbook (or CSV) the app replaced, for the same period: per table
  the app counts the rows in both, the rows that differ (matched by the title field) and the
  totals of every number and money field, calculated fields included (`reconcile.js`). It all
  happens in the browser. **Keep the result** stores the counts and totals, never a row's values,
  in the person's app save, where an IT partner's migration project reads it.
- **From Access by hand**: export each table to Excel (*External Data → Export → Excel*), add the
  tables and fields in Design, then import each sheet.

## Export and reports

**Export** saves the current view or the whole table as CSV or Excel (`.xlsx`), or as JSON.
**Report** shows the current view (title, filters, sort, totals of number and money columns) ready
to print.

## Who can do what

People who may edit the app (editors) see **Design**, can save views, and can save changes of
`file` tables into the app. For `shared` tables the rules in `tables.json` decide who may add,
see and change rows; buttons only appear when they work. Add `?demo=visitor` to the address to
try the app as a visitor.

## Files

`index.html`, `app.js` (pages: list, row, report, findings), `store.js` (the three kinds of
storage and links), `fields.js` (field types), `formula.js` (calculated fields), `dashboard.js`
(the dashboard), `findings.js` (What we found), `check.js` and `reconcile.js` (Old file check),
`transfer.js` (import and export), `design.js` (Design mode),
`widgets.js` (dialogs and menus), `icons.js`, `style.css`, `app.config.json`, `records.json`,
`tables.json`, `data/`, and `lib/` (shared helpers, plus SheetJS 0.20.3 for spreadsheets,
Apache-2.0, licence in `lib/LICENSE.xlsx.txt`).
