# Glossary

The words the code uses, in the sense a shop uses them.

- **Item / part / SKU**: anything with a part number. Type `make` (built here), `buy` (purchased),
  `phantom` (a grouping that explodes into its parts on a work order), `service` (labour or outside
  work sold or bought).
- **BOM (bill of materials)**: the components and quantities that make one unit of an item. Has
  revisions (A, B, C); one is active. **Scrap %** adds allowance to the quantity per.
- **Routing**: the ordered operations to make an item, each on a **work center** with setup hours
  and run time per unit. An **outside** operation is done by a vendor (plating, heat treat) and is
  bought with an outside-processing PO against the work order.
- **Work center**: a machine or cell with an hourly rate and daily capacity. The rate is the
  **shop rate**: what an hour there costs, the person and the machine together. Estimates and the
  hours clocked on a job are both costed at it. **OUT** is the work center sign-up makes for steps a
  vendor does.
- **Batch size**: how many of a made part are usually run at once. The setup is spread over it in
  the standard cost; a quote or a job spreads it over its own quantity.
- **Standard cost**: the rolled-up cost of one unit from BOM + routing + overhead policy, at the
  part's batch size (sub-assemblies at theirs).
  **Average cost**: the moving weighted average of what is actually in stock. **Last cost**: last
  purchase price.
- **Overhead**: a percentage of labour applied to work orders at completion (org setting).
- **Quote**: a priced offer; lines carry a cost build-up (material, labour, outside, overhead) at
  the line's quantity and a margin; price = cost / (1 − margin), to the cent (under a dollar, to a
  hundredth of a cent). Accepting a quote creates the sales order.
- **Estimate**: on a quote line for a **new part** (a part number not in Items yet), the material,
  the steps (a work center's setup hours and run minutes a part, or a vendor's cost a part) and the
  quantities that cost it; the BOM and routing the part gets when the quote is won. **Parts from
  one**: how many parts one unit of stock gives (a sheet, a bar). A **quantity break** is one more
  quantity on the same line, costed and priced on its own; the total counts the first.
- **Won it**: winning a quote in one step: the new parts with their BOM, routing and drawing, a
  charge for a line with no part number, the order confirmed, and its work orders. **History**: what
  a repeat part last sold for and how its last job's hours ran against the estimate.
- **Sales order (SO)**: a customer's commitment; lines have promised dates. **Program** groups the
  orders of one kitting program (one order per kit). Changes after confirmation are logged.
- **Work order (WO)**: the instruction to make a quantity of one item: materials (exploded BOM),
  operations (copied routing), accumulated cost (material, labour, outside, overhead).
- **Schedule**: the days each open step will run, worked out from each work center's hours a day,
  the **working days** (the days of the week the shop works, less its days off), the order of each
  queue, and what each job waits for. Never typed in.
- **Queue**: a work center's open steps in the order it takes them: what is running, then the job
  due first (priority 1 before 5), unless someone has set the order by hand. A step **not here
  yet** is one whose job is still at an earlier step or waiting for material.
- **Hold until**: a day a job may not start before.
- **Ship date**: the first working day after a job's last step. **Promise date**: the day given
  to the customer; the job is due that day, and is **late** when it is done after it.
- **Traveler**: the printed work order that travels with the job.
- **Issue**: move material from stock into WIP for a work order. **Backflush**: a routing step
  that issues the parts used at it when its units are reported, instead of someone issuing them.
- **Pick list**: the printed list of what to pull from the shelves for a job or an order, with
  where the book says each part is.
- **WIP (work in process)**: the asset account holding the cost of unfinished work orders.
- **Complete**: finish a work order: apply overhead, write off scrap, move good units into stock at
  actual cost, relieve WIP.
- **Purchase order (PO)**: what we buy; **receipt** books it into stock at PO cost and accrues the
  liability; the **vendor bill** later clears the accrual into payables.
- **Shortage report (what to buy)**: demand from open work orders and confirmed orders, minus stock,
  minus open POs, topped up to the reorder quantity, with the lead time (the item's own, else the
  vendor's for that part, else the vendor's).
- **Shipment**: what left the dock against an order; ships at average cost (COGS); the invoice is
  cut from it.
- **Invoice / bill**: receivable / payable documents; **payment** clears them.
- **Journal entry**: the balanced ledger record posted for every business event via a **posting
  rule** (event → debit subtype / credit subtype). **Period**: a month that can be locked.
- **Account subtype**: the role an account plays (cash, inventory, wip, revenue...). Rules point at
  subtypes so the chart can be renumbered freely.
- **NCR**: non-conformance report; **disposition** is what happens to the bad parts; **CAPA** is
  the corrective action.
- **Gauge**: a measuring tool with a calibration interval.
- **Lot**: a traceable batch (heat number, PO receipt, work order number). A **heat** is the
  mill's number for one melt of metal; it is the lot number of bar, plate and sheet. A finished
  job's parts go on the shelf under the job's number.
