# Module specs (v1 as built)

Each module: where it lives, its state machines, and the invariants a change must keep.

## Platform (`src/lib`, `src/modules/platform`)
Orgs, users, memberships with roles, sessions (random token, hashed in DB, 30-day cookie),
audit log, per-org numbering, units, attachments (local disk or Vercel Blob). Roles → capabilities in
`src/lib/tenancy.ts`. Onboarding creates the chart of accounts, posting rules, periods, four
locations, units, and the work centers and inspection plans for the kind of shop (`src/lib/shops.ts`). `setup.ts` reads the first-hour checklist off the data for
Today. `clone.ts` copies a company into a practice workspace: every org table in foreign-key order
(`cloneOrder`), new ids throughout, ids inside JSON remapped too; history, files and sessions are
left out; `settings.practiceOf` marks the copy; reset wipes it children first and copies again.
`src/modules/parties/dedupe.ts` finds look-alike customers, vendors and items (`src/lib/similar.ts`:
normalized names, Dice similarity on bigrams, same email, phone or address) and merges two records
by walking every org table for the columns that point at them.

## Kinds of shop (`src/lib/modes.ts`, `src/lib/shops.ts`, `src/lib/nav.ts`, `src/content`)
`orgs.settings.modes` holds four switches (make, stock, serve, sellOnline) and `businessType` what
the company said it does: a shop type (machining, fabrication, molding, assembly, other) for a
company signing up now, or manufacturer, wholesaler, services or online for one set up before.
Every shop type starts with make and stock. `shopProfile(type)` gives what sign-up makes: work
centers with starting rates, OUT for steps a vendor does, the outside processes the setup checklist
names, and first-article (or first-shot) and final inspection plans; `settings.shop.workCenters`
records how many centers it made, so the checklist knows when they were checked (one edited, or
one more). `navFor(modes)` builds the menu; a `NavItem` with
`modes` shows when any of them is on and one with `unless` is left out of the menu when any of
those is on. `hiddenByModes(path, modes)` tells the layout to show the "switched off" notice and
the assistant not to offer the screen. `labelsFor`, `typeLabel` and `keepsStock` supply the words
and the tests pages use. A mode hides; it never deletes or blocks a service function. Pages read
the modes with `orgModes` / `orgProfile` and branch in JSX; services stay mode-free, with two
exceptions that follow from "no work orders": shipping a `make` item uses up its recipe, and such
an item is never a backorder. Guides (`business.ts`: job shops and contract manufacturing), walkthrough paths
(`walkthrough.ts`: one per sample shop; `pathFor` gives the job-shop path to machining,
fabrication, molding and other, the contract manufacturing one to the rest) and help entries (`help.ts`, tagged with `modes` and `path`) are data; a test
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
sessions stay valid), practice copies and extra companies removed (a sample the image no longer
has among them), shared companies only lose the demo accounts. Demo people are matched by email, so a rebuilt image with new ids keeps them.
`settings.demoResetOn` records the last put-back and `settings.demoImage` which build of the image
(a short hash of the file) it came from: a server carrying a different build puts the samples back
at once, so a deploy with new sample data does not wait for the night. Devices set up for the
front line are left alone, and the demo clock leaves their dates alone too.

