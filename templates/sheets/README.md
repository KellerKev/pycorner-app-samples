# Sheets

A spreadsheet in the browser: a grid that starts at 50 rows × 26 columns and grows, formulas,
several sheets as tabs, number formats, bold and alignment, copy and paste with other spreadsheet
programs, charts, and .xlsx / .csv files. It saves by itself a moment after each change, and a
sample budget shows what it can do on the first visit.

- **Moving around**: arrows, Tab, Enter (Shift goes back), Ctrl+arrow to the edge of the data,
  Shift or drag to select, click a column letter or row number to select it all, type or press F2
  to edit, Esc to cancel, Alt+Enter for a new line in a cell. Drag a column edge to resize it,
  double-click it to fit the text. The column letters and row numbers stay in view.
- **Formulas**: `=` then numbers, text in quotes, `+ - * / ^ &`, `= <> < > <= >=`, `%`, brackets,
  cells (`A1`, `$A$1`), ranges (`A1:B9`), other sheets (`'Sheet 2'!A1`), and SUM, AVERAGE, MIN,
  MAX, COUNT, COUNTA, IF, IFERROR, AND, OR, NOT, ROUND, ABS, CONCAT (CONCATENATE), LEN, UPPER,
  LOWER, TODAY, SUMIF, COUNTIF, VLOOKUP. Errors: `#REF!`, `#DIV/0!`, `#NAME?`, `#VALUE!`, `#N/A`,
  `#CYCLE!` (a formula that reads itself), `#ERROR!` (a typing mistake). The formulas are read by
  the app's own small evaluator (`formula.js`, no `eval`); a change works out again everything that
  depends on it, in order.
- **Copy and paste** use tab-separated text, like the other programs; copied formulas move along
  (relative references shift, `$` parts stay). Ctrl+D / Ctrl+R fill down / right, Σ adds a SUM.
- **Files**: import .xlsx (values, formulas, number formats, column widths) and .csv; download the
  workbook as .xlsx (formulas plus their values) or the sheet as .csv. Bold and alignment are not
  written into .xlsx (the vendored library's free edition does not write styles).
- **Chart**: select a block (labels in the first column, series names in the first row) and press
  Chart: a bar or line chart in a side panel that follows the numbers.

## How to change it

1. **Texts**: messages and labels are under `texts` in `app.config.json`.
2. **Fields**: `storage` (`"local"` or `"shared"`), `currency` (e.g. `"EUR"`, `"USD"`), `locale`
   (empty = the browser's), `date_style` (`"medium"`, `"short"`, `"long"`, `"iso"`),
   `percent_decimals`, `column_width`, `start_rows`, `start_cols`, `autosave_seconds`.
3. **Colours**: `accent` in `app.config.json` (a storefront's brand colour wins); chart colours are
   the `--series-*` variables in `style.css`.
4. **Logo**: `logo` in `app.config.json` (an image address or a file in this folder); empty shows the name.
5. **Sample**: edit `data/sample-workbook.json`, or set `sample` to `""` to start with an empty workbook.

## Where workbooks are kept

- `"storage": "local"` (default): one file per workbook (`book-<id>.json`) in this browser's
  private storage; the Workbooks button lists them. Nothing leaves the device; it survives reloads
  but not a cleared browser, so download an .xlsx now and then.
- `"storage": "shared"`: shared tables (`tables.json`). Each workbook is a `workbooks` row (name
  and the order of its sheets) and each sheet a `sheets` row. A row holds at most 64 KB, so a sheet
  bigger than 60 KB is **not saved** and the app says so plainly (split it into more sheets or use
  local storage); roughly 2,000 filled cells fit in one sheet. Everybody who is signed in sees the
  workbooks; only the person who made one (and the app's editors) can change it, others can copy it.
  Before saving, the app checks nobody else saved meanwhile and otherwise asks which version to keep.

## Files

`index.html`, `app.js` (the app: storage, toolbar, tabs, menus), `grid.js` (the grid: drawing only
the visible rows, selection, keyboard, editing), `formula.js` (the evaluator and recalculation),
`io.js` (clipboard text, .csv, .xlsx), `chart.js` (SVG charts), `style.css`, `app.config.json`,
`tables.json`, `data/sample-workbook.json`, `tests/formula.test.mjs`, `lib/` (shared helpers plus
`xlsx.full.min.js` 0.20.3, Apache-2.0, `xlsx.LICENSE`, loaded only when a file is imported or exported).

## Tests

`node tests/formula.test.mjs` runs 120 checks of the formula evaluator (operators, references,
other sheets, every function, recalculation, cycles, a 2,000-cell chain, moving formulas).
