# Quote calculator

Your pricing spreadsheet as an app. Sales people and customers pick products and services from
your price list, set quantities and options, and see subtotal, volume discount, VAT and total as
they type. The finished quote can be printed or saved as a PDF (a proper quote document with
number, date and validity), copied as text into an email, or saved.

- **Anyone** can calculate, print and copy a quote, signed in or not.
- **Signed-in people** can save quotes (each gets a number like `Q-20261202-7KQ2`) and see their own.
- **Editors** see every saved quote, mark it Sent, Won or Lost, see open and won value and the win
  rate, and export the list as CSV.

Money is counted in whole cents, so totals never drift. Amounts are shown in the viewer's
language and number style (`1,234.50 €` or `1.234,50 €`).

## How to change it

1. **Texts**: every label is under `"texts"` in `app.config.json`. Change the words, keep the keys.
2. **Customer fields**: `"customer_fields"` (types: `text`, `email`, `longtext`; `"required": true`).
3. **Colours**: `"accent"` in `app.config.json` (a colour like `#0f766e`).
4. **Logo and company**: `"logo"` (an image file in the app, e.g. `logo.png`) and `"company"`
   (name, address, email, phone, website, VAT number, bank) for the top and bottom of the quote.
5. **Terms**: `"terms"`, printed at the end of every quote. `"validity_days"` sets "Valid until".

## Your own price list

**In `app.config.json`** under `"products"`:

```json
{ "name": "Laptop 14", "unit": "piece", "price": 899, "category": "Hardware", "vat": "Standard",
  "options": [ { "name": "3-year warranty", "price": 89 } ] }
```

`category` groups the list, `vat` names one of the `"vat_rates"` (left out: `"default_vat"`),
`options` are extras added to the unit price. Prices are **without VAT**.

**Or paste your spreadsheet**: save it as CSV, name it `data/prices.csv` and put it in the app.
When that file is there it replaces the list in `app.config.json`. Columns (the first row holds
the names; only `name` and `price` are needed):

```csv
name,unit,price,category,vat,options
Laptop 14,piece,899.00,Hardware,Standard,3-year warranty=89|Docking station=149
Setup and installation,hour,85.00,Services,,
```

Commas, semicolons or tabs all work, and so do prices written `1.234,50` or `1,234.50`.
`data/prices.example.csv` is a ready example: rename it to `prices.csv` to use it.

## VAT, currency and discounts

- **Currency**: `"currency"` is a three-letter code (`EUR`, `USD`, `GBP`, `CHF`, `JPY`, …).
  `"locale"` fixes the number style (e.g. `"de-DE"`); empty means the viewer's own.
- **VAT**: `"vat_rates"` is a list of `{ "name", "rate" }` in percent; `"default_vat"` is used for
  products without their own `vat`. Each rate gets its own line on the quote.
- **Volume discount**: `"volume_discount"` with `"tiers"` (`from` and `percent`).
  `"applies_to": "subtotal"` looks at the order total (in your currency, e.g. 5000 → 5% off from
  €5,000); `"applies_to": "quantity"` looks at each line's quantity (10 pieces → 5% off that line).
  Remove the tiers for no volume discount.
- **Extra discount**: a percentage the person can type in. `"extra_discount": { "enabled": false }`
  hides it; `"max_percent"` caps it.
- **Quote numbers**: `"number_prefix"`. **Statuses**: `"statuses"` (the first is a new quote's,
  the third counts as won and the fourth as lost).

## Files

`index.html`, `app.js` (the screens), `calc.js` (the arithmetic), `style.css` (including the
print layout), `app.config.json`, `tables.json` (the shared table `quotes`), `data/`, and `lib/`
(shared helpers). Runs without a build step; opened outside the platform it keeps everything in
this browser (add `?demo=visitor` to the address to see it as a visitor).
