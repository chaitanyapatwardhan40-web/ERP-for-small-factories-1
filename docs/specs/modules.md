# Module specs (v1 as built)

Each module: where it lives, its state machines, and the invariants a change must keep.

## Platform (`src/lib`, `src/modules/platform`)
Orgs, users, memberships with roles, sessions (random token, hashed in DB, 30-day cookie),
audit log, per-org numbering, units, attachments (local disk or Vercel Blob). Roles → capabilities in
`src/lib/tenancy.ts`. Onboarding creates the chart of accounts, posting rules, periods, four
locations, units and one work center. `setup.ts` reads the first-hour checklist off the data for
Today. `clone.ts` copies a company into a practice workspace: every org table in foreign-key order
(`cloneOrder`), new ids throughout, ids inside JSON remapped too; history, files and sessions are
left out; `settings.practiceOf` marks the copy; reset wipes it children first and copies again.
`src/modules/parties/dedupe.ts` finds look-alike customers, vendors and items (`src/lib/similar.ts`:
normalized names, Dice similarity on bigrams, same email, phone or address) and merges two records
by walking every org table for the columns that point at them.

## Kinds of business (`src/lib/modes.ts`, `src/lib/nav.ts`, `src/content`)
`orgs.settings.modes` holds five switches (make, stock, serve, retail, sellOnline) and
`businessType` the starter set they came from. `navFor(modes)` builds the menu; a `NavItem` with
`modes` shows when any of them is on and one with `unless` is left out of the menu when any of
those is on. `hiddenByModes(path, modes)` tells the layout to show the "switched off" notice and
the assistant not to offer the screen. `labelsFor`, `typeLabel` and `keepsStock` supply the words
and the tests pages use. A mode hides; it never deletes or blocks a service function. Pages read
the modes with `orgModes` / `orgProfile` and branch in JSX; services stay mode-free, with two
exceptions that follow from "no work orders": shipping a `make` item uses up its recipe, and such
an item is never a backorder (counter sales always treat a `make` item as a recipe). Guides (`business.ts`), walkthrough paths
(`walkthrough.ts`) and help entries (`help.ts`, tagged with `modes` and `path`) are data; a test
checks that every screen a guide or a walkthrough step points at is in that trade's menu.

