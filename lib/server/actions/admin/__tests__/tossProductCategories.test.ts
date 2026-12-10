import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ denied: false, revalidatePath: vi.fn() }));
vi.mock('@/lib/auth/admin-session', () => ({
  requireAdminPermission: () => mocks.denied
    ? Promise.reject(new Error('UNAUTHENTICATED'))
    : Promise.resolve({ adminId: 'ops@example.com', role: 'finance' }),
}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));

import { deleteTossProductCategoryAction, saveTossProductCategoryAction } from '../tossProductCategories';
import { listTossProductCategories } from '@/lib/server/queries/admin/tossProductCategories';
import { changedFromToss, type TossProductCategoryRow } from '@/lib/toss-product-categories';

// 구매사 저장소 scripts/migrations/20261210-toss-product-categories.sql 의 CREATE TABLE 을 그대로 옮긴 것.
const TOSS_PRODUCT_CATEGORIES_DDL = `
CREATE TABLE IF NOT EXISTS "toss_product_categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"sort_order" integer NOT NULL,
	"full_name" text NOT NULL,
	"origin_name" text NOT NULL,
	"group_code" text NOT NULL,
	"group_name" text NOT NULL,
	"keywords" text[] DEFAULT '{}'::text[] NOT NULL,
	"description" text,
	"disclaimer" text,
	"caution_code" text,
	"caution_name" text,
	"shape_code" text,
	"shape_name" text,
	"wireless_code" text,
	"wireless_name" text,
	"liquidity_code" text,
	"liquidity_name" text,
	"is_liquidity" boolean NOT NULL,
	"raw" jsonb,
	"source" text,
	"captured_on" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "toss_product_categories_code_unique" UNIQUE("code")
);`;

let client: PGlite;
let db: ReturnType<typeof drizzle>;

// 모두 지어낸 값이다 — 토스 분류 값이 아니다. 묶음 GRPA 에는 원본 글자가 `묶음 > 이름` 과 다른 행이 하나 있다.
const RAW_ONE = {
  code: 'GRPA-001', fullName: '가상 묶음 > 연습 물건', originName: '연습 물건',
  categoryDepth: [{ code: 'GRPA', name: '가상 묶음', level: 1 }, { code: 'GRPA-001', name: '연습 물건', level: 2 }],
  keywords: ['하나', '둘'], description: '', disclaimer: null,
  cautionLevel: { code: 'C_OK', name: '되는 것' }, liquidityProductType: null,
  shapeType: { code: 'S_ONE', name: '모양 하나' }, wirelessProductType: { code: 'W_ONE', name: '무선 하나' }, isLiquidity: false,
};
const RAW_TWO = {
  code: 'GRPA-007', fullName: '가상 묶음 > 원래는 다른 글자', originName: '두 번째 물건',
  categoryDepth: [{ code: 'GRPA', name: '가상 묶음', level: 1 }, { code: 'GRPA-007', name: '두 번째 물건', level: 2 }],
  keywords: [], description: '설명', disclaimer: '안내',
  cautionLevel: { code: 'C_NO', name: '안 되는 것' }, liquidityProductType: { code: 'L_ONE', name: '환금 하나' },
  shapeType: { code: 'S_TWO', name: '모양 둘' }, wirelessProductType: null, isLiquidity: true,
};
const ONE = '10000000-0000-4000-8000-000000000001';
const TWO = '10000000-0000-4000-8000-000000000002';
const MISSING = '10000000-0000-4000-8000-000000000099';

beforeEach(async () => {
  mocks.denied = false;
  mocks.revalidatePath.mockReset();
  client = new PGlite();
  await client.exec(TOSS_PRODUCT_CATEGORIES_DDL);
  await client.exec(`
    CREATE TABLE admin_audit_logs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor text NOT NULL, action text NOT NULL,
      entity_type text NOT NULL, entity_id uuid NOT NULL, payload_json jsonb,
      occurred_at timestamptz NOT NULL DEFAULT now()
    );
    INSERT INTO toss_product_categories (id, code, sort_order, full_name, origin_name, group_code, group_name, keywords,
      description, disclaimer, caution_code, caution_name, shape_code, shape_name, wireless_code, wireless_name,
      liquidity_code, liquidity_name, is_liquidity, raw, source, captured_on, created_at, updated_at) VALUES
      ('${ONE}', 'GRPA-001', 1, '가상 묶음 > 연습 물건', '연습 물건', 'GRPA', '가상 묶음', '{하나,둘}', NULL, NULL,
       'C_OK', '되는 것', 'S_ONE', '모양 하나', 'W_ONE', '무선 하나', NULL, NULL, false,
       '${JSON.stringify(RAW_ONE)}', 'https://example.test/seed', '2026-12-10', '2026-12-10T00:00:00Z', '2026-12-10T00:00:00Z'),
      ('${TWO}', 'GRPA-007', 2, '가상 묶음 > 원래는 다른 글자', '두 번째 물건', 'GRPA', '가상 묶음', '{}', '설명', '안내',
       'C_NO', '안 되는 것', 'S_TWO', '모양 둘', NULL, NULL, 'L_ONE', '환금 하나', true,
       '${JSON.stringify(RAW_TWO)}', 'https://example.test/seed', '2026-12-10', '2026-12-10T00:00:00Z', '2026-12-10T00:00:00Z');
  `);
  db = drizzle(client);
});

