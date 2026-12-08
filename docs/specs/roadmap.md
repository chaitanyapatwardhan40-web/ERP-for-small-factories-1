# Roadmap (what is not built yet, in the order it should be)

Phase gates are passed by pilot shops, not demos. See the plan doc for the gates.

## Next

1. **Row-level security.** Add `app.org_id` session setting + policies in a migration; wrap requests in
   `set local`. Tenancy is currently enforced in application code and tests.
2. **Email in (Resend).** An inbox address that turns forwarded RFQs, customer POs, vendor
   confirmations and invoices into draft records (the inbox agent). Drafts land in a "proposed
   changes" list, never straight into the books. Sending (quotes, acknowledgements, POs, invoices,
   statements, views, the digest) is built; campaigns still copy a draft.
3. **Implementer v2.** Drawings → items (part number read from the title block), old quotes →
   price history, the inventory valuation report as opening stock with lots. The QuickBooks, Xero
   and Sage 100 exports (customers, vendors, items, open AR/AP, trial balance) load today.
4. **QuickBooks Online sync** for shops that keep their accountant on QuickBooks during transition:
   invoices, bills, payments mirrored; a 90-day mirror before switching the ledger off.
5. **Scheduling v2.** Finite capacity by day per work center, drag-and-drop sequence, machine downtime
   blocking capacity, promised-date feasibility check on order confirmation.
6. **Lot and serial traceability report** (where did heat H24-123 go). Backflush per routing step
   is built.
7. **Customer and vendor portals** with magic links: order status, certs, quote approval, PO
   confirmation.
8. **Bank feeds (Plaid)** and reconciliation; sales tax service; 1099 report.
9. **Vercel Workflows** for long jobs: large imports, MRP regeneration, month-end checks.

## Found while building the front line (smaller)

1. **Bins** inside a place (a shelf in a rack): counts and labels work by place today.
2. **Serial numbers** on made and bought items, scanned on the floor.
3. **Offline** use on a phone with no signal: each tap needs the network today.
4. **Label printers**: labels print from the browser on a sheet; no direct printing to a thermal
   printer.

## Found while building for other trades (smaller, in order)

1. **Units.** A purchase unit and a sales unit that differ from the stock unit (buy by the case,
   use by the each or the litre), with a conversion on the item. Today each product has one unit.
2. **Work in progress for service firms.** Hours and expenses logged and not yet invoiced are on
   the project, not on the balance sheet. Post unbilled work to a WIP asset at period end.
3. **Recurring invoices and retainers** for service firms; a standing project billed by hand
   covers it for now.
4. **Till report import.** Read the end-of-day item report from the common tills instead of
   typing quantities; options and extras on a product; tips.
5. **Drop-ship** purchase orders raised from an order line, and landed cost (freight spread over
   the goods it came with).

## Deferred on purpose

Multi-currency, process manufacturing (batches, yields), EDI (through a provider when a customer
forces it), payroll (Gusto), carrier labels (EasyPost), CAD integration.