## Items, BOMs, routings (`src/modules/items`)
BOM revisions (draft/active/obsolete); new revision copies lines and obsoletes the old one. Routing
operations with work center, setup hours, run hours per unit, optional outside vendor and cost.
`rollUpCost(db, org, item, policy, lotSize)` recurses make items, applies scrap and the overhead
policy, and spreads each routing's setup over the lot size given (a quote line's or a job's
quantity), else the item's `batch_size`; a sub-assembly is costed at its own batch size.
`costModels` gives every made part's material, outside work, setup labour and run labour per unit
in a few queries, unrounded, so the quote form can cost a line at any quantity (`costAt`,
`src/lib/costing.ts`); a test holds it to `rollUpCost`. Costs are rounded once, on the result.
`explodeForWorkOrder`
flattens phantoms (their parts take the phantom line's step) and merges duplicates. Where-used is a
query. A BOM line may name the routing step it is used at (`op_seq`, blank = the last step) and a
routing step may be marked `backflush`; both are copied to the work order.

## Sales (`src/modules/sales`)
Quote: draft → sent → accepted | lost | expired. A line names an item, or is a new part (a part
number and revision not in Items, with an `estimate` of material, steps and quantities), or a
charge (no part number). `replaceQuoteLines` keeps the ids of lines it is given back (so their
drawings stay) and deletes the attachments of lines removed. It costs a new part's line on the
server from its estimate (`settleEstimate`: stock at its Items cost, a made item at its rolled-up
cost, stock typed by name matched to a buy item of that name; this company's work centers and
vendors only; at most 20 material rows and 30 steps) and each other quantity in `breaks` from the
same model (`estimateModel`, `src/lib/estimate.ts`), a made item's from `rollUpCost`, anything else
at the line's price. A price from the margin is rounded with `roundPrice` (to the cent, to a
hundredth of a cent under a dollar), on the form and the server alike. An estimate with no part
number, or with a part number already in Items, is refused. A line that names an item and arrives with no cost figures takes the item's cost build-up
at the line's quantity (`estimateLine`). Accepting creates the order, or a project where projects
are switched on. `acceptQuote` takes the quantity won on each line (`qtys`; the line's own by
default, else one of its breaks, which swaps places with it) and makes the items the lines lack:
the new part (`makePartFromLine`: a make item with the revision, the part number as drawing
number, the line's price, quantity as batch size and lead time, a BOM and a routing at revision A
from the estimate, the standard cost refreshed), a stock item for material typed by name (or the
buy item of that name), a service item for a charge (`chargeItemFor`); the lines' drawings are
copied to the items. `winQuote` accepts, confirms (a credit hold leaves the order a draft and
returns the reason) and makes the work orders, in the caller's transaction. `partHistories` gives
each part's last sale, overall and per customer, and its last complete or closed work order's hours
by step against the plan. `priceHintsByCustomer` gives the forms each customer's price breaks, their
own list over the general one. Order: draft → confirmed → in_production → partially_shipped → shipped → invoiced → closed,
or cancelled (not after shipping). Line changes after confirmation are logged in `order_changes`.
Status is recomputed from line quantities.

## Purchasing (`src/modules/purchasing`)
PO: draft → sent → confirmed → partially_received → received → closed, or cancelled (not after
receipt). Receipt lines create inventory receipts at PO cost (or WIP for outside processing). Bills
from a PO cover received-not-billed quantity; expense bills post to a chosen expense subtype.
Shortage report = demand (open WO materials + confirmed order lines for buy items) − stock − open
POs, topped up to reorder quantity; one PO per preferred vendor from the selection. Its lead time
is the item's own, else the vendor's for that item, else the vendor's.

Units (`src/lib/units.ts`): an item is stocked in `uom` and may be bought in `purchase_uom`, one of
which holds `purchase_factor` stock units. `resolveLines` writes a PO line in the unit bought and
keeps the unit and the factor on the line (`uom`, `stock_factor`), so a later change to the item
does not rewrite an open PO. `receivePurchaseOrder` moves `qty × stock_factor` into stock at
`unit cost ÷ stock_factor` (four places) and posts the receipt at that stock value; when it is not
the PO's value to the cent, the difference posts as `purchase.unit_rounding` (accrued purchases
against cost of goods sold, either way). The vendor's price list and bills stay per unit bought.
`shortageReport` gives `buyQty` in whole purchase units (`toBuy`; whole pieces too for a part kept
and bought each) and counts open PO lines in stock units.

