# Kitwise

One system for a shop that makes to order: quotes, orders, BOMs and routings, work orders and the
shop floor, purchasing, stock, quality, shipping, invoicing, payments and the books. Every stock
movement and every invoice, bill, payment, issue, completion and shipment posts a balanced journal
entry in the same database transaction, so the ledger always agrees with what happened.

Built for job shops and contract manufacturers of 5 to 50 people. One Next.js app, one Postgres
database.

## Kinds of shop

A shop says what it does when it signs up, and starts with work centers at starting rates, an OUT
work center for steps a vendor does, and its first inspection plans (`src/lib/shops.ts`). Today
asks it to check the rates: quotes, job estimates and the hours clocked on a job all use them.

| The shop | Work centers it starts with | Inspection plans |
| --- | --- | --- |
| machines parts | saw, CNC mill, CNC lathe, deburr, inspection, OUT | first article, final |
| fabricates | laser, shear and saw, press brake, welding, grind and finish, inspection, OUT | first article, final |
| molds parts | molding press, trim, assembly, inspection, OUT | first shot, final |
| assembles or builds to print | kitting, assembly, wire and cable, test, pack and label, inspection, OUT | first article, final |
| another kind of shop | assembly, inspection, OUT | final |

Every shop starts with making things and keeping stock switched on. The parts can be switched on and
off later (Settings → What you use); switching one off hides its screens and keeps its data.
Companies set up before December 2026 as a wholesaler or a service firm keep working as they were.
There are two sample shops: Millbrook Machine & Fab, a job shop that machines and fabricates parts
to its customers' drawings, and Northline Kitting & Assembly, a contract manufacturer.

`src/lib/modes.ts` defines the parts and the kinds of shop, `src/lib/nav.ts` the menu,
`src/content/business.ts` the guides for job shops and contract manufacturers (also the public
`/for` pages) and `src/content/walkthrough.ts` one full cycle on each sample shop.

## The plan and billing

Kitwise is one plan at one price a month for the whole shop, everyone in it included:
`NEXT_PUBLIC_PRICE_MONTHLY`, in dollars ($349 until it is set). It is built into the pages, so a
change needs a redeploy. A new company gets a 30-day trial on the plan (`src/lib/editions.ts`, where
the plan is the version `make`). Companies set up before on Trade, Services or Everything keep that
version at the same price. The owner adds a card in Settings → Billing, through Stripe Checkout and
Stripe's customer portal (`src/modules/billing`). A trial that ends with no card, or payments that
stop for 14 days, make the company read-only until it pays: `assertCan` refuses every change, the
API answers 403 `read_only`, and the floor's devices show a paused screen. The operator console
(`/operator`, for the sign-in addresses in `KITWISE_OPERATORS`) sets a company's version, bills it
outside Kitwise, gives free months or a longer trial, and posts incidents to `/status`.

## Modules

