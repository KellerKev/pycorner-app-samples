# Slides

Presentations for people who prefer writing. The deck is one Markdown file, `slides.md`; the app
turns it into good-looking slides that scale to any screen, with highlighted code, charts from a
few lines of CSV, live audience polls, an overview, a speaker window and printing to PDF.

## Writing a deck

```markdown
---
title: My talk
author: Ada Example
theme: light          light | dark | brand (brand uses your accent colour)
aspect: 16:9          16:9 | 4:3
---

# My talk                          the first slide with a big heading is the title slide

A subtitle

---                                a line with only --- starts the next slide

## A section                       only a heading (and one short line): a section title

---

## Bullets

- **Bold** text gets the accent colour
- Links, tables, quotes, numbered lists all work

Note: speaker notes start with "Note:" and run to the end of the slide

---

## Two columns

Left side
|||                                a line with only ||| starts the next column
Right side
```

- **Full-bleed image**: a slide with only an image (and at most a heading):
  `![Alt text](images/photo.jpg)`. Keep images next to `slides.md`.
- **Code**: ```` ```python ```` (also `js`, `sql`, `bash`, `json`, `html`, `css`). Long code
  gets a smaller font so it fits.
- **Charts**: a ```` ```chart ```` block; the first row names the label column and the series,
  each next row is one label with its numbers. Bars by default; `type: line` on the first line
  for lines; `title:` and `unit:` are optional.

  ````markdown
  ```chart
  type: line
  title: Visitors
  Month, 2025, 2026
  Jan, 12, 18
  Feb, 14, 21
  ```
  ````

- **Polls**: a ```` ```poll ```` block: the question, then the options as a list. Votes go into the
  shared table `votes`, one per browser; the bars on the slide move as votes come in. The slide
  shows a QR code that opens the deck on that slide, so the audience votes from their phones.
  Changing the question starts a new poll; add `id: lunch` as the first line to keep the votes
  while you edit the wording.

  ````markdown
  ```poll
  Where do we eat?
  - Pizza
  - Salad
  ```
  ````

Raw HTML in the Markdown is shown as text, never run.

## Presenting

| Key | Does |
| --- | --- |
| → space PgDn / ← PgUp | next / previous (or swipe) |
| Home / End | first / last slide |
| o | overview of all slides |
| f | full screen |
| s | speaker view in a second window: current and next slide, notes, timer; both windows stay in step |
| e | edit panel |
| ? | all shortcuts |

`#3` at the end of the address opens slide 3. `?print-pdf` shows every slide one below the
other, one per page in the deck's aspect, ready for the browser's "Save as PDF" (the menu's
"Print / save as PDF" does the same from the normal view).

## Editing

**Edit** opens the Markdown next to a live preview that follows the cursor. Editors of the app
can **Save into the app** (it writes `slides.md`). Everyone can **Download .md** and **Open a .md
file**; an opened or edited deck is kept in this browser ("Your copy") until you choose **Use
the app's deck** in the ⋯ menu.

## How to change it

1. **Texts**: every button and message is under `"texts"` in `app.config.json`.
2. **The deck**: `slides.md` (or another file named in `"deck"`).
3. **Colours**: `"accent"` in `app.config.json`; the `brand` theme is built from it.
4. **Logo**: `"logo"` (an image file in the app); it appears in the header and on the title slide.
5. **Defaults**: `"theme"`, `"aspect"`, `"transition"` (`slide`, `fade`, `none`), `"show_footer"`,
   `"show_qr"`, `"poll_refresh_seconds"`.

## Files

`index.html`, `app.js` (screens, keys, speaker window, polls, editing), `deck.js` (Markdown to
slides), `chart.js` (charts), `style.css` (page, slide themes, print), `slides.md`, `images/`,
`app.config.json`, `tables.json`, and `lib/` with the shared helpers and three vendored
libraries: markdown-it 14.1.0 (MIT), highlight.js 11.11.1 core with seven languages
(BSD-3-Clause), qrcode-generator 1.4.4 (MIT); their licences are next to them.
