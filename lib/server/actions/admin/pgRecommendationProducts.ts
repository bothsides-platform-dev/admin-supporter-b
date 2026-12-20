'use server';

import { hasEligibilityReferences, lockEligibilityCatalog } from './eligibility-references';
import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, ne, notInArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { revalidatePath } from 'next/cache';
import { adminAuditLogs, pgRecommendationGroups, pgRecommendationProductCategoryOrder, pgRecommendationProducts } from '@/lib/db/schema';
import { requireAdminPermission } from '@/lib/auth/admin-session';

// 구매사 앱(bidit)과 맞춘 계약:
// - 이름은 공백을 정리한 1~100자. 구매사 앱은 미연결 상품의 이름을 직접 입력 업종(최대 100자)으로 보내고
//   서버가 글자와 숫자만 남긴 키(띄어쓰기·문장부호·전각 문자·대소문자 무시)로 상품 이름과 다시 대응시킨다
//   (bidit lib/rfp/pg-recommendation-rules.ts 의 productNameKey). 그래서 중복도 같은 키로 막는다.
// - 연결 업종은 등록된 업종이거나 없음(null)이다.
const clean = (value: string) => value.trim().replace(/\s+/g, ' ');
const nameKey = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+|[\u318D\u119E]/gu, '');
// drizzle 은 쿼리 오류를 DrizzleQueryError 로 감싸므로 Postgres 코드는 cause 에 있다.
const isUniqueViolation = (error: unknown) =>
  (error as { code?: unknown } | null)?.code === '23505' || (error as { cause?: { code?: unknown } } | null)?.cause?.code === '23505';

const SaveInput = z.object({
  id: z.string().uuid().optional(),
  name: z.string().transform(clean).pipe(z.string().min(1).max(100)),
  category: z.string().transform(clean).pipe(z.string().min(1).max(40)),
  examples: z.string().transform(clean).pipe(z.string().max(200)),
  keywords: z.array(z.string().transform(clean).pipe(z.string().min(1).max(40))).max(30),
  groupId: z.string().uuid().nullable(),
  sortOrder: z.number().int().min(0).max(10000),
}).strict();
const GroupProductsInput = z.object({
  groupId: z.string().uuid(),
  productIds: z.array(z.string().uuid()).max(2000),
}).strict();

type SaveResult = { ok: true; id: string } | { ok: false; error: string };
type Result = { ok: true } | { ok: false; error: string };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DB = any;

const revalidate = () => revalidatePath('/pg-recommendations', 'layout');

export async function savePgRecommendationProductAction(db: DB, input: z.input<typeof SaveInput>): Promise<SaveResult> {
  const session = await requireAdminPermission('recommendation.edit');
  const parsed = SaveInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: 'INVALID_INPUT' };
  const { id: inputId, ...fields } = parsed.data;
  const values = { ...fields, keywords: [...new Set(fields.keywords)] };

  try {
    const result: SaveResult = await db.transaction(async (tx: DB) => {
      if (inputId || values.groupId) await lockEligibilityCatalog(tx);
      const fieldsOf = {
        name: pgRecommendationProducts.name, category: pgRecommendationProducts.category, examples: pgRecommendationProducts.examples,
        keywords: pgRecommendationProducts.keywords, groupId: pgRecommendationProducts.groupId, sortOrder: pgRecommendationProducts.sortOrder,
      };
      const before = inputId
        ? (await tx.select(fieldsOf).from(pgRecommendationProducts).where(eq(pgRecommendationProducts.id, inputId)).limit(1))[0]
        : null;
      if (inputId && !before) return { ok: false, error: 'PRODUCT_NOT_FOUND' };
      const previousGroup: string | null = before?.groupId ?? null;
      const moved = previousGroup !== values.groupId;
      if (
        await hasEligibilityReferences(tx, {
          products: inputId && (moved || before.name !== values.name) ? [inputId] : [],
          industries: moved ? [previousGroup, values.groupId] : [],
        })
      )
        return { ok: false, error: 'ELIGIBILITY_IN_USE' };
      if (values.groupId) {
        const [group] = await tx.select({ id: pgRecommendationGroups.id }).from(pgRecommendationGroups).where(eq(pgRecommendationGroups.id, values.groupId));
        if (!group) return { ok: false, error: 'GROUP_NOT_FOUND' };
      }
      const others = await tx.select({ name: pgRecommendationProducts.name }).from(pgRecommendationProducts)
        .where(inputId ? ne(pgRecommendationProducts.id, inputId) : undefined);
      if (others.some((row: { name: string }) => nameKey(row.name) === nameKey(values.name))) return { ok: false, error: 'DUPLICATE_PRODUCT_NAME' };

      const id = inputId ?? randomUUID();
      if (inputId) await tx.update(pgRecommendationProducts).set({ ...values, updatedAt: new Date() }).where(eq(pgRecommendationProducts.id, inputId));
      else await tx.insert(pgRecommendationProducts).values({ id, ...values });
      await tx.insert(adminAuditLogs).values({
        actor: session.adminId,
        action: 'pg_recommendation.product_save',
        entityType: 'pg_recommendation_product',
        entityId: id,
        payloadJson: { before: before ?? {}, after: values },
      });
      return { ok: true, id };
    });
    if (result.ok) revalidate();
    return result;
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: false, error: 'DUPLICATE_PRODUCT_NAME' };
    throw error;
  }
}

