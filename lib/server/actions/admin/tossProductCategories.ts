'use server';

import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { revalidatePath } from 'next/cache';
import { adminAuditLogs, tossProductCategories } from '@/lib/db/schema';
import { requireAdminPermission } from '@/lib/auth/admin-session';
import { TOSS_CHOICE_FIELDS, tossFullName, type TossChoiceKey } from '@/lib/toss-product-categories';

// 토스 상품 분류의 추가·수정·삭제. 테이블은 구매사 저장소(bidit)가 만든다.
// - raw·source·captured_on(토스 원본과 출처)은 쓰지 않는다. 고쳐도 원본은 남고, 더한 행은 비어 있다.
// - 묶음과 구분 값(취급·형태·무선·환금성)의 이름은 테이블에 이미 있는 값에서 가져온다 — 코드에 목록을 두지 않는다.
//   새 묶음만 코드와 이름을 함께 받는다. 구분 값은 지금 테이블에 있는 것 중에서만 고른다.
// - 코드는 행을 가리키는 값이라 만든 뒤 바꾸지 않는다. 새 행은 `<묶음 코드>-<다음 번호>` 로 정한다.
// - 전체 이름은 `묶음 > 이름` 이다. 토스 원본에는 글자가 다른 행이 있어, 이름이나 묶음을 바꿀 때만 다시 만든다.
const clean = (value: string) => value.trim().replace(/\s+/g, ' ');
const optionalText = (max: number) => z.string().transform((value) => value.trim()).pipe(z.string().max(max))
  .transform((value) => (value === '' ? null : value));
const choiceCode = z.string().trim().min(1).max(40).nullable();

const isUniqueViolation = (error: unknown) =>
  (error as { code?: unknown } | null)?.code === '23505' || (error as { cause?: { code?: unknown } } | null)?.cause?.code === '23505';

const SaveInput = z.object({
  id: z.string().uuid().optional(),
  originName: z.string().transform(clean).pipe(z.string().min(1).max(60)),
  groupCode: z.string().transform((value) => value.trim().toUpperCase()).pipe(z.string().regex(/^[A-Z][A-Z0-9]{1,15}$/)),
  /** 있으면 새 묶음을 만든다. 없으면 이미 있는 묶음이어야 한다. */
  newGroupName: z.string().transform(clean).pipe(z.string().min(1).max(40)).optional(),
  keywords: z.array(z.string().transform(clean).pipe(z.string().min(1).max(40))).max(40),
  description: optionalText(500),
  disclaimer: optionalText(500),
  cautionCode: choiceCode,
  shapeCode: choiceCode,
  wirelessCode: choiceCode,
  liquidityCode: choiceCode,
  sortOrder: z.number().int().min(0).max(100000),
}).strict();

type SaveResult = { ok: true; id: string; code: string } | { ok: false; error: string };
type Result = { ok: true } | { ok: false; error: string };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DB = any;

const t = tossProductCategories;
/** 감사 로그에 남기는 칸 — 콘솔이 바꿀 수 있는 것 전부. */
const EDITABLE = {
  code: t.code, sortOrder: t.sortOrder, fullName: t.fullName, originName: t.originName, groupCode: t.groupCode, groupName: t.groupName,
  keywords: t.keywords, description: t.description, disclaimer: t.disclaimer,
  cautionCode: t.cautionCode, cautionName: t.cautionName, shapeCode: t.shapeCode, shapeName: t.shapeName,
  wirelessCode: t.wirelessCode, wirelessName: t.wirelessName, liquidityCode: t.liquidityCode, liquidityName: t.liquidityName,
  isLiquidity: t.isLiquidity,
};
type Editable = { code: string; sortOrder: number; fullName: string; originName: string; groupCode: string; groupName: string;
  keywords: string[]; description: string | null; disclaimer: string | null; isLiquidity: boolean }
  & Record<`${TossChoiceKey}Code` | `${TossChoiceKey}Name`, string | null>;

const revalidate = () => revalidatePath('/pg-recommendations/toss-categories');

/** 이미 쓰인 번호 다음. `<묶음>-<숫자>` 모양이 아닌 코드는 세지 않는다. */
function nextCode(groupCode: string, codes: string[]) {
  const prefix = `${groupCode}-`;
  const numbers = codes.filter((code) => code.startsWith(prefix) && /^\d+$/.test(code.slice(prefix.length)))
    .map((code) => Number(code.slice(prefix.length)));
  return `${prefix}${String(Math.max(0, ...numbers) + 1).padStart(3, '0')}`;
}

