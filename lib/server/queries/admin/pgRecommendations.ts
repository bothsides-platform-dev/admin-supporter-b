import { asc, eq } from 'drizzle-orm';
import { pgRecommendationGroups, pgRecommendationMembers, pgRecommendationProducts, workspaces } from '@/lib/db/schema';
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
