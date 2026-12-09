import { and, eq, gte, inArray, lte, ne, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { customers, invoices, memberships, orgs, quotes, shipments, users, views } from "@/lib/db/schema";
import { modesOf } from "@/lib/modes";
import { addDays, fmtDate, fmtMoney, fmtQty, round2, today } from "@/lib/money";
import { todaySummary } from "@/modules/reports/service";
import { trends } from "@/modules/reports/trends";
import { listProjects } from "@/modules/projects/service";
import { appUrl, sendMessage, senderFor } from "@/modules/messages/service";
import { renderView, viewHref } from "@/modules/views/service";
import type { Sender } from "@/modules/messages/provider";
import { resendSender } from "@/modules/messages/provider";
import { accessFor } from "@/modules/billing/access";
import { flagsFor } from "@/modules/flags/service";

/**
 * The Monday digest: what is late, what is worth a look, the cash, what went
 * out last week and what was quoted, plus the views pinned to Today. Built from the same queries as
 * Today, so it never says something the screen would not.
 */
export type Digest = {
  subject: string;
  html: string;
  text: string;
  sections: { title: string; lines: string[] }[];
};

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const cell = (v: unknown) => (typeof v === "number" ? fmtMoney(v) : v === null || v === undefined ? "" : String(v));

export async function buildDigest(db: DbOrTx, orgId: string, asOf = today()): Promise<Digest> {
  const [org] = await db.select({ name: orgs.name, settings: orgs.settings }).from(orgs).where(eq(orgs.id, orgId));
  const modes = modesOf(org?.settings);
  const s = await todaySummary(db, orgId);
  const weekAgo = addDays(asOf, -7);
  const sections: { title: string; lines: string[] }[] = [];
  const base = appUrl();

  // Late
  const lateLines = s.late.slice(0, 6).map((o) => `${o.number} ${o.customerName}, promised ${fmtDate(o.promisedDate)}, ${fmtMoney(Number(o.subtotal))}`);
  if (modes.make || modes.stock || modes.sellOnline)
    sections.push({
      title: s.late.length ? `${s.late.length} late order${s.late.length === 1 ? "" : "s"}, ${fmtMoney(round2(s.late.reduce((n, o) => n + Number(o.subtotal), 0)))}` : "Nothing late",
      lines: lateLines,
    });
  if (modes.serve) {
    const open = await listProjects(db, orgId, { status: "open" });
    const lateP = open.filter((r) => r.p.dueDate && r.p.dueDate < asOf);
    const over = open.filter((r) => (r.s.budgetUsedPct ?? 0) > 100 || (r.s.hoursUsedPct ?? 0) > 100);
    const unbilled = round2(open.reduce((n, r) => n + (r.p.billing === "tm" ? r.s.unbilled : 0), 0));
    sections.push({
      title: `${open.length} open project${open.length === 1 ? "" : "s"}`,
      lines: [`${lateP.length} past due`, `${over.length} over budget`, `${fmtMoney(unbilled)} unbilled, ready to invoice`].concat(
        lateP.slice(0, 4).map((r) => `${r.p.number} ${r.p.name}, due ${fmtDate(r.p.dueDate)}`),
      ),
    });
  }

  // Worth a look: the same flags as Today, put-aside ones left out.
  const flags = await flagsFor(db, orgId, { asOf });
  if (flags.length)
    sections.push({
      title: `Worth a look: ${flags.length} thing${flags.length === 1 ? "" : "s"}`,
      lines: flags.slice(0, 6).map((f) => `${f.title}. ${f.evidence}`),
    });

  // Cash
  sections.push({
    title: "Cash and receivables",
    lines: [
      `Cash ${fmtMoney(s.cash)}`,
      `Receivables ${fmtMoney(s.arOpen)}${s.arOverdue ? `, ${fmtMoney(s.arOverdue)} overdue` : ""}`,
      `Payables ${fmtMoney(s.apOpen)}, ${fmtMoney(s.apDueWeek)} due this week`,
    ],
  });
  const overdue = await db
    .select({
      number: invoices.number,
      due: invoices.dueDate,
      open: sql<number>`${invoices.total} - ${invoices.amountPaid}`.mapWith(Number),
      customer: customers.name,
    })
    .from(invoices)
    .innerJoin(customers, eq(customers.id, invoices.customerId))
    .where(and(eq(invoices.orgId, orgId), eq(invoices.status, "issued"), sql`${invoices.dueDate} < ${asOf}`))
    .orderBy(invoices.dueDate)
    .limit(6);
  if (overdue.length) sections[sections.length - 1].lines.push(...overdue.map((i) => `${i.number} ${i.customer}: ${fmtMoney(i.open)} since ${fmtDate(i.due)}`));

  // Shipped and billed last week
  const [shipped] = await db
    .select({ n: sql<number>`count(*)::int`.mapWith(Number) })
    .from(shipments)
    .where(and(eq(shipments.orgId, orgId), eq(shipments.status, "shipped"), gte(shipments.shippedAt, new Date(`${weekAgo}T00:00:00Z`))));
  const [billed] = await db
    .select({
      n: sql<number>`count(*)::int`.mapWith(Number),
      total: sql<number>`coalesce(sum(case when ${invoices.kind} = 'credit_memo' then -${invoices.total} else ${invoices.total} end), 0)`.mapWith(Number),
    })
    .from(invoices)
    .where(and(eq(invoices.orgId, orgId), ne(invoices.status, "void"), gte(invoices.issueDate, weekAgo), lte(invoices.issueDate, asOf)));
  const [paid] = await db
    .select({
      total: sql<number>`coalesce(sum(${invoices.amountPaid}), 0)`.mapWith(Number),
    })
    .from(invoices)
    .where(and(eq(invoices.orgId, orgId), eq(invoices.status, "paid"), gte(invoices.updatedAt, new Date(`${weekAgo}T00:00:00Z`))));
  sections.push({
    title: "Last seven days",
    lines: [
      ...(modes.make || modes.stock || modes.sellOnline ? [`${shipped?.n ?? 0} shipment${shipped?.n === 1 ? "" : "s"} went out`] : []),
      `${billed?.n ?? 0} invoice${billed?.n === 1 ? "" : "s"} for ${fmtMoney(billed?.total ?? 0)}`,
      `${fmtMoney(paid?.total ?? 0)} of invoices settled`,
    ],
  });

  // Quoted
  const quoted = await db
    .select({
      status: quotes.status,
      subtotal: quotes.subtotal,
      at: quotes.updatedAt,
      date: quotes.quoteDate,
    })
    .from(quotes)
    .where(and(eq(quotes.orgId, orgId), gte(quotes.updatedAt, new Date(`${weekAgo}T00:00:00Z`))));
  const sent = quoted.filter((q) => q.date >= weekAgo);
  const won = quoted.filter((q) => q.status === "accepted");
  const lost = quoted.filter((q) => q.status === "lost");
  const out = await db
    .select({
      n: sql<number>`count(*)::int`.mapWith(Number),
      total: sql<number>`coalesce(sum(${quotes.subtotal}), 0)`.mapWith(Number),
    })
    .from(quotes)
    .where(and(eq(quotes.orgId, orgId), inArray(quotes.status, ["sent"])));
  sections.push({
    title: "Quotes",
    lines: [
      `${sent.length} written for ${fmtMoney(round2(sent.reduce((n, q) => n + Number(q.subtotal), 0)))}`,
      `${won.length} won, ${lost.length} lost`,
      `${out[0]?.n ?? 0} out waiting for an answer, ${fmtMoney(out[0]?.total ?? 0)}`,
    ],
  });

  // Trends
  const tr = await trends(db, orgId, modes, asOf);
  sections.push({
    title: "Trends, this week",
    lines: tr.map((t) => `${t.label}: ${t.latest === null ? "no data" : t.unit === "$" ? fmtMoney(t.latest) : `${fmtQty(t.latest)}${t.unit === "%" ? "%" : " days"}`}`),
  });

  // Pinned views
  const pinned = await db
    .select()
    .from(views)
    .where(and(eq(views.orgId, orgId), eq(views.pinned, true)));
  const tables: string[] = [];
  const textTables: string[] = [];
  for (const v of pinned) {
    const r = await renderView(db, orgId, v, 8);
    if (!r) continue;
    const href = `${base}${viewHref(v)}`;
    tables.push(
      `<h3 style="margin:18px 0 6px;font-size:15px">${esc(v.name)} <span style="font-weight:400;color:#666">(${r.count})</span></h3><table style="border-collapse:collapse;width:100%;font-size:13px"><thead><tr>${r.columns.map((c) => `<th style="text-align:left;padding:3px 6px;border-bottom:1px solid #1b1f23">${esc(c)}</th>`).join("")}</tr></thead><tbody>${r.rows.map((row) => `<tr>${row.map((c) => `<td style="padding:3px 6px;border-bottom:1px solid #e5e7eb">${esc(cell(c))}</td>`).join("")}</tr>`).join("")}</tbody></table>${r.truncated ? `<p style="font-size:12px;color:#666"><a href="${esc(href)}">All ${r.count} rows</a></p>` : ""}`,
    );
    textTables.push(`${v.name} (${r.count})\n${r.rows.map((row) => row.map((c) => cell(c)).join("  ")).join("\n")}\n${href}`);
  }

  const subject = `${org?.name ?? "Kitwise"}: the week of ${fmtDate(asOf)}`;
  const html = `<div style="font-family:ui-sans-serif,system-ui,sans-serif;font-size:14px;color:#1b1f23;max-width:680px"><h2 style="font-size:18px;margin:0 0 12px">${esc(org?.name ?? "")}, ${fmtDate(asOf)}</h2>${sections
    .map(
      (sec) =>
        `<h3 style="margin:16px 0 4px;font-size:15px">${esc(sec.title)}</h3>${sec.lines.length ? `<ul style="margin:0;padding-left:18px">${sec.lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>` : ""}`,
    )
    .join("")}${tables.join("")}<p style="margin-top:18px"><a href="${esc(base)}/">Open Today</a></p></div>`;
  const text = `${org?.name ?? ""}, ${fmtDate(asOf)}\n\n${sections.map((sec) => `${sec.title}\n${sec.lines.map((l) => `- ${l}`).join("\n")}`).join("\n\n")}\n\n${textTables.join("\n\n")}\n\n${base}/`;
  return { subject, html, text, sections };
}

/** Send the digest to the address in Settings (or one given). */
export async function sendDigest(db: DbOrTx, orgId: string, userId: string | null, to?: string, sender: Sender | null = resendSender()) {
  const [org] = await db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, orgId));
  const address = to ?? org?.settings.digest?.to;
  if (!address) throw new Error("No address for the digest. Set one under Settings, Weekly digest.");
  const d = await buildDigest(db, orgId);
  return sendMessage(
    db,
    { orgId, userId: userId as string },
    {
      kind: "digest",
      entityType: "org",
      entityId: orgId,
      to: address,
      subject: d.subject,
      html: d.html,
      text: d.text,
    },
    sender,
  );
}

