import { recordQr } from "@/lib/qr";
import type { SHORT } from "@/modules/frontline/resolve";

/** A QR code that opens a record: the /go screen on a front-line device, the record's page in the office. */
export async function QrCode({ kind, code, lot, size = 72, caption }: { kind: keyof typeof SHORT; code: string; lot?: string | null; size?: number; caption?: string }) {
  const { url, svg } = await recordQr(kind, code, lot);
  return (
    <figure className="inline-flex flex-col items-center" style={{ width: size }}>
      <div role="img" aria-label={`QR code: ${url}`} data-qr={url} className="[&>svg]:h-full [&>svg]:w-full" style={{ width: size, height: size }} dangerouslySetInnerHTML={{ __html: svg }} />
      {caption ? <figcaption className="mt-0.5 text-center text-[9px] leading-tight text-ink-2">{caption}</figcaption> : null}
    </figure>
  );
}