| Area | Screens |
| --- | --- |
| Sell | Backorders (confirmed lines the shelf cannot fill, with what is coming), leads with follow-ups, customers with credit limits, price lists and ship-to addresses, quotes costed at the quantity quoted (material, labour at each work center's rate, outside work and overhead, the setup spread over the quantity), a part never made quoted from an estimate on its line (material, steps at a work center or a vendor, up to four quantities, the customer's drawing), a repeat part shown with what it last sold for and how its last job ran, Won it (the new part with its BOM, routing and drawing, the order and its work orders in one step), discounts, terms and revisions, sales orders with requested/promised dates, holds, line and order discounts and a change log, acknowledgement print |
| Make | Items with multi-level BOMs and routings (cost roll-up, the setup spread over each part's batch size), BOM revisions read from a customer's spreadsheet and set against the one in force, parts a customer supplies (counted, never bought, off the books), clear to build and kits picked to the job by place and lot, serial numbers on finished units, work centers with shop rates, work orders with labour costed at the work center's rate and the part's drawing, material issue, backflush per routing step, shop-floor clock in/out, a schedule that gives every step its days from each work center's hours (queues reordered by dragging, late jobs in red, ship dates on quotes and orders from the load), outside processing as a round trip on the job (send out on a PO, packing slip, receive back with the vendor's cert and the cost on the job), printable traveler and pick list with QR codes |
| Buy & stock | Vendors with price lists, purchase orders with revisions, non-stock lines, terms, ship-to, freight and tax, a purchase unit and a stock unit per part (bought by the bar or the box, kept by the inch or the piece, converted at receiving), receiving with heat and lot numbers, mill certs, locations and tolerance, receiving log, close short, shortage report → POs (safety stock, minimum order, lead time from the item or its vendor), inventory at weighted-average cost, counts/adjust/move, cycle counts by place, class or what is due with blind entry, review and posted variances, accuracy by place, shelf, product and lot labels |
| Ship & bill | Pack and ship with packages, weight and freight, pack list and a certificate of conformance that names the heats, outside processes and inspections, the serial numbers of the units and the BOM revision they were built to, the paperwork behind a shipment one click away and emailed to the customer as one link, invoices with discounts and freight, credit memos, void, payments across several invoices with unapplied credit, customer statements, vendor bills with three-way match, void and payment, AR/AP aging |
| Books | Chart of accounts, posting rules, periods with locks, journal, recurring entries, bank statement import and reconciliation, budgets vs actual, trial balance, P&L, balance sheet, cash flow, close checklist, sales tax and 1099 reports, job and customer margins, on-time delivery, journal export |
| Quality | Inspection plans and records, first article and final inspection on the job with a printed report, lots and certs (every heat with its mill cert, the jobs it went into and the shipments it left on; every numbered unit with its job and shipment), NCRs with dispositions, root cause, containment and cost, CAPAs with preventive actions and effectiveness checks, gauges with calibration history and certificates, vendor rating |
| People & machines | Employees with loaded rates, departments, shifts, training records and a skills matrix, machines with make, model, location and uptime, preventive maintenance, downtime log |
| Projects | Projects from a quote or on their own, budget amount and hours, tasks, time by person and day with a timer, expenses with markup, fixed-price progress invoices and time-and-materials invoices, hours, cost, earned and margin per project |
| Admin | Documents and drawings with revisions, roles (owner / office / shop / accountant / read-only), audit log, company settings and document text, CSV export of every list, a practice workspace (a resettable copy of the company) |
| The front line | `/go` on phones and tablets: a device set up from a one-time link, a PIN per person, big buttons for start, pause and done on a job step, received, moved, counted, shipped, a project timer and an expense with a photo of the receipt; the camera reads the QR codes on travelers, pick lists, pack lists, receiving copies, count sheets and labels |
| Work in process | Every line on the Work in Process account traced to its job, so the jobs add up to the account, each with its own ledger; unbilled hours and expenses by project at cost and at bill value |
| Did we make money | Price against estimated and actual cost on every sales order, work order and project, with the variance explained in a line; margin by order on Reports; saved views pinned to Today or emailed on a schedule; four trends on Today (on-time delivery, work in progress or unbilled work, count accuracy, quote win rate); the Monday digest |
| Email and payments | Quotes, acknowledgements, purchase orders, invoices and statements emailed from their pages with delivered, opened and bounced shown on the document (Resend); a card pay link on open invoices, paid into the company's own Stripe account, whose payment records itself |
| Billing and sign-in | One plan with a 30-day trial, a card through Stripe Checkout, cancel at period end, the go-live guarantee (three months free when a company is not running by its 30th day), read-only when unpaid; passwords of 10 or more characters, limits on wrong tries, reset by email, two-factor sign-in with recovery codes (an owner can require it), every browser signed in with sign out; the operator console |
| Connections | Shipping labels from UPS, FedEx and USPS through EasyPost: prices, buy, print 4x6, tracking on the shipment and emailed to the customer, scans back on their own, cost to Shipping and Postage, void for a refund. A customer portal (orders, shipments with tracking, invoices with the pay link, statement, quotes, a PO sent as a file). An order page customers order from. Shopify orders in as drafts and stock levels back to the store. A read-only accountant login and the month's journal in QuickBooks Online's or Xero's import format. A REST API with keys, a limit per minute and a log of every call, signed webhooks when an order is confirmed, shipped, invoiced, received or paid, and a developer page with an OpenAPI file |
| Day one | A trial from the pricing page with a setup checklist on Today; import of what QuickBooks, Xero and Sage 100 export (customers, vendors, items, open invoices, unpaid bills, trial balance) and of any spreadsheet (products, BOMs, price lists, stock counts, people), with a check of what will happen before anything is written; duplicate warnings on new customers, vendors and items, and a merge for the ones that slipped through |
| Walkthrough | One job from lead to cash on each sample shop, step by step, with what to click and what each step posts to the books: a new part quoted, dated, won, made and shipped with its paperwork at the job shop; a kit built to order, and a build from a customer's own parts, at the contract manufacturer. |
| Help and trust | Searchable how-to entries in the app (the assistant answers "how do I…" from them), support with a one-business-day promise, a public pricing page with the plan, the "never extra" list and the data promise, Export everything (every table as CSV and JSON) from Settings, a status page with 90 days of uptime and incidents, a trust page read from the site's own set-up, nightly encrypted backups with a restore drill, PostgreSQL row-level security under the parts outsiders reach, and a changelog. |
| Assistant | Ctrl/Cmd+K on any screen: open records by number, ask about late orders, stock, a part's history, shortages, receivables, when something could ship, late jobs, what a work center runs next, work in process or count accuracy, ask "anything I should know", ask number questions ("sales by customer this quarter") answered with a chart, the numbers and the query, and run common actions (receive a PO, ship and invoice, create POs for shortages, make an item, clock someone in, start a count) after a one-click confirmation. Works with no outside service; an optional API key adds free-form phrasing. |
| Reading documents | A vendor's bill or a customer's PO dropped on the page is read beside the document and matched (the vendor, the PO and what was received; the customer and the products), with each difference pointed out; one confirmation records the bill or makes the draft order, with the document attached. POs sent through the portal are read on arrival. PDFs are read from their own text; with an AI key, photos and scans too. Nothing is recorded until a person confirms |
| Worth a look | Flags on Today, each with its evidence: a PO likely late from the vendor's record, a job or project over its hours, a customer paying more slowly, a part running out before a delivery could arrive; put aside for two weeks; in the Monday digest too |

