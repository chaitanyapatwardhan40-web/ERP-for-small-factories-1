/**
 * The text a PDF carries, laid out in lines and cells the way it prints:
 * pieces of text at the same height make a line (top of the page first), and
 * pieces close together on a line make a cell. A scanned PDF has no text, so
 * this finds nothing and the model has to read it.
 */
export type Cell = { x: number; end: number; text: string };
export type Line = { page: number; y: number; size: number; cells: Cell[]; text: string };

type Item = { str: string; x: number; y: number; width: number; fontSize: number };

export function layoutLines(pages: Item[][]): Line[] {
  const lines: Line[] = [];
  pages.forEach((pageItems, p) => {
    const rows: { y: number; items: Item[] }[] = [];
    for (const it of pageItems) {
      if (!it.str || !it.str.trim()) continue;
      const tol = Math.max(2, (it.fontSize || 10) * 0.35);
      const row = rows.find((r) => Math.abs(r.y - it.y) <= tol);
      if (row) row.items.push(it);
      else rows.push({ y: it.y, items: [it] });
    }
    rows.sort((a, b) => b.y - a.y);
    for (const r of rows) {
      r.items.sort((a, b) => a.x - b.x);
      const cells: (Cell & { size: number })[] = [];
      for (const it of r.items) {
        const size = it.fontSize || 10;
        const last = cells.at(-1);
        const gap = last ? it.x - last.end : Infinity;
        if (last && gap < size * 0.9) {
          last.text += gap > size * 0.12 ? ` ${it.str}` : it.str;
          last.end = Math.max(last.end, it.x + it.width);
        } else cells.push({ x: it.x, end: it.x + it.width, text: it.str, size });
      }
      const clean = cells.map((c) => ({ x: c.x, end: c.end, text: c.text.replace(/\s+/g, " ").trim() })).filter((c) => c.text);
      if (!clean.length) continue;
      lines.push({ page: p + 1, y: r.y, size: Math.max(...cells.map((c) => c.size)), cells: clean, text: clean.map((c) => c.text).join("  ") });
    }
  });
  return lines;
}

export async function pdfLines(data: Uint8Array): Promise<{ pages: number; lines: Line[] }> {
  const { extractTextItems } = await import("unpdf");
  const { totalPages, items } = await extractTextItems(new Uint8Array(data));
  return { pages: totalPages, lines: layoutLines(items as unknown as Item[][]) };
}