/** A saved view, as a table, to the address on it (or its maker). */
export async function sendView(db: DbOrTx, orgId: string, viewId: string, sender: Sender | null = resendSender()) {
  const [v] = await db
    .select()
    .from(views)
    .where(and(eq(views.id, viewId), eq(views.orgId, orgId)));
  if (!v) throw new Error("View not found.");
  let to = v.emailTo;
  if (!to && v.createdBy) {
    const [u] = await db.select({ email: users.email }).from(users).where(eq(users.id, v.createdBy));
    to = u?.email ?? null;
  }
  if (!to) throw new Error("No address on the view.");
  const r = await renderView(db, orgId, v, 50);
  if (!r) throw new Error("That list cannot be rendered.");
  const { company } = await senderFor(db, orgId);
  const href = `${appUrl()}${viewHref(v)}`;
  const html = `<div style="font-family:ui-sans-serif,system-ui,sans-serif;font-size:14px;color:#1b1f23"><h2 style="font-size:17px;margin:0 0 10px">${esc(v.name)} <span style="font-weight:400;color:#666">${r.count} row${r.count === 1 ? "" : "s"}</span></h2><table style="border-collapse:collapse;width:100%;font-size:13px"><thead><tr>${r.columns.map((c) => `<th style="text-align:left;padding:3px 6px;border-bottom:1px solid #1b1f23">${esc(c)}</th>`).join("")}</tr></thead><tbody>${r.rows.map((row) => `<tr>${row.map((c) => `<td style="padding:3px 6px;border-bottom:1px solid #e5e7eb">${esc(cell(c))}</td>`).join("")}</tr>`).join("")}</tbody>${r.totals.some((t) => t !== null) ? `<tfoot><tr>${r.totals.map((t) => `<td style="padding:4px 6px;font-weight:600">${t === null ? "" : fmtMoney(t)}</td>`).join("")}</tr></tfoot>` : ""}</table><p><a href="${esc(href)}">Open in Kitwise</a></p><p style="color:#666">${esc(company)}</p></div>`;
  const text = `${v.name} (${r.count})\n${r.columns.join("  ")}\n${r.rows.map((row) => row.map((c) => cell(c)).join("  ")).join("\n")}\n${href}`;
  const res = await sendMessage(
    db,
    { orgId, userId: v.createdBy as string },
    {
      kind: "view",
      entityType: "view",
      entityId: v.id,
      to,
      subject: `${v.name}: ${r.count} row${r.count === 1 ? "" : "s"}`,
      html,
      text,
    },
    sender,
  );
  await db.update(views).set({ lastSentAt: new Date() }).where(eq(views.id, v.id));
  return res;
}

