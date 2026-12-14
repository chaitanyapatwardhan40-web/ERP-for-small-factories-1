/**
 * The columns a bill of materials sheet can have, and the names customers give
 * them. Kept apart from the reading and saving so the form can list them.
 */
export type BomColumns = { partNumber: string | null; description: string | null; qty: string | null; refDes: string | null; supplied: string | null; rev: string | null };
export const BOM_FIELDS: { key: keyof BomColumns; label: string; required?: boolean; aliases: string[] }[] = [
  { key: "partNumber", label: "Part number", required: true, aliases: ["part number", "part no", "part num", "part #", "p/n", "pn", "customer part number", "customer p/n", "cpn", "item number", "item no", "component", "part", "item"] },
  { key: "description", label: "Description", aliases: ["description", "desc", "part description", "name", "title"] },
  { key: "qty", label: "Quantity per", required: true, aliases: ["qty", "quantity", "qty per", "qty per assy", "qty/assy", "quantity per", "qpa", "per", "usage", "qty each"] },
  { key: "refDes", label: "Reference", aliases: ["ref des", "refdes", "reference designator", "reference designators", "designator", "reference", "ref", "find no", "find number", "position"] },
  { key: "supplied", label: "Supplied by", aliases: ["supplied by", "supplier", "source", "supply", "provided by", "furnished by", "consigned", "customer supplied", "cfm", "procured by", "procurement"] },
  { key: "rev", label: "Revision", aliases: ["rev", "revision", "bom rev", "bom revision", "assembly rev"] },
];
