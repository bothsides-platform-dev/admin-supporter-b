import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  denied: false,
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/auth/admin-session', () => ({
  requireAdminPermission: () => mocks.denied
    ? Promise.reject(new Error('UNAUTHENTICATED'))
    : Promise.resolve({ adminId: 'ops@example.com', role: 'operator' }),
}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));

import { savePgRecommendationGroupAction, deletePgRecommendationGroupAction, importMccIndustriesAction } from '../pgRecommendationGroups';

let client: PGlite;
let db: ReturnType<typeof drizzle>;
const GROUP_A = '10000000-0000-4000-8000-000000000001';
const GROUP_B = '10000000-0000-4000-8000-000000000002';
const PG_A = '20000000-0000-4000-8000-000000000001';
const PG_B = '20000000-0000-4000-8000-000000000002';
const BUYER = '20000000-0000-4000-8000-000000000003';
const PRODUCT = '30000000-0000-4000-8000-000000000001';

beforeEach(async () => {
  mocks.denied = false;
  mocks.revalidatePath.mockReset();
  client = new PGlite();
  await client.exec(`
    CREATE TABLE workspaces (id uuid PRIMARY KEY, type text NOT NULL, name text NOT NULL, status text NOT NULL);
    CREATE TABLE pg_recommendation_groups (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL UNIQUE, sort_order integer NOT NULL DEFAULT 0,
      mcc_code text UNIQUE, mcc_version text,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE pg_recommendation_members (
      pg_ws_id uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
      group_id uuid NOT NULL REFERENCES pg_recommendation_groups(id) ON DELETE CASCADE
    );
    CREATE TABLE pg_recommendation_products (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL UNIQUE, category text NOT NULL,
      examples text NOT NULL DEFAULT '', keywords text[] NOT NULL DEFAULT '{}'::text[],
      group_id uuid REFERENCES pg_recommendation_groups(id) ON DELETE SET NULL, sort_order integer NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE pg_eligibility_policies (published jsonb NOT NULL);
    CREATE TABLE admin_audit_logs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor text NOT NULL, action text NOT NULL,
      entity_type text NOT NULL, entity_id uuid NOT NULL, payload_json jsonb,
      occurred_at timestamptz NOT NULL DEFAULT now()
    );
    INSERT INTO workspaces VALUES
      ('${PG_A}', 'pg', 'Alpha', 'active'),
      ('${PG_B}', 'pg', 'Beta', 'pending'),
      ('${BUYER}', 'buyer', '구매사', 'active');
  `);
  db = drizzle(client);
});

