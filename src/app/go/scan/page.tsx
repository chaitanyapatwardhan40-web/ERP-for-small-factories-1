import { ActionForm, SubmitButton } from "@/components/ui/form";
import { CameraScanner } from "@/components/go/scanner";
import { GoPage, bigInput } from "@/components/go/ui";
import { requireGo } from "@/modules/frontline/session";
import { goScanAction } from "@/modules/frontline/actions";

/** Point the camera at any code Kitwise printed, or type one; a barcode scanner that types works too. */
export default async function ScanPage() {
  await requireGo();
  return (
    <GoPage title="Scan" back={{ href: "/go", label: "Home" }}>
      <ActionForm action={goScanAction} className="space-y-4" large>
        <CameraScanner />
        <div className="flex gap-2">
          <input name="code" className={bigInput} placeholder="Or type a code: WO-00050, a product code…" autoCapitalize="characters" autoComplete="off" />
          <SubmitButton size="lg">Open</SubmitButton>
        </div>
      </ActionForm>
    </GoPage>
  );
}
