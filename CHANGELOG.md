# What changed

## 2026-12-11 · Contract manufacturing

- A part can be marked as supplied by a customer: their own part, sent in for their builds. It is counted like any other stock, kept by place and lot and picked to jobs, and it stays off the books. It has no cost, no price, no vendor and no reorder; every movement of it is at no cost and none posts to the ledger. Receive from customer, on the part's page, takes it in with their lot and their packing list number; Send some back returns what is left.
- A place can be kept for customers' parts: Locations has the type Customers' parts. Such a place is offered last wherever a place is picked, a new part read from a customer's sheet starts there, and the shop's own stock is never issued from it or received into it unasked.
- A customer's part is never bought or sold: it is not offered on purchase orders, quotes or orders, and What to buy leaves it out. What open jobs are short of shows under Waiting on customers, on the customer's page under Their parts here, and on the part itself. Whose a part is cannot change while it has stock.
- A made part's cost leaves the customer's parts out: the roll-up, the estimate and the job cost count the shop's own material and labour. The job, the pick list, the certificate and Lots & certs name each such part as the customer's.
- A bill of materials can be read from the customer's spreadsheet. On a made part, Revisions and import takes an Excel or CSV file in their part numbers, with or without a title block above the header. Each line is matched to a part here by their number for it, by the part number here or by a vendor's part number; lines for the same part are added together. What changes sets the sheet against the revision in force: added, gone, quantity changed. A line that is not a part yet becomes a new part the customer supplies, a new part to buy, one of your own parts, or is left out. Nothing is saved until Save the revision.
- Saving makes the new revision the one in force. The one before stays on file with the jobs built to it, and jobs already open keep the revision they were created with: the job says which, and says when a newer one is in force. The customer's file is kept with the part, and their numbers are remembered for the next sheet. Use a sample sheet draws one from the revision in force with three changes to find.
- Customers' numbers for it, on a part, lists what each customer calls it. Their number finds the part in Items, and prints on the pack list and the certificate.
- Clear to build, under Make, lists the open jobs in the order they are due: the ones whose parts are all on the shelf today, after the jobs due before them take theirs, and what the rest wait for (on a PO and when, being made on another job, not ordered yet, or to come from the customer).
- Pick the kit, on a job, lists each part with the place and lot to pull it from, the part's own place and the oldest lot first, and offers the job only what jobs due earlier are not counting on. Picked issues what was pulled to the job from those places and lots and releases a planned job. A short kit can be picked in part. The tablet's job has the same list.
- A made part can carry a serial number on each finished unit. Completing a job numbers the good units, counting up from the part's next number, from another first number, or from a list typed or scanned. Packing a shipment sends the oldest units unless the ones going are named; a unit ships once. The pack list and the certificate of conformance list the numbers, and the certificate says which BOM revision the job was built to.
- Lots & certs has a list of customers' lots and a list of serial numbers: each unit with its job, its BOM revision, the shipment it left on and the customer. The assistant answers "serial PC2-0001", "clear to build" and "waiting on customers".
- The API's item carries `supplied_by_customer_id` and `serial_numbers`.
- The guides, Kitwise for job shops and Kitwise for contract manufacturers, now cover heats and certs, outside work, the customer's BOM and parts, Clear to build and serial numbers. Where it stops today is up to date on both.
- The sample factory builds a pump controller for Helix Medical Devices from Helix's own board, display and label and parts it buys. Twelve went out three weeks ago with their serial numbers on the certificate; Helix has since sent revision B of its bill of materials; twelve more are clear to build and twenty wait for boards and displays. The contract manufacturing walkthrough reads a revision from a sheet, takes the customer's parts in, picks a kit and ships numbered units: about 35 minutes.

## 2026-12-11 · Material, outside work and paperwork

