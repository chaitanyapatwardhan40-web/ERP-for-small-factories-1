"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { requireOrg, assertCan } from "@/lib/tenancy";
import { bool, formObject, optDate, optNum, optStr, reqStr, withFormErrors, dateStr } from "@/lib/forms";
import type { ActionState } from "@/components/ui/form";
import { PROJECT_STATUSES } from "@/lib/db/schema";
import {
  addExpense,
  addTask,
  createProject,
  deleteExpense,
  deleteProject,
  deleteTask,
  deleteTimeEntry,
  invoiceProject,
  logTime,
  projectFromQuote,
  setProjectStatus,
  startTimer,
  stopTimer,
  toggleTask,
  updateProject,
} from "./service";

const head = z.object({
  id: optStr,
  name: reqStr,
  customerId: reqStr,
  billing: z.enum(["tm", "fixed"]).default("tm"),
  hourlyRate: optNum,
  budgetAmount: optNum,
  budgetHours: optNum,
  expenseMarkupPct: optNum,
  customerPo: optStr,
  startDate: optDate,
  dueDate: optDate,
  notes: optStr,
  tasks: optStr,
});

export async function saveProjectAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "projects.edit");
    const input = head.parse(formObject(formData));
    const db = await getDb();
    if (input.id) {
      await db.transaction((tx) => updateProject(tx, ctx, input.id!, { ...input, startDate: input.startDate ?? null, dueDate: input.dueDate ?? null, customerPo: input.customerPo ?? null, notes: input.notes ?? null }));
      revalidatePath(`/projects/${input.id}`);
      return { ok: "Saved." };
    }
    const tasks = (input.tasks ?? "")
      .split(/\r?\n/)
      .map((t) => t.trim())
      .filter(Boolean)
      .map((name) => ({ name }));
    const p = await db.transaction((tx) => createProject(tx, ctx, { ...input, tasks }));
    redirect(`/projects/${p.id}`);
  });
}

export async function projectStatusAction(formData: FormData) {
  const ctx = await requireOrg();
  assertCan(ctx, "projects.edit");
  const id = String(formData.get("id") ?? "");
  const status = z.enum(PROJECT_STATUSES).parse(formData.get("status"));
  const db = await getDb();
  await db.transaction((tx) => setProjectStatus(tx, ctx, id, status));
  revalidatePath(`/projects/${id}`);
}

export async function addTaskAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "projects.edit");
    const input = z.object({ projectId: reqStr, name: reqStr, estimatedHours: optNum, dueDate: optDate }).parse(formObject(formData));
    const db = await getDb();
    await addTask(db, ctx, input);
    revalidatePath(`/projects/${input.projectId}`);
    return {};
  });
}

export async function toggleTaskAction(formData: FormData) {
  const ctx = await requireOrg();
  assertCan(ctx, "time.log");
  const db = await getDb();
  const projectId = await toggleTask(db, ctx, String(formData.get("id") ?? ""));
  revalidatePath(`/projects/${projectId}`);
}

export async function deleteTaskAction(formData: FormData) {
  const ctx = await requireOrg();
  assertCan(ctx, "projects.edit");
  const db = await getDb();
  const projectId = await deleteTask(db, ctx, String(formData.get("id") ?? ""));
  revalidatePath(`/projects/${projectId}`);
}

export async function logTimeAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "time.log");
    const input = z
      .object({ projectId: reqStr, employeeId: reqStr, workDate: dateStr, hours: z.coerce.number().positive("Hours must be more than zero"), taskId: optStr, billable: bool, notes: optStr, returnTo: optStr })
      .parse({ billable: "on", ...formObject(formData), ...(formData.has("billablePresent") ? { billable: formData.get("billable") ?? "" } : {}) });
    const db = await getDb();
    await db.transaction((tx) => logTime(tx, ctx, input));
    revalidatePath(input.returnTo ?? `/projects/${input.projectId}`);
    return { ok: `${input.hours} h logged.` };
  });
}

export async function startTimerAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "time.log");
    const input = z.object({ projectId: reqStr, employeeId: reqStr, taskId: optStr, notes: optStr, returnTo: optStr }).parse(formObject(formData));
    const db = await getDb();
    await db.transaction((tx) => startTimer(tx, ctx, input));
    revalidatePath(input.returnTo ?? "/time");
    return { ok: "Timer started." };
  });
}

export async function stopTimerAction(formData: FormData) {
  const ctx = await requireOrg();
  assertCan(ctx, "time.log");
  const db = await getDb();
  await stopTimer(db, ctx, String(formData.get("id") ?? ""));
  revalidatePath(String(formData.get("returnTo") ?? "/time"));
}

export async function deleteTimeAction(formData: FormData) {
  const ctx = await requireOrg();
  assertCan(ctx, "time.log");
  const db = await getDb();
  const projectId = await deleteTimeEntry(db, ctx, String(formData.get("id") ?? ""));
  revalidatePath(String(formData.get("returnTo") ?? `/projects/${projectId}`));
}

export async function addExpenseAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "time.log");
    const input = z
      .object({ projectId: reqStr, expenseDate: dateStr, description: reqStr, amount: z.coerce.number().positive("Amount must be more than zero"), billable: bool, notes: optStr })
      .parse({ billable: "on", ...formObject(formData), ...(formData.has("billablePresent") ? { billable: formData.get("billable") ?? "" } : {}) });
    const db = await getDb();
    await addExpense(db, ctx, input);
    revalidatePath(`/projects/${input.projectId}`);
    return { ok: "Expense added." };
  });
}

export async function deleteExpenseAction(formData: FormData) {
  const ctx = await requireOrg();
  assertCan(ctx, "projects.edit");
  const db = await getDb();
  const projectId = await deleteExpense(db, ctx, String(formData.get("id") ?? ""));
  revalidatePath(`/projects/${projectId}`);
}

export async function invoiceProjectAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "books.edit");
    const input = z.object({ projectId: reqStr, issueDate: dateStr, through: optDate, amount: optNum, description: optStr, taxRatePct: optNum }).parse(formObject(formData));
    const db = await getDb();
    const inv = await db.transaction((tx) => invoiceProject(tx, ctx, input));
    redirect(`/invoices/${inv.id}?assistant=${encodeURIComponent(`${inv.number} issued.`)}`);
  });
}

export async function projectFromQuoteAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "projects.edit");
    const input = z.object({ id: reqStr, billing: z.enum(["tm", "fixed"]).default("fixed"), customerPo: optStr, dueDate: optDate }).parse(formObject(formData));
    const db = await getDb();
    const p = await db.transaction((tx) => projectFromQuote(tx, ctx, input.id, input));
    redirect(`/projects/${p.id}?assistant=${encodeURIComponent(`${p.number} created from the quote.`)}`);
  });
}

export async function deleteProjectAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withFormErrors(async () => {
    const ctx = await requireOrg();
    assertCan(ctx, "projects.edit");
    const db = await getDb();
    const p = await db.transaction((tx) => deleteProject(tx, ctx, String(formData.get("id") ?? "")));
    redirect(`/projects?assistant=${encodeURIComponent(`${p.number} deleted.`)}`);
  });
}