## Run it locally

```bash
npm install
npm run db:seed      # the two sample shops (about a minute)
npm run dev          # http://localhost:3000
```

Sign in as `owner@kitwise.demo` / `kitwise-demo` (also `office@`, `floor@` and `accountant@`) and switch company
from the top bar; in demo mode the sign-in page opens either sample shop in one click. No database
to install: without `DATABASE_URL` the app runs on an embedded Postgres in `./.data`. `npm run
db:reset` wipes it and reseeds.

## Put a demo online

Deploy to Vercel either from a terminal (`npm install`, then `npx vercel` and `npx vercel --prod`)
or by importing the GitHub repository at vercel.com with the default settings. Both give a
`.vercel.app` URL in a couple of minutes.

**Without a database (quick look).** On Vercel with no database configured the app runs in demo
mode: each server instance restores an in-memory copy of the sample companies from
`data/demo.tar.gz`. Sign-in is a signed cookie, so it works on every instance, but instances do
not share memory: a record created on one may be missing on the next page ("Record not found"),
and everything resets on cold starts. Good for walking through the screens, not for trying a
workflow end to end; the banner says so. `KITWISE_DEMO=1` forces this mode anywhere;
`KITWISE_DEMO=0` turns it off.

**With a free database (the demo to share).** In the Vercel project open *Storage → Create
Database*, pick Neon (free plan, region Washington D.C. to sit next to the app), connect it to
the project for all environments (this sets `DATABASE_URL` and `DATABASE_URL_UNPOOLED`), add the
environment variable `KITWISE_SEED=demo`, and redeploy. On first start the app applies the
migrations over the direct connection and copies the sample companies from `data/demo.tar.gz`
into the empty database in bulk (a few seconds). From then on every visitor sees the same data
and every workflow runs end to end. The sample companies are shared by everyone trying the demo:
their dates move forward when the day changes, and they are put back as built once a day after
07:00 UTC (2 a.m. in New York), on the first request or the morning cron, whichever comes first.
Anything the demo accounts made goes with them; companies people sign up for themselves stay. A
deploy that carries a new build of `data/demo.tar.gz` puts them back at once. Phones and tablets
set up for the front line stay set up. The demo accounts' password cannot be changed. Remove `KITWISE_SEED` once the database is for real
data. Uploaded files need Vercel Blob (`BLOB_READ_WRITE_TOKEN`) to outlast a server instance.

