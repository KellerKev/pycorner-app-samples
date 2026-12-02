# Event registration

A sign-up page for an event: the event details next to a short form, "N seats left", and a
waitlist once the event is full. After signing up, people get a confirmation and an
**Add to calendar** file (.ics, opens in every common calendar app).

Registrations go into the shared table `attendees` (40 seats), the waitlist into `waitlist`.
Anyone can sign up; only the people who may edit the app see the **Attendees** view:

- counts (registered, checked in, waitlist, seats left) and a search,
- a check-in button per person for the door (works well on a phone),
- CSV export (opens in Excel) and "Copy e-mail addresses" for a mail to everybody,
- "Move to attendees" for the waitlist when a seat is free, and removing someone.

The app does not send e-mails itself: copy the addresses into your own mail program.

## How to change it

1. **Event and texts**: in `app.config.json`, change `event` (title, `start`, `end` as
   `"2027-03-18 18:00"`, `timezone` like `"Europe/Amsterdam"`, place, description, organiser)
   and the words under `texts`.
2. **Fields**: edit `fields`. Each has a `name` (short, no spaces), `label`, `type` (`text`,
   `email`, `tel`, `longtext`, `select` with `options`, `checkbox` with `text`) and `required`.
3. **Seats**: change `"limit": 40` of `attendees` in `tables.json`. Registrations are deleted 180 days after they came
   (`"keep_days": 180`); change or remove it.
4. **Colour**: `accent` is the highlight colour (`#rrggbb`).
5. **Logo**: put an image in the folder and set `"logo": "logo.png"`, or leave it empty for the
   name only. A storefront's own brand replaces name, logo and colour when the app is installed.

Set `"show_seats_left": false` to hide the seat count. Keep a field's `name` once people have
signed up: the list and the CSV are matched by it.

## Files

- `index.html`, `app.js`, `style.css`: the app (no build step).
- `app.config.json`: everything you change. `tables.json`: the shared tables and who may do what.
- `lib/`: shared design, helpers and the demo mode used outside the platform (sign-ups then stay
  in this browser).
