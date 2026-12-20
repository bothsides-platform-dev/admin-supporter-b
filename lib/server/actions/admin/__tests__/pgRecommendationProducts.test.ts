import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ denied: false, revalidatePath: vi.fn() }));
vi.mock('@/lib/auth/admin-session', () => ({
  requireAdminPermission: () => mocks.denied
    ? Promise.reject(new Error('UNAUTHENTICATED'))
    : Promise.resolve({ adminId: 'ops@example.com', role: 'operator' }),
}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));

import { deletePgRecommendationProductAction, savePgRecommendationProductAction, savePgRecommendationProductCategoryOrderAction, setPgRecommendationGroupProductsAction } from '../pgRecommendationProducts';
import { listPgRecommendationProductCategoryOrder, listPgRecommendationProducts } from '@/lib/server/queries/admin/pgRecommendations';

let client: PGlite;
let db: ReturnType<typeof drizzle>;
const FOOD = '10000000-0000-4000-8000-000000000001';
const BOOK = '10000000-0000-4000-8000-000000000002';
const MISSING = '10000000-0000-4000-8000-000000000099';
const input = { name: '신선식품', category: '식품·음료', examples: '과일, 채소', keywords: ['농산물'], groupId: FOOD, sortOrder: 0 };

beforeEach(async () => {
  mocks.denied = false;
  mocks.revalidatePath.mockReset();
  client = new PGlite();
  // 구매사 저장소 scripts/migrations/20261204-product-catalog.sql 과 같은 모양.
  await client.exec(`
    CREATE TABLE pg_recommendation_groups (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL UNIQUE, sort_order integer NOT NULL DEFAULT 0,
      mcc_code text UNIQUE, mcc_version text,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE pg_recommendation_products (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL UNIQUE, category text NOT NULL,
      examples text NOT NULL DEFAULT '', keywords text[] NOT NULL DEFAULT '{}'::text[],
      group_id uuid REFERENCES pg_recommendation_groups(id) ON DELETE SET NULL, sort_order integer NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE pg_recommendation_product_category_order (
      category text PRIMARY KEY NOT NULL, sort_order integer NOT NULL, updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE pg_eligibility_policies (published jsonb NOT NULL);
    CREATE TABLE admin_audit_logs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor text NOT NULL, action text NOT NULL,
      entity_type text NOT NULL, entity_id uuid NOT NULL, payload_json jsonb,
      occurred_at timestamptz NOT NULL DEFAULT now()
    );
    INSERT INTO pg_recommendation_groups (id, name) VALUES ('${FOOD}', '식료품'), ('${BOOK}', '서적');
  `);
  db = drizzle(client);
});
const audits = async () => (await client.query<{ action: string; entity_type: string; payload_json: unknown }>('SELECT action, entity_type, payload_json FROM admin_audit_logs ORDER BY occurred_at, action')).rows;