const audits = async () => (await client.query<{ action: string; entity_type: string; entity_id: string; payload_json: { before: Record<string, unknown>; after: Record<string, unknown> } }>(
  'SELECT action, entity_type, entity_id, payload_json FROM admin_audit_logs ORDER BY occurred_at, action')).rows;
const listed = async () => {
  const list = await listTossProductCategories(db);
  if (list.status !== 'ready') throw new Error('table missing');
  return list.rows;
};
const byId = async (id: string) => (await listed()).find((row) => row.id === id) as TossProductCategoryRow;
const provenance = async () => (await client.query('SELECT id, raw, source, captured_on::text AS captured_on, created_at FROM toss_product_categories ORDER BY sort_order')).rows;

const input = {
  originName: '새 물건', groupCode: 'GRPA', keywords: ['새 검색어'], description: '', disclaimer: '',
  cautionCode: 'C_OK', shapeCode: 'S_ONE', wirelessCode: null, liquidityCode: null, sortOrder: 3,
};

describe('토스 상품 분류 관리', () => {
  it('목록은 표시 순서대로 읽고, 토스 원본과 다른 칸이 없으면 바뀐 칸도 없다', async () => {
    const rows = await listed();
    expect(rows.map((row) => [row.code, row.sortOrder])).toEqual([['GRPA-001', 1], ['GRPA-007', 2]]);
    expect(rows[0]).toMatchObject({ capturedOn: '2026-12-10', source: 'https://example.test/seed', raw: RAW_ONE });
    expect(rows.map(changedFromToss)).toEqual([[], []]);
  });

  it('새 행은 묶음의 다음 번호를 받고, 전체 이름과 환금성 여부를 맞추며, 토스 원본 없이 감사를 남긴다', async () => {
    const created = await saveTossProductCategoryAction(db, { ...input, keywords: [' 새  검색어 ', '새 검색어', '둘째'], liquidityCode: 'L_ONE' });
    expect(created).toEqual({ ok: true, id: expect.any(String), code: 'GRPA-008' });
    const id = (created as { id: string }).id;
    expect(await byId(id)).toMatchObject({
      code: 'GRPA-008', fullName: '가상 묶음 > 새 물건', groupName: '가상 묶음', keywords: ['새 검색어', '둘째'],
      description: null, disclaimer: null, cautionName: '되는 것', shapeName: '모양 하나', wirelessCode: null, wirelessName: null,
      liquidityCode: 'L_ONE', liquidityName: '환금 하나', isLiquidity: true, raw: null, source: null, capturedOn: null,
    });
    expect(changedFromToss(await byId(id))).toBeNull();
    const [audit] = await audits();
    expect(audit).toMatchObject({ action: 'toss_product_category.save', entity_type: 'toss_product_category', entity_id: id });
    expect(audit.payload_json.before).toEqual({});
    expect(audit.payload_json.after).toMatchObject({ code: 'GRPA-008', originName: '새 물건', isLiquidity: true });
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/pg-recommendations/toss-categories');
  });

  it('토스 행을 고쳐도 원본·출처·코드는 그대로이고, 바뀐 칸을 보여준다', async () => {
    const before = await provenance();
    const saved = await saveTossProductCategoryAction(db, {
      id: ONE, originName: '연습 물건', groupCode: 'GRPA', keywords: ['하나', '둘', '셋'], description: '새 설명', disclaimer: '',
      cautionCode: 'C_NO', shapeCode: 'S_ONE', wirelessCode: 'W_ONE', liquidityCode: null, sortOrder: 1,
    });
    expect(saved).toEqual({ ok: true, id: ONE, code: 'GRPA-001' });
    expect(await provenance()).toEqual(before);
    const row = await byId(ONE);
    expect(row).toMatchObject({ keywords: ['하나', '둘', '셋'], description: '새 설명', cautionCode: 'C_NO', cautionName: '안 되는 것' });
    expect(changedFromToss(row)).toEqual(['검색어', '설명', '취급 구분']);
    const updated = (await client.query<{ later: boolean }>(`SELECT updated_at > created_at AS later FROM toss_product_categories WHERE id = '${ONE}'`)).rows;
    expect(updated).toEqual([{ later: true }]);
    const [audit] = await audits();
    expect(audit.payload_json.before).toMatchObject({ keywords: ['하나', '둘'], cautionCode: 'C_OK', description: null });
    expect(audit.payload_json.after).toMatchObject({ keywords: ['하나', '둘', '셋'], cautionCode: 'C_NO', description: '새 설명' });
  });

  it('전체 이름은 이름이나 묶음을 바꿀 때만 다시 만든다 — 원본 글자가 다른 행도 다른 칸만 고치면 그대로다', async () => {
    const same = { id: TWO, originName: '두 번째 물건', groupCode: 'GRPA', keywords: [], description: '설명', disclaimer: '안내',
      cautionCode: 'C_NO', shapeCode: 'S_TWO', wirelessCode: null, liquidityCode: 'L_ONE', sortOrder: 5 };
    await saveTossProductCategoryAction(db, same);
    expect(await byId(TWO)).toMatchObject({ sortOrder: 5, fullName: '가상 묶음 > 원래는 다른 글자' });
    await saveTossProductCategoryAction(db, { ...same, originName: '두 번째 물건 고침' });
    expect(await byId(TWO)).toMatchObject({ fullName: '가상 묶음 > 두 번째 물건 고침', code: 'GRPA-007' });
    expect(changedFromToss(await byId(TWO))).toEqual(['이름']);
  });

  it('새 묶음은 코드와 이름을 함께 받고, 있는 묶음 코드로는 만들지 않는다', async () => {
    const created = await saveTossProductCategoryAction(db, { ...input, groupCode: 'newg', newGroupName: '  새   묶음 ' });
    expect(created).toMatchObject({ ok: true, code: 'NEWG-001' });
    expect(await byId((created as { id: string }).id)).toMatchObject({ groupCode: 'NEWG', groupName: '새 묶음', fullName: '새 묶음 > 새 물건' });
    expect(await saveTossProductCategoryAction(db, { ...input, groupCode: 'GRPA', newGroupName: '겹친 묶음' })).toEqual({ ok: false, error: 'DUPLICATE_GROUP_CODE' });
    expect(await saveTossProductCategoryAction(db, { ...input, groupCode: 'NONE' })).toEqual({ ok: false, error: 'GROUP_NOT_FOUND' });
  });

  it('구분 값은 테이블에 있는 값만 고른다', async () => {
    expect(await saveTossProductCategoryAction(db, { ...input, cautionCode: 'C_MADE_UP' })).toEqual({ ok: false, error: 'INVALID_CHOICE' });
    expect(await saveTossProductCategoryAction(db, { ...input, wirelessCode: 'S_ONE' })).toEqual({ ok: false, error: 'INVALID_CHOICE' });
    expect((await listed())).toHaveLength(2);
    expect(await audits()).toEqual([]);
  });

  it('잘못된 입력·없는 행·권한 없음은 바꾸지 않는다', async () => {
    expect(await saveTossProductCategoryAction(db, { ...input, originName: '   ' })).toEqual({ ok: false, error: 'INVALID_INPUT' });
    expect(await saveTossProductCategoryAction(db, { ...input, groupCode: '그룹' })).toEqual({ ok: false, error: 'INVALID_INPUT' });
    expect(await saveTossProductCategoryAction(db, { ...input, sortOrder: -1 })).toEqual({ ok: false, error: 'INVALID_INPUT' });
    expect(await saveTossProductCategoryAction(db, { ...input, id: MISSING })).toEqual({ ok: false, error: 'CATEGORY_NOT_FOUND' });
    expect(await saveTossProductCategoryAction(db, { ...input, code: 'GRPA-100' } as typeof input)).toEqual({ ok: false, error: 'INVALID_INPUT' });
    mocks.denied = true;
    await expect(saveTossProductCategoryAction(db, input)).rejects.toThrow('UNAUTHENTICATED');
    await expect(deleteTossProductCategoryAction(db, ONE)).rejects.toThrow('UNAUTHENTICATED');
    expect(await listed()).toHaveLength(2);
    expect(await audits()).toEqual([]);
  });

  it('지우면 토스 원본과 출처까지 감사 로그에 남긴다', async () => {
    expect(await deleteTossProductCategoryAction(db, ONE)).toEqual({ ok: true });
    expect((await listed()).map((row) => row.code)).toEqual(['GRPA-007']);
    const [audit] = await audits();
    expect(audit).toMatchObject({ action: 'toss_product_category.delete', entity_type: 'toss_product_category', entity_id: ONE });
    expect(audit.payload_json.before).toMatchObject({ code: 'GRPA-001', raw: RAW_ONE, source: 'https://example.test/seed', capturedOn: '2026-12-10' });
    expect(await deleteTossProductCategoryAction(db, ONE)).toEqual({ ok: false, error: 'CATEGORY_NOT_FOUND' });
    expect(await deleteTossProductCategoryAction(db, 'not-a-uuid')).toEqual({ ok: false, error: 'INVALID_INPUT' });
  });

  it('테이블이 아직 없으면 목록은 missing 이다', async () => {
    await client.exec('DROP TABLE toss_product_categories');
    expect(await listTossProductCategories(db)).toEqual({ status: 'missing' });
  });
});