Lots and certs: a receiving line may carry a heat or lot number and a cert already in storage
(`ReceiveLine.cert`). The cert is attached to the lot record (`entity_type` "lot", kind "cert"), or
to the receipt when there is no lot or the PO is outside work. `linesWithoutLot` names lot-tracked
parts about to come in with no number; the receive actions raise `NoLotGiven` (a
`NeedsConfirmation`) unless told to go ahead.

Outside work: a PO with `work_order_id` is outside processing. Each of its item lines is tied to
one of the job's vendor steps (`work_order_operation_id`): the step named, else the first open
step at that vendor that no other PO covers (`linkOutsideSteps`, on create and edit).
`sendOutside` raises that PO from a step and marks it sent. Marking sent puts the step and the job
in progress; receiving posts the value to WIP, adds it to the job's outside cost, adds the
quantity to the step and completes it when the line is all back.

## Inventory (`src/modules/inventory`)
Append-only transactions; signed quantities; moving weighted average per item (org-wide); transfers
are cost-neutral movements; on-hand per location/lot is a sum; negative stock is refused except
for explicit adjustments and where the person was asked and said go ahead (`allowNegative`). A
movement out with no lot named is split across what the place holds: stock kept without a lot
first, then lots oldest first (`exactLot` turns this off for a count line, which is one lot or none);
a transfer moves each lot as itself. A movement in that names a lot makes or adds to its lot
record (`lots`: part, number, first day in, quantity in; the vendor and receipt are set by
receiving). The record holds no stock: on-hand by lot is still the sum of the movements.

## The paper trail (`src/modules/trace`)
Read from what is already recorded, nothing kept twice. `jobTrace`: a job's issues by part and
lot (less anything put back) with each lot's record, vendor, receipt and certs; a lot the shop
made is followed into the job that made it (three levels); its outside POs line by line (out,
partly back, back; the receipts and the vendors' certs on them); its inspections (`ref_type`
"wo"). `shipmentPaperwork`: per shipment line the lots that left (the ship movements), the jobs
whose completion made them (else the job raised for the order line, so a draft shipment shows
the same), then every mill cert, vendor cert and inspection under those jobs once each, and what
is missing (a heat with no cert, parts back with no cert, a job with no final inspection).
`lotStory`: where a lot came from, what is on the shelf, the jobs it was issued to and the
shipments it left on, itself or inside what those jobs made. `paperworkToken` signs a link for
one shipment; `/d/[token]` renders the certificate with its records, and the file and inspection
routes under it serve only what `shipmentPaperwork` finds, read under the fence
(`people: false`, since a user's name is not a company's row).

