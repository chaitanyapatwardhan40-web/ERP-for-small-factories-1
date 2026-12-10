import { SHOP_TYPES, type ShopType } from "@/lib/modes";

/** "What does your shop do?" as radio cards; the choice sets up the work centers and the first inspection plans. */
export function ShopTypePicker({ value, name = "businessType" }: { value?: ShopType; name?: string }) {
  return (
    <div className="grid gap-2">
      {SHOP_TYPES.map((t) => (
        <label key={t.id} className="flex cursor-pointer gap-3 rounded-md border border-line bg-white px-3 py-2.5 hover:border-brand/50 has-[:checked]:border-brand has-[:checked]:bg-brand-soft">
          <input type="radio" name={name} value={t.id} defaultChecked={t.id === value} required className="mt-1 accent-brand" />
          <span>
            <span className="block text-sm font-medium">{t.label}</span>
            <span className="block text-xs text-ink-2">{t.blurb}</span>
          </span>
        </label>
      ))}
    </div>
  );
}