- **Lot record**: what is known about a lot apart from its stock: the part, who sent it, on which
  receipt, how much came in. Its **mill cert** (the mill's test report for the heat) is attached
  to it.
- **Purchase unit / stock unit**: the unit a part is bought in (bar, spool, box) and the unit it
  is kept, used and costed in (in, ft, ea). **Holds**: how many stock units one purchase unit
  is. A PO line is in the purchase unit; everything else is in the stock unit.
- **Outside processing**: a job step a vendor does (anodize, heat treat, powder coat). The parts
  go out on a PO raised from the job with a **packing slip**, and come back with the vendor's
  **cert** (its certificate that the process met the spec); the cost lands on the job then.
- **First article**: the inspection of the first part off a job, before the rest are run.
  **Final inspection**: the one before the parts ship.
- **Certificate of conformance (CoC)**: the shop's statement that what shipped meets the order,
  with the heats, outside processes and inspections behind it. **Paperwork**: the certs and
  inspection records behind a shipment.
- **Customer-supplied part**: a part a customer owns and sends in for their own builds. Counted
  like other stock, picked to jobs and named on the paperwork; never bought, sold or valued, and
  nothing about it reaches the ledger. Also called consigned or customer-furnished. A place of
  type **Customers' parts** keeps them apart from the shop's own stock.
- **Customer's part number**: what a customer calls a part. Their bill of materials is in these;
  the pack list and the certificate print them.
- **BOM revision**: one dated version of a part's bill of materials. One is **in force**; the
  ones before are kept, with the jobs built to them. A job keeps the revision it was created with.
- **Clear to build**: a job every part of which is on the shelf today, after the jobs due before
  it have taken theirs.
- **Kit**: everything a job pulls from the shelf, picked before the work starts and issued to the
  job from the place and lot it came from.
- **Serial number**: the number of one finished unit, given when its job is completed and tied to
  the shipment it leaves on.
- **Reactivation radar**: customers with no order in N months and what they used to buy.
- **Implementer**: the import wizard that reads a business's spreadsheets and the exports of
  QuickBooks, Xero and Sage 100, recognises what they are, maps the columns (named layouts, header
  heuristics, or a language model when an API key is set), shows what will happen, and loads them idempotently.
- **Opening Balance Equity**: the equity account open invoices, open bills and the trial balance
  post against when a company switches from another system; it nets out once everything is in.
- **Merge**: fold a duplicate customer, vendor or item into the one to keep: every reference moves,
  the duplicate is removed, the audit log records it.
- **Practice workspace**: a copy of a company, every table, that its people can change and reset,
  for training and for trying things.
- **Estimated / actual cost**: what a job was expected to cost (the quote's build-up, the standard
  cost, the budgeted hours) against what it did cost (work order cost, average cost at shipping,
  hours and expenses logged). **Margin** is price less cost; the **variance** is actual less estimate.
- **View**: a list's filters saved under a name; pinned to Today, emailed on a schedule.
- **Message**: an email that left the app, with the provider's word on it: sent, delivered, opened,
  bounced. **Pay link**: a card-payment link on an invoice whose payment records itself.
- **Digest**: the Monday email of what is late, cash, what went out, what was quoted, trends and
  pinned views.
- **Mode**: a part of the system a company has switched on: make, stock, serve, sellOnline. A
  mode hides screens; it never removes data.
- **Shop type**: what a shop said it does at sign-up (machining, fabrication, molding, assembly,
  other); it picks the work centers, rates and inspection plans it starts with. Stored as the
  **business type**, which for a company set up before December 2026 can also be manufacturer,
  wholesaler, services or online.
- **Project**: one job for one customer in a service firm: its hours, expenses and invoices.
  **Fixed price** bills an agreed amount in stages; **time and materials (T&M)** bills the hours at
  their rate and the expenses at cost plus a **markup**.
- **Cost rate / bill rate**: what an hour of a person costs the company and what a customer pays
  for it. Both are frozen on a time entry when it is logged.
- **Unbilled**: billable hours and expenses logged on a time-and-materials project and not yet on
  an invoice. **Earned**: billed plus unbilled; on an open fixed-price project, the share of the
  price the hours worked represent.
- **Recipe**: a bill of materials in a company that runs no work orders: what one of a product
  uses. Shipping one takes the recipe off the shelf. **Bought in**: a product kept on the shelf and
  sold as it is. **Made here**: a product put together from its recipe when it ships.
- **Backorder**: a confirmed order line the shelf cannot fill yet. Stock is promised to the
  earliest promise date first.
- **Sample company**: one of the two demo shops: Millbrook Machine & Fab (a job shop) and
  Northline Kitting & Assembly (a contract manufacturer). **Demo clock**: the step that moves a
  sample company's dates forward to today when demo mode loads it. **Put back**: on a shared demo
  database, the daily step that restores the sample companies as built.
- **Front line**: the phone and tablet screens under `/go`. A **device** is a phone or tablet set
  up for one company (a **shared tablet** signs people out after two quiet minutes; someone's **own
  phone** keeps them signed in for the day). A **PIN** signs a person in on a device.
- **Short link / QR code**: `/q/<letter>/<number or code>`, printed as a QR code on travelers,
  pick lists, pack lists, receiving copies, count sheets and labels; it opens the right screen.
- **Cycle count**: counting a few places or products often instead of everything once a year. A
  **count sheet** lists what to count; a **blind** count does not show the book. **ABC class**: A
  is what makes up the top 80% of the value used in a year, B the next 15%, C the rest; A is counted
  every 30 days, B every 90, C every 180. **Count accuracy**: the share of counted lines that
  matched the book (A exactly, B within 2%, C within 5%).
- **Below zero**: when the book says the shelf cannot cover an issue, move or shipment; the app
  asks first and posts when told to go ahead, and the next count puts it right.
- **Label**: a carrier's shipping label bought for a shipment through EasyPost, with a tracking
  number. **Void**: asking for a label's refund before the carrier scans the package. A **sample
  label** is made up, for the sample companies, and marked SAMPLE.
- **Tracking**: the carrier's scans, sent back by EasyPost, in plain words on the shipment and in
  the portal (label made, on its way, out for delivery, delivered).
- **Accountant**: a role that sees everything and changes only the books. **Read-only**: sees
  everything, changes nothing. **The accountant's export**: the month's journal summed by account
  in the shape QuickBooks Online or Xero imports.
- **Customer portal**: `/portal`, where a customer signs in with a link sent to their email and
  sees their orders, shipments, invoices, statement and quotes, and sends a PO.
- **Order page**: `/order/<key>`, a page customers order from without signing in.
- **Order from outside**: a draft order that came from the order page, Shopify, the portal or the
  API; its **source** says which, and its **external reference** (the Shopify order id, the PO
  number) stops it arriving twice.
- **Connection**: an outside account a company links in Settings, Connections (EasyPost,
  Shopify, its own Stripe account for pay links). Its keys are **sealed**: stored encrypted, never
  shown again, not exported.
- **API key**: what another system signs its calls to `/api/v1` with; `kw_live_` on the company,
  `kw_test_` on its practice copy (the **sandbox**). **Webhook**: a call Kitwise makes to another
  system's address when something happens (an order confirmed, shipped, invoiced, received or
  paid), signed so the receiver can check it came from Kitwise.