- A part can be bought in one unit and kept in another. On the item, Bought by takes the unit it is bought in (bar, spool, box) and how many of the stock unit one holds: a 12 ft bar kept by the inch holds 144. A PO line, the vendor's price list and What to buy are in the unit bought; stock, BOMs, job issues and costs stay in the unit kept. Receiving five bars puts 720 in on the shelf at what the PO says they cost. Cents left over from dividing a price are posted to cost of goods sold (a new posting rule, `purchase.unit_rounding`), so stock still ties to the inventory account and the bill still clears what was accrued.
- What to buy says how many to order in whole bars, boxes and pieces, and counts bars on order as inches. The schedule's material dates, backorders and the running-short flag do the same.
- Receiving takes a heat or lot number per line and the mill cert that came with it, on the PO page and on the tablet (where the cert can be a photo). Material with Track lots ticked is not received without a number unasked. Each heat gets a lot record the first time it comes in: who sent it, on which receipt, how much.
- Lots & certs, under Quality, lists every heat from a vendor with whether its cert is on file, and every lot made here. A lot's page shows where it came from, what is left on the shelf, every job it was issued to and every shipment it left on, directly or inside what those jobs made. The assistant answers "heat H40915".
- A job's Materials shows each heat it took, with the cert. Issuing takes the oldest heat first, or the one typed. The traveler prints the heats issued.
- Outside processing is a round trip on the job. Each step a vendor does has Send out: it raises the PO to the step's vendor at the step's cost a part and marks it sent. Packing slip prints what goes in the box: the parts, the process, the heats they are made of, where to send them back. Receive back, on the PO or on the tablet, takes the vendor's cert, reports the step done and puts the cost on the job. A PO raised by hand for a job is tied to its vendor step the same way.
- Inspections are recorded on the job: Record first article and Record final inspection, with the checks from the shop's plans. Each has a report that prints. A failed check can open an NCR against the job. An inspection typed under Inspections with a job number as its reference is tied to that job.
- A shipment's Paperwork card lists the mill certs of the heats in it, the certs from its outside vendors and its inspection records, each one click away, and what is not on file: a heat with no cert, parts back from a vendor with no cert, a job with no final inspection. The certificate of conformance now names the heats, the outside processes and the inspections.
- Email the certificate and records sends the customer one link. It opens the certificate and, from it, each cert and inspection report behind that shipment, without signing in, and nothing else.
- An estimate's Parts from one counts from one bar or box when the stock is bought that way: 40 from a bar is 3.6 in a part.
- Costs for one unit show to four places under a dollar (an inch of bar at $0.5167). Item imports read the purchase unit and how many it holds; Sage 100's item export maps them.
- The sample job shop keeps bar and tube by the inch and buys them by the bar and the length, and inserts and nuts by the box and the bag. Its material is kept by heat, with a mill cert on file for every heat bar the newest; its outside jobs came back with the vendor's cert; its jobs have their first article and final inspection. The job-shop walkthrough receives bar by heat, sends a step out and back, and opens a shipment's paperwork: about 30 minutes.

## 2026-12-11 · The schedule

