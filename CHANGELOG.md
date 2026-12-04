# What changed

## 2026-12-03 · Trust

- A public pricing page: one flat monthly price per company, unlimited users, every module and mode, a 30-day trial, migration included, and the "never extra" list.
- The data promise, written down: export everything your company holds in one click (Settings → Export everything), a final export and a database copy on cancellation, deletion on request, nightly backups kept 30 days.
- Help inside the app: searchable how-to entries, the walkthrough, and support with a one-business-day answer. The assistant answers "how do I …" from the same entries.
- A public status page with live application and database checks, and this changelog.

## 2026-11-19 · Back links, deletes, the lead-to-quote link, order progress

- A back link at the top of every screen below a list.
- Delete for quotes, sales orders, work orders and purchase orders that nothing has happened on; anything further along is cancelled or closed so the paper trail stays.
- A quote made from a lead keeps the link; the lead moves to quoting, then won or lost. "New quote" on a lead reuses an existing customer instead of creating a duplicate.
- Quantity breaks from price lists apply as the quantity is typed.
- The sales order page tracks each work order's completion, operations and due date.
- A Walkthrough screen: one job from lead to cash on the sample company.
- Fixed: a payment on INV-00086 no longer reads 86 as the amount.

## 2026-11-18 · Depth pass and the assistant

- The assistant (Ask, or Ctrl/Cmd+K): open records by number, ask about late orders, stock, shortages, receivables and the schedule, and run common actions after a confirmation. Works with no outside service.
- Purchasing: PO revisions, terms, ship via, ship-to, freight and tax, vendor part numbers, non-stock lines, over-receipt tolerance, per-line receiving locations, close short, receiving log, email draft, vendor price lists, bills with freight, void.
- Sales and billing: credit limits and holds, price lists with quantity breaks, discounts, quote terms and revisions, order edit, packages and weight on shipments, certificate of conformance, credit memos, payments across invoices with unapplied credit, statements.
- Books: recurring entries, bank import and matching, budgets, cash flow, close checklist, sales tax, 1099, journal export. Quality, people, machines, CRM and settings gained their missing fields. CSV export on every list.

## 2026-11-18 · Demo and deployment

- Demo mode: a sample company that runs with no database, safe to try.
- Sessions that survive serverless restarts; database upgrades that apply themselves on start-up; an optional sample-company seed for an empty database.

## 2026-11-16 · First build

- Sell, make, buy and stock, ship and bill, books, quality, people and machines, documents, import and settings, with the books posting from every operational event.
