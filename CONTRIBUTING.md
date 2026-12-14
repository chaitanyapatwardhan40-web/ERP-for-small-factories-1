# Contributing

Kitwise is one Next.js app and one Postgres database. Read `docs/glossary.md` before touching
domain code and the relevant `docs/specs/*.md` before changing a module.

## Stack

- Next.js 16, App Router, classic rendering (`cacheComponents: false`; every business page is
  dynamic). Request-time APIs are async: `params`, `searchParams`, `cookies()`. The request
  filter lives in `src/proxy.ts`.
- TypeScript, Tailwind v4, hand-written UI primitives in `src/components/ui`.
- Drizzle ORM. PGlite (embedded Postgres) when no database URL is set (development, tests, demo
  mode); postgres-js against any Postgres in production. Migrations in `drizzle/` are generated
  with `npm run db:generate` and applied on start-up under an advisory lock (`src/lib/db/index.ts`),
  or by hand with `npm run db:migrate`. `KITWISE_SEED=demo` copies the sample companies from the
  demo image into an empty database and keeps them fresh (`src/lib/db/sample-image.ts`).
- Vitest for domain tests; each test file gets its own in-memory database.

## Layout

```
src/app/(auth)        login, register, onboarding
src/app/(erp)         every business screen; layout.tsx calls requireOrg()
src/app/(erp)/print   printable documents (browser print to PDF)
src/app/api           health, file streaming, the REST API (/api/v1), webhooks in (Resend, Stripe, EasyPost, Shopify), cron
src/app/portal        the customer portal: its own sign-in cookie, no ERP layout
src/app/order         the order page customers order from
src/components/ui     Button, fields, ActionForm/SubmitButton, PageHeader/Card/Badge/Stat/Tabs/DL
src/components/forms  shared form pieces (line editor, party forms, attachments, journal form)
src/app/(public)      pages anyone can read: /for (how job shops and contract manufacturers use it), pricing, status, changelog
src/lib               db (schema, factory, seeds, demo clock), auth, tenancy, numbering, audit, forms, money
src/lib/modes.ts      the parts a company switches on (make, stock, serve, sellOnline), the kinds of shop, and the words that follow
src/lib/shops.ts      what each kind of shop starts with: work centers and rates, OUT, inspection plans
src/lib/costing.ts    a made part's cost at any quantity from its cost model (the quote form and the server agree)
src/lib/estimate.ts   a part never made, estimated on its quote line: the cost model it will have once won
src/lib/schedule.ts   the planner: every open step's days from work center hours, working days, queues and waits (pure)
src/lib/units.ts      a part bought in one unit and kept in another: the purchase unit, its factor, whole units to buy
src/lib/nav.ts        the menu, filtered by those parts
src/content           text as data: help entries, the walkthrough paths, the guides for each kind of shop
src/modules/<m>       service.ts (domain logic, takes db/tx + actor), actions.ts ("use server"), tests
src/modules/assistant command parser (service.ts) and the confirm-then-execute actions behind Ctrl/Cmd+K
src/modules/reading   vendors' bills and customers' POs read into proposals (PDF text, or the model)
src/modules/flags     the rules behind Worth a look on Today
src/modules/schedule  the schedule read for the screens, queue order set by hand, ship dates and promises
src/modules/trace     the paper trail read from stock movements: a job's heats, outside work and inspections, a shipment's paperwork, where a lot went
src/modules/contract  contract manufacturing: parts a customer supplies, a BOM revision read from their sheet, clear to build and kits, serial numbers
docs/                 glossary, module specs, posting rules, the screen-by-screen audit
drizzle/              SQL migrations
scripts/              demo snapshot builder
```

## Invariants

1. **Tenancy.** Every business table has `org_id` and every query filters by it. Server actions
   and pages get it from `requireOrg()` (`src/lib/tenancy.ts`) and pass `{ orgId, userId }` into
   services. Never trust an id from a form without scoping the query by `orgId`.
2. **Append-only ledgers.** `inventory_transactions` and `journal_entries`/`journal_lines` are never
   updated or deleted. Mistakes are corrected with a reversing row (`reverseEntry`, opposite move).
3. **One transaction per business event.** A service that moves stock, touches a document and posts
   the ledger does it inside one `db.transaction`. Actions open the transaction; services accept
   `DbOrTx` and never open their own.
4. **Posting through rules only.** Money reaches the ledger through `postEvent(event, amount)` in
   `src/modules/books/service.ts`, which looks up `posting_rules` (event → debit/credit account
   subtype). Add new events to `DEFAULT_RULES` in `chart.ts`; never hard-code an account.