- Schedule gives every open step its days. Each work center has its hours a day, the shop has the days it works, and each work center takes its steps in order: what is running first, then the job due first. A job waits for the step before, for its material (the date on the PO when it is on order, the part's lead time when it is not), and for the vendor's lead time on a step done outside; a step already at a vendor is back on the PO's date. A part named on the BOM as used at a later step holds up only that step.
- Each work center's list is in the order its steps will run, with the days and what each waits for. Drag a row, or use its arrows, to change the order: every date is worked out again. A step cannot run before its job gets there; when a move changes nothing, the page says why. A work center in an order set by hand keeps it, new jobs slot in by due date, and Back to due-date order undoes it.
- A job the schedule puts past its due date is in red on Schedule, with what is left on it at the top of the page, on its own page and on its order. Today flags it under Worth a look, beside a late PO and a job over its hours; the three with the most money at stake show.
- A quote says when each line could ship if it were ordered today, with what the date rests on, and Use these lead times puts those on the quote. Won it offers a promise date: the lead time quoted, or the day the load allows when that is later, moved to a working day. The order, its lines and the jobs carry it.
- A date offered stands behind the jobs that cannot wait and ahead of the ones that can: the new job is planned where it will really stand in each queue, and no job that is on time is made late by it. A part with enough on the shelf that no order has a claim on ships from there.
- An order shows when each open line can ship: its job's day on the schedule, or, with no job yet, the day it could be done from today. Promise sets that day on the order, its open lines and their jobs. Changing the promise date in Update header now moves the open lines that carried the old date, and their jobs.
- A work order shows the days each step is planned for, when it is done and when it can ship. Scheduled start and end are gone; Hold until keeps a job from starting before a day.
- The floor: Shop floor opens with each work center's next three jobs, and Jobs on a phone or tablet lists every work center's jobs in the order the schedule runs them, with ready, started or not here yet. A vendor's step shows once the parts are ready to go.
- Settings has Working days: the days of the week the shop works and its days off. A work center's hours a day (16 for two shifts) are on Work centers.
- The assistant answers "when can we ship 25 CR-4410", "when will WO-00041 be done", "late jobs" and "schedule for mill".
- The sample job shop has a floor to schedule: four jobs out at vendors due back this week, three more orders and three stock jobs in the queues, one job that will miss its date and two waiting for plate nobody has ordered. The sample kitting shop's jobs have dates it can keep, bar two. Both work Monday to Friday and close for the usual holidays.

## 2026-12-10 · Quote any part

- A quote line can be a part the shop has never made. Leave its item on New part or a charge, type the part number and revision, and press Build the estimate: the material (stock from Items, or typed with its cost, and how much each part uses or how many parts come from one), the steps (a work center with setup hours and run minutes a part, or a vendor with the outside cost a part), and up to four quantities. Each quantity is costed with the setup spread over it, the same way the part's routing and BOM will cost it once made, and priced at the line's margin or at a price typed over it. The server works the costs out again when the quote is saved. A part number already in Items is turned down: pick the part instead.
- The customer's drawing goes on the line, from the form or the quote's Drawings card. The quote prints each part number and revision, and each other quantity on a row of its own under the line, with its price. The total counts each line at its first quantity, and says so.
- A part already in Items shows what it last sold for (to this customer, else to anyone) and how its last job ran against its estimate, step by step, under Quantities and history. The assistant answers "history TM-3301" with the same.
- Won it, on the quote's page: pick the quantity won on each line that has several, and one click makes the new parts (revision, drawing number, price, batch size, lead time, a BOM and a routing at revision A, the drawing and a standard cost), a stock item for material typed by name, a charge for a line with no part number, the sales order, confirmed, and its work orders. A customer on credit hold gets the order as a draft with the reason. "Won" in the assistant does the same after a confirmation.
- A work order shows its part's current drawing.
- Quotes and orders take prices from the customer's own price list as soon as the customer is picked on the form, not only from the general list.
- A price worked out from the cost and the margin is rounded to the cent (under a dollar, to a hundredth of a cent), so the price shown times the quantity is the line's amount on the quote, the order and the invoice. Before, it was kept to four places and could differ from the amount by a few cents. A unit price with more places, typed or from a price list, now shows them.
- Customer invoices are worked out in cents: each line, the freight and the tax are rounded to the cent and the total is their sum. Amounts on screen are rounded once, the same way as on the print.
- A second sample shop: Millbrook Machine & Fab, a job shop of eight people that machines and fabricates parts. Six repeat customers, anodizing and powder coat sent out, a part first made from a won quote and reordered since, a quote sent for a new part with its drawing, a lost quote, a lead waiting for a price, two NCRs (one a customer's return), a customer paying slowly and a part running short. The order page and the Shopify orders moved there.
- The walkthrough has a job-shop path on Millbrook, about 20 minutes: a request for a new part through the quote, the win, the job, its outside step, an NCR and the invoice. The contract manufacturing path wins its quote in one step. The sign-in page opens either sample shop, and each guide opens its own.
- The sample wholesaler (Tidewater Restaurant Supply) and service firm (Brightline Electric) are gone; a shared demo database drops them on its next start. Companies set up before as a wholesaler or a service firm keep working as they were.

## 2026-12-10 · Made for job shops, and job costs that add up

- Kitwise is now for shops of 5 to 50 people that make to order: job shops first (machining, fabrication, molding) and contract manufacturers. Sign-up asks what the shop does and sets it up to match: work centers with starting rates (saw, mills, lathes, deburr and inspection for a machine shop; laser, shear, brake and welding for a fabricator; presses and trim for a molder; kitting, assembly, wire, test and pack for an assembler), an OUT work center for steps a vendor does, and first-article and final inspection plans. Today asks the new shop to check the rates.
- One plan, at one price a month for the whole shop, everyone in it included (`NEXT_PUBLIC_PRICE_MONTHLY`, $349 until it is set). Pricing, sign-up, Help and Billing show the one plan. A company on an older version keeps it, at the same price.
- Batch size on a made part: how many are usually run at once. The standard cost spreads the setup over it; a quote or a job spreads it over its own quantity, and a sub-assembly is costed at its own batch size.
- A quote line for a made part is costed at the line's quantity, with material, labour, outside work and overhead kept apart. Change the quantity and the cost follows; type over a cost to keep your own. A line saved without costs (an import, the assistant, the API) is costed the same way.
- Labour on a job is costed at the work center's rate, the rate the estimate used, so a job differs from its estimate only by its hours and its material. A step with no work center, or a work center with no rate, uses the person's rate.
- Costs are rounded once, at the end: an order's estimate, its job's estimate and the quote agree to the cent.
- What to buy shows each part's lead time: the item's own, else the vendor's for that part, else the vendor's.
- Guides for job shops and for contract manufacturers replace the trading, services and café guides on /for; the old addresses go to the new pages. The walkthrough, Help, Today and the sign-in page talk about shops.
- Counter sales are removed: Daily sales and their records, the café sample (Second Street Coffee), the Counter version and its posting rules. A company that was on Counter moves to Trade, which keeps its products and stock.
- Sign-up no longer offers trading or services. Companies already set up that way keep working as they were, and the sample wholesaler and service firm stay until a job-shop sample replaces them.
- The sample shop's made parts have batch sizes (brackets, shafts and panels 20 to 25 at a time, frames and housings 10, kits 5), and its list prices sit about 30% over the new standard costs. Its figures differ from the demo film.

## 2026-12-10 · Sample companies on a database that already has a company

- With `KITWISE_SEED=demo`, the four sample companies and their logins now load into a database that already holds a company someone signed up. Before, they loaded only into an empty one, so switching them on after the first sign-up left owner@kitwise.demo refused. Companies already there are left as they are.

## 2026-12-09 · Bills and POs read for you, flags on Today, number questions

- Vendor bills: drop the vendor's bill (a PDF, or a photo where the AI reader is set up) on Vendor bills. It is read and shown beside the document: the vendor, their invoice number and dates, and each line matched to the PO and to what was received, by their part number, our SKU or the words, with the reason shown. What differs is pointed out: a price above the PO, more billed than received, a line not on the PO, a total that does not add up, an invoice already recorded. Change anything, then Record the bill: it is recorded as left, with the document attached. A price above the PO posts the difference to cost of goods sold.
- The owner and the accountant record bills. The office can read them; they wait under Vendor bills for the books. Set aside a reading that is not wanted.
- Customer POs: drop the customer's PO on Sales orders. The customer, the products (by their part number, our SKU, the barcode, what they ordered before under that name, or the words), quantities, prices and dates are read into a proposal, with their price beside ours and Use ours. Make the draft order, then confirm it as usual.
- A PO sent through the customer portal is read as soon as it arrives. The draft order says so; Look at the reading, then Fill in the order. A PO already on the order page can be read with Read the PO.
- Without an AI key, PDFs are read from their own text on the server; photos and scans are typed in beside the document. With `ANTHROPIC_API_KEY` set, PDFs and photos are read by the model (`ANTHROPIC_MODEL` picks one; the default is claude-sonnet-5-5). The model only reads the page: matching is done by rules, and nothing is recorded until a person confirms. If it does not answer, the PDF's own text is used. Up to 200 documents a day per company; files up to 4 MB from the page.
- A sender who is not on file can be added from the document as a vendor or customer, with the name, email and address it gives.
- The sample companies have a delivery waiting for its bill, and Try a sample bill and Try a sample PO make one from their own records.
- Worth a look, on Today: what is likely to go wrong, each with the numbers it rests on. A PO likely to be late from the vendor's last deliveries; a work order or project running over its hours, with what it costs; a customer paying more slowly than they used to; a part used faster than its reorder point allows for. Not now puts one aside for two weeks. The same list is in the Monday digest and in the assistant ("anything I should know").
- Number questions: ask the assistant "sales by customer this quarter", "purchases by vendor last year" or "hours by project in November", or open Number questions under Books. Sales (invoices and counter sales), orders taken, purchases, payments received and hours, by customer, product, vendor, rep, project, person, month or week. The answer is a chart and the numbers, with how it was worked out and the query that ran. Pin it to Today or have it emailed like any saved view. With an AI key, other wordings are mapped to the same question; the sums are the same query either way.
- The bill page shows the vendor's document, and the accountant can pay and void bills there.
- The trust page says what goes to Anthropic when the AI key is set, and that the AI changes nothing on its own.

## 2026-12-08 · Ready to sell: versions and billing, safer sign-in, backups, status and trust

- Versions: Trade (buy and resell), Make (Trade plus making things), Services, Counter and Everything. Each is one price a month for the whole company, never per person. A new company starts a 30-day trial on the version that fits what it does and can switch freely during it. Parts outside the version stay off in Settings, What you use; their records are kept.
- Billing (Settings, Billing, for owners): add a card on Stripe's own page. The rest of the trial carries over and the first charge is when it ends. Change version at any time (Stripe settles the difference on the next invoice), cancel at the end of the period, or change the card and see invoices on Stripe's page. When a payment fails there are 14 days to update the card.
- The owners get an email three days before a trial with no card ends, and another when the company goes read-only.
- Read-only: when a trial ends with no card, or payments stop, the company can be read but not changed, by people, the API (403 read_only), the assistant, the floor's phones and tablets, or its order page. Nothing is deleted and Export everything stays open. Choosing a version and paying opens it again at once.
- The go-live guarantee: a company not running on Kitwise by its 30th day (its first invoice from a shipment or a project, or its first day of sales) gets its first three months free. It is applied at checkout, or by the morning job before the first charge.
- Card payments on invoices go to the company's own Stripe account: connect it in Settings, Connections with a secret key, and Kitwise adds the webhook that records payments. Disconnecting switches the open pay links off first. The site's own Stripe key is only for Kitwise's billing.
- Sign-in: passwords of at least 10 characters that are not a common one or the email address. After five wrong tries sign-in waits 15 minutes. Forgot your password sends a link that works once, for an hour, and signs the person out everywhere. Two-factor sign-in with an authenticator app and ten recovery codes; an owner can require it for everyone. Your sign-in lists every browser signed in, each with Sign out; an owner can sign a person out everywhere.
- The database fence: the API, the customer portal, the order page and incoming webhooks run under PostgreSQL row-level security, so a mistake there cannot read or change another company's records.
- Backups every morning, encrypted (AES-256-GCM), kept 30 days in Vercel Blob or a folder. The restore drill loads the newest into a scratch database and checks every table's count; `npm run restore` loads one into a new, empty database.
- A status page (/status) with 90 days of uptime, incidents and the last restore drill, and a trust page (/trust): where the data lives, backups, who can see it, what happens if Kitwise closes, and answers for a security questionnaire, read from how the site is set up.
- The operator console (/operator, for the sign-in addresses in KITWISE_OPERATORS): each company's version, billing and people, never its records. Set a version, bill a company outside Kitwise, give free months or a longer trial, apply the guarantee, send a reset link or sign a person out; post incidents; back up and run the drill.
- Forms keep what was typed when the server turns it down (a weak password, a missing field), passwords excepted.
- Recovery codes stay on screen until Done is pressed.

## 2026-12-08 · The seams: shipping labels, the accountant, a customer portal, orders from outside, an API

- Shipping labels: connect an EasyPost account in Settings, Connections, and every shipment gets a Shipping label card. Weigh the box, get prices from UPS, FedEx and USPS, buy one and print the 4x6 label. The tracking number goes on the shipment and, when it ships, to the customer by email; the carrier's scans come back on their own and show on the shipment and in the portal. The label's cost posts to Shipping and Postage, and can be added to the customer's freight. A label the carrier has not scanned can be voided for a refund. The sample companies buy made-up labels marked SAMPLE.
- For your accountant (Books): the month's journal, summed by account with customers and vendors on receivables and payables, as a file QuickBooks Online or Xero imports, or plain CSV. It balances to the cent. Each of our accounts can be given the name it has in their books. A new Accountant role sees everything and changes only the books; a banner says so and the buttons that would change anything else are gone.
- Customer portal: a customer signs in with a link sent to their email (or one the office makes on the customer's page) and sees their orders, shipments with tracking, invoices with the pay link, their statement and quotes. They can send a purchase order as a file: it arrives as a draft order with the file attached. The office can open the portal as the customer sees it.
- Your order page: a page at its own address where customers order the products you choose, with prices and, if you like, what is available. Orders arrive as drafts; someone new is added as a customer with a contact; they get a confirmation by email.
- Shopify: connect a store with its app's client ID and secret (or an older app's access token). Products are matched by SKU. Each order placed in the store arrives as a draft order on its own, with the customer found by email or added, discounts and shipping, and stock levels go back to the store after each change and every morning.
- Orders from outside are listed on Today and say where they came from; what can be promised counts the drafts waiting.
- An API: keys made in Settings, API and webhooks; customers, products, stock, orders (placed by SKU, priced from the price list, once per reference), shipments, invoices and purchase orders; 120 calls a minute per key; every call logged. Webhooks when an order is confirmed, shipped, invoiced, received or paid, signed and retried. The developer page at /developers explains it, with an OpenAPI file. A practice copy is the sandbox: its keys start kw_test_.
- Keys and secrets for outside services are stored sealed and never shown again. They are not copied into a practice copy or included in Export everything; the portal and the order page are off in a practice copy.
- A ship-to with only the country filled in no longer counts as an address: the shipment, pack list and label go to the customer's address instead. The pack form starts from the same address.
- The assistant: buy a label (on a shipment), track (on a shipment), web orders, export November for the accountant.
- The sample companies: an accountant login (accountant@kitwise.demo) in all four, labels on the factory's recent shipments, the portal switched on, and at the wholesaler an order page with web and Shopify orders waiting. The wholesaler's customers have postal codes that match their towns.

## 2026-12-08 · A Back button

- Back sits on the left of the top bar on every screen, and in the header of the phone screens. It goes to the page you came from in this tab, the same as the browser's back.
- A page opened from outside (a link in an email, a scanned code, a bookmark, a new tab) goes up a level instead: a record to its list, a printout to the record it was printed from, a phone screen to its list and then to the home screen. Back never leaves Kitwise, hides where there is nowhere to go, and starts over when someone signs in.

## 2026-12-07 · The front line: phones, scanning, cycle counts, backflush, work in process

- Phones and tablets on the floor open /go. An owner sets one up from Settings, Front line devices (a link or QR code that works once) or by opening /go on it. People sign in with a four to six digit PIN from People; five wrong tries lock the pad for a minute, and a shared tablet signs the person out after two quiet minutes.
- On the phone each person sees only their work, with big buttons: jobs at the work centres they use (start, pause, done with good and scrap), deliveries due in (received, one tap for a full delivery), moving stock, orders to ship (ready ones first), count sheets, and for a service firm their projects (a running timer, hours after the fact, an expense with a photo of the receipt).
- Scan: travelers, pick lists, pack lists, the PO receiving copy, count sheets and shelf, product and lot labels carry QR codes. The phone's camera opens the right screen with the right action; a QR read by the phone's own camera does the same, after the PIN if nobody is signed in, and opens the record itself on a computer in the office. A barcode scanner that types works too: product codes, barcodes, place codes and document numbers.
- New prints: a pick list for a job or an order with where the book says each part is; a count sheet; labels, three across, for places, products and lots.
- Cycle counts (Inventory, Cycle counts): count what is due, one place or one class. Products are sorted into A, B and C by what they are worth in use; A is counted every 30 days, B every 90, C every 180. Counting is blind, line by line on a tablet or on paper; the office reviews the differences, sends lines back to be counted again, and posts them as adjustments at average cost. Accuracy by place shows on the page and trends on Today.
- Backflush: a routing step can use its parts automatically. A BOM line says which step it goes on at; reporting good or scrapped units on that step takes their parts off the shelf, and finishing the job tops up the rest. Issue all leaves those parts out.
- Asked before going below zero: issuing, backflushing, moving and shipping more than the shelf holds asks first, and goes ahead when told to.
- Work in process and unbilled work (Books, WIP and unbilled): every line on the Work in Process account traced to its job, so the jobs add up to the account, with each job's own ledger; and for a service firm, hours and expenses not billed yet, at cost and at what they will bill.
- Stock that leaves without a lot named comes from what is kept without a lot first, then the oldest lot, so no lot shows below zero while another holds the stock; a move keeps the lots it moved.
- The assistant: count accuracy, what is due for counting, count MAIN (or class A, or what is due), wip.
- Sign-in returns to the page that sent you there. A shared demo picks up a new build of the sample companies when it is deployed, instead of the next night. The sample companies have PINs (listed on the PIN pad), two kits with backflush steps, a second stock place at the wholesaler, and eight weeks of cycle counts.

## 2026-12-06 · The demo on a shared database

- A demo on Vercel with no database runs several copies of the app, each with its own sample data, so a record made on one could be missing on the next page ("Record not found" after creating a work order). The banner now says so. Connect a database and set `KITWISE_SEED=demo` to run whole workflows.
- On a shared database the sample companies are copied from the demo image in a few seconds instead of being seeded row by row, which took minutes over the network. Their dates move forward with the calendar, and they are put back as built every night after 07:00 UTC; companies people sign up for are left alone. The banner and the walkthrough say the company is shared and when it resets, and the demo accounts' password cannot be changed.
- Migrations run over the direct connection when the host gives one (`DATABASE_URL_UNPOOLED`), so their lock holds behind a connection pooler.
- Sample records are no longer dated a few hours ahead of the clock after the dates move, so something made in the demo sorts above the sample's in the activity log and newest-first lists.
- Someone whose company has gone (a removed practice copy) carries on in their first company instead of being asked to create one.
- Uploads on Vercel without Blob storage go to the server's temporary folder instead of failing.

## 2026-12-05 · Did we make money: margins, saved views, email, card payments, the Monday digest

- Did we make money: every sales order, work order and project shows its price against the estimated cost and the actual cost by material, labour, outside work and overhead, the margin, and one line saying where the difference came from ("labour $120 over: 14.5 h against 12 planned"). Reports gained Margin by order. Ask the assistant: what did we make on SO-00057.
- Saved views: filter any list and save the filters under a name. Pin a view to Today, where it shows as a table with totals; have it emailed daily or on Mondays; email it now.
- Four trends on Today, eight weeks each: on-time delivery, work in progress (the age of unbilled work for a service firm), inventory accuracy and quote win rate.
- Email from the app: quotes, acknowledgements, purchase orders, invoices and statements go out from their pages with the lines, the total and a link to view or print, and the document shows delivered, opened or bounced. A draft quote or purchase order becomes sent. The assistant does it too: email INV-00042.
- Pay by card: with Stripe set up, an open invoice gets a pay link that prints and emails with it; the payment records itself and posts to the books when the customer pays, and the link switches off when the invoice is paid.
- The Monday digest: what is late, cash and receivables, what shipped or was billed, what was quoted, the trends and the pinned views, to the address in Settings. Send this week's digest now to check it.
- Settings has who email goes out as, the digest address, and whether email and card payments are set up.

## 2026-12-04 · Day one: start a trial, load what you have, practice safely

- Start a trial from the pricing page: company name, what you do, and you are on Today with a checklist for the first hour (company details, first customer, first product, load what you have, first quote, first order, invite a colleague). It ticks itself as the work is done and goes away when everything is done.
- Import what QuickBooks Online, QuickBooks Desktop, Xero and Sage 100 export: customer and vendor lists, products and items, open invoices, unpaid bills and the trial balance are recognised from their headers and mapped without guessing. A whole address in one column is split up; terms like "Net 30" are read; a contact name becomes a contact.
- Open invoices and bills come in with their open amount, posted against Opening Balance Equity, so payments, statements and aging work from the first day. Lines with the same number are added up; a customer or vendor not on file is created by name.
- The trial balance posts as one journal entry: each line is matched to an account by number, then name, or becomes a new account in the right part of the chart; receivables and payables are skipped when the documents already carry them; any difference goes to Opening Balance Equity. Every line's account can be changed before posting.
- Price lists import too: product, customer (or everyone), quantity break, price.
- Before any import, a check: how many rows are new, update a record, are skipped, cannot load, and which look like records already on file under another spelling. Nothing is written until the button is pressed.
- A warning before a duplicate: creating a customer, vendor or item that looks like one you have (the same email, phone or address, or nearly the same name or SKU) shows the match with a link, and a button to create it anyway.
- Merge two customers, vendors or items: everything on one moves to the other (orders, invoices, prices, contacts, notes, stock), the duplicate is removed, and the audit log records it.
- A practice workspace: a copy of the company, everything included, for training people and trying changes. Everyone with access to the company has it there too; a banner says which one you are in; an owner resets it to a fresh copy or removes it.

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
