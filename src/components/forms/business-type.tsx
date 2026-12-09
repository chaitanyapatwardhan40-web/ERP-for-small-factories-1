import { BUSINESS_TYPES, type BusinessType } from "@/lib/modes";
import { EDITION_INFO, editionForType, editionPrice } from "@/lib/editions";
import { fmtPrice } from "@/lib/pricing";

/** "What do you do?" as radio cards; the choice sets the modes. */
export function BusinessTypePicker({ value = "manufacturer", name = "businessType", withVersion = false }: { value?: BusinessType; name?: string; withVersion?: boolean }) {
  return (
    <div className="grid gap-2">
      {BUSINESS_TYPES.map((t) => (
        <label key={t.id} className="flex cursor-pointer gap-3 rounded-md border border-line bg-white px-3 py-2.5 hover:border-brand/50 has-[:checked]:border-brand has-[:checked]:bg-brand-soft">
          <input type="radio" name={name} value={t.id} defaultChecked={t.id === value} className="mt-1 accent-brand" />
          <span>
            <span className="block text-sm font-medium">{t.label}</span>
            <span className="block text-xs text-ink-2">{t.blurb}</span>
            {withVersion ? (
              <span className="block text-xs text-ink-3">
                {EDITION_INFO[editionForType(t.id)].label} version, {fmtPrice(editionPrice(editionForType(t.id)))} a month after the trial
              </span>
            ) : null}
          </span>
        </label>
      ))}
    </div>
  );
}
