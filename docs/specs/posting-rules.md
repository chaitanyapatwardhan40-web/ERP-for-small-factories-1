# Posting rules

Every event that moves money posts one balanced journal entry through `postEvent`. The rule table
is seeded per org from `DEFAULT_RULES` (`src/modules/books/chart.ts`) and editable under
Books → Chart, rules, periods. Rules point at account **subtypes**.

| Event | Debit | Credit | Fired by |
| --- | --- | --- | --- |
| purchase.receipt | inventory | accrued_purchases | receivePurchaseOrder (stock items) |
| production.outside | wip | accrued_purchases | receivePurchaseOrder (PO raised from a work order) |
| purchase.bill | accrued_purchases | accounts_payable | createBillFromPo |
| purchase.expense_bill | operating_expense (or chosen) | accounts_payable | createExpenseBill, tax/freight on PO bills |
| purchase.payment | accounts_payable | cash | payBill |
| production.issue | wip | inventory | issueMaterial / issueAllMaterials |
| production.return | inventory | wip | (reserved) |
| production.labor | wip | labor_absorbed | clockOut / recordLabor |
| production.overhead | wip | overhead_absorbed | completeWorkOrder |
| production.complete | inventory | wip | completeWorkOrder (good units) |
| production.scrap | scrap_expense | wip | completeWorkOrder (scrapped units) |
| sales.ship | cogs | inventory | shipShipment |
| sales.invoice | accounts_receivable | revenue | createInvoiceFromShipment |
| sales.tax | accounts_receivable | sales_tax_payable | createInvoiceFromShipment |
| sales.payment | cash | accounts_receivable | recordCustomerPayment |
| retail.sale | cash | revenue | postDailySale (the day's sales before tax) |
| retail.tax | cash | sales_tax_payable | postDailySale |
| retail.cogs | cogs | inventory | postDailySale (ingredients and products used, at average cost) |
| retail.cash_short | operating_expense | cash | postDailySale (till counted under) |
| retail.cash_over | cash | revenue | postDailySale (till counted over) |
| inventory.opening | inventory | owner_equity | imports, opening receipts |
| opening.receivable | accounts_receivable | opening_balance | an open invoice brought in from the old system (importer) |
| opening.payable | opening_balance | accounts_payable | an open bill brought in from the old system (importer) |
| inventory.adjust_up | inventory | inventory_adjustment | counts / adjustments |
| inventory.adjust_down | inventory_adjustment | inventory | counts / adjustments |
| inventory.scrap | scrap_expense | inventory | scrap from stock |
| shipping.label | freight_out | postage_payable | buyLabel (a carrier label; reversed by voidLabel; not posted for a test key) |

Invariants (tested in `src/modules/flow.test.ts`):

- Every journal entry balances.
- Σ(qty × unit cost) over `inventory_transactions` = balance of the `inventory` subtype.
- WIP returns to zero when a work order completes with no scrap.
- Assets = liabilities + equity (including current earnings) on the balance sheet.

Labour and overhead absorbed are credit-balance expense accounts: they move payroll cost into WIP,
then into inventory and COGS. On the P&L they show as negative expenses; the payroll bill itself is
recorded as payroll_expense when it arrives.

Project invoices use `sales.invoice` and `sales.tax` like any other invoice. Hours and expenses
logged on a project do not post: until they are invoiced they are figures on the project, not in
the ledger. `src/modules/modes.test.ts` checks the retail postings and that the ledger balances
after project invoices, voids and counter sales; `src/lib/db/seed-more.test.ts` checks the sample
companies end to end.

## Opening balances

Switching from another system brings three things into the books, all dated the day of the switch:
open invoices post `opening.receivable`, open bills post `opening.payable`, and the trial balance
posts as one manual entry (`event = manual`, memo "Opening balances from …") with each line on the
account it was matched to and any difference on the Opening Balance Equity account (subtype
`opening_balance`, made on first use for companies set up before it existed). Receivables and
payables lines of the trial balance are skipped when the documents are in, so nothing is counted
twice. Opening Balance Equity should net to the old system's equity once everything is in; what is
left is closed to Owner's Equity by hand.

## Shipping labels

A label bought through EasyPost costs money the day it is bought, whether or not the customer is
charged: `shipping.label` debits Shipping and Postage (6200, `freight_out`) and credits Postage to
Pay (2300, `postage_payable`), both made on first use. EasyPost charges the card or balance on
file, so the liability clears when that statement is entered as a bill or a payment against 2300.
Adding the label to the customer's freight is separate: it raises the freight on the shipment,
which the invoice bills as revenue. A void reverses the entry; a refused refund stays posted.
