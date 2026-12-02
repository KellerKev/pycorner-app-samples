# Live poll

Live polls for meetings, classes and talks. People open the voting page on their phone (or scan
the QR code), tap an answer, and the results update every few seconds on every screen.

- **Voting page** (the app's address): big buttons, made for phones. It shows the *active* poll
  and switches by itself when you make another poll active.
- **Results**: live bars, plus the links to share and an embed code.
- **Presenter view** (`?present=1`): the question in large type, live bars and a QR code that
  opens the voting page. Made for a projector; press "Full screen".
- **Embed** (`?poll=<id>&embed=1`): just the question and the live bars, to show inside slides
  or another page (an `<iframe>`; the Results tab gives you the code).
- **Manage** (editors only): create, edit, close and reopen polls, reset the votes, choose the
  active poll. With no polls yet, "Create the sample poll" makes one from `app.config.json`.

Polls are rows in the shared table `polls` (only editors add and change them); votes go into
`votes` as `{poll, round, choices}` (anyone can vote and read the counts).

**One vote per browser** is remembered in the browser itself. It is a light guard against
double taps, not proof: someone can vote again in a private window or another browser. Use it
for quick opinions in a room, not for decisions that need verified votes.

## How to change it

1. **Texts**: in `app.config.json`, change `title` and the words under `texts`.
2. **Sample poll**: edit `sample_poll` (question, options, `multiple` for several answers).
3. **Behaviour**: `show_results_after_vote` (true/false) and `refresh_seconds` (3 by default).
4. **Colour**: `accent` is the highlight colour (`#rrggbb`).
5. **Logo**: put an image in the folder and set `"logo": "logo.png"`, or leave it empty for the
   name only. A storefront's own brand replaces name, logo and colour when the app is installed.

Your polls themselves are made in the app (Manage), not in the config file.

## Files

- `index.html`, `app.js`, `style.css`: the app (no build step).
- `app.config.json`: everything you change. `tables.json`: the shared tables and who may do what.
- `lib/qrcode.js`: QR code generator (qrcode-generator 1.4.4, MIT, licence in
  `lib/qrcode.LICENSE.txt`).
- `lib/`: shared design, helpers and the demo mode used outside the platform (polls and votes
  then stay in this browser).
