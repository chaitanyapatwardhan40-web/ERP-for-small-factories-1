# Screen-by-screen audit

Every screen, what it holds, what the second build added, and what is still missing. "Fields" are what the record stores and the form edits; "Actions" are what a user can do from the screen. Items under "Not yet" are known gaps, not bugs.

## Everywhere

- Back in the top bar of every screen and in the phone header (`src/components/layout/back-button.tsx`): to the page before in this tab when that page is one of ours, otherwise up a level (`parentOf` in `back-link.tsx`: a record to its list, a printout to its record, a phone screen to its list, then home). The pages visited are kept per tab in sessionStorage; a new query on the same page replaces the last step, a page opened from outside or in a new tab starts the trail over, and so do the sign-in screens and a shared tablet's sign-out. Hidden where there is nowhere to go and on the phone's home screen.
- Back link above the title on every screen below a list: the list it belongs to, or the record above an edit page. Lists and top-level screens have none; the sidebar is their navigation.
- Delete, folded away at the bottom of the side column, on quotes, sales orders, work orders and purchase orders that nothing has happened on (nothing received, shipped, invoiced, billed, issued or clocked). Anything further along is cancelled or closed so the paper trail stays; the audit log keeps the number and who deleted it. The assistant does the same with "delete this" after confirmation.
- Walkthrough (`/walkthrough`, also "New here?" on Today): one full cycle for each kind of business on its sample company (a job from lead to cash for a factory, order to cash for a trader, quote to invoice for a service firm, a day of sales for a shop), each step with where to click, what to type and what changed in the books.
- Did we make money (`src/modules/reports/margin.ts`, `src/components/margin-card.tsx`) on sales orders, work orders and projects: price, estimated cost (the quote's cost build-up, else the item's standard cost build-up, else budgeted hours at the cost rate), actual cost (the work orders' cost, the average cost at shipping, the hours and expenses logged) by material, labour, outside work and overhead, margin now and when quoted, and the variance said in one line. Reports: Margin by order for the period.
- Saved views (`src/modules/views`): any list's filters saved under a name from the filter bar; pinned to Today as a table with totals; emailed daily or on Mondays, or now. Trends on Today (`src/modules/reports/trends.ts`): eight weeks of on-time delivery, work in progress or the age of unbilled work, count accuracy (the share of cycle-counted lines that matched the book; adjustments against the value on the shelf until a count is posted), quote win rate.
- Email (`src/modules/messages`): quotes, acknowledgements, purchase orders, invoices and statements sent from their pages through Resend, with the lines, total and a signed public link (`/d/<token>`) to view or print; the document lists what went out and the provider's word on it (sent, delivered, opened, bounced) from the webhook. Without a key the message is kept as unsent. Card payments (`src/modules/payments/stripe.ts`): a Stripe payment link on an open invoice, printed and emailed; the webhook records the payment through `recordCustomerPayment` and the link is switched off once the invoice is paid or void. The Monday digest (`src/modules/digest`) and scheduled views go out from `/api/cron/digest`.
- Setup checklist on Today for a new company (not the samples): company details, first customer, first product, load what you have, first quote, first order (or project, or day's sales), invite a colleague. Read off the data, so it ticks itself; goes away when done or when the owner hides it (`src/modules/platform/setup.ts`).
- Duplicate warning when creating a customer, vendor or item that looks like one on file (same email, phone or address, or a name or SKU that is nearly the same once punctuation and suffixes like Inc are set aside): the matches with links, and "Create anyway". Merge into another, folded away at the bottom of a customer, vendor or item page: pick the one to keep, tick the box, and every document, line, price, contact and note moves over before the duplicate is removed (`src/modules/parties/dedupe.ts`).
- Help (`/help`): searchable how-to entries (`src/content/help.ts`) covering every module, the walkthrough, support with the one-business-day promise; the assistant answers "how do I …" from the same entries.
- Public pages (no sign-in): `/pricing` (one flat price from `src/lib/pricing.ts`, unlimited users, every module and mode, trial, the "never extra" list, the data promise, the go-live guarantee), `/status` (live application and database checks, version, mode), `/changelog` (rendered from `CHANGELOG.md`).
- Export everything (Settings → Your data, owners): one zip with a CSV and a JSON file per company table plus the people with access, credentials, keys and secrets excluded (and the sign-in links and the logs of API calls, webhook deliveries and events received), logged in the audit trail (`/api/export/all`, `src/modules/platform/export.ts`).

## The front line (`/go`, `/q`)

- Devices (`src/lib/db/schema/frontline.ts` `devices`, `src/modules/frontline/service.ts`): name, kind (shared tablet or someone's own phone), where it lives (receiving, moves and counts start there), set-up link code and expiry, set up on, last sign-in, failed PINs and lock, removed. Set up by opening `/go` as an owner or the office on the device itself, or from Settings → Front line devices with a one-time link and its QR code (30 minutes). The browser keeps a signed cookie for 400 days; removing the device in Settings stops it at once. A shared tablet does not keep the office signed in, except in the demo.
- People sign in with a PIN (4 to 6 digits, different for each person in a company, set on People or made up there; stored as a hash). Five wrong tries lock the pad for a minute. A shared tablet signs the person out after two quiet minutes (and five minutes after the last action on the server); an own phone stays signed in for twelve hours. The device acts as the person's linked user, else whoever set it up, else an owner; the person is recorded on clock entries, counts and expenses and in the audit data.
- Home: the job someone is clocked on, a running project timer, and tiles by what the company does: Scan, Jobs (open steps at the work centres the person used in the last 30 days, else all), Projects, Receive (purchase orders with something due), Ship (orders the shelf can fill first, then part-filled, then waiting; packed shipments), Move stock, Count (open sheets).
- Screens: a job (steps, materials with what each backflush step issues, Issue everything still needed, Finish into stock); a step (Start; Done with good and scrap steppers, scrap reason and "this step is finished"; Pause); a delivery (every line set to what is due, lot for lot-tracked items, where it goes, packing slip, Received); Move (product by code or scan, from, to, lot, how many); a count sheet (one line at a time in shelf order, a keypad, blind unless the sheet says otherwise, found items added at the bottom, any line tapped to count again); an order to ship (lines set to what is left up to what is on the shelf, lot, from, carrier, tracking, Ship); a packed shipment (Shipped with tracking); a project (timer with an optional task, hours after the fact, an expense with a photo of the receipt shrunk on the phone and kept with the expense); a product or lot (where it is, Move it, Count it); a place (what the book says is there, Count this place, Move something here).
- Scan (`/go/scan`, `src/components/go/scanner.tsx`): the camera through the browser's barcode reader where there is one, else a QR decoder on the frames; or a typed code. Codes (`src/modules/frontline/resolve.ts`): short links `/q/<letter>/<key>` (w job, o step as WO-00050.20, p PO, s shipment, so order, c count, j project, i product with `?lot=`, l place), document numbers (WO-, PO-, SH-, SO-, CC-, PRJ-), product codes and barcodes, place codes.
- `/q/...` opens the `/go` screen on a set-up device (after the PIN when nobody is signed in), the record's own page on a computer signed in to the office, and sign-in first anywhere else; sign-in then returns to it.
- QR codes on paper (`src/lib/qr.ts`, `src/components/qr.tsx`): the traveler (the job and each step), pick lists for a job or an order (`/print/pick/wo|order/[id]`, with where the book says each part is), the pack list of a packed shipment, the company's own PO printout (the receiving copy, not the one the vendor opens), count sheets (`/print/count/[id]`), and labels three across for places, products and lots (`/print/labels`).
- Below zero: issuing, backflushing, finishing a job, moving and shipping more than the book holds asks first ("Post anyway", "Move anyway", "Ship anyway") and goes ahead when told to.
- Not yet: bins inside a place, serial numbers, printing straight to a label printer (labels print from the browser), offline use with no signal, a native app, a scanned label that sets the quantity.

## Kinds of business

- A company has a business type and a set of parts switched on (`orgs.settings.businessType`, `orgs.settings.modes`; `src/lib/modes.ts`): make, stock, serve (projects and services), retail (counter sales), sellOnline (sells online: the goods figures show on Today and in the digest; the order page and Shopify are under Settings, Connections for any company). Chosen at sign-up and when adding a company; changed under Settings → What you use. A part switched off hides its screens, Today cards, help entries and assistant commands and keeps its data; a hidden screen opened by its address shows a notice with a link to Settings.
- What follows the type: the menu (`src/lib/nav.ts`), Today, the item list, item page and item form, the order list and order page, People, Reports, Help entries, the walkthrough, and the assistant's suggestions and screens.
- Words that change: items read as products, a bill of materials as a recipe with ingredients, employees as people, make / buy as made here / bought in.
- Public guides (`/for`, `/for/manufacturing`, `/for/trading`, `/for/services`, `/for/cafe`; `src/content/business.ts`): who it is for, the loop the business runs, the screens it uses most, what is switched off, the first hour, the full walkthrough and where the product stops today; a table of other kinds of business and which set-up fits. In demo mode each opens its sample company.
- Sample companies (`src/lib/db/seed.ts`, `seed-more.ts`): Northline Kitting & Assembly (manufacturer), Tidewater Restaurant Supply (wholesaler: 30 products, 12 customers, about 110 orders, two backorders, a late purchase order, a customer on credit hold, one overdue invoice), Brightline Electric (contractor: 7 people, 15 projects, eleven weeks of timesheets, one job over its hours, unbilled work, an overdue invoice), Second Street Coffee (café: 16 recipes, 9 bought-in products, 35 days of sales, supplier orders on their own cadence, machine upkeep). Each is profitable, never out of cash and never below zero on a shelf; `src/lib/db/seed-more.test.ts` checks it. For the front line (`src/lib/db/seed-frontline.ts`): everyone has a PIN (listed on the PIN pad in a sample); Northline and Tidewater carry eight weeks of weekly cycle counts, a sheet counted yesterday waiting for review and today's sheet of what is due; two Northline kits backflush their fasteners and label; Tidewater keeps overflow stock on a mezzanine. For the seams (`src/lib/db/seed-seams.ts`): an accountant login (accountant@kitwise.demo) in all four; sample labels on Northline's ten latest UPS and FedEx shipments; the portal on at Northline, Tidewater and Brightline; Tidewater's order page (`/order/tidewater-supply`, 14 products) with two web orders and a Shopify order waiting as drafts.
- Demo: the sign-in page opens any sample company as its owner in one click; Today carries a line saying which sample this is with links to its walkthrough and guide. Sample data records the day it was generated and every date and timestamp is moved forward to today when it loads (`src/lib/db/demo-clock.ts`); calendar periods are left alone, and creation times never end up ahead of the clock. Two ways to run it: in memory with no database (a banner warns that on Vercel a new record may be missing on the next page), or on a shared database with `KITWISE_SEED=demo`, where the sample companies are copied from the image in bulk, move forward with the calendar and are put back as built every night, or at once when a deploy brings a new build of the image (`src/lib/db/sample-image.ts`); the banner says the company is shared and when it resets, and the demo accounts' password cannot be changed.
- Not yet: purchase and sales units that differ from the stock unit (buy by the case, use by the each), a business type that mixes two starter sets at sign-up (switch the second part on in Settings).

## Projects (service firms)

### Projects (`/projects`, `/projects/new`, `/projects/[id]`)
- Fields: number, name, customer, status (planned, active, on hold, complete, cancelled), billing (fixed price or time and materials), bill rate override, budget amount, budget hours, expense markup %, customer PO, quote it came from, start, due, notes; tasks (name, estimated hours, done).
- Figures per project: hours, labor cost at each person's cost rate, expenses, billed, unbilled (time and materials) or left to bill (fixed price), earned, margin; hours and money each against their own budget. Earned on an open fixed-price job is the share of the price the hours worked represent, so a deposit does not read as a loss and an overrun shows as a shrinking margin.
- Actions: create, or accept a quote into a project (quote total becomes the budget, each line a task, the lead is won); start, put on hold, mark complete, reopen; add, tick and remove tasks; log time; start and stop a timer; add and remove expenses; invoice everything unbilled up to a date (one line per person and rate, expenses at cost plus markup) or bill a stage of a fixed price; delete while nothing has been logged or billed. Voiding a project invoice puts its hours and expenses back on the unbilled list.
- Not yet: recurring invoices and retainers, change orders as their own document, a schedule or dispatch board, purchase orders linked to a project, approval of timesheets.

### Time and expenses (`/time`)
- The week's timesheet: totals by day, a grid of people by day when everyone is shown, every entry with project, notes and whether it has been billed; previous and next week; one person or everyone (whoever runs the jobs sees everyone first, someone logging their own time sees their own).
- Log time (project, person, date, hours, notes, billable), start a timer (one per person; starting another stops the first; rounds to six minutes), stop a running timer, remove an unbilled entry; everything ready to invoice by project.
- Each entry keeps the bill rate and cost rate of the day it was logged. Time and expenses do not post to the ledger; the invoice does.
- On a phone (`/go`): a running timer, hours after the fact and expenses with a photo of the receipt, on the person's own projects first.
- Not yet: weekly submit and approve, overtime rules, mileage, work in progress on the balance sheet.

## Counter sales (cafés and shops)

### Daily sales (`/sales`, `/sales/new`, `/sales/[id]`)
- One entry per day: date, quantity sold per product (every active product with a price, grouped by category), sales tax %, cash, card and other tender, notes, the location stock comes from. The form adds up what should be in the till as quantities are typed.
- Posting a day: a product with a recipe uses up its ingredients, a bought-in product uses up itself, one stock movement per ingredient for the day at average cost; revenue, sales tax collected, cost of what was used and cash over or short post to the ledger. Voiding reverses the entries and puts the stock back.
- Screens: the last 30 days as bars, days listed with sales, tax, stock used, margin, till over or short and the day's note; best sellers with margin; a day's page with what sold, what each used, the money taken and its ledger entries.
- Not yet: it is not a till (no payments, receipts or tabs); import of the till's report file; options and extras on a product; tips; several tills or shifts in one day; waste as its own entry (use an inventory adjustment with a reason).

## Sell

### Backorders (`/orders/backorders`)
- Confirmed order lines the shelf cannot fill, earliest promise first: open quantity, what can ship now, what is short, and the purchase orders (or work orders) already raised for the item with their dates, late ones in red. By item: short, on order, still to buy. Stock is promised to the earliest date first.
- In the menu for businesses that keep stock and do not make or sell over the counter; Today carries the first lines for a trader; the assistant answers "what's on backorder".
- Not yet: reserving stock for one order ahead of an earlier promise, drop-ship purchase orders from an order line, expected dates pushed back to the customer.

### Customers (`/customers`, `/customers/[id]`, `/customers/[id]/edit`)
- Fields: code, name, email, phone, website, industry, sales rep, ship via, terms (days), credit limit, credit hold, standard discount %, tax exempt + certificate number, billing address, default shipping address, notes, active.
- Related: contacts, activity log with dated follow-ups, extra ship-to addresses (label, default flag), customer-specific price list (quantity breaks, validity dates), open receivables and overdue, invoiced this year, quotes, orders, invoices.
- Actions: new quote, new order, edit, add contact, log note or follow-up, add/remove address, add/remove price, print statement (from an invoice), CSV export of the list.
- Added this pass: website, industry, rep, ship via, credit limit/hold, discount, tax certificate, addresses, price list, follow-ups, overdue and YTD figures, search and export.
- Added for day one: a duplicate warning on create, and Merge into another customer.
- Added for the seams: a Customer portal card (whether the portal is on, Make a sign-in link to send, See the portal as this customer).
- Not yet: consolidated invoicing, multiple contacts on a document, customer-specific part numbers.

### Leads (`/crm`, `/crm/[id]`)
- Fields: company, contact, email, phone, source, stage, estimated value, next action + date, expected close, lost reason, notes, owner.
- Actions: change stage (lost reason captured), convert to customer, campaigns, reactivation list of quiet customers with an email draft, log activity.
- Added: expected close, lost reason, dated follow-ups that surface on Today; "New quote" on a lead links the quote to the lead and reuses an existing customer with the same name instead of creating a duplicate; the lead moves to quoting, then won (quote accepted) or lost (quote lost, reason copied); the lead page lists its quotes.
- Not yet: email sending, pipeline forecast weighting, duplicate detection beyond an exact name match.

### Quotes (`/quotes`, `/quotes/new`, `/quotes/[id]`, `/quotes/[id]/edit`, print)
- Fields: customer, attention, RFQ number, quote date, valid until, quote discount %, revision, status, terms and conditions, notes; per line: item or custom description, qty, material/labour/outside/overhead cost, margin %, unit price (derived or typed), line discount %, lead time.
- Actions: create, edit (sent quotes get a new revision), mark sent, mark lost with reason, accept into a sales order (carries discounts and lead times), print, automatic expiry of sent quotes past their date, status filter, search, CSV export.
- Added: attention, terms, discounts, edit with revisions, expiry, filters, link to the lead it answers; the line editor applies quantity breaks from the price lists as the quantity changes (a typed price stays); delete for quotes that were not accepted.
- Added for other trades: where projects are switched on, a quote can be accepted into a project instead of a sales order; a line with no cost shows a dash rather than a 100% margin, and a quote created without costs (the assistant, an import) takes each item's own cost; lead time is left out for a business with nothing to ship.
- Not yet: quote-to-order line mapping for custom lines (create the item first), alternates/options on a quote.

### Sales orders (`/orders`, `/orders/new`, `/orders/[id]`, `/orders/[id]/edit`, acknowledgement print)
- Fields: customer, customer PO, program, order date, requested date, promised date, terms, ship via, ship-to address, freight to invoice, order discount %, sales rep, notes, internal notes, hold reason; per line: item, description, qty, unit price (from the price list when blank), line discount %, promised date, notes, shipped/invoiced/cancelled quantities.
- Actions: confirm (credit hold and credit limit checks; owner override), edit while draft, logged header changes after confirmation, change a line (qty, price, discount, date) with a reason, add a line, cancel the open quantity of a line, cancel the order, create work orders, pack a shipment, ship in full and invoice, attachments, print acknowledgement with bill-to and ship-to, search and export.
- Added: requested date, terms, ship via, ship-to, freight, discounts, rep, internal notes, hold/credit logic, draft edit, header edit, add/cancel lines, attachments; the Work orders card shows each job's completion, operations done and due date with a progress bar; delete for orders nothing has happened on.
- Outside a factory: no work orders card, no program field or column, no "in production" filter; a new order is confirmed as it is created unless "Confirm immediately" is unticked; shipping a product made from a recipe uses up its ingredients (a catering order of lattes takes beans, milk and cups off the shelf).
- Not yet: blanket orders with releases, reserving stock for a chosen order, commissions, EDI; a credit memo that restocks a recipe product puts the product back, not its ingredients.

## Make

### Items (`/items`, `/items/[id]`, `/items/[id]/edit`)
- Fields: SKU, name, description, type, unit of measure, status, standard/average/last cost, sales price, reorder point and quantity, safety stock, minimum order quantity, lead time, preferred vendor, default location, lot tracking, shelf life, weight, category, barcode, revision, drawing number.
- Related: BOM revisions with lines (component, qty per, scrap %, reference/position, the step it is used at, notes), routing operations (sequence, work center, setup, run per unit, outside vendor and cost, instructions, backflush), cost roll-up, where used, stock by location and lot, vendors with part numbers and last costs, documents.
- Actions: add/remove BOM lines and operations, set the step a part is used at, tick a step to backflush, new BOM revision, recalculate cost, adjust/count, raise PO to the preferred vendor, print labels (the product and each lot in stock), export.
- Added: safety stock, min order, shelf life, weight, category, barcode, reference designators, vendor price card.
- Outside a factory (`/items` reads Products, Menu & stock or Products & services): the list shows name, code, category, kind (bought in, made here, service), price, cost, margin, on hand with its unit and the reorder point, things that are sold first; the page shows a recipe (ingredient picked from a list, how much, waste %) with what one costs and its margin at the price, no routing, no revisions and no work-order button; a product made from a recipe keeps no stock of its own; the form asks for a code, a kind, cost and price and leaves out revision and drawing number. Units now include case, box, oz, g, L and ml.
- Not yet: BOM alternates, effectivity dates on lines, engineering change orders, item images; a purchase unit different from the stock unit; costs below a hundredth of a cent per unit (cost milk by the litre, not the millilitre).

### Work orders (`/work-orders`, `/work-orders/[id]`, traveler print)
- Fields: item, quantity, priority, due date, scheduled start and end, status, notes, scrap reason, costs (material, labour, outside, overhead), link to the sales order line, BOM and routing used.
- Related: operations with planned and actual hours, materials with required/issued/on hand/short (short links to a PO), labour log, outside-processing POs, documents.
- Actions: release, issue one material or all (all leaves out the parts a backflush step issues), clock in/out and manual labour, complete with good/scrap and a scrap reason, cancel, planning edits (priority, dates, quantity while planned, notes), print traveler and pick list, search and export.
- Added: scheduled dates, quantity change while planned, scrap reasons, short column, search/export.
- Backflush (`backflush` in `src/modules/production/service.ts`): a step marked backflush issues the parts used at it when good or scrapped units are reported on it (shop floor, `/go`, or labour on the work order): per-unit requirement × units reported so far, less what is already issued. Finishing the job tops every backflush step up to the units finished. Parts come from the item's default location, else the first stock location. The materials list marks each part's step.
- Not yet: operation-level completion dates, rework orders, serial numbers.

### Schedule, shop floor
- Schedule: open operations per work center in priority then due order, load hours and days of work.
- Shop floor: pick a person, clock in on an operation, clock out with good/scrap, scrap reason, note and "operation finished". On a phone or tablet the same happens under `/go`, with Pause and a scanned traveler.
- Not yet: finite scheduling, drag-and-drop sequencing.

## Buy and stock

### Vendors (`/vendors`, `/vendors/[id]`, `/vendors/[id]/edit`)
- Fields: code, name, email, phone, website, terms, lead time, minimum order, our account number, payment method, ship via, tax ID, 1099 flag, address, notes, active, rating.
- Related: price list (item, vendor part number, last cost, lead time, minimum qty, preferred, last bought), POs, bills, open payables, on order, confirmation performance, open NCRs, contacts, activity.
- Actions: new PO, new bill, edit, add/remove price list rows (preferred sets the item's preferred vendor), search and export.
- Added: all fields after lead time, the price list, on-order figure, rating display.
- Not yet: vendor portal, RFQ to several vendors, vendor scorecard history.

### Purchase orders (`/purchasing`, `/purchasing/new`, `/purchasing/[id]`, `/purchasing/[id]/edit`, `/purchasing/receipts`, print)
- Fields: vendor, order date, expected date, vendor reference, terms, ship via, freight (expected), tax (expected), ship-to address (defaults to the company address), notes to vendor, internal notes, buyer, revision, sent/closed timestamps, cancel reason; per line: item or non-stock description, vendor part number, qty, unit cost (from the price list when blank), need-by date, notes, received/billed/cancelled quantities, expense account for service lines.
- Actions: create (optionally marked sent), edit (sent POs get a revision), mark sent, record vendor confirmation, receive with per-line quantity, lot and location and a received-on date (over-receipt tolerance from Settings), bill received goods plus service lines, freight and tax (several bills per PO), close short with a reason, cancel with a reason, email draft with copy and mail-to, print, attachments, receiving log, list filters and CSV export, "what to buy" that creates one PO per preferred vendor.
- Added: everything after "vendor reference" in fields; edit/revision, non-stock lines, close short, receiving log, email draft, attachments, filters/export, price-list costs, late-from-vendor list on Today.
- Not yet: return to vendor (debit memo), landed-cost allocation of freight into item cost, approval workflow above a threshold, blanket POs.

### Vendor bills (`/bills`, `/bills/[id]`, `/bills/new`)
- Fields: vendor, vendor reference, dates, subtotal, tax, freight, total, paid, status, notes; lines with PO line links.
- Actions: bill from a PO, expense bill to a chosen expense account, pay (partial allowed), void an unpaid bill (reverses the postings), three-way match indicator (ordered vs received vs billed, and PO cost), aging, export.
- Added: freight, void, match indicator, export.
- Not yet: one payment across several bills, vendor credits, early-payment discounts, check printing.

### Inventory (`/inventory`, `/inventory/adjust`, locations)
- On hand, average cost and value per item; ties to the ledger; movement history; counts, adjustments, moves, scrap; locations (stock, WIP, staging, shipping, quarantine) with the number of products on each and its count accuracy, shelf labels.
- Added: safety stock and minimum order feed the shortage report; CSV export. Stock that leaves with no lot named comes from what is kept without a lot first, then the oldest lot; a move keeps the lots it moved.
- Not yet: bin-level locations, serial numbers, unit-of-measure conversions.

### Cycle counts (`/inventory/counts`, `/inventory/counts/[id]`, count sheet print)
- A sheet (`count_sessions`, `count_lines`; `src/modules/counts/service.ts`): number CC-, what (one place, one class, what is due, a spot count of a product), blind or not, note for the counter; one line per product, place and lot with stock there, in shelf order; per line its class, the count, the book at the moment it was counted, who counted it and when, and whether it was found off the sheet.
- Classes A, B and C by the last 12 months of use by value (issues and shipments): the top 80% A, the next 15% B, the rest C. Counted every 30, 90 and 180 days; "what is due" takes A first, up to 25 lines. A line is right when the count matches the book exactly (A), within 2% (B) or within 5% (C).
- Actions: start a sheet; count on a tablet under `/go` (blind: the book is never shown) or type paper counts in; review the differences in value; tick lines to count again (they go back to the counter, blind); post (each difference an adjustment at average cost, found stock at the cost counted, events `inventory.adjust_up` / `adjust_down`; uncounted lines dropped); cancel; print the sheet with its QR code.
- Figures: accuracy over 90 days overall and by place, what is due by class, sheets open and waiting for review. Today trends count accuracy by week.
- Not yet: counting by bin, freezing the book for a whole-store count, a count that adjusts by lot when the lot is unknown.

## Ship and bill

### Shipments (`/shipments`, `/shipments/new`, `/shipments/[id]`, pack list, certificate of conformance)
- Fields: order, customer, carrier, tracking, packages, weight, ship-to, freight charge, notes, status; lines with lot and location.
- Actions: pack with per-line location, ship now or save draft, update details after shipping, delete a draft, invoice the shipment, print pack list and certificate of conformance (items, revisions, lots, work orders and final inspections).
- Added: packages, weight, ship-to, freight, per-line location, details edit, draft delete, certificate.
- Shipping label card (`src/modules/labels`, `src/components/labels/label-buyer.tsx`): weight and box size (from the products' weights and the company's usual box), Get prices (UPS, FedEx and USPS through EasyPost, cheapest first with days), Buy label, Print label (the carrier's 4x6 PDF), Void until the carrier scans it; whether to add the label to the customer's freight and to email the tracking when it ships. The tracking number, carrier and weight go on the shipment; scans come back on their own and show in plain words with the expected delivery; voided labels and the emails sent are listed under it. The ship-to falls back to the customer's shipping, then billing, address, and the pack form starts from the same. Sample companies get made-up prices and a label marked SAMPLE.
- Not yet: several boxes on one shipment (one label each), return labels, an address check before buying, multi-order shipments, BOL print.

### Invoices and payments (`/invoices`, `/invoices/[id]`, `/invoices/receive`, print, statement)
- Added for getting paid: Pay by card (a Stripe pay link, printed and emailed), Email the invoice with delivery status, Email a statement from the customer's page.
- Fields: customer, dates, terms, subtotal (goods less line and order discounts, plus freight), tax rate and tax, total, paid, status, kind (invoice or credit memo), memo.
- Actions: record a payment on one invoice, receive one payment across several invoices with the remainder held as unapplied credit, apply unapplied credit later, credit memo with optional restock to inventory, void an unpaid invoice (reopens the shipment for invoicing), print invoice and customer statement, aging, status filter, search, export.
- Added: discounts and freight on invoices, credit memos, void, multi-invoice payments and unapplied credit, statements, filters.
- Not yet: recurring invoices, dunning emails, finance charges.

## Books

### Ledger, chart, rules, periods
- Trial balance, journal with reversal, manual entries, chart of accounts, posting rules by event (missing rules fall back to the defaults and are stored), periods with locks.
- Not yet: account hierarchies, departments or classes, multi-currency.

### For your accountant (`/books/accountant`)
- Pick the month (or any dates) and the shape: QuickBooks Online journal import, Xero manual journal import, or plain CSV; one line per account, receivables and payables split by customer and vendor, balanced to the cent. Name each of our accounts as it is in their books (saved); the page says which accounts still go out under our names. Xero's tax rate for the lines. The download is logged.
- The accountant's login: the Accountant role under Settings, people with access. It opens every screen; outside the Books it shows no buttons that change anything (a banner says so), and the server refuses those changes.
- Not yet: a live sync with QuickBooks or Xero, QuickBooks Desktop (IIF).

### Recurring (`/books/recurring`)
- Templates with name, memo, frequency, next date and balanced lines; post on a date and the next date rolls forward; due templates appear on the close checklist.

### Bank (`/books/bank`)
- Import a statement CSV (date, description, amount or debit/credit, reference; duplicates skipped), automatic match to customer and vendor payments by amount within seven days, manual match from candidates, undo, post unmatched lines (fees, interest) to an account, summary of cash per books vs statement lines.
- Not yet: bank feeds, statement ending-balance reconciliation report, rules that auto-categorise recurring descriptions.

### Budgets (`/books/budgets`)
- Yearly amount spread over twelve months per revenue or expense account; budget vs actual YTD with variance and percentage.
- Not yet: monthly entry grid, department budgets, forecast.

### Work in process and unbilled work (`/books/wip`)
- Jobs (`src/modules/reports/wip.ts`): every line on the Work in Process account traced to its job (material issued and returned, labour, outside processing, overhead, finished units to stock, scrap) by the entry's source, so the jobs add up to the account; anything posted to it by hand shows as not tied to a job. Open a job for its own lines with the running balance; show every job, finished ones too.
- Projects: billable hours and expenses not on an invoice yet, hours, at cost and at what they will bill (time and materials; a fixed price bills by stage), with the oldest date; open one for its entries.

### Reports (`/books/reports`)
- Profit and loss, balance sheet, receivables and payables aging, job and customer margins, on-time delivery, inventory value tie, cash flow (indirect, simplified), close checklist (unreconciled bank lines, received-not-billed, overdue AR/AP, open WIP, templates due), sales tax by month, 1099 vendor totals, journal CSV export for the accountant.
- By kind of business: margin by project (hours, earned, cost, margin) and by customer across projects, with unbilled work as a headline figure and on the close checklist, for a service firm; counter sales by item with margin for a shop; margin by customer on goods shipped (invoiced against what the goods cost) for a trader; work-order job margins only for a manufacturer. Sales tax counts tax collected at the counter as well as on invoices.
- Not yet: comparative periods, departmental P&L, fixed-asset depreciation schedules, QuickBooks sync, hours logged but not invoiced as work in progress on the balance sheet.

## Quality

- Inspections: plans by stage with checklists, records with measurements, automatic NCR on failure, pass rate.
- NCRs: source, item, vendor, work order, qty, description, disposition, root cause, containment, cost, customer reference, close.
- CAPAs: root cause, corrective action, preventive action, owner, due date, effectiveness check date and result, verify/close.
- Gauges: name, serial, location, owner, interval, last/next calibration, status; calibration history with result (pass/fail/adjusted), certificate number, performed by, notes; overdue and due-soon counts.
- Added: NCR analysis fields, CAPA prevention and effectiveness, calibration history and gauge location/owner, certificate of conformance on shipments.
- Not yet: supplier corrective action requests sent by email, gauge R&R, document control with approvals, audit scheduling.

## People and machines

- Employees: name, badge, loaded rate, department, shift, hire date, email, phone, skills, active, PIN for phones and tablets (set, made up or removed; only "set" or "none" is shown); training records (skill, trained on, expires, trainer, notes) that drive a skills matrix with expiry colouring; hours in the last seven days; edit in place.
- Machines: name, work center, serial, manufacturer, model, location, purchase date, status, 30-day uptime from downtime logs; preventive tasks with intervals and completion; downtime log with back-up.
- Added: department/shift/hire/contact, trainings and matrix, machine make/model/location, uptime.
- For a service firm: a bill rate beside the cost rate on each person; hours in the last seven days count project time as well as shop-floor time. Today lists cleaning and service due in the next three days for any business with machines.
- Not yet: time-off and attendance, payroll export file, meter-based maintenance, spare-parts lists per machine, a rota.

## Admin

- Settings: company name, currency, default terms, default tax, overhead %, default margin, over-receipt tolerance, company legal name/address/phone/email/website/tax ID (printed on documents, default ship-to), standard terms text for quotes, POs and invoices, invoice footer; people with access (add with a temporary password, change role, remove); who email goes out as and the digest address, whether email and card payments are set up; the practice workspace; front line devices (owners: make a set-up link with its QR code, rename, kind, where it lives, a new link for one never set up, remove); your password; audit log.
- Documents: files with revisions attached to items, work orders, orders and POs.
- Import (`/import`, `src/modules/importer`): CSV/Excel for customers, vendors, items, BOMs, work centers, stock counts, employees, price lists, open invoices, open bills and the trial balance, with column mapping and safe re-import. QuickBooks Online, QuickBooks Desktop, Xero and Sage 100 exports are recognised from their headers and mapped outright (`mapping.ts`, `SOURCES`); a one-column address is split; terms text is read. Before anything is written, a check (`validate.ts`): new, update, skip, cannot load, duplicates inside the file, rows that look like records on file. Open invoices and bills post against Opening Balance Equity (events `opening.receivable`, `opening.payable`); the trial balance is matched to the chart line by line (`trial-balance.ts`), each line's account can be changed, and it posts as one journal entry with the difference to Opening Balance Equity.
- Practice workspace (Settings): a copy of the company, every table, into a second company with the same people (`src/modules/platform/clone.ts`); a banner names it; reset wipes and copies again; remove deletes it. History, files, sessions, devices and PINs, connections, API keys, webhook addresses and store links are not copied; the portal and the order page are off in the copy, and its API keys start `kw_test_` (the sandbox).
- Connections (`/settings/connections`, owners): EasyPost (the API key, kept sealed and shown by its last four; whether tracking comes back on its own; the usual box; add labels to the customer's freight by default), the customer portal (on or off; the sign-in links go by email once email is set up), the order page (on or off, its address, a line of text at the top, whether to show what is available, the products on it, a new address on request), Shopify (store address with the client ID and secret, or an older app's access token; the store's name, whether orders come in on their own, how many products matched by SKU, the location our stock is, when stock was last sent and any problem; match again, send stock now, disconnect). Sample companies cannot connect.
- API and webhooks (`/settings/api`, owners): keys (a name, read or write; shown once; last used; revoke), the last calls with method, path, status and time, webhook addresses (https; the events; the signing secret shown once; send a test; pause; remove) and the deliveries with what came back. `/developers` is the public page that documents it, with `/api/v1/openapi.json`.
- Customer portal (`/portal`): for the customer, signed in with a link: open orders with their lines and shipments, shipments with carrier and tracking, invoices with the pay link and a copy to print, the statement, quotes, and Send us a purchase order (PO number, the file, a note), which arrives as a draft order with the file attached. The office makes a sign-in link or opens a preview from the customer's page.
- Order page (`/order/<key>`): the company's products on offer with prices (and what is available, if chosen), quantities added up as they are typed, name, company, email, phone, PO number, needed by, ship-to and a note. It arrives as a draft order, with the customer found by email or added, and the customer is emailed a confirmation.
- Orders from outside on Today: drafts from the order page, Shopify, the portal and the API, each with where it came from; the order shows the source and what to check before confirming.
- Assistant ("Ask", Ctrl/Cmd+K on every screen): navigation by screen name or document number, live answers (late orders, what to buy, stock of an item, open or late POs, who owes us, bills due, cash, summary, schedule, gauges due, maintenance due, open NCRs, who is clocked in, what is on backorder, unbilled work, open projects, work in process by job, count accuracy by place, what is due for counting, orders from outside, tracking of the shipment on screen), and actions that run only after confirmation (receive a PO, ship and invoice an order, invoice a shipment, confirm, release, close short, pay a bill, record a payment, quote sent/won/lost, add a line, clock someone in, make an item, create POs for shortages, notes and follow-ups, downtime, log time, start and stop a timer, invoice a project, start a count of what is due, a class or a place, buy a label for the shipment on screen). "Export November for the accountant" opens that month's export. "This" refers to the record on screen. Works without any external service; with `ANTHROPIC_API_KEY` set, free-form phrasing is translated into the same commands.
- Not yet: email in (forwarded RFQs and POs into draft records), a vendor portal, other stores than Shopify, Shopify cancellations and refunds coming back, SSO, two-factor sign-in, row-level security in the database (tenancy is enforced in the application), scheduled posting (a morning job sends the digest and keeps a shared demo fresh, but recurring entries post when you click and quotes expire when the list is opened), a recycle bin (deletes are final; the audit log is the record).