describe('PG 추천 업종 관리', () => {
  it('입점 정책 테이블 생성 전까지 기존 업종을 편집하고 생성 직후부터 참조를 보호한다', async () => {
    await client.exec('DROP TABLE pg_eligibility_policies');
    const input = { name: '쇼핑', sortOrder: 1, pgWorkspaceIds: [PG_A] };
    const saved = await savePgRecommendationGroupAction(db, input);
    if (!saved.ok) throw Error(saved.error);
    const { id } = saved;
    expect(await savePgRecommendationGroupAction(db, { ...input, id, name: '교육' })).toEqual({ ok: true, id });
    await client.exec('CREATE TABLE pg_eligibility_policies (published jsonb NOT NULL)');
    await client.query('INSERT INTO pg_eligibility_policies VALUES ($1::jsonb)', [
      JSON.stringify([{ target: 'industry', targetId: id }]),
    ]);
    expect(await deletePgRecommendationGroupAction(db, id)).toEqual({ ok: false, error: 'ELIGIBILITY_IN_USE' });
  });

  it('입점 제한에서 사용하는 업종은 중지한 뒤에만 변경하거나 지운다', async () => {
    const input = {name:'쇼핑', sortOrder:1, pgWorkspaceIds:[PG_A]};
    const saved=await savePgRecommendationGroupAction(db, input);
    if (!saved.ok) throw Error(saved.error);
    const {id}=saved;
    await client.query('INSERT INTO pg_eligibility_policies VALUES ($1::jsonb)', [JSON.stringify([{target:'industry',targetId:id,starts:'2020-01-01'}])]);
    const rejected = {ok:false,error:'ELIGIBILITY_IN_USE'};
    expect(await savePgRecommendationGroupAction(db,{...input,id,name:'교육'})).toEqual(rejected);
    expect(await deletePgRecommendationGroupAction(db,id)).toEqual(rejected);
    await client.exec('TRUNCATE pg_eligibility_policies');
    expect(await deletePgRecommendationGroupAction(db,id)).toEqual({ok:true});
  });
  it('업종을 만들고 PG사를 지정하며 감사를 남긴다', async () => {
    const result = await savePgRecommendationGroupAction(db, {
      name: '  여행  ', sortOrder: 2, pgWorkspaceIds: [PG_A, PG_B],
    });
    expect(result).toMatchObject({ ok: true });
    const groups = await client.query<{ id: string; name: string; sort_order: number }>('SELECT id, name, sort_order FROM pg_recommendation_groups');
    expect(groups.rows).toEqual([{ id: expect.any(String), name: '여행', sort_order: 2 }]);
    expect((await client.query<{ pg_ws_id: string }>('SELECT pg_ws_id FROM pg_recommendation_members ORDER BY pg_ws_id')).rows)
      .toEqual([{ pg_ws_id: PG_A }, { pg_ws_id: PG_B }]);
    expect((await client.query<{ action: string }>('SELECT action FROM admin_audit_logs')).rows)
      .toEqual([{ action: 'pg_recommendation.group_save' }]);
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/pg-recommendations');
  });

  it('PG사를 다른 업종으로 옮기면 이전 업종에서 빠진다', async () => {
    await client.exec(`
      INSERT INTO pg_recommendation_groups (id, name) VALUES ('${GROUP_A}', '여행'), ('${GROUP_B}', '쇼핑');
      INSERT INTO pg_recommendation_members (pg_ws_id, group_id) VALUES ('${PG_A}', '${GROUP_A}');
    `);
    expect(await savePgRecommendationGroupAction(db, {
      id: GROUP_B, name: '쇼핑', sortOrder: 1, pgWorkspaceIds: [PG_A],
    })).toEqual({ ok: true, id: GROUP_B });
    expect((await client.query<{ group_id: string }>('SELECT group_id FROM pg_recommendation_members WHERE pg_ws_id=$1', [PG_A])).rows)
      .toEqual([{ group_id: GROUP_B }]);
  });

  it('구매사 ID가 섞이면 전체 변경을 거부한다', async () => {
    const result = await savePgRecommendationGroupAction(db, {
      name: '여행', sortOrder: 0, pgWorkspaceIds: [PG_A, BUYER],
    });
    expect(result).toEqual({ ok: false, error: 'PG_WORKSPACE_REQUIRED' });
    expect((await client.query('SELECT id FROM pg_recommendation_groups')).rows).toEqual([]);
  });

  it('업종을 삭제하면 소속 연결이 해제되고 감사가 남는다', async () => {
    await client.exec(`
      INSERT INTO pg_recommendation_groups (id, name) VALUES ('${GROUP_A}', '여행');
      INSERT INTO pg_recommendation_members (pg_ws_id, group_id) VALUES ('${PG_A}', '${GROUP_A}');
      INSERT INTO pg_recommendation_products (id, name, category, group_id) VALUES ('${PRODUCT}', '항공권', '여행', '${GROUP_A}');
    `);
    await client.query('INSERT INTO pg_eligibility_policies VALUES ($1::jsonb)', [
      JSON.stringify([{ target: 'question', question: { choices: [{ productId: PRODUCT }] } }]),
    ]);
    expect(await deletePgRecommendationGroupAction(db, GROUP_A)).toEqual({
      ok: false,
      error: 'ELIGIBILITY_IN_USE',
    });
    await client.exec('TRUNCATE pg_eligibility_policies');
    expect(await deletePgRecommendationGroupAction(db, GROUP_A)).toEqual({ ok: true });
    expect((await client.query('SELECT * FROM pg_recommendation_groups')).rows).toEqual([]);
    expect((await client.query('SELECT * FROM pg_recommendation_members')).rows).toEqual([]);
    // 소속 판매 상품은 남고 연결만 끊긴다. 어떤 상품이었는지는 감사 기록에 남는다.
    expect((await client.query('SELECT id, group_id FROM pg_recommendation_products')).rows).toEqual([{ id: PRODUCT, group_id: null }]);
    expect((await client.query('SELECT action, payload_json FROM admin_audit_logs')).rows)
      .toEqual([{ action: 'pg_recommendation.group_delete', payload_json: { before: { name: '여행', productIds: [PRODUCT] }, after: {} } }]);
  });

  it('이미 있는 업종 이름은 안내 코드로 거부한다', async () => {
    await client.exec(`INSERT INTO pg_recommendation_groups (id, name) VALUES ('${GROUP_A}', '여행')`);
    expect(await savePgRecommendationGroupAction(db, { name: '여행', sortOrder: 0, pgWorkspaceIds: [] }))
      .toEqual({ ok: false, error: 'DUPLICATE_GROUP_NAME' });
  });

  it('인증되지 않은 변경을 거부한다', async () => {
    mocks.denied = true;
    await expect(savePgRecommendationGroupAction(db, {
      name: '여행', sortOrder: 0, pgWorkspaceIds: [PG_A],
    })).rejects.toThrow('UNAUTHENTICATED');
    expect((await client.query('SELECT * FROM pg_recommendation_groups')).rows).toEqual([]);
  });
});

