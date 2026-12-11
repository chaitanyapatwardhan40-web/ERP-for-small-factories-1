import type { DbOrTx } from "@/lib/db";
import { fmtDate, fmtQty } from "@/lib/money";
import { paperworkLink, sendMessage, senderFor } from "@/modules/messages/service";
import { resendSender, type Sender } from "@/modules/messages/provider";
import { shipmentHead, shipmentPaperwork } from "./service";

type Actor = { orgId: string; userId: string };
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The email that carries a shipment's paperwork: what shipped, and one link to the certificate with its certs and inspection reports. */
export async function composePaperworkEmail(db: DbOrTx, orgId: string, shipmentId: string) {
  const head = await shipmentHead(db, orgId, shipmentId);
  const paper = await shipmentPaperwork(db, orgId, shipmentId);
  if (!head || !paper) throw new Error("Shipment not found.");
  const { company } = await senderFor(db, orgId);
  const link = paperworkLink(orgId, shipmentId);
  const records = [paper.mill.length ? count(paper.mill.length, "material cert") : null, paper.vendor.length ? count(paper.vendor.length, "process cert") : null, paper.inspections.length ? count(paper.inspections.length, "inspection report") : null].filter(Boolean) as string[];
  const withRecords = records.length ? `, with the records behind it: ${records.length > 1 ? `${records.slice(0, -1).join(", ")} and ${records[records.length - 1]}` : records[0]}` : "";
  const ref = `${head.order.number}${head.order.customerPo ? ` (your PO ${head.order.customerPo})` : ""}`;
  const opening = `The certificate of conformance for ${head.s.number}, order ${ref}, is at the link below${withRecords}.`;
  const shipped = head.s.shippedAt ? `Shipped ${fmtDate(head.s.shippedAt)}${head.s.carrier ? ` by ${head.s.carrier}` : ""}${head.s.tracking ? `, tracking ${head.s.tracking}` : ""}.` : "";
  const rows = paper.lines.map((l) => `<tr><td style="padding:4px 8px;border-bottom:1px solid #e5e7eb">${esc(l.sku)}${l.revision ? ` rev ${esc(l.revision)}` : ""}</td><td style="padding:4px 8px;border-bottom:1px solid #e5e7eb">${esc(l.name)}</td><td style="padding:4px 8px;border-bottom:1px solid #e5e7eb;text-align:right">${fmtQty(l.qty)}</td></tr>`).join("");
  const html = `<div style="font-family:ui-sans-serif,system-ui,sans-serif;font-size:14px;color:#1b1f23;max-width:640px">
<p>${esc(opening)}</p>${shipped ? `<p>${esc(shipped)}</p>` : ""}
<table style="border-collapse:collapse;width:100%;margin:12px 0"><thead><tr><th style="text-align:left;padding:4px 8px;border-bottom:2px solid #1b1f23">Part</th><th style="text-align:left;padding:4px 8px;border-bottom:2px solid #1b1f23">Description</th><th style="text-align:right;padding:4px 8px;border-bottom:2px solid #1b1f23">Qty</th></tr></thead><tbody>${rows}</tbody></table>
<p><a href="${esc(link)}">Open the certificate and its records</a></p>
<p>${esc(company)}</p></div>`;
  const text = `${opening}\n${shipped ? `${shipped}\n` : ""}\n${paper.lines.map((l) => `${l.sku}  ${l.name}  ${fmtQty(l.qty)}`).join("\n")}\n\nOpen the certificate and its records: ${link}\n\n${company}`;
  return { to: head.customer.email ?? "", subject: `Certificate and records for ${ref} from ${company}`, html, text, link, missing: paper.missing, partyName: head.customer.name };
}

/** Email a shipment's paperwork to the customer, or to any address. */
export async function sendPaperwork(db: DbOrTx, actor: Actor, shipmentId: string, opts: { to?: string; cc?: string | null } = {}, sender: Sender | null = resendSender()) {
  const draft = await composePaperworkEmail(db, actor.orgId, shipmentId);
  const to = opts.to?.trim() || draft.to;
  if (!to) throw new Error(`${draft.partyName} has no email address. Add one, or type an address.`);
  return sendMessage(db, actor, { kind: "paperwork", entityType: "shipment", entityId: shipmentId, to, cc: opts.cc, subject: draft.subject, html: draft.html, text: draft.text }, sender);
}