## Projects (`src/modules/projects`)
Project: planned → active → on_hold → complete, or cancelled; complete and cancelled refuse new
time. Time entries freeze the bill rate (project override, else the person's) and the cost rate
when logged; one running timer per person, rounded to tenths of an hour. Expenses carry a billable
flag. Nothing posts to the ledger until `invoiceProject`: time and materials bills every unbilled
billable hour (grouped by person and rate) and expense (cost plus markup) up to a date and marks
them billed; fixed price bills an amount with a description. Both post `sales.invoice` (and
`sales.tax`). `voidInvoice` un-bills what a project invoice carried. `summarize` gives hours, cost,
billed, unbilled, earned and margin; earned on an open fixed-price job is price × min(1, hours ÷
budget hours), on a closed one what was billed. `projectFromQuote` accepts the quote, sets the
budget to its subtotal and makes a task per line.

## Counter sales (`src/modules/retail`)
Daily sale: draft → posted → void. `recordDailySale` stores quantities per product and the tender;
`postDailySale` explodes each `make` product through its active BOM and takes each `buy` product
as itself, moves stock once per ingredient for the whole day (type `ship`, negative stock allowed
so a late delivery entry does not block the till), and posts `retail.sale`, `retail.tax`,
`retail.cogs` and `retail.cash_short` / `retail.cash_over`. `voidDailySale` reverses the entries
and returns the stock. `retailSummary` feeds Today, the list and Reports.

## Backorders (`src/modules/sales/backorders.ts`)
A read model, no tables: open lines of confirmed orders in promise order, stock on hand handed out
in that order, and what is left short, joined to open purchase-order lines (and open work orders)
for the same item with their dates.

## Demo clock (`src/lib/db/demo-clock.ts`)
The seed stamps `settings.demoBuiltOn` on the sample companies. In demo mode, after the image is
restored, `rollForward` adds the number of days since that stamp to every `date` and `timestamp`
column of every table except `periods`, then moves the stamp. Whole days keep the time of day, so
`created_at` and `updated_at` are then pulled back together by however far the newest one is
ahead of the clock: nothing is dated in the future and new work sorts above the sample's. Given a
list of companies, it moves only their rows (a shared database where other companies hold real
dates). Because the dates move, sample data must not write a date or a month name into text
(memos, descriptions, notes).

## Sample companies on a shared database (`src/lib/db/sample-image.ts`)
With `KITWISE_SEED=demo` and a real database, an empty database gets the image's rows in bulk
(`putBackSamples`, every table but sessions and devices, parents first, about a hundred statements). Every
instance asks at most every ten minutes (`keepSamplesFresh`, from `getDb`, and the morning cron):
once a day after `PUT_BACK_HOUR` (07:00 server time), or straight away if a day was missed, the
samples are put back as built, under the seed's advisory lock; otherwise, when the date has
changed, their rows move forward in place. Putting back replaces every company a demo account
belongs to: the samples by the image (their rows emptied children first, the company row kept so
sessions stay valid), practice copies and extra companies removed, shared companies only lose the
demo accounts. Demo people are matched by email, so a rebuilt image with new ids keeps them.
`settings.demoResetOn` records the last put-back and `settings.demoImage` which build of the image
(a short hash of the file) it came from: a server carrying a different build puts the samples back
at once, so a deploy with new sample data does not wait for the night. Devices set up for the
front line are left alone, and the demo clock leaves their dates alone too.

## Items, BOMs, routings (`src/modules/items`)
BOM revisions (draft/active/obsolete); new revision copies lines and obsoletes the old one. Routing
operations with work center, setup hours, run hours per unit, optional outside vendor and cost.
`rollUpCost` recurses make items, applies scrap and the overhead policy; `explodeForWorkOrder`
flattens phantoms (their parts take the phantom line's step) and merges duplicates. Where-used is a
query. A BOM line may name the routing step it is used at (`op_seq`, blank = the last step) and a
routing step may be marked `backflush`; both are copied to the work order.

## Sales (`src/modules/sales`)
Quote: draft → sent → accepted | lost | expired. Accepting creates the order (every line needs an
item), or a project where projects are switched on. A line that names an item and arrives with no
cost figures takes the item's cost build-up. Order: draft → confirmed → in_production → partially_shipped → shipped → invoiced → closed,
or cancelled (not after shipping). Line changes after confirmation are logged in `order_changes`.
Status is recomputed from line quantities.

## Purchasing (`src/modules/purchasing`)
PO: draft → sent → confirmed → partially_received → received → closed, or cancelled (not after
receipt). Receipt lines create inventory receipts at PO cost (or WIP for outside processing). Bills
from a PO cover received-not-billed quantity; expense bills post to a chosen expense subtype.
Shortage report = demand (open WO materials + confirmed order lines for buy items) − stock − open
POs, topped up to reorder quantity; one PO per preferred vendor from the selection.

## Inventory (`src/modules/inventory`)
Append-only transactions; signed quantities; moving weighted average per item (org-wide); transfers
are cost-neutral movements; on-hand per location/lot is a sum; negative stock is refused except
for explicit adjustments and where the person was asked and said go ahead (`allowNegative`). A
movement out with no lot named is split across what the place holds: stock kept without a lot
first, then lots oldest first (`exactLot` turns this off for a count line, which is one lot or none);
a transfer moves each lot as itself.

## Production (`src/modules/production`)
WO: planned → released → in_progress → complete → closed, or cancelled (only with no cost on it).
Materials exploded at creation; operations copied from the routing with planned hours × qty. Issue
posts WIP/inventory. Labour entries (clock in/out or manual) post WIP/labour absorbed at the employee's
loaded rate. Completion applies overhead, splits cost between good and scrapped units, moves good
units to stock at actual unit cost, and marks the sales order line's order status. Backflush:
reporting good or scrapped units on a step marked backflush issues the parts used at it for the
units reported so far (per-unit requirement × units, less what is already issued, so nothing is
issued twice); completion tops every backflush step up to the units finished before the cost is
taken. `issueAllMaterials` leaves those parts out. Issuing, backflushing, clocking out and
completing refuse to go below zero with `ShortStockError` (a `NeedsConfirmation`), which a form
turns into a question and a "Post anyway" button that resubmits with `force=1`.

## Shipping and billing (`src/modules/shipping`)
Shipment: draft → shipped (stock out at average cost, COGS). Where work orders are switched off a
`make` item is a recipe: shipping it moves its ingredients out instead of the item itself.
Invoice from a shipment at order prices (+ tax unless customer is exempt): issued → paid | void. Payments post cash/AR. Vendor payments post
AP/cash. AR/AP aging in 30-day buckets.

## Books (`src/modules/books`)
`postEvent` (two-line entries through rules), `postJournal` (manual, must balance), `reverseEntry`.
Periods lock posting. Reports are computed from journal lines: trial balance, P&L (date range),
balance sheet (as of, with current earnings), account activity with running balance.

## Quality, CRM, maintenance, people
Inspection plans (checklists) and records (pass/fail from measurements and rejected qty; failure can
open an NCR). NCR dispositions; vendor rating = 100 − 5 × open NCRs. CAPA open → verified → closed.
Gauges with calibration due dates. Leads pipeline with stages; converting creates a customer and
starts a quote. Reactivation radar from order history; campaigns record audience and a drafted
email (delivery when Resend is wired). Assets, PM tasks by interval, downtime log that marks the
machine down. Employees with loaded rate and skills; hours feed job cost.

## Importer (`src/modules/importer`)
Parse CSV/XLSX → find the header row (title rows above it are kept as `preamble`) → recognise a
QuickBooks, Xero or Sage 100 export from its headers (`SOURCES` in `mapping.ts`, exact mappings) or
guess the entity and map columns (header heuristics; language model optional) → `validate.ts` says
what will happen (new, update, skip, cannot load, duplicates in the file, look-alikes on file) →
user confirms → `runImport` upserts by code/SKU/name/number; opening stock posts `inventory.opening`.
Open invoices and bills (`collectOpenDocuments`: lines with one number added up, group-heading rows
carry the party) post `opening.receivable` / `opening.payable`; the trial balance (`trial-balance.ts`)
is matched to the chart line by line and posts as one manual entry with the difference to Opening
Balance Equity. Row errors are collected, never abort the batch.

## Did we make money (`src/modules/reports/margin.ts`, `trends.ts`)
`workOrderMargin`, `orderMargin`, `projectMargin`: price, estimate (quote cost build-up → standard
cost build-up → budgeted hours at the logged cost rate), actual (work order cost, average cost at
shipping split like the estimate, hours at cost plus expenses) as material / labour / outside /
overhead, margin on actual where known, and `explain`, one line from the parts that moved.
`orderMargins` lists a period. `trends`: eight weekly points each for on-time delivery, WIP (ledger)
or unbilled age (serve), count accuracy (the share of cycle-counted lines right within their class,
by week counted; before any count is posted, adjustments against value on the shelf), quote win rate.

## Cycle counts (`src/modules/counts`)
`abcClasses`: the last 365 days of issues and shipments by value, top 80% A, next 15% B, rest C.
`dueForCounting`: every product with stock whose last count is older than 30/90/180 days or never,
A first. `createCountSession` (one place, one class, what is due up to 25 lines, or a spot count):
one line per product, place and lot with stock, in shelf order. `enterCount` reads the book at that
moment, so movements while the sheet is out are not variances; a sheet with every line counted goes
to review. `requestRecount` clears lines and reopens it. `postCount` posts each difference with
`moveStock` (type adjust, ref `count`, exact lot) and drops lines not counted. `isRight`: exact for
A, within 2% for B, 5% for C. `countAccuracy`, `accuracyByLocation` read posted lines.

## The front line (`src/modules/frontline`, `src/app/go`, `src/app/q`)
Devices: `createDevice` (a join code valid 30 minutes, or set up at once on the browser in hand),
`redeemJoinCode` (once), revoke. The browser holds `kw_device` (`v1.<device>.<org>.<hmac>`, 400
days); a person holds `kw_go` (`p1.<employee>.<device>.<expiry>.<hmac>`: 5 minutes after the last
action on a shared device, 12 hours on a personal one, renewed by every action). PINs are a hash of
company and PIN, unique per company; `pinAttempt` locks the pad for a minute after five misses.
`requireGo` gives the device, the person, the acting user (the person's own login, else whoever set
the device up, else an owner) and the company's modes. Read models in `work.ts`, actions in
`actions.ts` (each renews the person's session and sends them home or back with a line saying what
happened). `resolveCode` turns a scanned or typed value into a record with its `/go` and office
addresses; `/q/<letter>/<key>` routes by who is asking. QR codes are SVG from `src/lib/qr.ts`,
pointing at the address the page was served from.

## Work in process and unbilled work (`src/modules/reports/wip.ts`)
`wipLines`: every journal line on the WIP account with the job it belongs to, from the entry's
source (`wo` directly, `labor` through the clock entry, `receipt` through the outside-processing
PO). `wipByJob` sums them per job by part (material, labour, outside, overhead, finished, scrap) and
reports what is not tied to a job, so the jobs add up to the account. `unbilledByProject`: billable,
unbilled time at cost and bill rate and expenses at cost and with markup (a fixed price bills by
stage, so its hours are cost only).

## Views (`src/modules/views`)
`views` table: a list's export kind plus its filters as JSON, pinned, schedule, address. Rendered
through `exportRows`, so Today, the digest and the emailed table show exactly what the list shows.

## Messages (`src/modules/messages`), payments (`src/modules/payments`), digest (`src/modules/digest`)
`documentSummary` → `composeDocumentEmail` → `sendMessage` (Resend over HTTP, `messages` row,
status queued/sent/unsent/failed) → webhook `applyProviderEvent` (delivered/opened/bounced, never
backwards). Public links are HMAC tokens over org, kind and id (`/d/<token>`), rendering the same
document components the print pages use (`src/components/documents`). Stripe: price + payment link
per invoice, webhook `checkout.session.completed` → `recordCustomerPayment` (idempotent on the
payment intent), link deactivated when the invoice closes. The digest and scheduled views run from
`/api/cron/digest` under `CRON_SECRET`.
