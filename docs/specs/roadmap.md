# Roadmap (what is not built yet, in the order it should be)

Phase gates are passed by pilot shops, not demos. See the plan doc for the gates.

## Next

1. **Row-level security on every screen.** The fence (migration 0008, `src/lib/db/fence.ts`)
   covers the API, the portal, the order page and incoming webhooks. The screens people use still
   rely on the application's `orgId` checks; running each request under `fenced()` needs the
   request's work in one transaction or a role per connection.
2. **Email in (Resend).** An inbox address that turns forwarded RFQs, customer POs, vendor
   confirmations and invoices into draft records (the inbox agent). Reading a vendor's bill or a
   customer's PO into a proposal a person confirms is built (`src/modules/reading`); the inbox
   would hand each attachment to it, so drafts land under Read and waiting, never straight into
   the books. Sending (quotes, acknowledgements, POs, invoices, statements, views, the digest) is
   built; campaigns still copy a draft.
3. **Implementer v2.** Drawings → items (part number read from the title block), old quotes →
   price history, the inventory valuation report as opening stock with lots. The QuickBooks, Xero
   and Sage 100 exports (customers, vendors, items, open AR/AP, trial balance) load today.
4. **QuickBooks Online sync** for shops that keep their accountant on QuickBooks during transition:
   invoices, bills, payments mirrored; a 90-day mirror before switching the ledger off. The
   month's journal in QuickBooks Online's and Xero's import format, and an accountant login,
   are built.
5. **Scheduling v2.** Finite capacity by day per work center, drag-and-drop sequence, machine downtime
   blocking capacity, promised-date feasibility check on order confirmation.
6. **Lot and serial traceability report** (where did heat H24-123 go). Backflush per routing step
   is built.
7. **Vendor portal** with sign-in links: PO confirmation, ship dates, their invoices. The
   customer portal is built (orders, shipments with tracking, invoices, statement, quotes, a PO
   sent as a file); quote approval and reordering in it are not.
8. **Bank feeds (Plaid)** and reconciliation; sales tax service; 1099 report.
9. **Vercel Workflows** for long jobs: large imports, MRP regeneration, month-end checks.

## Found while building the front line (smaller)

1. **Bins** inside a place (a shelf in a rack): counts and labels work by place today.
2. **Serial numbers** on made and bought items, scanned on the floor.
3. **Offline** use on a phone with no signal: each tap needs the network today.
4. **Label printers**: labels print from the browser on a sheet; no direct printing to a thermal
   printer.

## Found while building for other trades (smaller, in order)

1. **Units.** A purchase unit and a sales unit that differ from the stock unit (buy bar stock by
   the foot and use it by the inch, buy by the case and use by the each), with a conversion on the
   item. Today each product has one unit.
2. **Work in progress for service firms.** Hours and expenses logged and not yet invoiced are on
   the project, not on the balance sheet. Post unbilled work to a WIP asset at period end.
3. **Recurring invoices and retainers** for service firms; a standing project billed by hand
   covers it for now.
4. **Drop-ship** purchase orders raised from an order line, and landed cost (freight spread over
   the goods it came with).

## Found while focusing on job shops (smaller, in order)

1. **Material certs** carried from the receipt (the heat number) to the certificate of
   conformance.

## Found while building material and paperwork (smaller, in order)

1. **Pick the heat on the tablet.** A job takes the oldest heat first; the office can type
   another when issuing one part. The floor cannot choose yet.
2. **Two heats on one receiving line.** Each heat is received on its own today; one line split
   across heats in one go is not built.
3. **Offcuts.** A job takes the inches on its BOM. The remnant that goes back on the rack, or the
   kerf that does not, is a count adjustment.
4. **A selling unit.** A part is bought in one unit and kept in another; selling it in a third
   (by the box of ten) is not built.
5. **Asking a vendor for a missing cert.** Not on file is shown; an email to the vendor from that
   line is not.
6. **Sampling.** A plan has a sample size typed in; tables by lot size (AQL) are not built.
7. **Measured dimensions against limits on the report.** A plan's check can carry a minimum and
   a maximum; the sign-up plans say "per drawing".
8. **Landed cost.** Freight on a PO is expensed, not spread into the cost of what it carried.

## Found while building the schedule (smaller, in order)

1. **Machines one by one.** A work center with two machines is planned as one that runs twice the
   hours; a step is not split across them, and one machine down is not on the calendar.
2. **Overtime and odd days.** The calendar has the days of the week and days off, the same for
   every work center; a Saturday shift for one machine, or a second shift some weeks, is not on it.
3. **People.** Work centers are planned, not the people who run them; one person minding two
   machines is not known.
4. **Steps that overlap.** A job's next step starts when the step before is done on the whole
   quantity; sending the first parts on while the rest run is not planned.
5. **A sub-assembly with no job yet** is given its lead time, not planned as a job of its own.
6. **Planned jobs on the floor's lists.** A job not released holds its place in the plan, so a
   released job behind it shows a later day than the floor could run it.

## Found while quoting any part (smaller, in order)

1. **A new revision of a part already made.** An estimate needs a part number that is not in
   Items, so rev B of a part made at rev A is quoted on the part as it is, and its BOM and routing
   are revised by hand when it is won.
2. **An estimate started from a similar part.** Each estimate starts empty; copying the material
   and steps of a part already made is not built.
3. **More than one quantity won on a line.** Won it takes one quantity per line; a blanket order
   released in parts is not built.
4. **The drawing read in.** The part number, revision and material are typed from the drawing;
   the drawing is kept on the line and the part, not read.

## Found while building the seams (smaller)

1. **More than one box per shipment.** A label is one parcel, so several boxes go as several
   shipments today. Return labels and an address check before buying are not built.
2. **Shopify after the order.** New orders come in; a cancellation, refund or edit made in
   Shopify afterwards does not. Other stores (WooCommerce, Amazon) are not connected.
3. **The API writes customers and orders only.** Items, purchase orders and receipts are read
   only; webhooks cover five events.
4. **QuickBooks Desktop** (IIF) for the accountant's export; QuickBooks Online, Xero and plain
   CSV are built.

## Found while getting ready to sell (smaller)

1. **Yearly billing and sales tax on the subscription** (Stripe Tax). Monthly, in the company's
   currency, is built.
2. **Erasing a company** from the operator console. Today it is done by hand on request; backups
   holding it age out in 30 days.
3. **SSO** (Google, Microsoft) and passkeys. Passwords, limits, reset links and two-factor
   sign-in are built.
4. **An outside penetration test and SOC 2.** The trust page says neither has been done.
5. **Incidents by email** to the owners of the companies affected; the status page shows them.

## Found while reading documents and flagging (smaller)

1. **Line by line on a long document.** Readings over 30 pages are refused; a stock list of
   hundreds of lines is better imported.
2. **The PO's ship-to into the order's address.** It goes into the internal notes today.
3. **Freight and tax on a customer's PO** onto the draft (they are shown, not carried).
4. **Flags people can tune**: the days late, the share of deliveries, the slower-payer margin.
   The rules are fixed today and say what they rest on.
5. **More number questions**: margin and units, by location or class, and a year against the
   one before.

## Deferred on purpose

Multi-currency, process manufacturing (batches, yields), EDI (through a provider when a customer
forces it), payroll (Gusto), CAD integration.
