# Requests & approvals

People send requests (leave, purchases, IT access, or any type you add) and follow their status;
the approvers decide with a comment.

- **New request**: pick a type, fill in its form, send. Every type has its own fields.
- **My requests**: your requests with their status (*submitted*, *approved*, *rejected*,
  *withdrawn*), the approver's name, date and comment. A submitted request can be withdrawn.
- **Approvals** (editors only): open, approved this month, and the amount of purchases approved
  this month; filters by type and status, search, approve or reject with a comment (a rejection
  needs one), CSV export of what the filters show.

People who aren't signed in see "Sign in to make a request".

## How "withdraw" works (and why)

The `requests` table can only be changed by editors (`"change": "editors"`), so a requester can't
set their own request to "withdrawn". Instead, withdrawing adds a row to a second table,
`withdrawals` (`add: signed_in`, `read: own`): the requester sees their request as withdrawn right
away, the approvers see it as withdrawn too, and the next time an approver opens the app it writes
"withdrawn" into the request itself. A withdrawal only counts while the request is still
*submitted* and only when it comes from the person who sent the request. Letting requesters change
their own rows (`"change": "own"`) would have been simpler, but then they could also change the
status or the amount after sending.

## How to change it

1. **Texts**: every word on screen is in `app.config.json` under `"texts"`; status names under `"statuses"`.
2. **Request types**: `"types"`: each has `key`, `label`, `icon` (`calendar`, `cart`, `key`, `doc`),
   `description`, `fields` (types `text`, `longtext`, `date`, `select` with `options`, `money`,
   `number`, `url`, `email`, `phone`; `required`, `hint`, `not_before` for date ranges), `summary`
   (fields shown in lists; `"from..to"` shows a range) and `amount_field` (counted in the totals).
3. **Colours**: `"accent"`; light and dark follow the system. `"currency"`: `EUR`, `USD`, `CHF` …
4. **Logo**: `"logo"` (a file in this folder or an image address); `"title"` is the name.
5. **Rules**: `"reject_needs_comment"`; who approves = the app's editors.

## Good to know

- Shared tables (`tables.json`): `requests` (everyone signed in adds, each person reads their own,
  editors read and change all) and `withdrawals` (everyone signed in adds, each reads their own).
- The requester's name is typed in the form (and remembered on that device); on the platform,
  editors also see the account name of each row.
- Opened outside the platform it runs in demo mode: everything stays in this browser, and you are
  requester and approver at once. Add `?demo=visitor` to see it as somebody who isn't signed in.
