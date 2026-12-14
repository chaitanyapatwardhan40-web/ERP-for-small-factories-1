import Link from "@/components/ui/link";
import { Card } from "@/components/ui/page";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Input, Select } from "@/components/ui/fields";
import { removeCustomerPartAction, saveCustomerPartAction } from "@/modules/contract/actions";

/** What customers call a part: their numbers for it. Their bill of materials finds the part by these, and their paperwork prints them. */
export function CustomerNumbers({ itemId, rows, customers, mayEdit }: { itemId: string; rows: { id: string; customerId: string; customer: string; partNumber: string }[]; customers: { id: string; name: string }[]; mayEdit: boolean }) {
  return (
    <Card title="Customers' numbers for it" padded={false}>
      <table className="data" data-customer-numbers>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td>
                <Link href={`/customers/${r.customerId}`} className="text-brand hover:underline">
                  {r.customer}
                </Link>
              </td>
              <td className="font-mono text-xs">{r.partNumber}</td>
              <td className="text-right">
                {mayEdit ? (
                  <form action={removeCustomerPartAction}>
                    <input type="hidden" name="id" value={r.id} />
                    <input type="hidden" name="itemId" value={itemId} />
                    <button className="text-xs text-ink-3 hover:text-bad" type="submit">
                      remove
                    </button>
                  </form>
                ) : null}
              </td>
            </tr>
          ))}
          {!rows.length ? (
            <tr>
              <td className="text-ink-3">None yet. A customer&apos;s bill of materials finds this part by their number for it.</td>
            </tr>
          ) : null}
        </tbody>
      </table>
      {mayEdit && customers.length ? (
        <div className="border-t border-line p-3">
          <ActionForm action={saveCustomerPartAction} className="flex flex-wrap items-end gap-2">
            <input type="hidden" name="itemId" value={itemId} />
            <div className="min-w-36 flex-1">
              <span className="mb-1 block text-xs text-ink-2">Customer</span>
              <Select name="customerId" defaultValue="" required>
                <option value="" disabled>
                  Pick one
                </option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </div>
            <div className="w-36">
              <span className="mb-1 block text-xs text-ink-2">Their part number</span>
              <Input name="partNumber" required />
            </div>
            <SubmitButton size="md" variant="secondary">
              Add
            </SubmitButton>
          </ActionForm>
        </div>
      ) : null}
    </Card>
  );
}
