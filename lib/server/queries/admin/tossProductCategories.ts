import { asc } from 'drizzle-orm';
import { tossProductCategories } from '@/lib/db/schema';
import { actionDb } from '@/lib/server/actions/auth/_shared';
import type { TossProductCategoryRow } from '@/lib/toss-product-categories';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DB = any;

// drizzle 은 쿼리 오류를 감싸므로 Postgres 코드는 cause 에도 본다. 42P01 = 테이블 없음.
const isUndefinedTable = (error: unknown) =>
  (error as { code?: unknown } | null)?.code === '42P01' || (error as { cause?: { code?: unknown } } | null)?.cause?.code === '42P01';

/** 테이블은 메인 앱이 만든다. 운영에 DDL 을 적용하기 전에 이 콘솔이 먼저 배포되면 `missing` 으로 안내한다. */
export type TossProductCategoryList = { status: 'ready'; rows: TossProductCategoryRow[] } | { status: 'missing' };

export const TOSS_PRODUCT_CATEGORY_FIELDS = {
  id: tossProductCategories.id,
  code: tossProductCategories.code,
  sortOrder: tossProductCategories.sortOrder,
  fullName: tossProductCategories.fullName,
  originName: tossProductCategories.originName,
  groupCode: tossProductCategories.groupCode,
  groupName: tossProductCategories.groupName,
  keywords: tossProductCategories.keywords,
  description: tossProductCategories.description,
  disclaimer: tossProductCategories.disclaimer,
  cautionCode: tossProductCategories.cautionCode,
  cautionName: tossProductCategories.cautionName,
  shapeCode: tossProductCategories.shapeCode,
  shapeName: tossProductCategories.shapeName,
  wirelessCode: tossProductCategories.wirelessCode,
  wirelessName: tossProductCategories.wirelessName,
  liquidityCode: tossProductCategories.liquidityCode,
  liquidityName: tossProductCategories.liquidityName,
  isLiquidity: tossProductCategories.isLiquidity,
  raw: tossProductCategories.raw,
  source: tossProductCategories.source,
  capturedOn: tossProductCategories.capturedOn,
};

/** 토스 상품 분류 전부 — 표시 순서, 코드 순. */
export async function listTossProductCategories(db: DB = actionDb()): Promise<TossProductCategoryList> {
  try {
    const rows: TossProductCategoryRow[] = await db.select(TOSS_PRODUCT_CATEGORY_FIELDS).from(tossProductCategories)
      .orderBy(asc(tossProductCategories.sortOrder), asc(tossProductCategories.code));
    return { status: 'ready', rows };
  } catch (error) {
    if (isUndefinedTable(error)) return { status: 'missing' };
    throw error;
  }
}
