import { asc, eq } from 'drizzle-orm';
import { pgRecommendationGroups, pgRecommendationMembers, pgRecommendationProductCategoryOrder, pgRecommendationProducts, workspaces } from '@/lib/db/schema';
import { actionDb } from '@/lib/server/actions/auth/_shared';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DB = any;

export type PgRecommendationGroupRow = {
  id: string;
  name: string;
  sortOrder: number;
  mccCode: string | null;
  mccVersion: string | null;
  pgWorkspaceIds: string[];
};

export async function listPgRecommendationGroups(
  db: DB = actionDb(),
): Promise<PgRecommendationGroupRow[]> {
  const groups = await db.select({
    id: pgRecommendationGroups.id,
    name: pgRecommendationGroups.name,
    sortOrder: pgRecommendationGroups.sortOrder,
    mccCode: pgRecommendationGroups.mccCode,
    mccVersion: pgRecommendationGroups.mccVersion,
  }).from(pgRecommendationGroups)
    .orderBy(asc(pgRecommendationGroups.sortOrder), asc(pgRecommendationGroups.name));

  const members = await db.select({
    groupId: pgRecommendationMembers.groupId,
    pgWsId: pgRecommendationMembers.pgWsId,
  }).from(pgRecommendationMembers)
    .innerJoin(workspaces, eq(pgRecommendationMembers.pgWsId, workspaces.id))
    .orderBy(asc(workspaces.name), asc(pgRecommendationMembers.pgWsId));

  const idsByGroup = new Map<string, string[]>();
  for (const member of members as { groupId: string; pgWsId: string }[]) {
    const ids = idsByGroup.get(member.groupId) ?? [];
    ids.push(member.pgWsId);
    idsByGroup.set(member.groupId, ids);
  }

  return (groups as Omit<PgRecommendationGroupRow, 'pgWorkspaceIds'>[]).map((group) => ({
    ...group,
    pgWorkspaceIds: idsByGroup.get(group.id) ?? [],
  }));
}

export type PgRecommendationProductRow = {
  id: string;
  name: string;
  category: string;
  examples: string;
  keywords: string[];
  groupId: string | null;
  sortOrder: number;
};

/** 판매 상품 전부 — 구매사 화면과 같은 순서(표시 순서, 이름). */
export async function listPgRecommendationProducts(db: DB = actionDb()): Promise<PgRecommendationProductRow[]> {
  return db.select({
    id: pgRecommendationProducts.id,
    name: pgRecommendationProducts.name,
    category: pgRecommendationProducts.category,
    examples: pgRecommendationProducts.examples,
    keywords: pgRecommendationProducts.keywords,
    groupId: pgRecommendationProducts.groupId,
    sortOrder: pgRecommendationProducts.sortOrder,
  }).from(pgRecommendationProducts)
    .orderBy(asc(pgRecommendationProducts.sortOrder), asc(pgRecommendationProducts.name));
}

// drizzle 은 쿼리 오류를 감싸므로 Postgres 코드는 cause 에도 본다. 42P01 = 테이블 없음.
const isUndefinedTable = (error: unknown) =>
  (error as { code?: unknown } | null)?.code === '42P01' || (error as { cause?: { code?: unknown } } | null)?.cause?.code === '42P01';

/** 테이블은 메인 앱이 만든다. DDL 적용 전에 이 콘솔이 먼저 배포되면 `missing` 으로 안내한다. */
export type PgRecommendationProductCategoryOrderList = { status: 'ready'; categories: string[] } | { status: 'missing' };

/** 관리자가 정한 판매 상품 분류 순서 — 저장한 순서, 분류 이름 순. */
export async function listPgRecommendationProductCategoryOrder(db: DB = actionDb()): Promise<PgRecommendationProductCategoryOrderList> {
  try {
    const rows: { category: string }[] = await db.select({ category: pgRecommendationProductCategoryOrder.category })
      .from(pgRecommendationProductCategoryOrder)
      .orderBy(asc(pgRecommendationProductCategoryOrder.sortOrder), asc(pgRecommendationProductCategoryOrder.category));
    return { status: 'ready', categories: rows.map(row => row.category) };
  } catch (error) {
    if (isUndefinedTable(error)) return { status: 'missing' };
    throw error;
  }
}