export async function deletePgRecommendationProductAction(db: DB, productId: string): Promise<Result> {
  const session = await requireAdminPermission('recommendation.edit');
  if (!z.string().uuid().safeParse(productId).success) return { ok: false, error: 'INVALID_INPUT' };
  const result: Result = await db.transaction(async (tx: DB) => {
    await lockEligibilityCatalog(tx);
    const [current] = await tx
      .select({ groupId: pgRecommendationProducts.groupId })
      .from(pgRecommendationProducts)
      .where(eq(pgRecommendationProducts.id, productId))
      .for('update');
    if (!current) return { ok: false, error: 'PRODUCT_NOT_FOUND' };
    if (await hasEligibilityReferences(tx, { products: [productId], industries: [current.groupId] }))
      return { ok: false, error: 'ELIGIBILITY_IN_USE' };
    const [product] = await tx.delete(pgRecommendationProducts).where(eq(pgRecommendationProducts.id, productId))
      .returning({
        name: pgRecommendationProducts.name, category: pgRecommendationProducts.category, examples: pgRecommendationProducts.examples,
        keywords: pgRecommendationProducts.keywords, groupId: pgRecommendationProducts.groupId, sortOrder: pgRecommendationProducts.sortOrder,
      });
    if (!product) return { ok: false, error: 'PRODUCT_NOT_FOUND' };
    await tx.insert(adminAuditLogs).values({
      actor: session.adminId,
      action: 'pg_recommendation.product_delete',
      entityType: 'pg_recommendation_product',
      entityId: productId,
      payloadJson: { before: product, after: {} },
    });
    return { ok: true };
  });
  if (result.ok) revalidate();
  return result;
}

/** 한 업종에 속한 판매 상품을 통째로 정한다. 목록에 든 상품은 이 업종으로 옮기고, 빠진 상품은 미연결로 돌린다. */
export async function setPgRecommendationGroupProductsAction(db: DB, input: z.input<typeof GroupProductsInput>): Promise<Result> {
  const session = await requireAdminPermission('recommendation.edit');
  const parsed = GroupProductsInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: 'INVALID_INPUT' };
  const { groupId } = parsed.data;
  const productIds = [...new Set(parsed.data.productIds)];
  const result: Result = await db.transaction(async (tx: DB) => {
    await lockEligibilityCatalog(tx);
    const [group] = await tx.select({ id: pgRecommendationGroups.id }).from(pgRecommendationGroups).where(eq(pgRecommendationGroups.id, groupId)).for('update');
    if (!group) return { ok: false, error: 'GROUP_NOT_FOUND' };
    const found: { id: string; groupId: string | null }[] = productIds.length
      ? await tx
          .select({ id: pgRecommendationProducts.id, groupId: pgRecommendationProducts.groupId })
          .from(pgRecommendationProducts)
          .where(inArray(pgRecommendationProducts.id, productIds))
          .orderBy(pgRecommendationProducts.id)
          .for('update')
      : [];
    if (found.length !== productIds.length) return { ok: false, error: 'PRODUCT_NOT_FOUND' };
    const before: { id: string }[] = await tx
      .select({ id: pgRecommendationProducts.id })
      .from(pgRecommendationProducts)
      .where(eq(pgRecommendationProducts.groupId, groupId));
    // 다른 업종에서 옮겨 온 상품의 이전 업종. 옮겨 간 쪽 업종에는 기록이 따로 남지 않으므로 여기에 적는다.
    const added = found.filter((row) => row.groupId !== groupId);
    const requested = new Set(productIds);
    const removed = before.filter((row) => !requested.has(row.id));
    const changed = [...added, ...removed].map((p) => p.id);
    if (
      changed.length &&
      (await hasEligibilityReferences(tx, {
        products: changed,
        industries: [groupId, ...added.map((p) => p.groupId)],
      }))
    )
      return { ok: false, error: 'ELIGIBILITY_IN_USE' };
    const movedFrom = Object.fromEntries(
      added.filter((row) => row.groupId).map((row) => [row.id, row.groupId]),
    );
    await tx.update(pgRecommendationProducts).set({ groupId: null, updatedAt: new Date() }).where(
      productIds.length
        ? and(eq(pgRecommendationProducts.groupId, groupId), notInArray(pgRecommendationProducts.id, productIds))
        : eq(pgRecommendationProducts.groupId, groupId),
    );
    if (productIds.length) await tx.update(pgRecommendationProducts).set({ groupId, updatedAt: new Date() }).where(inArray(pgRecommendationProducts.id, productIds));
    await tx.insert(adminAuditLogs).values({
      actor: session.adminId,
      action: 'pg_recommendation.group_products_save',
      entityType: 'pg_recommendation_group',
      entityId: groupId,
      payloadJson: { before: { productIds: before.map((row: { id: string }) => row.id).sort(), movedFrom }, after: { productIds: [...productIds].sort() } },
    });
    return { ok: true };
  });
  if (result.ok) revalidate();
  return result;
}