/**
 * The scheduled run: on Mondays the digest for every company that asked for
 * one and the weekly views; every day the daily views. Returns what went.
 */
export async function runScheduled(db: DbOrTx, asOf = today(), sender: Sender | null = resendSender()) {
  const monday = new Date(`${asOf}T12:00:00Z`).getUTCDay() === 1;
  const sent: string[] = [];
  const failed: string[] = [];
  const all = await db.select({ id: orgs.id, settings: orgs.settings }).from(orgs);
  for (const o of all) {
    // A read-only company (its trial or payments stopped) gets no mail until it picks a version.
    if ((await accessFor(db, o.id, o.settings)).state === "locked") continue;
    if (monday && o.settings.digest?.to) {
      try {
        const [owner] = await db
          .select({ userId: memberships.userId })
          .from(memberships)
          .where(and(eq(memberships.orgId, o.id), eq(memberships.role, "owner")))
          .limit(1);
        await sendDigest(db, o.id, owner?.userId ?? null, undefined, sender);
        sent.push(`digest ${o.id}`);
      } catch (e) {
        failed.push(`digest ${o.id}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    const due = await db
      .select()
      .from(views)
      .where(and(eq(views.orgId, o.id), inArray(views.schedule, monday ? ["weekly", "daily"] : ["daily"])));
    for (const v of due) {
      try {
        await sendView(db, o.id, v.id, sender);
        sent.push(`view ${v.name}`);
      } catch (e) {
        failed.push(`view ${v.name}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }
  return { sent, failed };
}
