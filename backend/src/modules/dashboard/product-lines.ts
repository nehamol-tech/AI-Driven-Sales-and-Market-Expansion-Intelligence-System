/**
 * Reads the FMS "Product & Qty" free text — one product per line, written as
 * "<product> - <quantity> <unit>", e.g.
 *
 *   R (2.50) - 6 Box
 *   Flux - El8 (Ind) - 10 Bag     (the product name itself may contain " - ")
 *   C (0.80) - 3                  (no unit written)
 *
 * Nothing is guessed: a line that doesn't end in "- <number> [unit]" is
 * reported as unreadable, and a missing unit stays null.
 */

export interface ProductLine {
  /** Display name, whitespace collapsed, as first written. */
  product: string;
  /** Grouping key: case- and space-insensitive. */
  key: string;
  quantity: number;
  unit: string | null;
}

const LINE = /^(.*\S)\s*-\s*(\d+(?:\.\d+)?)\s*([A-Za-z][A-Za-z .]*)?$/;

export function parseProductLines(text: string | null): { lines: ProductLine[]; unreadable: string[] } {
  const lines: ProductLine[] = [];
  const unreadable: string[] = [];
  for (const raw of (text ?? "").split(/\r?\n/)) {
    const line = raw.replace(/\s+/g, " ").trim();
    if (!line) continue;
    const m = LINE.exec(line);
    if (!m) {
      unreadable.push(line);
      continue;
    }
    const product = m[1].trim();
    const unit = m[3]?.trim() || null;
    lines.push({ product, key: product.toLowerCase().replace(/\s+/g, ""), quantity: Number(m[2]), unit: unit ? unit.replace(/\.$/, "") : null });
  }
  return { lines, unreadable };
}
