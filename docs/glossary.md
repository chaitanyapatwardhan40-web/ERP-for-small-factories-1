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
- **Work center**: a machine or cell with an hourly rate and daily capacity.
- **Standard cost**: the rolled-up cost of one unit from BOM + routing + overhead policy.
  **Average cost**: the moving weighted average of what is actually in stock. **Last cost**: last
  purchase price.
- **Overhead**: a percentage of labour applied to work orders at completion (org setting).
- **Quote**: a priced offer; lines carry a cost build-up (material, labour, outside, overhead) and a
  margin; price = cost / (1 − margin). Accepting a quote creates the sales order.
- **Sales order (SO)**: a customer's commitment; lines have promised dates. **Program** groups the
  orders of one kitting program (one order per kit). Changes after confirmation are logged.
- **Work order (WO)**: the instruction to make a quantity of one item: materials (exploded BOM),
  operations (copied routing), accumulated cost (material, labour, outside, overhead).
- **Traveler**: the printed work order that travels with the job.
- **Issue**: move material from stock into WIP for a work order. **Backflush** (not yet) issues
  automatically at completion.
- **WIP (work in process)**: the asset account holding the cost of unfinished work orders.
- **Complete**: finish a work order: apply overhead, write off scrap, move good units into stock at
  actual cost, relieve WIP.
- **Purchase order (PO)**: what we buy; **receipt** books it into stock at PO cost and accrues the
  liability; the **vendor bill** later clears the accrual into payables.
- **Shortage report (what to buy)**: demand from open work orders and confirmed orders, minus stock,
  minus open POs, topped up to the reorder quantity.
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
- **Lot**: a traceable batch (heat number, PO receipt, work order number).
- **Reactivation radar**: customers with no order in N months and what they used to buy.
- **Implementer**: the import wizard that reads a shop's spreadsheets, recognises what they are,
  maps the columns (header heuristics, or a language model when an API key is set) and loads them idempotently.
- **Mode**: a part of the system a company has switched on: make, stock, serve, retail,
  sellOnline. The **business type** is the starter set chosen at sign-up. A mode hides screens; it
  never removes data.
- **Project**: one job for one customer in a service firm: its hours, expenses and invoices.
  **Fixed price** bills an agreed amount in stages; **time and materials (T&M)** bills the hours at
  their rate and the expenses at cost plus a **markup**.
- **Cost rate / bill rate**: what an hour of a person costs the company and what a customer pays
  for it. Both are frozen on a time entry when it is logged.
- **Unbilled**: billable hours and expenses logged on a time-and-materials project and not yet on
  an invoice. **Earned**: billed plus unbilled; on an open fixed-price project, the share of the
  price the hours worked represent.
- **Daily sale**: one entry for a day of counter sales, from the till's end-of-day report:
  quantities per product and the money taken. **Till over / short** is the difference between the
  money counted and what the sales say it should be.
- **Recipe**: a bill of materials outside a factory: what one of a product uses. Selling one
  through a daily sale takes the recipe off the shelf. **Bought in**: a product kept on the shelf
  and sold as it is. **Made here**: a product put together from its recipe when it sells.
- **Backorder**: a confirmed order line the shelf cannot fill yet. Stock is promised to the
  earliest promise date first.
- **Sample company**: one of the four demo companies. **Demo clock**: the step that moves a
  sample company's dates forward to today when demo mode loads it.