## Contract manufacturing (`src/modules/contract`)
Building a customer's product from their parts and their paperwork.
`supplied.ts`: a part with `items.owner_customer_id` is the customer's. `receiveFromCustomer`
and `returnToCustomer` move it (a receipt and a ship movement with `ref_type` "customer");
`moveStock` gives every movement of such a part no cost and no posting, so nothing else has to
know. `heldForCustomers`: each such part with what is on the shelf, what open jobs still need
and what is short. PO lines and order lines refuse these parts; What to buy and the cost roll-up
pass over them; `materialsPlan` gives a short one the source "customer" (words: to come from the
customer) a week out, since no order says when. A place for these parts has the location type
`customer`: kits are picked from it and count sheets cover it, it is listed last by
`pickLocations` and the tablet's `stockLocations`, and the defaults that take "the first stock
place" (backflush, the tablet, the assistant, a count) never land on it. The part's card
receives into the part's own place, else the first such place.
`bom-import.ts`: `bomColumns` finds the columns from the headers customers use;
`isBomHeader` lets `parseSpreadsheet` find the header row under a title block; `readBomRows`
makes one line per part (quantities added, references joined), reads who supplies each line and
the revision (a column, the title block, the file name); `matchBomRows` finds each line's part by
the customer's number (`customer_parts`), the SKU, then a vendor's part number; `diffBom` sets it
against the revision in force; `saveBomRevision` creates the parts that are new (the customer's
or bought), remembers the customer's numbers, makes the new revision active and the old one
obsolete, and carries each kept line's step and scrap allowance. A sheet that would put the part
inside itself is refused. `sample-bom.ts` draws a sheet from the revision in force with three
changes, for trying the import.
`kits.ts`: `clearToBuild` lists open jobs in plan order with whether each is clear (from
`materialsPlan`, so the shelf goes to the job due first), its kit state and what it waits for.
`kitFor` lists a job's parts with the places and lots holding each (the part's own place first,
then lots oldest first) and offers the job what the plan hands it, no more: what jobs due earlier
count on is shown as kept. `pickKit` checks every pick against the shelf and the job before
anything moves, releases a planned job, and issues each pick from its place and lot
(`issueMaterial` with `exactLot`). Parts a backflush step issues are not in a kit.
`serials.ts`: `serialsFor` settles the numbers of a completion before it posts (a list, or a run
from a first number, or from the part's next); `numberUnits` writes them (`serials`, unique per
part) under the lot the units went into stock as. `packSerials` ties units to a shipment line: the
ones named, then the oldest on the shelf; `shipShipment` stamps them and takes numbered units out
of the lots they were made in. `listSerials` finds a unit with its job, BOM revision, shipment
and customer. The trace reads the numbers onto the certificate (`PaperworkLine.serials`) with the
job's BOM revision and the customer's own part number.

## Production (`src/modules/production`)
WO: planned → released → in_progress → complete → closed, or cancelled (only with no cost on it).
Materials exploded at creation; operations copied from the routing with planned hours × qty. Issue
posts WIP/inventory. Labour entries (clock in/out or manual) post WIP/labour absorbed at the step's
work center rate, the rate the estimate used (`laborRate`); a step with no work center, or a
center with no rate, uses the person's rate. The rate is kept on the entry. Completion applies overhead, splits cost between good and scrapped units, moves good
units to stock at actual unit cost, and marks the sales order line's order status. Backflush:
reporting good or scrapped units on a step marked backflush issues the parts used at it for the
units reported so far (per-unit requirement × units, less what is already issued, so nothing is
issued twice); completion tops every backflush step up to the units finished before the cost is
taken. `issueAllMaterials` leaves those parts out. Issuing, backflushing, clocking out and
completing refuse to go below zero with `ShortStockError` (a `NeedsConfirmation`), which a form
turns into a question and a "Post anyway" button that resubmits with `force=1`.

## The schedule (`src/lib/schedule.ts`, `src/modules/schedule`, `src/modules/production/materials.ts`)
`plan({ today, calendar, centers, jobs })` is pure. Time is counted in working days from today; a
work center is one server at its hours a day (two machines run as one have twice the hours). A
center never idles while a step that has arrived waits: of those, it takes the highest in its
queue (`queueOrder`: running, then hand-ranked by `queue_rank`, with unranked steps by priority,
due date and number slotted in ahead of the first ranked step due later). A vendor's step waits in
no queue: the vendor's lead time in calendar days from the day it goes out, or back on its PO's
expected date once sent; the next step starts the working day after. `notBefore` on a job or a
step holds it. `materialsPlan` hands the shelf to open jobs in due order, then open PO lines by
expected date, then a job making the part, then a lead time (the vendor's for the part, the
part's, the vendor's; 7 days when unknown, 10 for a made part); a short part holds up the step
the BOM names, else the job's next step not begun. `loadSchedule` reads once and builds
`{ centers (rows in queue order, next in run order), jobs, outside, extra }`; the screens list
`next`. `reorderQueue` writes ranks 10, 20, … for one work center, `clearQueueOrder` removes
them, `moveInQueue` moves one step in run order. `shipDates` plans asked lines as extra jobs:
first behind everything (priority 99), then at the usual priority with due = the date offered,
moving the offer after any job it would make late, then scanning earlier a working day at a time
from the day it would ship if it went first, keeping the first date that holds and harms nobody.
`quoteShipDates`, `orderShipDates`, `promiseOrder` (sales) and the `job_late` flag sit on top.
The calendar is `orgs.settings.calendar { days, closed }`; Monday to Friday when not set.

