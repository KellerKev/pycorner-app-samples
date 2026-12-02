# Survey & feedback

A survey or feedback form, ready to share: star ratings, single and multiple choice, an NPS
question (0–10), short and long text, and an e-mail field. Show one question per screen with a
progress bar (Enter continues), or all questions on one page.

Answers go into the shared table `responses`. Anyone can send an answer; only the people who may
edit the app can read them. They see a **Results** switch in the header with:

- the number of responses, the average rating and the NPS score,
- a chart per question (bars for choices and ratings, promoters/passives/detractors for NPS),
  the text answers as a scrollable list,
- a date filter, CSV export (opens in Excel), and deleting a single response.

## How to change it

1. **Texts**: in `app.config.json`, change `title`, `intro`, `thanks` and the words under `texts`.
2. **Questions**: edit the `questions` list. Each has an `id` (short, unique, no spaces), a
   `type` (`text`, `longtext`, `rating`, `choice`, `multi`, `nps`, `email`), a `label`, `help`,
   `required` (true/false) and, for `choice` and `multi`, its `options`.
3. **Layout**: `"layout": "one-per-screen"` or `"single-page"`.
4. **Colour**: `accent` is the highlight colour (`#rrggbb`).
5. **Logo**: put an image in the folder and set `"logo": "logo.png"`, or leave it empty for the
   name only. A storefront's own brand replaces name, logo and colour when the app is installed.

Keep a question's `id` once answers come in: the results are matched by it. To stop collecting
answers, set a `limit` on `responses` in `tables.json` (the form then says it is full).
Answers are deleted 365 days after they came (`"keep_days": 365`): change the number, or remove
the line to keep them until you delete them.

## Files

- `index.html`, `app.js`, `style.css`: the app (no build step).
- `app.config.json`: everything you change. `tables.json`: the shared table and who may do what.
- `lib/`: shared design, helpers and the demo mode used outside the platform (answers then stay
  in this browser).
