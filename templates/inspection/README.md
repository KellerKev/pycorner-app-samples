# Inspection checklist

Site walks, vehicle checks, safety rounds: on a phone, with one hand, where the signal is bad.

- Pick a checklist, fill in the place or asset, your name and the date (prefilled).
- Answer each check **OK / Not OK / N.A.**; "Not OK" needs a note. Add photos to any check (the
  camera opens on a phone). A bar at the top shows how far you are and how many are not OK; "Next
  open" jumps to the next check that still needs you.
- Sign at the end (finger or mouse) and press **Finish**. Missing answers, notes or the signature
  are marked, and the page scrolls to the first one.
- Everything is **saved on the device as you go**: close the browser, lose the signal, come back
  later, and the inspection is where you left it ("In progress").
- A finished inspection is **sent** to the team's shared list. Without a connection it waits under
  "Waiting to be sent" and goes out by itself when the connection is back (and every minute while
  online, or with "Send now").
- **Report**: a printable page per inspection with answers, notes, photos and the signature.
  "Finished on this device" keeps your reports to print them again.
- Editors get **All inspections**: filters (checklist, place or inspector, dates, only with "Not
  OK"), the number of failures per inspection, the report, and CSV export.

## Where photos go

Photos are shrunk in the browser to about 1280 px (JPEG) and kept **on the inspector's device**
(`sdk.local`), not in the shared table: a shared row holds at most 64 KB, and one photo is often more.
The row lists the photo file names, so the report on another device says how many photos exist
and that they are on the inspector's device. On the inspector's own device the report shows them,
and "Download photos" saves them to share or archive. The signature travels with the row as a small
PNG (under 20 KB).

## How to change it

1. **Texts**: every word on screen is in `app.config.json` under `"texts"`.
2. **Checklists**: `"checklists"`: each has `key`, `title`, `description`, `place_label` and
   `sections` with a `title` and `items` (a text, or `{"id": "...", "text": "..."}` to keep answers
   matched when you reorder).
3. **Colours**: `"accent"`; light and dark follow the system.
4. **Logo**: `"logo"` (a file in this folder or an image address); `"title"` is the name.
5. **Rules**: `"header_fields"` (the fields at the top), `"require_signature"`,
   `"require_all_answers"`, `"photo_max_px"`, `"photo_quality"`.

## Good to know

- Shared table (`tables.json`): `inspections` (everyone signed in adds, only editors read and change).
- People who aren't signed in can fill in and print an inspection; it waits on their device until
  they sign in and press "Send now".
- The page works without a connection once it is open. Opening it for the first time (or reloading
  it) needs the connection, unless the browser kept it in its cache.
- Opened outside the platform it runs in demo mode: everything stays in this browser. Add
  `?demo=visitor` to see it as somebody who isn't signed in.