## Shipping and billing (`src/modules/shipping`)
Shipment: draft → shipped (stock out at average cost, COGS). Where work orders are switched off a
`make` item is a recipe: shipping it moves its ingredients out instead of the item itself.
Invoice from a shipment at order prices (+ tax unless customer is exempt), worked out in cents:
each line amount, the freight and the tax are rounded to the cent and the total is their sum:
issued → paid | void. Payments post cash/AR. Vendor payments post
AP/cash. AR/AP aging in 30-day buckets. The certificate of conformance
(`src/components/documents/coc.tsx`) is built from the shipment's paperwork: the lines, then the
heats, the outside processes and the inspections behind them.

## Books (`src/modules/books`)
`postEvent` (two-line entries through rules), `postJournal` (manual, must balance), `reverseEntry`.
Periods lock posting. Reports are computed from journal lines: trial balance, P&L (date range),
balance sheet (as of, with current earnings), account activity with running balance.

## Quality, CRM, maintenance, people
Inspection plans (checklists) and records (pass/fail from measurements and rejected qty; failure can
open an NCR). An inspection recorded from a job, or with a job number typed as its reference, is
kept against the job (`ref_type` "wo", `ref_id`) and its NCR carries the job; each has a printed
report (`src/components/documents/inspection.tsx`). NCR dispositions; vendor rating = 100 − 5 × open NCRs. CAPA open → verified → closed.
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
Kind `summary` holds a number question (`measure`, `by`, `period`); `renderView` carries its
`Summary` for the chart and its total.

