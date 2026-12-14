import Link from "@/components/ui/link";
import { Card } from "@/components/ui/page";
import { qtyWords } from "@/lib/units";

type Row = { itemId: string | null; sku: string; name: string; uom: string; customer: string; short: number; jobs: { woId: string; number: string; short: number }[] };

/** Parts open jobs are short of that a customer is to send: chased, never bought. */
export function WaitingOnCustomers({ rows }: { rows: Row[] }) {
  if (!rows.length) return null;
  return (
    <Card title="Waiting on customers" padded={false}>
      <p className="border-b border-line px-4 py-2 text-sm text-ink-2">Parts the customer supplies for their own builds. They are not bought: ask the customer for them. Receive them on the part&apos;s page when they arrive.</p>
      <table className="data" data-waiting-customers>
        <thead>
          <tr>
            <th>Customer</th>
            <th>Their part</th>
            <th className="num">Still to come</th>
            <th>Jobs waiting</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={`${r.itemId}`}>
              <td>{r.customer}</td>
              <td>
                {r.itemId ? (
                  <Link href={`/items/${r.itemId}`} className="font-medium text-brand hover:underline">
                    {r.sku}
                  </Link>
                ) : (
                  r.sku
                )}{" "}
                <span className="text-ink-3">{r.name}</span>
              </td>
              <td className="num whitespace-nowrap font-semibold">{qtyWords(r.short, r.uom)}</td>
              <td>
                {r.jobs.map((j, i) => (
                  <span key={j.woId}>
                    {i ? ", " : ""}
                    <Link href={`/work-orders/${j.woId}`} className="text-brand hover:underline">
                      {j.number}
                    </Link>
                  </span>
                ))}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}
