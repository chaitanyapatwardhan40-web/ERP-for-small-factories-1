# What changed

## 2026-12-04 · Any business: four ways to run it

- Say what kind of business you are when you sign up: you make things, you buy and resell, you sell your time, or you sell over the counter. The menu, Today, the item screens, Reports, Help and the assistant show what fits and leave out the rest. Any part can be switched on or off later under Settings, What you use; switching a part off hides its screens and keeps its data.
- Projects and time, for contractors, agencies and repair: a quote becomes a project with a budget and tasks; hours by person and day, a timer, materials and other costs; fixed price billed in stages or time and materials billed in one click; hours against budget, cost and margin while the job is still running.
- Counter sales, for cafés and shops: one entry per day from the till's end-of-day report. Each item sold takes its recipe off the shelf, the day's margin is worked out, and the till is checked against the count. Tax collected at the counter is in the sales tax report.
- Backorders, for traders: confirmed order lines the shelf cannot fill, earliest promise first, each with the purchase order that will fill it and whether that order is late.
- Recipes: outside a factory a bill of materials reads as a recipe, with ingredients picked from a list and the cost and margin of one beside it. Products list price, cost and margin side by side.
- Four sample companies, each with its own customers, stock and books: a kitting shop, a restaurant supply wholesaler, an electrical contractor and a coffee shop. The sign-in page opens any of them in one click, and each has its own walkthrough.
- "For your business": public pages that show how each kind of business uses Kitwise, the loop it runs, the screens it lives in and where the product stops today.
- The demo no longer goes stale: sample data moves forward to today each time it loads, so yesterday's sales are yesterday's.
- Reports fit the business: margin by project and unbilled work for a service firm, counter sales by item for a shop, margin by customer on goods shipped for a trader.
- People carry a cost rate and a bill rate. More units to choose from (case, box, oz, g, L, ml).
- Fixed: the sample factory quoted its kits below what they cost to make; its prices now sit above cost, its sub-assemblies are on the shelf for the walkthrough's job, and the walkthrough takes the payment on the invoice.
- Fixed: a quote line with no cost showed a 100% margin; it now shows a dash. A quote created by the assistant or an import takes the item's cost. The search box and Filter button on lists sit on one line. A stale browser tab after an update reloads itself once instead of showing an error. Sample payments are never dated in the future.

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