5. **Documents are header + lines + status machine** (quote, order, PO, work order, shipment,
   invoice, bill) and link to the document they came from (`quoteId`, `salesOrderLineId`,
   `shipmentId`...). Status is derived from lines where possible (`recomputeOrderStatus`).
6. **Inventory cost is moving weighted average** (`moveStock`). Inbound movements with a cost update
   `items.avgCost`; outbound movements use it. Sum(qty × unitCost) over transactions equals the
   GL inventory account; `src/modules/flow.test.ts` proves it and must keep passing.
7. **Numbering** via `nextNumber(db, orgId, key)` (`src/lib/numbering.ts`); never compute numbers
   in the UI.
8. **Audit** meaningful writes with `audit(...)` (`src/lib/audit.ts`).
9. **A mode hides, it never deletes.** What a company has switched on (`orgs.settings.modes`)
   decides which screens, cards, help entries and assistant commands it is shown. Pages branch on
   it; services do not, except where "no work orders" changes what a `make` item is (a recipe used
   up on shipment). A new screen goes into `NAV` in `src/lib/nav.ts` with the modes it
   belongs to. Text that changes by trade comes from `labelsFor` / `typeLabel`, not from a page.
10. **Sample data carries no dates in text.** Demo mode moves every date column forward to today
    when it loads the image (`src/lib/db/demo-clock.ts`); a date or month name written into a
    memo, description or note would stay behind. Sample companies must also stay in the black, in
    cash and at or above zero on every shelf; `src/lib/db/samples.test.ts` checks it.
11. **Ask before going below zero.** A service that would take stock below zero throws
    `ShortStockError` (or another `NeedsConfirmation` from `src/lib/errors.ts`) unless called with
    `allowNegative`. Pass `formData` to `withFormErrors` so the form shows the question with a
    button that resubmits with `force=1`, and the action passes `allowNegative: force === "1"`.
12. **The front line acts as somebody.** Actions under `/go` start with `requireGo()` and use its
    `actor` (a real user of the company) for posting and audit, and record the person
    (`employee.id`) on what they did: clock entries, count lines, notes.
13. **The call out first, then one transaction.** A call to an outside service (buying a label,
    a refund, Shopify) is never made inside a database transaction. Make the call, then write
    the records in one transaction; if that fails, undo what was bought (`buyLabel` refunds the
    label).
14. **Events from outside are applied once.** A webhook route reads the raw body (`req.text()`),
    checks the signature, and records the provider's event id in `inbound_events` (unique per
    company and provider) in the same transaction that acts on it; a retry finds the row and does
    nothing. Orders from outside also carry `source` and `externalRef`, unique per company.
15. **Keys are sealed and shown once.** What a company gives for an outside service goes through
    `saveIntegration` (`src/modules/integrations/service.ts`) and is stored sealed
    (`src/lib/secrets.ts`); API keys are stored as a hash; webhook signing secrets are shown once.
    None of them go into settings, audit details, the export (columns named like password,
    token, secret or hash are dropped) or a practice copy. Sample and demo companies cannot
    connect.
16. **Roles are enforced on the server.** Every action calls `assertCan(ctx, cap)`
    (`src/lib/roles.ts`). Hiding write controls from look-only roles (`main[data-look]` in
    `globals.css`, `data-keep` for what they may still use) is a courtesy, not the check. The
    accountant looks everywhere and changes only the books; read-only changes nothing.
17. **Work for outside after the response.** `audit()` hands each write to `afterAudit`
    (`src/modules/api/hooks.ts`), which queues webhook deliveries and a Shopify stock update to run
    with `later()` after the response. Deliveries that fail are retried with backoff from the
    (erp) layout and the morning cron.
18. **A read-only company changes nothing.** `requireOrg()` gives `ctx.locked` and `ctx.access`
    (`src/modules/billing/access.ts`); `assertCan` throws `Locked` for every capability except
    `billing.manage`. A write that checks roles by hand, or runs without a person (the API, an
    order page, a device), checks the lock itself: `accessFor(db, orgId).state === "locked"`.
    Events from outside about money or goods already moving (a payment, a tracking scan, a
    Shopify order) are still recorded. Parts outside the company's version stay off: `modesOf`
    clamps by `settings.edition`, and only `setEdition` changes it. New companies are on the plan
    (`PLAN`, the version `make`); the older versions are kept for the companies on them.