export async function saveTossProductCategoryAction(db: DB, input: z.input<typeof SaveInput>): Promise<SaveResult> {
  const session = await requireAdminPermission('recommendation.edit');
  const parsed = SaveInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: 'INVALID_INPUT' };
  const { id: inputId, newGroupName, ...fields } = parsed.data;
  const keywords = [...new Set(fields.keywords)];

  try {
    const result: SaveResult = await db.transaction(async (tx: DB) => {
      const before: Editable | null = inputId
        ? (await tx.select(EDITABLE).from(t).where(eq(t.id, inputId)).limit(1))[0] ?? null
        : null;
      if (inputId && !before) return { ok: false, error: 'CATEGORY_NOT_FOUND' };

      const existing: Editable[] = await tx.select(EDITABLE).from(t);
      const groups = new Map(existing.map((row) => [row.groupCode, row.groupName]));
      let groupName: string;
      if (newGroupName !== undefined) {
        if (groups.has(fields.groupCode)) return { ok: false, error: 'DUPLICATE_GROUP_CODE' };
        groupName = newGroupName;
      } else {
        const found = groups.get(fields.groupCode);
        if (!found) return { ok: false, error: 'GROUP_NOT_FOUND' };
        groupName = found;
      }

      const choices = {} as Record<`${TossChoiceKey}Code` | `${TossChoiceKey}Name`, string | null>;
      for (const { key } of TOSS_CHOICE_FIELDS) {
        const code = fields[`${key}Code`];
        const name = code === null ? null
          : existing.find((row) => row[`${key}Code`] === code && row[`${key}Name`])?.[`${key}Name`] ?? undefined;
        if (name === undefined) return { ok: false, error: 'INVALID_CHOICE' };
        choices[`${key}Code`] = code;
        choices[`${key}Name`] = name;
      }

      const keepFullName = before && before.originName === fields.originName && before.groupCode === fields.groupCode && before.groupName === groupName;
      const after: Editable = {
        code: before?.code ?? nextCode(fields.groupCode, existing.map((row) => row.code)),
        sortOrder: fields.sortOrder,
        fullName: keepFullName ? before.fullName : tossFullName(groupName, fields.originName),
        originName: fields.originName,
        groupCode: fields.groupCode,
        groupName,
        keywords,
        description: fields.description,
        disclaimer: fields.disclaimer,
        ...choices,
        isLiquidity: fields.liquidityCode !== null,
      };

      const id = inputId ?? randomUUID();
      if (inputId) await tx.update(t).set({ ...after, updatedAt: new Date() }).where(eq(t.id, inputId));
      else await tx.insert(t).values({ id, ...after });
      await tx.insert(adminAuditLogs).values({
        actor: session.adminId,
        action: 'toss_product_category.save',
        entityType: 'toss_product_category',
        entityId: id,
        payloadJson: { before: before ?? {}, after },
      });
      return { ok: true, id, code: after.code };
    });
    if (result.ok) revalidate();
    return result;
  } catch (error) {
    // 같은 순간 같은 묶음에 두 행을 더하면 번호가 겹칠 수 있다 — 다시 저장하면 다음 번호를 받는다.
    if (isUniqueViolation(error)) return { ok: false, error: 'DUPLICATE_CATEGORY_CODE' };
    throw error;
  }
}

/** 행을 지운다. 토스 원본과 출처까지 감사 로그에 남겨, 지운 토스 행을 되살릴 근거를 둔다. */
export async function deleteTossProductCategoryAction(db: DB, categoryId: string): Promise<Result> {
  const session = await requireAdminPermission('recommendation.edit');
  if (!z.string().uuid().safeParse(categoryId).success) return { ok: false, error: 'INVALID_INPUT' };
  const result: Result = await db.transaction(async (tx: DB) => {
    const [row] = await tx.delete(t).where(eq(t.id, categoryId))
      .returning({ ...EDITABLE, raw: t.raw, source: t.source, capturedOn: t.capturedOn });
    if (!row) return { ok: false, error: 'CATEGORY_NOT_FOUND' };
    await tx.insert(adminAuditLogs).values({
      actor: session.adminId,
      action: 'toss_product_category.delete',
      entityType: 'toss_product_category',
      entityId: categoryId,
      payloadJson: { before: row, after: {} },
    });
    return { ok: true };
  });
  if (result.ok) revalidate();
  return result;
}
