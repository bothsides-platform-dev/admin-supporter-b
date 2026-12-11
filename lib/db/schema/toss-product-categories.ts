import { sql } from 'drizzle-orm';
import { boolean, date, integer, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

// 토스페이먼츠 상품 분류를 바탕으로 우리가 다듬어 가는 상품 분류. 이 콘솔의 `토스 상품 분류` 화면이 추가·수정·삭제한다.
// 구매사 화면·PG 추천·판매 상품(pg_recommendation_products)은 이 테이블을 읽지 않는다.
// raw·source·captured_on 은 토스에서 받은 행의 원본과 출처라 이 콘솔은 쓰지 않는다(콘솔에서 더한 행은 비어 있다).
// 테이블 소유권은 구매사 저장소(bidit)에 있다 — scripts/migrations/20261210-toss-product-categories.sql 과 같은 모양을 유지한다.
export const tossProductCategories = pgTable('toss_product_categories', {
  id: uuid('id').primaryKey().defaultRandom(),
  code: text('code').notNull().unique(),
  sortOrder: integer('sort_order').notNull(),
  fullName: text('full_name').notNull(),
  originName: text('origin_name').notNull(),
  groupCode: text('group_code').notNull(),
  groupName: text('group_name').notNull(),
  keywords: text('keywords').array().notNull().default(sql`'{}'::text[]`),
  description: text('description'),
  disclaimer: text('disclaimer'),
  cautionCode: text('caution_code'),
  cautionName: text('caution_name'),
  shapeCode: text('shape_code'),
  shapeName: text('shape_name'),
  wirelessCode: text('wireless_code'),
  wirelessName: text('wireless_name'),
  liquidityCode: text('liquidity_code'),
  liquidityName: text('liquidity_name'),
  isLiquidity: boolean('is_liquidity').notNull(),
  raw: jsonb('raw'),
  source: text('source'),
  capturedOn: date('captured_on'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
