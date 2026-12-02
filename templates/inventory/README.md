# Inventory & assets

A shared stock list for a team, in place of the stock spreadsheet.

- **Items** with SKU, category, location, quantity, minimum quantity, unit and notes. Search,
  filter by category and location, "low stock only", sort. A badge shows low stock (quantity at or
  below the minimum) and out of stock. Tiles count items, units and low-stock items.
- **Movements**: check out, check in, receive, count, broken or lost. Each one is kept in the item's
  history (who, when, note).
  - People who manage the inventory (editors) change the quantity right away.
  - Everyone else who is signed in records the movement; it shows as *pending* in the history, and
    editors book it (or reject it) on the **To book** screen. Booking reads the latest quantity, so
    two people booking at once don't overwrite each other's counts.
- **CSV import**: pick a file (comma, semicolon or tab), match its columns to the fields (guessed
  from the column names and the `aliases` in `app.config.json`), see a preview, then add the rows.
  Rows whose SKU already exists are skipped or update that item (your choice; a changed quantity is
  recorded as a count). **CSV export** of all items opens in Excel.
- **Labels**: a printable sheet with name, SKU, location and a QR code per item. The code opens the
  item in this app (or holds just the SKU, see below).
- **Sample items**: when the list is empty, editors can load 15 generic items
  (`data/sample-items.json`) to try it out.

People who aren't signed in see a "Sign in" message: the items are shared with the team only.

## How to change it

1. **Texts**: every word on screen is in `app.config.json` under `"texts"`.
2. **Fields**: `"fields"` (label, type `text`/`number`/`select`/`longtext`/`date`, `required`,
   `hint`, `aliases` for the CSV import); the lists `"categories"`, `"locations"`, `"units"`;
   the movement buttons in `"movements"` (`sign`: 1 adds, -1 takes away, 0 counts).
3. **Colours**: `"accent"` (a colour like `#0f766e`); the rest follows the system's light or dark mode.
4. **Logo**: `"logo"` (a file in this folder or an image address); `"title"` is the name.
5. **Labels**: `"labels"`: `"qr"` is `"link"` (opens the item) or `"sku"`, `"columns"` 2–4,
   `"show_location"`.

## Good to know

- Shared tables (`tables.json`): `items` (editors add and change, everyone signed in reads) and
  `movements` (everyone signed in adds and reads, editors change).
- The app loads all items and movements when it opens; it is made for a team's stock (hundreds to
  a few thousand rows), not a warehouse system.
- `lib/qrcode.js` is qrcode-generator 1.4.4 (MIT, licence in `lib/qrcode.LICENSE.txt`).
- Opened outside the platform it runs in demo mode: everything stays in this browser. Add
  `?demo=visitor` to the address to see it as somebody who isn't signed in.