## Reading documents (`src/modules/reading`, `src/lib/ai.ts`)
`readDocument` takes a PDF or photo for a `bill` or an `order`: size and type checks, a sha256
(the same file for the same kind and draft returns the earlier reading), 200 a company a day,
then `readWithModel` when `ANTHROPIC_API_KEY` is set (a document or image block, structured
output against `READ_SCHEMA`, 50-second timeout; on a failure the text reader is used and the
reading says so), else `readFromLines` over `pdfLines` (unpdf text positions grouped into lines
and cells: a header row's columns, label/value pairs, totals read from the bottom). `matchBill` /
`matchOrder` make the proposal; nothing is written but the `document_reads` row (extracted,
proposal, file, reader, model) and the audit entry. `confirmBillRead` → `createBillFromPo` (lines
and extras, a price variance to `purchase.price_variance`) or `createExpenseBill`;
`confirmOrderRead` → `createOrder` (source `document`) or `updateDraftOrder` for the portal's
draft; both attach the file and mark the reading confirmed. `readPortalPo` runs after the
portal's answer (`later`), under the fence. `addPartyFromRead` adds the sender and matches again.
`src/lib/ai.ts` is plain HTTP to the Messages API (`ANTHROPIC_BASE_URL`, `ANTHROPIC_MODEL`,
default claude-sonnet-5-5), with a fallback to JSON in words when structured output is refused.

## Flags (`src/modules/flags`)
`flagsFor(db, orgId, { asOf, all })`: five rules over what is recorded (`poLate`, `jobCost` with
`projectBurn`, `jobLate` from the schedule, `slowPayers`, `goingShort`), each flag `{ key, kind, title, evidence, href, at }`,
the biggest of each kind first. `dismissFlag` writes `flag_dismissals` (company, key, until).
Read-only; used by Today, the digest and the assistant.

## Number questions (`src/modules/reports/summary-spec.ts`, `summary.ts`)
`parseSummary(text, asOf)`: measure, breakdown and period from words, or a reason the breakdown
does not fit, or null. `summarize(db, orgId, spec)`: one grouped query per source (two for
hours), rows biggest first with the rest as one, or every
month or week of the period, the total summed before rounding, `how` in words and `sql` as it
ran. `askNumbers` tries the words first and, with a key, the model's rephrasing once.

## Messages (`src/modules/messages`), payments (`src/modules/payments`), digest (`src/modules/digest`)
`documentSummary` → `composeDocumentEmail` → `sendMessage` (Resend over HTTP, `messages` row,
status queued/sent/unsent/failed) → webhook `applyProviderEvent` (delivered/opened/bounced, never
backwards). Public links are HMAC tokens over org, kind and id (`/d/<token>`), rendering the same
document components the print pages use (`src/components/documents`). Stripe, on the company's own
account (`connectStripe`: the key checked, a webhook endpoint made on that account and its secret
sealed with the key): price + payment link per invoice; the company's webhook
(`/api/webhooks/stripe/<key>`, fenced, its invoices only) `checkout.session.completed` →
`recordCustomerPayment` (idempotent on the payment intent), link deactivated when the invoice
closes or the account is disconnected. The site's `STRIPE_SECRET_KEY` is Kitwise's billing only.
The digest and scheduled views run from `/api/cron/digest` under `CRON_SECRET`, after the backup
and the billing round, and skip read-only companies.

## Shipping labels (`src/modules/labels`)
`labelMode`: `sample` on demo and sample companies (prices from `sampleRates` by weight and a zone
from the two postal codes, made-up tracking numbers, an SVG label marked SAMPLE from
`/api/labels/<id>`), `easypost` once a key is connected, else `off`. `labelSetup` gathers the
return address (Settings, Company), the ship-to (the shipment's, else the customer's shipping,
else billing; an address with only a country counts as none), the box (the company's usual box,
weight from the products), the live label and the voided ones. `quoteLabel` creates an EasyPost
shipment and returns its rates. `buyLabel` buys first, then in one transaction records the
`shipment_labels` row, sets carrier, tracking and weight on the shipment, posts `shipping.label`
(Shipping and Postage against Postage to Pay, both made on first use; nothing for a test key) and
adds the cost to the freight when asked; if recording fails the label is refunded. `voidLabel`
asks for a refund (refused once scanned), reverses the entry, takes the freight back off and
clears the tracking. Scans arrive at `/api/webhooks/easypost/<hookKey>`, signed
(`X-Hmac-Signature`: hex HMAC-SHA256 of the raw body under the NFKD webhook secret) and applied
once per event id (`applyTracking`). `notifyShipped` emails the tracking once, after the shipment
has shipped, when its label says to.

## The accountant (`src/lib/roles.ts`, `src/modules/books/accountant.ts`)
Role `accountant`: sees everything, changes only the books (`books.edit`), notes and saved views;
`lookOnly` is `books` for it and `all` for read-only, and the layout hides write controls outside
what each may change. `accountantExport`: the period's journal lines summed by account, and on
receivables and payables by customer or vendor (`summarize`), in cents with any rounding cent on
the largest line, written as QuickBooks Online's journal import (`quickbooksCsv`), Xero's manual
journal import (`xeroCsv`: signed amounts, a tax rate on every line, day-first dates unless the
currency is USD or CAD) or plain CSV. `settings.accountantExport.map` gives each of our accounts
the name or code it has in their books.

## Customer portal (`src/modules/portal`, `src/app/portal`)
Sign-in links (`portal_links`: a hash of the token, the customer, the email, used once) last an
hour when asked for on the portal (only for an address on the customer or one of its contacts,
five an hour, only while the portal is on) and seven days when the office makes one. The link
page signs in on a button press, so mail scanners do not use it up. The `kw_portal` cookie
(`p1.<payload>.<hmac>`, 30 days) carries company, customer and email. `portalOverview` and
`portalOrder` read orders, shipments with tracking, invoices with pay links, the statement and
quotes. `submitPortalPo` makes a draft order with no lines (`source` portal, `externalRef`
`po:<number>`) with the file attached as `customer-po`. The office opens a preview from the
customer's page.

## Orders from outside (`src/modules/webshop`)
The order page (`/order/<key>`): `placeWebOrder` checks a hidden field bots fill, a nonce per page
view (a second press makes nothing new) and five orders an hour per email; the customer is found
by email on the customer or a contact, or added with a contact (`findOrCreateWebCustomer`); the
draft carries `source` web; a confirmation goes to the customer. `availableToSell`: on hand in
stock places less open confirmed lines and drafts from outside. Shopify (`shopify.ts`): a token
from the client credentials (24 hours, cached sealed) or a legacy access token; GraphQL Admin
2026-10. `connectShopify` reads the store and its locations and subscribes `ORDERS_CREATE` to
`/api/webhooks/shopify/<hookKey>`; `matchShopifyProducts` links variants by SKU (`shop_links`);
`syncShopifyStock` reads each level and sets `available` with `changeFromQuantity`, so a sale in
the store in between is not overwritten; `receiveShopifyOrder` (signed with the client secret,
once per event and per order) makes a draft (`source` shopify, `externalRef` the order id) with
lines matched by variant then SKU, discounts taken off the price, shipping as freight, and what
matched nothing in the internal note. Stock goes back after each change that moves it
(`afterAudit`) and every morning.

## API and webhooks (`src/modules/api`, `src/app/api/v1`)
Keys `kw_live_…` (`kw_test_…` in a practice copy), read or write, stored as a SHA-256 hash.
`handleApi`: bearer key, then 120 calls a minute per key (429 with `Retry-After`), then the route,
then an `api_requests` row. Customers (list, get, create, update), items, stock by SKU, orders
(list, get, create by SKU priced from the price list, once per `external_ref`, optionally
confirmed; confirm), shipments, invoices, purchase orders; lists page by `cursor`, `limit` and
`updated_since`; errors are `{ "error": { "code", "message" } }`. `/api/v1/openapi.json`
describes it and `/developers` explains it. Webhooks (`webhook_endpoints`, https, a `whsec_`
secret shown once) get `order.confirmed`, `shipment.shipped`, `invoice.created`,
`receipt.created` and `payment.received`, signed (`Kitwise-Signature: t=<unix>,v1=<hex
HMAC-SHA256 of "t.body">`), retried with backoff, each delivery listed with the answer.
`handleApi` also answers 403 `read_only` to a change for a read-only company, and runs each route
under the database fence.

## The plan and billing (`src/lib/editions.ts`, `src/modules/billing`)
The plan is the version `make` (`PLAN`): sign-up, pricing and Billing offer only it. Trade (stock,
sellOnline), Services (serve) and Everything stay for companies set up before and for the operator;
migration 0011 moved the companies on Counter to Trade. A version bounds the parts a company may
switch on (`withinEdition`, applied in `modesOf`). Every version costs `NEXT_PUBLIC_PRICE_MONTHLY`
($349 when it is unset).
`billing` holds one row per company (`settings.edition` mirrors its version): status
(`trialing`, `active`, `past_due`, `canceled`, `manual`), trial end, Stripe customer and
subscription, period end, cancel at period end, when a payment first failed, paid to (manual),
free until (`comp_until`), the monthly price, when it went live and when the guarantee was
given. `stateOf(row, now)` is pure: ok, trial (days left) or locked (and why); 14 days of grace
after a failed payment; a cancelled subscription runs to its period end; free months open any
state. `accessFor` gives sample companies no bill and makes a practice copy follow its source;
a company from before versions gets a fresh 30-day trial on the smallest version holding what
it uses. `assertCan` throws `Locked` for every capability but `billing.manage` while locked.
Stripe is plain REST (`stripe.ts`): a price per version, amount and currency found by
`lookup_key` or made; Checkout in subscription mode with the rest of the trial as `trial_end`
(when over 48 hours away) and the go-live coupon when due; subscription updates with
`create_prorations`; cancel at period end; the customer portal. `/api/webhooks/stripe` syncs
`customer.subscription.*`, `invoice.paid`, `invoice.payment_failed` and subscription checkouts
(`syncSubscription`); the return from Checkout reads the session before Billing renders
(`/settings/billing/return`). Go-live is the first non-void invoice from a shipment or a
project; the guarantee (coupon `kitwise_golive_3m`, 100% off
for three months) is due from two days before the 30th day if the company is not live, applied
at checkout or by `billingHousekeeping` in the morning job, which also emails the owners of a
trial with no card once three days before it ends (`trial_mail_at`) and once when it locks
(`locked_mail_at`). `operatorUpdate` is the operator's version, manual billing, longer trial (which
clears both, so they are told again), free months, guarantee and note.