describe('판매 상품 관리', () => {
  it('입점 정책 테이블 생성 전에도 상품을 등록하고 이름과 업종을 바꾸고 삭제한다', async () => {
    await client.exec('DROP TABLE pg_eligibility_policies');
    const saved = await savePgRecommendationProductAction(db, input);
    if (!saved.ok) throw Error(saved.error);
    const { id } = saved;
    expect(await savePgRecommendationProductAction(db, { ...input, id, name: '채소' })).toEqual({ ok: true, id });
    expect(await setPgRecommendationGroupProductsAction(db, { groupId: BOOK, productIds: [id] })).toEqual({ ok: true });
    expect(await deletePgRecommendationProductAction(db, id)).toEqual({ ok: true });
    expect(await audits()).toHaveLength(4);
  });

  it('정책 테이블이 존재하지만 게시 정보를 읽을 수 없으면 상품 변경을 취소한다', async () => {
    const saved = await savePgRecommendationProductAction(db, input);
    if (!saved.ok) throw Error(saved.error);
    await client.exec('ALTER TABLE pg_eligibility_policies RENAME COLUMN published TO unavailable');
    await expect(deletePgRecommendationProductAction(db, saved.id)).rejects.toThrow();
    expect(await listPgRecommendationProducts(db)).toMatchObject([{ id: saved.id }]);
    expect(await audits()).toHaveLength(1);
  });

  it('적용 중인 규칙이나 예약된 보기가 사용하는 상품은 이름 변경과 삭제를 막는다', async () => {
    const saved = await savePgRecommendationProductAction(db, input);
    if (!saved.ok) throw Error(saved.error);
    const id = saved.id;
    const rejected = { ok: false, error: 'ELIGIBILITY_IN_USE' };
    for (const rule of [
      { target: 'product', targetId: id, starts: '2020-01-01' },
      { target: 'question', starts: '2099-01-01', question: { choices: [{ productId: id }] } },
    ]) {
      await client.query('INSERT INTO pg_eligibility_policies VALUES ($1::jsonb)', [JSON.stringify([rule])]);
      expect(await savePgRecommendationProductAction(db, { ...input, id, name: '채팅' })).toEqual(rejected);
      expect(await deletePgRecommendationProductAction(db, id)).toEqual(rejected);
      expect(await savePgRecommendationProductAction(db, { ...input, id, groupId: BOOK })).toEqual(rejected);
      expect(await setPgRecommendationGroupProductsAction(db, { groupId: FOOD, productIds: [] })).toEqual(
        rejected,
      );
      expect(await setPgRecommendationGroupProductsAction(db, { groupId: BOOK, productIds: [id] })).toEqual(
        rejected,
      );
      await client.exec('TRUNCATE pg_eligibility_policies');
    }
    expect(await audits()).toHaveLength(1);
    await client.query('INSERT INTO pg_eligibility_policies VALUES ($1::jsonb)', [JSON.stringify([{ target: 'product', targetId: id, ends: '2020-01-01' }])]);
    expect(await deletePgRecommendationProductAction(db, id)).toEqual({ok:true});
  });
  it('상품을 만들고 고치며 공백·중복 검색어를 정리하고 감사를 남긴다', async () => {
    const created = await savePgRecommendationProductAction(db, { ...input, name: '  신선   식품 ', keywords: [' 농산물 ', '농산물', '과일'] });
    expect(created).toMatchObject({ ok: true });
    const id = (created as { id: string }).id;
    expect(await listPgRecommendationProducts(db)).toEqual([{ id, name: '신선 식품', category: '식품·음료', examples: '과일, 채소', keywords: ['농산물', '과일'], groupId: FOOD, sortOrder: 0 }]);
    expect(await savePgRecommendationProductAction(db, { ...input, id, name: '도서', category: '도서·문구', keywords: [], groupId: null, sortOrder: 3 })).toEqual({ ok: true, id });
    expect(await listPgRecommendationProducts(db)).toEqual([{ id, name: '도서', category: '도서·문구', examples: '과일, 채소', keywords: [], groupId: null, sortOrder: 3 }]);
    expect((await audits()).map((row) => [row.action, row.entity_type])).toEqual([
      ['pg_recommendation.product_save', 'pg_recommendation_product'], ['pg_recommendation.product_save', 'pg_recommendation_product'],
    ]);
    expect((await audits())[1].payload_json).toMatchObject({ before: { name: '신선 식품', groupId: FOOD }, after: { name: '도서', groupId: null } });
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/pg-recommendations', 'layout');
  });

  it('제한 업종에 들어오고 나가는 상품만 단건과 일괄 편집에서 보호한다', async () => {
    const saved = await savePgRecommendationProductAction(db, input);
    if (!saved.ok) throw Error(saved.error);
    const id = saved.id;
    const other = await savePgRecommendationProductAction(db, { ...input, name: '잡지', groupId: BOOK });
    if (!other.ok) throw Error(other.error);
    await client.query('INSERT INTO pg_eligibility_policies VALUES ($1::jsonb)', [
      JSON.stringify([{ target: 'industry', targetId: FOOD, starts: '2099-01-01' }]),
    ]);
    const blocked = { ok: false, error: 'ELIGIBILITY_IN_USE' };
    expect(await savePgRecommendationProductAction(db, { ...input, id, groupId: null })).toEqual(blocked);
    expect(await savePgRecommendationProductAction(db, { ...input, id: other.id, name: '잡지' })).toEqual(
      blocked,
    );
    expect(await savePgRecommendationProductAction(db, { ...input, name: '반찬' })).toEqual(blocked);
    expect(await deletePgRecommendationProductAction(db, id)).toEqual(blocked);
    expect(
      await setPgRecommendationGroupProductsAction(db, { groupId: FOOD, productIds: [other.id] }),
    ).toEqual(blocked);
    expect(
      await setPgRecommendationGroupProductsAction(db, { groupId: BOOK, productIds: [id, other.id] }),
    ).toEqual(blocked);
    expect(await audits()).toHaveLength(2);
    expect(await setPgRecommendationGroupProductsAction(db, { groupId: FOOD, productIds: [id] })).toEqual({
      ok: true,
    });
    expect(await savePgRecommendationProductAction(db, { ...input, id, sortOrder: 9 })).toEqual({
      ok: true,
      id,
    });
    expect(await deletePgRecommendationProductAction(db, other.id)).toEqual({ ok: true });
    expect(await listPgRecommendationProducts(db)).toMatchObject([{ id, groupId: FOOD, sortOrder: 9 }]);
  });

  it('구매사 앱이 이름을 다시 대응시키는 정규화로 중복을 막는다', async () => {
    await savePgRecommendationProductAction(db, { ...input, name: 'Pet Care' });
    expect(await savePgRecommendationProductAction(db, { ...input, name: ' pet   care ' })).toEqual({ ok: false, error: 'DUPLICATE_PRODUCT_NAME' });
    // 구매사 앱은 띄어쓰기·문장부호·전각 문자도 무시하고 대응시킨다.
    for (const name of ['PetCare', 'pet·care', 'ｐｅｔ-ｃａｒｅ'])
      expect(await savePgRecommendationProductAction(db, { ...input, name }), name).toEqual({ ok: false, error: 'DUPLICATE_PRODUCT_NAME' });
    // 자기 자신의 이름은 그대로 저장할 수 있다.
    const [{ id }] = await listPgRecommendationProducts(db);
    expect(await savePgRecommendationProductAction(db, { ...input, id, name: 'PET care' })).toEqual({ ok: true, id });
  });

  it.each([
    [{ name: ' ' }], [{ name: '가'.repeat(101) }], [{ category: '' }], [{ examples: '가'.repeat(201) }],
    [{ keywords: [' '] }], [{ keywords: Array.from({ length: 31 }, (_, i) => `k${i}`) }], [{ sortOrder: -1 }], [{ sortOrder: 1.5 }], [{ groupId: 'x' }],
  ])('잘못된 입력을 거부한다: %j', async (patch) => {
    expect(await savePgRecommendationProductAction(db, { ...input, ...patch } as typeof input)).toEqual({ ok: false, error: 'INVALID_INPUT' });
    expect(await listPgRecommendationProducts(db)).toEqual([]);
  });

  it('없는 업종·없는 상품은 저장하지 않는다', async () => {
    expect(await savePgRecommendationProductAction(db, { ...input, groupId: MISSING })).toEqual({ ok: false, error: 'GROUP_NOT_FOUND' });
    expect(await savePgRecommendationProductAction(db, { ...input, id: MISSING })).toEqual({ ok: false, error: 'PRODUCT_NOT_FOUND' });
    expect(await deletePgRecommendationProductAction(db, MISSING)).toEqual({ ok: false, error: 'PRODUCT_NOT_FOUND' });
    expect(await audits()).toEqual([]);
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('상품을 삭제하고 감사를 남긴다', async () => {
    const created = await savePgRecommendationProductAction(db, input) as { id: string };
    expect(await deletePgRecommendationProductAction(db, created.id)).toEqual({ ok: true });
    expect(await listPgRecommendationProducts(db)).toEqual([]);
    expect((await audits()).at(-1)).toMatchObject({ action: 'pg_recommendation.product_delete', payload_json: { before: { name: '신선식품', category: '식품·음료', examples: '과일, 채소', keywords: ['농산물'], groupId: FOOD, sortOrder: 0 } } });
  });

  it('업종의 소속 상품을 통째로 정한다 — 넣은 상품은 옮기고 뺀 상품은 미연결로 돌린다', async () => {
    const ids = await Promise.all(['신선식품', '가공식품', '도서', '상품권'].map(async (name, index) =>
      ((await savePgRecommendationProductAction(db, { ...input, name, groupId: index === 2 ? BOOK : index === 3 ? null : FOOD })) as { id: string }).id));
    expect(await setPgRecommendationGroupProductsAction(db, { groupId: FOOD, productIds: [ids[0], ids[2], ids[2], ids[3]] })).toEqual({ ok: true });
    const links = Object.fromEntries((await listPgRecommendationProducts(db)).map((row) => [row.name, row.groupId]));
    expect(links).toEqual({ 신선식품: FOOD, 가공식품: null, 도서: FOOD, 상품권: FOOD });
    // movedFrom 에는 다른 업종에서 옮겨 온 상품만 남는다 — 이미 있던 상품과 미연결이던 상품은 넣지 않는다.
    // PGlite can assign the same timestamp to consecutive transactions.
    expect((await audits()).find((row) => row.action === 'pg_recommendation.group_products_save')).toEqual({
      action: 'pg_recommendation.group_products_save', entity_type: 'pg_recommendation_group',
      payload_json: { before: { productIds: [ids[0], ids[1]].sort(), movedFrom: { [ids[2]]: BOOK } }, after: { productIds: [ids[0], ids[2], ids[3]].sort() } },
    });
    expect(await setPgRecommendationGroupProductsAction(db, { groupId: FOOD, productIds: [] })).toEqual({ ok: true });
    expect((await listPgRecommendationProducts(db)).every((row) => row.groupId === null)).toBe(true);
  });

  it('없는 업종이나 없는 상품이 섞이면 아무것도 바꾸지 않는다', async () => {
    const { id } = await savePgRecommendationProductAction(db, input) as { id: string };
    expect(await setPgRecommendationGroupProductsAction(db, { groupId: MISSING, productIds: [id] })).toEqual({ ok: false, error: 'GROUP_NOT_FOUND' });
    expect(await setPgRecommendationGroupProductsAction(db, { groupId: BOOK, productIds: [id, MISSING] })).toEqual({ ok: false, error: 'PRODUCT_NOT_FOUND' });
    expect((await listPgRecommendationProducts(db))[0].groupId).toBe(FOOD);
  });

  it('업종을 지우면 상품은 남고 연결만 끊긴다', async () => {
    await savePgRecommendationProductAction(db, input);
    await client.exec(`DELETE FROM pg_recommendation_groups WHERE id = '${FOOD}'`);
    expect(await listPgRecommendationProducts(db)).toMatchObject([{ name: '신선식품', groupId: null }]);
  });

  it('권한이 없으면 어떤 쓰기도 하지 않는다', async () => {
    mocks.denied = true;
    await expect(savePgRecommendationProductAction(db, input)).rejects.toThrow('UNAUTHENTICATED');
    await expect(deletePgRecommendationProductAction(db, MISSING)).rejects.toThrow('UNAUTHENTICATED');
    await expect(setPgRecommendationGroupProductsAction(db, { groupId: FOOD, productIds: [] })).rejects.toThrow('UNAUTHENTICATED');
    expect(await listPgRecommendationProducts(db)).toEqual([]);
  });
});

describe('판매 상품 분류 순서', () => {
  const seed = async () => {
    for (const [name, category, sortOrder] of [['신선식품', '식품·음료', 0], ['도서', '도서·문구', 1], ['상품권', '상품권', 2], ['가공식품', '식품·음료', 3]] as const)
      await savePgRecommendationProductAction(db, { ...input, name, category, groupId: null, sortOrder });
  };
  const orderRows = async () => (await client.query<{ category: string; sort_order: number }>('SELECT category, sort_order FROM pg_recommendation_product_category_order ORDER BY sort_order')).rows;
  const orderAudits = async () => (await audits()).filter((row) => row.action === 'pg_recommendation.product_category_order_save');
  const ENTITY = '00000000-0000-4000-8000-000000000000';

  it('순서를 저장하고 이전·이후 순서를 감사에 남긴다', async () => {
    await seed();
    expect(await listPgRecommendationProductCategoryOrder(db)).toEqual({ status: 'ready', categories: [] });
    mocks.revalidatePath.mockClear();
    expect(await savePgRecommendationProductCategoryOrderAction(db, { categories: ['상품권', '식품·음료', '도서·문구'] })).toEqual({ ok: true });
    expect(await orderRows()).toEqual([{ category: '상품권', sort_order: 0 }, { category: '식품·음료', sort_order: 1 }, { category: '도서·문구', sort_order: 2 }]);
    expect(await listPgRecommendationProductCategoryOrder(db)).toEqual({ status: 'ready', categories: ['상품권', '식품·음료', '도서·문구'] });
    expect((await orderAudits())).toEqual([{
      action: 'pg_recommendation.product_category_order_save', entity_type: 'pg_recommendation_product_category_order',
      payload_json: { before: { categories: [] }, after: { categories: ['상품권', '식품·음료', '도서·문구'] } },
    }]);
    expect((await client.query<{ entity_id: string }>(`SELECT entity_id FROM admin_audit_logs WHERE action = 'pg_recommendation.product_category_order_save'`)).rows[0].entity_id).toBe(ENTITY);
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/pg-recommendations', 'layout');
  });

  it('다시 저장하면 행을 바꾸고 이전 순서를 before 로 남긴다', async () => {
    await seed();
    await savePgRecommendationProductCategoryOrderAction(db, { categories: ['상품권', '식품·음료', '도서·문구'] });
    expect(await savePgRecommendationProductCategoryOrderAction(db, { categories: ['도서·문구', '상품권', '식품·음료'] })).toEqual({ ok: true });
    expect((await orderRows()).map((row) => row.category)).toEqual(['도서·문구', '상품권', '식품·음료']);
    expect((await orderAudits()).at(-1)?.payload_json).toEqual({
      before: { categories: ['상품권', '식품·음료', '도서·문구'] }, after: { categories: ['도서·문구', '상품권', '식품·음료'] },
    });
  });

  it.each([
    ['분류가 빠지면', ['상품권', '식품·음료']],
    ['모르는 분류가 끼면', ['상품권', '식품·음료', '도서·문구', '없는 분류']],
    ['앞뒤 공백만 달라도(다듬지 않는다)', ['상품권', '식품·음료', ' 도서·문구']],
  ])('%s CATEGORIES_CHANGED 이고 아무것도 쓰지 않는다', async (_label, categories) => {
    await seed();
    mocks.revalidatePath.mockClear();
    expect(await savePgRecommendationProductCategoryOrderAction(db, { categories })).toEqual({ ok: false, error: 'CATEGORIES_CHANGED' });
    expect(await orderRows()).toEqual([]);
    expect(await orderAudits()).toEqual([]);
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('같은 분류 이름이 두 번 오면 거부한다', async () => {
    await seed();
    expect(await savePgRecommendationProductCategoryOrderAction(db, { categories: ['상품권', '상품권', '식품·음료', '도서·문구'] })).toEqual({ ok: false, error: 'INVALID_INPUT' });
    expect(await orderRows()).toEqual([]);
  });

  it('권한이 없으면 아무것도 쓰지 않는다', async () => {
    await seed();
    mocks.denied = true;
    await expect(savePgRecommendationProductCategoryOrderAction(db, { categories: ['상품권', '식품·음료', '도서·문구'] })).rejects.toThrow('UNAUTHENTICATED');
    expect(await orderRows()).toEqual([]);
    expect(await orderAudits()).toEqual([]);
  });

  it('테이블이 없으면 안내 코드로 끝내고 조회는 missing 을 돌려준다', async () => {
    await seed();
    await client.exec('DROP TABLE pg_recommendation_product_category_order');
    expect(await savePgRecommendationProductCategoryOrderAction(db, { categories: ['상품권', '식품·음료', '도서·문구'] })).toEqual({ ok: false, error: 'CATEGORY_ORDER_TABLE_MISSING' });
    expect(await listPgRecommendationProductCategoryOrder(db)).toEqual({ status: 'missing' });
    expect(await orderAudits()).toEqual([]);
  });
});
