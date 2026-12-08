"use client";

import { useActionState, useState } from "react";
import { useFormStatus } from "react-dom";
import { buyLabelAction, quoteLabelAction, type LabelQuoteState } from "@/modules/labels/actions";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Button } from "@/components/ui/button";
import type { Parcel } from "@/modules/labels/service";

const money = (n: number, currency = "USD") => new Intl.NumberFormat("en-US", { style: "currency", currency }).format(n);

function QuoteButton() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant="secondary" className="w-full" disabled={pending}>
      {pending ? "Asking the carriers…" : "Get prices"}
    </Button>
  );
}

/**
 * Two steps on the shipment page: weigh and measure the box, see what each
 * carrier charges, pick one and buy it. The label prints from the same card.
 */
export function LabelBuyer({ shipmentId, parcel, notifyTo, chargeDefault, invoiced, sample }: { shipmentId: string; parcel: Parcel; notifyTo: string | null; chargeDefault: boolean; invoiced: boolean; sample: boolean }) {
  const [state, quote] = useActionState<LabelQuoteState, FormData>(quoteLabelAction, undefined);
  const [again, setAgain] = useState(false);
  const p = state?.parcel ?? parcel;
  const showRates = !!state?.rates && !again;
  return (
    <div className="space-y-3">
      {sample ? <p className="text-xs text-ink-3">Sample company: prices and labels are made up, marked SAMPLE and not valid for shipping.</p> : null}
      {!showRates ? (
        <form action={quote} className="space-y-2" onSubmit={() => setAgain(false)}>
          <input type="hidden" name="shipmentId" value={shipmentId} />
          {state?.error ? (
            <div role="alert" className="rounded border border-bad/30 bg-bad-soft px-3 py-2 text-sm text-bad">
              {state.error}
            </div>
          ) : null}
          <label className="block text-xs text-ink-2">
            Weight, lb
            <input name="weightLb" type="number" step="0.1" min="0.1" defaultValue={p.weightLb} className="mt-0.5 block h-8 w-full rounded border border-line px-2 text-sm" required />
          </label>
          <div className="grid grid-cols-3 gap-2">
            {(["length", "width", "height"] as const).map((k) => (
              <label key={k} className="block text-xs text-ink-2">
                {k === "length" ? "Length" : k === "width" ? "Width" : "Height"}, in
                <input name={k} type="number" step="0.5" min="0" defaultValue={p[k]} className="mt-0.5 block h-8 w-full rounded border border-line px-2 text-sm" />
              </label>
            ))}
          </div>
          <QuoteButton />
        </form>
      ) : (
        <ActionForm action={buyLabelAction} className="space-y-2">
          <input type="hidden" name="shipmentId" value={shipmentId} />
          <input type="hidden" name="providerShipmentId" value={state?.providerShipmentId ?? ""} />
          {(["weightLb", "length", "width", "height"] as const).map((k) => (
            <input key={k} type="hidden" name={k} value={p[k]} />
          ))}
          <div className="text-xs text-ink-3">
            {p.weightLb} lb{p.length ? ` · ${p.length} × ${p.width} × ${p.height} in` : ""}{" "}
            <button type="button" className="text-brand hover:underline" onClick={() => setAgain(true)}>
              change
            </button>
          </div>
          {state?.rates?.length ? (
            <fieldset className="divide-y divide-line rounded border border-line">
              <legend className="sr-only">Price</legend>
              {state.rates.map((r, i) => (
                <label key={r.id} className="flex cursor-pointer items-center gap-2 px-2 py-1.5 text-sm hover:bg-paper">
                  <input type="radio" name="rateId" value={r.id} defaultChecked={i === 0} />
                  <span className="flex-1">
                    {r.carrier} {r.service}
                    {r.days ? <span className="text-ink-3"> · {r.days === 1 ? "1 day" : `${r.days} days`}</span> : null}
                  </span>
                  <span className="font-medium tabular-nums">{money(r.amount, r.currency)}</span>
                </label>
              ))}
            </fieldset>
          ) : (
            <p className="text-sm text-warn">{state?.note ?? "No carrier offered a price for this parcel."}</p>
          )}
          {!invoiced ? (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="chargeCustomer" defaultChecked={chargeDefault} /> Add the label to the customer&apos;s freight
            </label>
          ) : null}
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="notifyCustomer" defaultChecked={!!notifyTo} disabled={!notifyTo} />
            {notifyTo ? `Email the tracking to ${notifyTo} when it ships` : "No email on file to send the tracking to"}
          </label>
          {state?.rates?.length ? <SubmitButton className="w-full">Buy label</SubmitButton> : null}
        </ActionForm>
      )}
    </div>
  );
}
