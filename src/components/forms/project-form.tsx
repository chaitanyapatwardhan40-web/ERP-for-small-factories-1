import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Field, FormGrid, Input, Select, Textarea } from "@/components/ui/fields";
import { saveProjectAction } from "@/modules/projects/actions";
import { today } from "@/lib/money";

type P = { id: string; name: string; customerId: string; billing: string; hourlyRate: number | string; budgetAmount: number | string; budgetHours: number | string; expenseMarkupPct: number | string; customerPo: string | null; startDate: string | null; dueDate: string | null; notes: string | null };

export function ProjectForm({ customers, project, defaults }: { customers: { id: string; name: string }[]; project?: P; defaults?: { customerId?: string } }) {
  const n = (v: number | string | undefined) => (v === undefined || Number(v) === 0 ? "" : String(Number(v)));
  return (
    <ActionForm action={saveProjectAction} className="space-y-3">
      {project ? <input type="hidden" name="id" value={project.id} /> : null}
      <FormGrid cols={2}>
        <Field label="Project name">
          <Input name="name" required defaultValue={project?.name ?? ""} placeholder="Panel upgrade, 44 Mill Street" />
        </Field>
        <Field label="Customer">
          <Select name="customerId" required defaultValue={project?.customerId ?? defaults?.customerId ?? ""}>
            <option value="">Choose…</option>
            {customers.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </Field>
      </FormGrid>
      <FormGrid cols={4}>
        <Field label="Billing">
          <Select name="billing" defaultValue={project?.billing ?? "tm"}>
            <option value="tm">Time & materials</option>
            <option value="fixed">Fixed price</option>
          </Select>
        </Field>
        <Field label="Bill rate / hour" hint="Blank = each person's own rate">
          <Input name="hourlyRate" type="number" step="0.01" min="0" defaultValue={n(project?.hourlyRate)} />
        </Field>
        <Field label="Budget amount" hint="The price, if fixed">
          <Input name="budgetAmount" type="number" step="0.01" min="0" defaultValue={n(project?.budgetAmount)} />
        </Field>
        <Field label="Budget hours">
          <Input name="budgetHours" type="number" step="0.25" min="0" defaultValue={n(project?.budgetHours)} />
        </Field>
        <Field label="Expense markup %">
          <Input name="expenseMarkupPct" type="number" step="0.1" min="0" defaultValue={n(project?.expenseMarkupPct)} />
        </Field>
        <Field label="Customer PO">
          <Input name="customerPo" defaultValue={project?.customerPo ?? ""} />
        </Field>
        <Field label="Start">
          <Input name="startDate" type="date" defaultValue={project?.startDate ?? today()} />
        </Field>
        <Field label="Due">
          <Input name="dueDate" type="date" defaultValue={project?.dueDate ?? ""} />
        </Field>
      </FormGrid>
      {!project ? (
        <Field label="Tasks" hint="One per line; add or tick them off later">
          <Textarea name="tasks" rows={4} placeholder={"Site survey\nRough-in\nInspection\nFinish and test"} />
        </Field>
      ) : null}
      <Field label="Notes">
        <Textarea name="notes" rows={2} defaultValue={project?.notes ?? ""} />
      </Field>
      <SubmitButton>{project ? "Save" : "Create project"}</SubmitButton>
    </ActionForm>
  );
}
