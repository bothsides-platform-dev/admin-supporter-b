import { index, integer, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { workspaces } from './workspaces';

// 운영자가 관리하는 업종별 추천 규칙. PG 프로필의 자기소개(service_scope)와 분리한다.
export const pgRecommendationGroups = pgTable('pg_recommendation_groups', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull().unique(),
  mccCode: text('mcc_code').unique(),
  mccVersion: text('mcc_version'),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().default(sql`now()`),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().default(sql`now()`),
});

export const pgRecommendationMembers = pgTable(
  'pg_recommendation_members',
  {
    groupId: uuid('group_id').notNull().references(() => pgRecommendationGroups.id, { onDelete: 'cascade' }),
    pgWsId: uuid('pg_ws_id').primaryKey().references(() => workspaces.id, { onDelete: 'cascade' }),
  },
  (table) => [index('pg_recommendation_members_group_idx').on(table.groupId)],
);

// 구매사가 견적 작성에서 고르는 판매 상품. 상품을 고르면 연결 업종(group_id)이 PG 추천의 업종이 된다.
// 미연결 상품은 상품 이름이 직접 입력 업종이 되어 기본 추천 PG 로 간다. 업종 삭제는 연결만 끊는다.
// 테이블 소유권은 구매사 저장소(bidit)에 있다 — scripts/migrations/20261204-product-catalog.sql 과 같은 모양을 유지한다.
export const pgRecommendationProducts = pgTable(
  'pg_recommendation_products',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull().unique(),
    category: text('category').notNull(),
    examples: text('examples').notNull().default(''),
    keywords: text('keywords').array().notNull().default(sql`'{}'::text[]`),
    groupId: uuid('group_id').references(() => pgRecommendationGroups.id, { onDelete: 'set null' }),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().default(sql`now()`),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().default(sql`now()`),
  },
  (table) => [index('pg_recommendation_products_group_idx').on(table.groupId)],
);

// 관리자 콘솔이 정한 판매 상품 분류의 순서. 분류는 pg_recommendation_products.category 의 글자 그대로이고 이 테이블은 순서만 담는다.
// 저장하지 않은 분류는 저장한 분류 뒤에 상품 표시 순서에서 처음 나오는 순서로 놓인다.
// 테이블 소유권은 구매사 저장소(bidit)에 있다 — scripts/migrations/20261211-product-category-order.sql 과 같은 모양을 유지한다.
export const pgRecommendationProductCategoryOrder = pgTable('pg_recommendation_product_category_order', {
  category: text('category').primaryKey(),
  sortOrder: integer('sort_order').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().default(sql`now()`),
});