**On a phone.** Open `/go` on the demo's address on a phone, sign in as the owner when asked, set
the phone up, and use a sample PIN (listed on the PIN pad: Grace Kim 2222 at Northline). The QR
codes on printed travelers, pick lists and labels open the right screen; the camera needs the
site on https, which Vercel gives.

**Labels, Shopify and pay links.** All need a database (not demo mode) and a company of its own:
the sample companies buy sample labels marked SAMPLE and cannot connect. Pay links on invoices use
the company's own Stripe secret key, pasted in *Settings → Connections*. Sign up for a company, then in
*Settings → Connections* paste an EasyPost API key (Account → API Keys; a test key makes labels
that are not charged), and for Shopify the store address with the client ID and secret of an app
made in the store owner's Dev Dashboard and installed on the store (scopes `read_orders`,
`read_products`, `read_inventory`, `write_inventory`, `read_locations`), or the access token of an app made in the
store admin before 2026. Tracking scans and new Shopify orders are sent to `APP_URL`, so they need
the app on https. Set `KITWISE_SECRET_KEY` once: the keys are stored sealed under it.

**For paying customers.** Use a database as above but without `KITWISE_SEED`, on Vercel Pro
(the free Hobby plan is for non-commercial use), and set these in *Settings → Environment
Variables*, then redeploy:

| Variable | What it is for |
| --- | --- |
| `KITWISE_SECRET_KEY` | A long random string, set once and kept: sealed keys, the two-factor step, backups |
| `APP_URL` | The site's https address, for links in email and for webhooks |
| `SUPPORT_EMAIL` | Shown on the pricing, help, billing and trust pages |
| `KITWISE_OPERATORS` | Your sign-in email (several with commas): opens `/operator` |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Your Stripe account, for companies paying you. The webhook goes to `/api/webhooks/stripe` with `checkout.session.completed`, `customer.subscription.created`, `.updated`, `.deleted`, `invoice.paid` and `invoice.payment_failed`; switch on Stripe's customer portal |
| `NEXT_PUBLIC_PRICE_MONTHLY` | The price, above |
| `BLOB_READ_WRITE_TOKEN` | Vercel Blob: uploaded files and the nightly backups |
| `RESEND_API_KEY`, `EMAIL_FROM` | Email: password reset links, documents, the digest |

Vercel sets `CRON_SECRET` for the morning job (`vercel.json`), which makes the backup, applies the
go-live guarantee, emails owners whose trial is ending, sends the digest and runs the quarterly
restore drill. Point an uptime monitor at `/api/health`; its checks also
fill the uptime on `/status`. Without Stripe, trials still run and end, and the operator console
sets a company to paid outside Kitwise.

`npm run demo:snapshot` rebuilds `data/demo.tar.gz` from the seed. The image records the day it
was built, and every date in it is moved forward to today when it is loaded
(`src/lib/db/demo-clock.ts`), so a deployment that sits for a month still shows yesterday's sales
as yesterday's.

## Development

```bash
npm run check        # typecheck + lint + tests + build (what CI runs)
npm run db:generate  # after editing src/lib/db/schema
```

See `CONTRIBUTING.md` for the architecture, invariants and conventions, `docs/field-audit.md` for
what every screen holds and what is still missing, and `docs/` for the domain glossary and specs.

## Licence

Private. All rights reserved.