describe('표준 업종 일괄 등록', () => {
  it('선택한 MCC의 서버 기준 이름과 판본을 저장하며 재등록해도 기존 업종을 보존한다', async () => {
    expect(await importMccIndustriesAction(db, ['5651', '5977'])).toEqual({ ok: true, added: 2, skipped: 0 });
    const rows = (await client.query('SELECT id, name, mcc_code, mcc_version FROM pg_recommendation_groups ORDER BY mcc_code')).rows;
    expect(rows).toEqual([
      { id: expect.any(String), name: '종합 의류 판매', mcc_code: '5651', mcc_version: 'visa-2026-04' },
      { id: expect.any(String), name: '화장품 판매', mcc_code: '5977', mcc_version: 'visa-2026-04' },
    ]);
    expect(await importMccIndustriesAction(db, ['5651'])).toEqual({ ok: true, added: 0, skipped: 1 });
    expect((await client.query('SELECT id, name, mcc_code, mcc_version FROM pg_recommendation_groups ORDER BY mcc_code')).rows).toEqual(rows);
    expect((await client.query("SELECT * FROM admin_audit_logs WHERE action='pg_recommendation.mcc_import'")).rows).toHaveLength(2);
  });
  it('알 수 없는 코드와 빈 선택을 거부하고 일부만 등록하지 않는다', async () => {
    for (const codes of [[], ['5651', '0000'], ['잘못된 코드']]) expect(await importMccIndustriesAction(db, codes)).toEqual({ ok: false, error: 'INVALID_INPUT' });
    expect((await client.query('SELECT * FROM pg_recommendation_groups')).rows).toEqual([]);
  });
  it('같은 이름의 기존 업종을 덮어쓰거나 표준 코드에 임의로 연결하지 않는다', async () => {
    await savePgRecommendationGroupAction(db, { name: '종합 의류 판매', sortOrder: 7, pgWorkspaceIds: [PG_A] });
    expect(await importMccIndustriesAction(db, ['5651'])).toEqual({ ok: true, added: 0, skipped: 1 });
    expect((await client.query('SELECT sort_order, mcc_code FROM pg_recommendation_groups')).rows).toEqual([{ sort_order: 7, mcc_code: null }]);
    expect((await client.query('SELECT pg_ws_id FROM pg_recommendation_members')).rows).toEqual([{ pg_ws_id: PG_A }]);
  });
  it('일괄 등록에도 변경 권한을 요구한다', async () => {
    mocks.denied = true;
    await expect(importMccIndustriesAction(db, ['5651'])).rejects.toThrow('UNAUTHENTICATED');
  });
});