- **Plan**: what a shop pays for, one price a month for everyone in it. In the code it is the
  version `make`. **Version**: the plan, or one of the versions a company set up before December
  2026 may be on (**Trade**, **Services**, **Everything**), at the same price. A version bounds the
  parts the company can switch on. **Trial**: the first 30 days, on the plan, with no card.
- **Read-only (company)**: a company whose trial ended with no card, or whose payments stopped; it
  can be read and exported, not changed, until it pays. Not the same as the read-only role.
- **Go-live**: the day a company first ran on Kitwise, its first invoice from a shipment or a
  project. **Go-live guarantee**: three months free for a company not
  live by its 30th day.
- **Paid outside Kitwise**: a company billed by invoice or under an arrangement, set by the
  operator; open to the date given, or with no end.
- **Operator**: someone who runs a Kitwise site (the sign-in addresses in `KITWISE_OPERATORS`).
  The **operator console** at `/operator` shows each company's version, billing and people, never
  its records.
- **Two-factor sign-in**: a password and six digits from an authenticator app. A **recovery
  code** stands in for the app once, when the phone is lost.
- **The database fence**: PostgreSQL row-level security under the API, the portal, the order page
  and incoming webhooks, so that work for one company can only see and change that company's
  rows.
- **Backup**: the morning's encrypted copy of every table, kept 30 days. **Restore drill**: loading
  the newest into a scratch database and checking every table's count.
- **Incident**: something wrong with the site, posted by the operator on `/status` with its
  updates until resolved.
- **Reading**: what Kitwise made of a vendor's bill or a customer's PO dropped on the page: what
  the document says, what it matched, and the file. It is a **proposal**: nothing is recorded
  until a person confirms it; then it becomes a bill or a draft order with the document attached.
  **Set aside**: a reading not wanted. The **AI reader** is the language model that reads photos
  and scans where the site has an AI key; without it, PDFs are read from their own text.
- **Price variance**: what a vendor billed above (or below) the PO price for goods received; it
  goes to cost of goods sold.
- **Flag**: something on Today that is likely to go wrong (a PO likely late, a job over its hours,
  a customer paying more slowly, a part about to run out), with the numbers it rests on. **Not
  now** puts one aside for two weeks.
- **Number question**: one number broken down ("sales by customer this quarter"), answered with
  a chart, the numbers, how it was worked out and the query that ran.
