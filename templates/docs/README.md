# Docs

A word processor in the browser: a list of documents and a rich-text editor with headings, bold,
italic, underline, strikethrough, lists, checklists, links, quotes, inline code, code blocks,
tables and pictures. It saves by itself a moment after each change.

- **Documents**: list with title, last change and (for editors) who wrote it; new, rename, copy,
  delete, search by title.
- **Import**: .docx (Word processors), .md, .txt and .html. Imported HTML is cleaned: only the
  formats the editor knows survive; scripts, styles and pictures from other addresses are dropped.
- **Export**: .html, Markdown (.md), plain text (.txt), and Print / save as PDF (only the document
  is printed).
- **Pictures** are made smaller (longest side `image_max_px`, at most `image_max_kb`) and kept inside
  the document, so nothing is loaded from elsewhere.
- **AI help** (when the app runs on its platform): summarise, make shorter, fix spelling and
  grammar, translate, on the selected text or the whole document. In demo mode the menu says it is
  not available.
- A welcome document (`data/welcome.html`) is created the first time the app opens.

## How to change it

1. **Texts**: every label and message is under `texts` in `app.config.json`.
2. **Fields**: `storage` (`"shared"` or `"local"`), `languages` for translation, `ai` (true/false),
   `ai_prompts`, `image_max_px`, `image_max_kb`, `max_doc_kb`, `autosave_seconds`.
3. **Colours**: `accent` in `app.config.json` (a storefront's brand colour wins); the rest is in `lib/base.css`.
4. **Logo**: `logo` in `app.config.json` (an image address or a file in this folder); empty shows the name.
5. **Welcome document**: edit `data/welcome.html`, or set `welcome` to `""` to start empty.

## Where documents are kept

- `"storage": "shared"`: shared tables (`tables.json`). Everybody who is signed in sees every
  document; only its author (and the app's editors) can change it, others can make a copy.
  A row holds at most 64 KB, so a bigger document (usually one with pictures) is **split**: the
  `docs` row keeps the title and the list of its parts, the HTML is in `doc_parts` rows of about
  56 KB each. New parts are written first, then the `docs` row, then the old parts are removed, so a
  reader never sees half a document. A document is refused above `max_doc_kb` (2 MB) with a clear
  message; the app in all is limited to 25 MB.
  Before saving, the app checks that nobody else saved meanwhile (`updated`) and otherwise asks:
  load their version, keep mine, or save mine as a copy.
- `"storage": "local"`: one file per document (`doc-<id>.json`) in this browser's private storage.
  Nothing leaves the device; it survives reloads but not a cleared browser, so download a copy now
  and then.

## Files

`index.html`, `app.js` (the app), `convert.js` (cleaning HTML, Markdown in and out), `style.css`,
`app.config.json`, `tables.json`, `data/welcome.html`, `lib/` (shared helpers plus the vendored
editor `quill.js` / `quill.snow.css` (BSD-3-Clause, `quill.LICENSE`, `quill.js.LICENSE.txt`) and the
.docx reader `mammoth.browser.min.js` (BSD-2-Clause, `mammoth.LICENSE`), loaded only when a .docx is
imported).

## Keyboard

Ctrl (⌘) + B / I / U, Ctrl+Shift+X strikethrough, Ctrl+E code, Ctrl+K link, Ctrl+Alt+1/2/3 headings,
Ctrl+Alt+0 normal text, Ctrl+Shift+7/8/9 numbered list / bullets / checklist, Ctrl+Z / Ctrl+Shift+Z
undo and redo, Ctrl+S save now, Ctrl+P print. Typing `- `, `1. ` or `[ ] ` at the start of a line
starts a list or a checklist.