19. **Work for outsiders runs under the fence.** A route an outsider drives (the API, the portal,
    the order page, a webhook) does its company's work inside `fenced(db, orgId, fn)`
    (`src/lib/db/fence.ts`), called with the database itself, never inside another transaction.
    A migration that adds a table with an `org_id` ends with `SELECT kitwise_fence_all();` so the
    new table is fenced too (the test "fences every table that belongs to a company" fails
    otherwise).
20. **Kitwise's money and a company's money never share a key.** The site's `STRIPE_SECRET_KEY`
    bills companies for Kitwise; a company's invoices are paid into its own Stripe account,
    through its sealed connection and its own webhook (`/api/webhooks/stripe/<key>`).
21. **The model reads; rules and people decide.** The language model (`src/lib/ai.ts`) only
    reads a document into `READ_SCHEMA` or rephrases a request into words the rules already
    understand. Matching, sums and every write are code, and a reading becomes a bill or an order
    only through its confirm step, logged with its source document. Everything works without
    `ANTHROPIC_API_KEY`; a model call that fails falls back to the same path, and none runs past
    50 seconds (pages that read set `maxDuration = 60`).
22. **A flag says what it rests on.** A rule in `src/modules/flags` returns its evidence in
    numbers and a link to the record, and changes nothing.
23. **An estimate and a job cost the same way.** Hours are costed at the work center's rate in the
    estimate (`rollUpCost`, `costModels`) and on the job (`laborRate`); the setup is spread over
    the quantity quoted or made, else the part's batch size; costs are rounded once, on the result.
    The quote form (`costAt`) and the server (`estimateLine`) must give the same figures.
    `src/modules/shops.test.ts` follows a job against a hand calculation and must keep passing.
24. **A won quote is never typed again.** A quote line for a part never made carries its estimate
    (`quote_lines.estimate`: material, steps, quantities), costed by `estimateModel`
    (`src/lib/estimate.ts`) on the form and again on the server (`settleEstimate`) when the quote
    is saved. Winning it (`winQuote`, one transaction) makes the part with its BOM and routing from
    that estimate (`makePartFromLine`) and its batch size at the quantity won, so its standard cost
    is the quote's cost at that quantity; the order is confirmed and its work orders made in the
    same transaction. `src/modules/quote-parts.test.ts` follows a new part from the estimate to the
    job against a hand calculation and must keep passing.

25. **The schedule is worked out, never stored.** Dates come from the planner
    (`src/lib/schedule.ts`, pure: no clock, no database) each time they are shown; what is kept is
    only what a person set: a work center's order by hand (`work_order_operations.queue_rank`),
    the days the shop works (`orgs.settings.calendar`), a job's due date and its hold. A ship date
    offered (`shipDates`) plans the new job where it will stand once entered (usual priority, due
    on the date offered) and never makes a job that is on time late. `src/lib/schedule.test.ts`
    checks the planner against a step-by-step run of the shop; `src/modules/schedule.test.ts`
    follows jobs against hand-worked days; `samples.test.ts` checks the sample shops on all seven
    days of the week. They must keep passing, and tests pass `today` in: never the clock.

26. **A part has one unit; only a PO line has another.** `items.uom` is the unit a part is
    stocked, issued, counted, planned and costed in. A PO line is written in the unit the part
    is bought in and keeps how many stock units one held on the day
    (`purchase_order_lines.uom`, `stock_factor`); receipt lines, the vendor's price list and
    bills are in that unit too. Receiving converts once (`src/lib/units.ts`). Anything that sets
    an open PO line against stock multiplies by `stock_factor` (What to buy, the schedule's
    material dates, backorders, the running-short flag). The stock value of a receipt is
    quantity times a cost kept to four places, which may not be what the PO says to the cent:
    the difference is posted (`purchase.unit_rounding`), so the stock ledger still equals the
    inventory account and accrued purchases still clears at the bill.
    `src/modules/material.test.ts` works one bar through by hand.