## Sign-in (`src/lib/auth`, `src/modules/platform/signin.ts`, `account-actions.ts`)
`passwordProblem`: 10 to 200 characters, not in the common list, not one repeated character or
a run of keys, not containing the email's local part, not the name alone. `auth_attempts` holds
failures under a hashed key: 5 per email or 30 per address in 15 minutes for passwords, 5 per
person for codes, 10 sign-ups an hour per address, 3 reset links an hour per email and 10 per
address. Two-factor: RFC 6238 (SHA-1, 6 digits, 30 seconds, one step either side), the secret
sealed on the user, `totp_last_step` refusing a code used before, ten recovery codes stored as
SHA-256 hashes and spent once. A password that is right for a two-factor user sets the signed
`kw_2fa` cookie (10 minutes) and asks for the code on `/login/code`. Reset links
(`password_resets`, hashed, an hour, once) end every session. Sessions record the browser, the
address and when last seen (at most every 5 minutes). `settings.security.requireTwoFactor`
sends anyone without it to `/account/security?required=1`.

## The database fence (`drizzle/0008_fence.sql`, `src/lib/db/fence.ts`)
Role `kitwise_fenced` (no login, granted to the login role) and `kitwise_org()` (the
transaction's `kitwise.org` setting). `kitwise_fence_all()` enables row-level security on every
table with an `org_id` (and on `orgs` by `id`) with the policy `kitwise_fence` for that role
only; the login role owns the tables and is not fenced. `fenced(db, orgId, fn)` runs `fn` in a
transaction as `kitwise_fenced` with `kitwise.org` set: only that company's rows are seen,
written or deleted, and nothing outside company tables can be read. Used by the API, the
portal, the order page and the EasyPost, Shopify and company Stripe webhooks. When the role
cannot be taken on (a database user without the right), `fenced` runs unfenced and
`fenceStatus` says off, on the operator's status page and the trust page.

## Backups, status and the operator (`src/modules/ops`, `src/app/operator`)
`runBackup`: every table except sessions, sign-in attempts and logs, as JSON, gzipped and
sealed with AES-256-GCM (`KWB1` header) under `KITWISE_BACKUP_KEY` or `KITWISE_SECRET_KEY`;
stored in Vercel Blob or `KITWISE_BACKUP_DIR`; 30 days kept; a `backups` row each time.
`restoreInto` loads one into an empty database in foreign-key order; `restoreDrill` restores
the newest into a scratch embedded database and compares every table's count; `npm run
restore` is the real thing; the morning job runs the drill when none has passed in 90 days.
`recordCheck` (from `/api/health` and the morning job) keeps one
row a minute; `uptimeByDay` counts 10-minute windows with a good check. Incidents have a
title, impact, status and updates. `/operator` is a 404 unless the signed-in email is in
`KITWISE_OPERATORS`, and shows no company records.