// 이름을 다듬지 않는다 — 저장된 분류와 글자 그대로 비교해야 하므로 trim·정규화 변환이 없다.
const CategoryOrderInput = z.object({
  categories: z.array(z.string().min(1).max(100)).min(1).max(200),
}).strict();

const isUndefinedTable = (error: unknown) =>
  (error as { code?: unknown } | null)?.code === '42P01' || (error as { cause?: { code?: unknown } } | null)?.cause?.code === '42P01';

/**
 * 판매 상품 분류의 순서를 통째로 저장한다. 보낸 분류가 지금 상품이 쓰는 분류와 글자까지 같아야 한다.
 * 테이블은 메인 앱이 만든다 — 아직 없으면 CATEGORY_ORDER_TABLE_MISSING.
 */
export async function savePgRecommendationProductCategoryOrderAction(db: DB, input: z.input<typeof CategoryOrderInput>): Promise<Result> {
  const session = await requireAdminPermission('recommendation.edit');
  const parsed = CategoryOrderInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: 'INVALID_INPUT' };
  const submitted = parsed.data.categories;
  if (new Set(submitted).size !== submitted.length) return { ok: false, error: 'INVALID_INPUT' };
  try {
    const result: Result = await db.transaction(async (tx: DB) => {
      // 동시에 저장하는 두 관리자를 한 줄로 세운다.
      await tx.execute(sql`LOCK TABLE pg_recommendation_product_category_order IN SHARE ROW EXCLUSIVE MODE`);
      const rows: { category: string }[] = await tx.selectDistinct({ category: pgRecommendationProducts.category }).from(pgRecommendationProducts);
      const current = new Set(rows.map(row => row.category));
      if (current.size !== submitted.length || submitted.some(category => !current.has(category))) return { ok: false, error: 'CATEGORIES_CHANGED' };
      const before: { category: string }[] = await tx.select({ category: pgRecommendationProductCategoryOrder.category })
        .from(pgRecommendationProductCategoryOrder)
        .orderBy(asc(pgRecommendationProductCategoryOrder.sortOrder), asc(pgRecommendationProductCategoryOrder.category));
      await tx.delete(pgRecommendationProductCategoryOrder);
      await tx.insert(pgRecommendationProductCategoryOrder).values(submitted.map((category, sortOrder) => ({ category, sortOrder })));
      await tx.insert(adminAuditLogs).values({
        actor: session.adminId,
        action: 'pg_recommendation.product_category_order_save',
        entityType: 'pg_recommendation_product_category_order',
        entityId: '00000000-0000-4000-8000-000000000000',
        payloadJson: { before: { categories: before.map(row => row.category) }, after: { categories: submitted } },
      });
      return { ok: true };
    });
    if (result.ok) revalidate();
    return result;
  } catch (error) {
    if (isUndefinedTable(error)) return { ok: false, error: 'CATEGORY_ORDER_TABLE_MISSING' };
    throw error;
  }
}
