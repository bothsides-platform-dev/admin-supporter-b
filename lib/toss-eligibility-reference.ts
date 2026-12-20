import { tossOriginal, type TossProductCategoryRow } from './toss-product-categories';

export type TossReference = {
  id: string;
  code: string;
  name: string;
  classification: string;
  description: string;
  captured: string;
};

// Only project the original, received category. Local edits and the wireless
// classification are independent from an admission decision.
export function tossReference(
  rows: Pick<TossProductCategoryRow, 'id' | 'code' | 'raw' | 'capturedOn'>[],
): TossReference[] {
  return rows.flatMap((row) => {
    const original = tossOriginal(row.raw);
    if (!original?.cautionCode) return [];
    const caution = (row.raw as { cautionLevel?: { name?: unknown } }).cautionLevel;
    if (typeof caution?.name !== 'string' || !caution.name.trim()) return [];
    return [
      {
        id: row.id,
        code: row.code,
        name: original.originName,
        classification: caution.name.trim(),
        description: [original.description, original.disclaimer].filter(Boolean).join(' · '),
        captured: row.capturedOn ?? '',
      },
    ];
  });
}
