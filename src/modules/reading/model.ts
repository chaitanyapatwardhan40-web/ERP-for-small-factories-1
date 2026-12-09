import { aiJson, type AiBlock, type Fetch } from "@/lib/ai";
import { READ_SCHEMA, cleanDoc, type ReadDoc } from "./types";

export const IMAGE_TYPES = ["image/jpeg", "image/png", "image/gif", "image/webp"] as const;
export type ImageType = (typeof IMAGE_TYPES)[number];

/**
 * The language model reads the PDF or the photo and answers in the shape of
 * READ_SCHEMA. It copies what the page says; matching it to our records, and
 * deciding anything, happens afterwards, in code and by a person.
 */
export async function readWithModel(file: { data: Buffer; mime: string }, kind: "bill" | "order", ourName: string, fetchFn: Fetch = fetch): Promise<{ doc: ReadDoc; model: string }> {
  const data = file.data.toString("base64");
  const block: AiBlock =
    file.mime === "application/pdf"
      ? { type: "document", source: { type: "base64", media_type: "application/pdf", data } }
      : { type: "image", source: { type: "base64", media_type: file.mime as ImageType, data } };
  const what =
    kind === "bill"
      ? `a bill (an invoice) that a vendor sent to ${ourName}. partyName is the vendor who sent it, never ${ourName}. number is the vendor's invoice number. poNumber is ${ourName}'s purchase order number when the bill quotes one. dueDate is when payment is due. freight is shipping or delivery charged; tax is sales tax or VAT.`
      : `a purchase order that a customer sent to ${ourName}. partyName is the customer who sent it, never ${ourName}. number is the customer's PO number. neededBy is the date they want the goods; a date on a single line goes in that line's neededBy. shipTo is the delivery address on one line.`;
  const { data: raw, model } = await aiJson<Record<string, unknown>>(
    {
      system:
        "You read business documents for a small company's records. Copy what the document says; never guess or make up a value. Use null for anything that is not on the page. Dates as YYYY-MM-DD. Numbers as plain numbers, with no currency sign and no thousands separator. In unsure, list the fields you could not read clearly, by name (number, date, total) or by line (lines.2.qty).",
      content: [block, { type: "text", text: `This is ${what} partNo is the sender's code for the item on each line. Read every line of every page.` }],
      schema: READ_SCHEMA as unknown as Record<string, unknown>,
      maxTokens: 8000,
    },
    fetchFn,
  );
  return { doc: cleanDoc(raw), model };
}