27. **Paper trails are read, never copied.** A heat or lot number lives on stock movements; a
    lot record (`lots`, one per part and number, made by `moveStock` the first time the lot
    comes in) is only where its cert is attached. `src/modules/trace` follows the movements: a
    shipment's lots, the job whose completion made each, that job's issues, its outside POs
    (`purchase_orders.work_order_id`, a line's `work_order_operation_id`) and their receipts,
    and the inspections recorded against it (`ref_type` "wo"). Nothing writes a heat number or
    a cert onto a job or a shipment. The link a customer opens (`paperworkToken`) serves only
    the certs and inspections that trace finds for that shipment, checked under the fence.

28. **A customer's part is counted, never valued.** A part with `items.owner_customer_id` is the
    customer's property. `moveStock` is the one place that knows: every movement of such a
    part is at no cost and posts nothing, whatever cost or ledger event the caller names. So
    receiving it, picking it to a job, building it in and shipping what it went into leave the
    stock ledger, the inventory account and the job's cost as they would be without it. It is
    never on a PO line or an order line (the services refuse it), never on What to buy, and its
    cost fields stay zero. Whose a part is does not change while it has stock: stock that is
    both the customer's and the shop's is two parts. A place kept for such parts has the type
    `customer`: it is listed last (`ownPlacesFirst` in `src/lib/pick.ts`) and is never the
    place stock comes from or goes to when nobody says, which is the first `stock` place by
    code. `src/modules/contract.test.ts` builds and ships with such parts and counts the
    postings.

29. **A job is built to the BOM revision it was created with.** A work order keeps its
    `bom_revision_id` and its own material lines. Saving a new revision (by hand or from a
    customer's sheet) changes what the next job needs, never an open one. A unit's serial
    number (`serials`, one row per unit, unique per part) is given when its job is completed and
    is tied to the shipment line it leaves on; the certificate reads the numbers and the
    revision from those records, as it reads heats (invariant 27). Serial numbers are checked
    before the completion posts anything, and numbered units leave stock from the lot they were
    made in.

## Conventions

- Server actions: `"use server"`, signature `(prev: ActionState, formData: FormData)`, parse with
  Zod via `formObject`/`formLines` (`src/lib/forms.ts`), wrap in `withFormErrors`, `redirect()` on
  success when the form will unmount, otherwise `revalidatePath` + `{ ok }`.
- Forms are uncontrolled: `<ActionForm action={...}>` + `<SubmitButton>`. Repeating lines are
  named `lines[i][field]`.
- Pages are async server components: `requireOrg()` → queries → JSX. No database calls from
  client components. Import `Link` from `@/components/ui/link` (no prefetching), not `next/link`.
- Money and quantity columns are `numeric` with `mode: "number"` (see `schema/_shared.ts`); round
  with `round4`/`round2`, and a price worked out from a margin with `roundPrice` (to the cent, to a
  hundredth of a cent under a dollar); format with `fmtMoney`/`fmtQty`/`fmtDate`, and a unit price
  with `fmtUnitPrice` (four places only where it has them).
- Ids are UUIDs; detail pages call `uuidOr404(id)` before querying.
- Dates in `date` columns are `YYYY-MM-DD` strings (`today()`, `addDays()`). Never call
  `Date.now()` or `Math.random()` during render.
- Keep screens plain: tables with class `data`, cards, one primary action per card. Page
  descriptions carry facts (counts, status), not explanations.
- The build must work offline: no fonts or data fetched at build time.

## Commands

```
npm run dev            # http://localhost:3000, embedded database in ./.data
npm run db:seed        # the two sample shops (owner@kitwise.demo / kitwise-demo); db:reset wipes ./.data first
npm run test           # vitest: cost roll-up, quote-to-cash with books, a job shop's costs by hand, a new part quoted and won by hand, importer, the sample shops
npm run typecheck && npm run lint && npm run build
npm run db:generate    # after editing src/lib/db/schema/*
npm run demo:snapshot  # rebuild data/demo.tar.gz, the database image used by demo mode
npm run check          # everything CI runs
```

## Definition of done

Typecheck, lint, tests and build pass; a schema change ships with a migration; a new business
event has a posting rule, a service function, a test in `flow.test.ts` or a module test, and an
audit entry; any new detail page validates its id; the sample shops (`src/lib/db/seed.ts`,
`seed-jobshop.ts`) still seed; a walkthrough step or guide names only buttons and screens that exist
for that kind of business. Never edit a shipped migration; add a new one.

## Assistant

The assistant (`src/modules/assistant`) maps plain-language requests to a fixed command set with
regular expressions, answers lookups from the same services the screens use, and returns a
`confirm` result for anything that writes; `execute` runs the confirmed command inside one
transaction and checks the role with `can`. Add a command in three places: a pattern in
`interpret`, a case in `execute`, and a line in the language-model system prompt so the optional
free-text fallback knows it exists. The fallback is asked once per request; what it returns goes
through `interpret` again. Number questions go through `parseSummary` and come back as a
`figure` result (`src/modules/reports/summary.ts`).

## Not in scope yet

Row-level security on the screens people use (the fence covers what outsiders reach), email
in (reading is built; the inbox is not), bank feeds, a live accounting sync (the export covers the month), EDI, a vendor portal,
finite scheduling, multi-currency, sales-tax services, payroll, unit conversions, blanket orders,
a new revision of a part quoted from an estimate. See
`docs/specs/roadmap.md`.
