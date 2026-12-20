import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdminSession: vi.fn(),
  listSellers: vi.fn(),
  listGroups: vi.fn(),
  listProducts: vi.fn(),
  listCategoryOrder: vi.fn(),
  actionDb: vi.fn(),
}));
vi.mock('@/lib/auth/admin-session', () => ({ requireAdminSession: mocks.requireAdminSession }));
vi.mock('@/lib/server/queries/admin/sellers', () => ({ listSellers: mocks.listSellers }));
vi.mock('@/lib/server/queries/admin/pgRecommendations', () => ({
  listPgRecommendationGroups: mocks.listGroups,
  listPgRecommendationProducts: mocks.listProducts,
  listPgRecommendationProductCategoryOrder: mocks.listCategoryOrder,
}));
vi.mock('@/lib/server/actions/auth/_shared', () => ({ actionDb: mocks.actionDb }));
vi.mock('@/lib/server/actions/admin/pgRecommendationGroups', () => ({
  savePgRecommendationGroupAction: vi.fn(), deletePgRecommendationGroupAction: vi.fn(), importMccIndustriesAction: vi.fn(),
}));
vi.mock('@/lib/server/actions/admin/pgMatchingPolicy', () => ({ savePgMatchingPolicyAction: vi.fn(), savePgMatchingDefaultsAction: vi.fn() }));
vi.mock('@/lib/server/actions/admin/pgRecommendationProducts', () => ({
  savePgRecommendationProductAction: vi.fn(), deletePgRecommendationProductAction: vi.fn(), savePgRecommendationProductCategoryOrderAction: vi.fn(), setPgRecommendationGroupProductsAction: vi.fn(),
}));

import { pgMatchingDefaults, pgMatchingPolicies } from '@/lib/db/schema';
import { PolicyForm } from '../_forms';
import { savePgMatchingPolicyAction, savePgMatchingDefaultsAction } from '@/lib/server/actions/admin/pgMatchingPolicy';
import IndustryManagementPage from '../page';
import IndustryDetailPage from '../[groupId]/page';
import ProductManagementPage from '../products/page';

const BOOK = '10000000-0000-4000-8000-000000000001';
const TRIP = '10000000-0000-4000-8000-000000000002';
const PG_A = '20000000-0000-4000-8000-000000000001';
const PG_B = '20000000-0000-4000-8000-000000000002';
const fees = { micro: null, small1: null, small2: null, small3: null, general: null };
const candidate = (pgWorkspaceId: string) => ({ pgWorkspaceId, reason: '확인된 입점 조건', feeNote: '', feesByTier: fees });
const bookPolicy = { risk: 'white', candidates: [{ ...candidate(PG_B), annualFeeWon: 0 }, candidate(PG_A)] };

const products = [
  { id: 'p-ebook', name: '전자책', category: '도서·문구', examples: '이북, 웹소설', keywords: ['이북'], groupId: BOOK, sortOrder: 0 },
  { id: 'p-tour', name: '패키지 여행', category: '여행·숙박', examples: '', keywords: [], groupId: TRIP, sortOrder: 1 },
  { id: 'p-voucher', name: '모바일 상품권', category: '상품권·환금성 상품', examples: '', keywords: [], groupId: null, sortOrder: 2 },
];

/** 속성 순서에 기대지 않고 그 상품의 체크박스가 선택돼 있는지 본다. */
const checked = (html: string, productId: string) => {
  const tag = html.match(/<input[^>]*>/g)?.find(input => input.includes(`value="${productId}"`));
  if (!tag) throw new Error(`no checkbox for ${productId}`);
  return /\schecked(=|\s|\/|>)/.test(tag);
};

/** 페이지가 쓰는 조회 모양만 흉내낸다: from() 을 바로 await 하거나 where() 를 붙인다. */
function db(policies: { groupId: string; policy: unknown }[], defaults: { policy: unknown }[]) {
  return {
    select: () => ({
      from: (table: unknown) => {
        const rows = table === pgMatchingPolicies ? policies : table === pgMatchingDefaults ? defaults : [];
        return Object.assign(Promise.resolve(rows), { where: async () => rows });
      },
    }),
  };
}

beforeEach(async () => {
  vi.clearAllMocks();
  const { MERCHANT_TIERS } = await import('@/lib/types/bid');
  for (const key of Object.keys(fees)) delete (fees as Record<string, null>)[key];
  for (const tier of MERCHANT_TIERS) (fees as Record<string, null>)[tier] = null;
  mocks.requireAdminSession.mockResolvedValue({ adminId: 'ops@example.com', role: 'finance' });
  mocks.listSellers.mockResolvedValue([
    { id: PG_A, name: '가나페이', status: 'active', createdAt: new Date(0) },
    { id: PG_B, name: '다라페이', status: 'active', createdAt: new Date(0) },
  ]);
  mocks.listGroups.mockResolvedValue([
    { id: BOOK, name: '서적 판매', sortOrder: 0, mccCode: '5942', mccVersion: '2026-04', pgWorkspaceIds: [] },
    { id: TRIP, name: '여행 상품', sortOrder: 1, mccCode: null, mccVersion: null, pgWorkspaceIds: [] },
  ]);
  mocks.listProducts.mockResolvedValue(products);
  mocks.listCategoryOrder.mockResolvedValue({ status: 'ready', categories: [] });
  mocks.actionDb.mockReturnValue(db([{ groupId: BOOK, policy: bookPolicy }], [{ policy: { risk: 'gray', candidates: [candidate(PG_A)] } }]));
});

describe('업종 관리 목록', () => {
  it('업종마다 접수 기준·추천 PG 순서·상품 수를 보여주고 상세로 연결한다', async () => {
    const html = renderToStaticMarkup(await IndustryManagementPage({ searchParams: Promise.resolve({}) }));
    expect(html).toContain('업종 관리');
    expect(html).toContain(`href="/pg-recommendations/${BOOK}"`);
    expect(html).toContain('다라페이 → 가나페이');
    expect(html).toContain('추천 PG 없음');
    expect(html).toContain('href="/pg-recommendations/products"');
    // 토스 상품 분류는 링크만 둔다 — 이 화면은 그 테이블을 읽지 않는다(DDL 적용 전에도 열린다).
    expect(html).toContain('href="/pg-recommendations/toss-categories"');
    // 3개 중 연결 없는 상품 1개.
    expect(html.replace(/<[^>]+>/g, '')).toContain('판매 상품 3개 중 1개는 연결된 업종이 없어');
  });

  it('인증이 실패하면 아무것도 읽지 않는다', async () => {
    mocks.requireAdminSession.mockRejectedValue(new Error('UNAUTHENTICATED'));
    await expect(IndustryManagementPage({ searchParams: Promise.resolve({}) })).rejects.toThrow('UNAUTHENTICATED');
    expect(mocks.listGroups).not.toHaveBeenCalled();
    expect(mocks.actionDb).not.toHaveBeenCalled();
  });
});

describe('업종 상세', () => {
  const render = async (groupId: string, query = {}) =>
    renderToStaticMarkup(await IndustryDetailPage({ params: Promise.resolve({ groupId }), searchParams: Promise.resolve(query) }));

  it('추천 PG를 저장된 순서로 보여주고, 이 업종의 상품만 선택해 둔다', async () => {
    const html = await render(BOOK);
    const text = html.replace(/<[^>]+>/g, '');
    expect(text).toContain('지금 추천하는 PG사: 다라페이 → 가나페이');
    expect(html).toContain('aria-label="다라페이 순서 이동"');
    expect(html).toContain(`name="${PG_B}:order" value="1"`);
    expect(html).toContain(`name="${PG_A}:order" value="2"`);
    const annualFeeInputs = html.match(/<input[^>]*:annualFeeWon[^>]*>/g) ?? [];
    expect(annualFeeInputs.find(input => input.includes(PG_B))).toContain('value="0"');
    expect(annualFeeInputs.find(input => input.includes(PG_A))).toContain('value=""');
    expect(text).toContain('이 업종의 판매 상품 (1개)');
    expect([checked(html, 'p-ebook'), checked(html, 'p-tour'), checked(html, 'p-voucher')]).toEqual([true, false, false]);
    // 편집 권한이 있으면 잠그지 않는다.
    expect(html).not.toContain('조회 전용입니다');
    expect(html).not.toMatch(/<fieldset[^>]*\sdisabled=""/);
    // 다른 업종에 속한 상품은 어디 소속인지 알려준다 — 선택하면 옮겨지기 때문이다.
    expect(text).toContain('지금은 ‘여행 상품’ 업종');
    expect(text).toContain('업종 삭제');
  });

  it('정책이 없는 업종은 미설정으로 열린다', async () => {
    // 목의 where 는 조건을 보지 않으므로 이 업종의 정책 행이 없는 상태를 직접 만든다.
    mocks.actionDb.mockReturnValue(db([], []));
    const html = await render(TRIP);
    expect(html.replace(/<[^>]+>/g, '')).toContain('미설정');
    expect(html.replace(/<[^>]+>/g, '')).toContain('이 업종의 판매 상품 (1개)');
    expect([checked(html, 'p-ebook'), checked(html, 'p-tour')]).toEqual([false, true]);
    expect(html).toContain('고르지 않으면 기본 추천 PG를 안내해요.');
  });

  it('편집 권한이 없으면 폼을 잠근다', async () => {
    mocks.requireAdminSession.mockResolvedValue({ adminId: 'viewer@example.com', role: 'viewer' });
    const html = await render(BOOK);
    expect(html).toContain('조회 전용입니다');
    expect(html).toMatch(/<fieldset[^>]*\sdisabled=""/);
  });

  it('없는 업종과 잘못된 ID는 404로 끝낸다', async () => {
    await expect(render('10000000-0000-4000-8000-00000000ffff')).rejects.toThrow();
    await expect(render('not-a-uuid')).rejects.toThrow();
    // 잘못된 ID 로는 DB 를 읽지 않는다.
    expect(mocks.listGroups).toHaveBeenCalledTimes(1);
  });
});

describe('상품 관리', () => {
  const render = async (query = {}) => renderToStaticMarkup(await ProductManagementPage({ searchParams: Promise.resolve(query) }));

  it('상품 추가나 이동이 제한되면 관련 상품·업종별 검색과 중지 공백을 안내한다', async () => {
    const html = await render({error:'ELIGIBILITY_IN_USE', product:'p-ebook', group:TRIP});
    const alert = html.match(/<p role="alert"[^>]*>([\s\S]*?)<\/p>/)?.[1] ?? '';
    expect(alert).toContain('상품 추가');
    expect(alert).toContain('다시 적용할 때까지');
    for (const name of ['전자책','서적 판매','여행 상품']) {
      expect(alert).toContain('/pg-recommendations/restrictions?view=products&amp;q=' + encodeURIComponent(name));
    }
    expect(html).toContain('예시 (여러 품목은 쉼표로 구분해 주세요.');
    const added = await render({error:'ELIGIBILITY_IN_USE',group:BOOK});
    expect(added).toContain('‘서적 판매’ 입점 제한 찾기');
    expect(added).not.toContain('‘전자책’ 입점 제한 찾기');
  });

  it('상품마다 연결 업종을 보여주고, 연결 없는 상품을 기본 추천 PG로 표시한다', async () => {
    const html = await render();
    const text = html.replace(/<[^>]+>/g, '');
    expect(html).toContain('>상품 추가</h2>');
    expect(html).not.toMatch(/<fieldset[^>]*\sdisabled=""/);
    expect(text).toContain('등록된 상품 (3개)');
    expect(text).toContain('전자책 · 도서·문구 · 업종: 서점과 도서');
    expect(text).toContain('모바일 상품권 · 상품권·환금성 상품 · 연결 없음 — 기본 추천 PG');
  });

  it('상품이 없으면 첫 등록이 구매사 화면을 바꾼다고 알린다', async () => {
    mocks.listProducts.mockResolvedValue([]);
    const text = (await render()).replace(/<[^>]+>/g, '');
    expect(text).toContain('상품을 한 개라도 등록하면');
    expect(text).toContain('등록된 상품이 없어요');
  });

  it('편집 권한이 없으면 추가 폼을 숨기고 수정 폼을 잠근다', async () => {
    mocks.requireAdminSession.mockResolvedValue({ adminId: 'viewer@example.com', role: 'viewer' });
    const html = await render();
    expect(html).not.toContain('>상품 추가</h2>');
    expect(html).toMatch(/<fieldset[^>]*\sdisabled=""/);
  });

  it('분류 순서 칸이 저장한 순서대로 분류와 상품 수를 보여주고 목록도 그 순서를 따른다', async () => {
    mocks.listCategoryOrder.mockResolvedValue({ status: 'ready', categories: ['상품권·환금성 상품', '여행·숙박'] });
    const html = await render();
    const text = html.replace(/<[^>]+>/g, '');
    expect(html).toContain('>분류 순서</h2>');
    expect(html.indexOf('>분류 순서</h2>')).toBeGreaterThan(html.indexOf('>상품 추가</h2>'));
    expect(html.indexOf('>분류 순서</h2>')).toBeLessThan(html.indexOf('등록된 상품 ('));
    const hidden = [...html.matchAll(/<input[^>]*type="hidden"[^>]*name="category"[^>]*>/g)].map(match => match[0].match(/value="([^"]*)"/)?.[1]);
    expect(hidden).toEqual(['상품권·환금성 상품', '여행·숙박', '도서·문구']);
    expect(text).toContain('상품 1개');
    expect(html).toContain('aria-label="‘도서·문구’ 아래로"');
    expect(html).toContain('순서 저장');
    // 상품 목록도 같은 순서다.
    const listed = [...html.matchAll(/<strong>([^<]+)<\/strong>/g)].map(match => match[1]);
    expect(listed).toEqual(['모바일 상품권', '패키지 여행', '전자책']);
    expect(text).toContain('표시 순서 (같은 분류 안에서)');
  });

  it('분류 순서 테이블이 없으면 안내만 보이고 상품은 지금 순서 그대로다', async () => {
    mocks.listCategoryOrder.mockResolvedValue({ status: 'missing' });
    const html = await render();
    expect(html).toContain('>분류 순서</h2>');
    expect(html.replace(/<[^>]+>/g, '')).toContain('분류 순서를 담을 테이블이 아직 없어요. 메인 앱(bidit)의 scripts/migrations/20261211-product-category-order.sql을 먼저 적용해주세요.');
    expect(html).not.toContain('순서 저장');
    expect([...html.matchAll(/<strong>([^<]+)<\/strong>/g)].map(match => match[1])).toEqual(['전자책', '패키지 여행', '모바일 상품권']);
  });

  it('상품이 없으면 분류 순서 칸을 그리지 않는다', async () => {
    mocks.listProducts.mockResolvedValue([]);
    expect(await render()).not.toContain('>분류 순서</h2>');
  });

  it('편집 권한이 없으면 분류 순서 버튼이 모두 꺼지고 저장 버튼이 없다', async () => {
    mocks.requireAdminSession.mockResolvedValue({ adminId: 'viewer@example.com', role: 'viewer' });
    const html = await render();
    expect(html).toContain('>분류 순서</h2>');
    expect(html).not.toContain('순서 저장');
    const reorder = html.match(/<button[^>]*aria-label="‘[^"]*’ (?:위로|아래로)"[^>]*>/g) ?? [];
    expect(reorder).toHaveLength(6);
    expect(reorder.every(tag => /\sdisabled(=|\s|>)/.test(tag))).toBe(true);
  });

  it('분류 순서 저장 결과와 오류를 알려준다', async () => {
    expect((await render({ saved: '1', order: '1' })).replace(/<[^>]+>/g, '')).toContain('분류 순서를 저장했어요.');
    expect((await render({ error: 'CATEGORIES_CHANGED' })).replace(/<[^>]+>/g, '')).toContain('순서를 정하는 사이 분류가 바뀌었어요.');
    expect((await render({ error: 'CATEGORY_ORDER_TABLE_MISSING' })).replace(/<[^>]+>/g, '')).toContain('분류 순서를 담을 테이블이 아직 없어 저장하지 못했어요.');
  });

  it('저장 오류를 사람이 읽는 문장으로 보여준다', async () => {
    const text = (await render({ error: 'DUPLICATE_PRODUCT_NAME' })).replace(/<[^>]+>/g, '');
    expect(text).toContain('같은 이름의 상품이 이미 있어요');
  });
});

it.each([BOOK, undefined])('추천 폼은 PG별 연회비를 저장하고 지운 금액을 미등록으로 돌린다 (%s)', async groupId => {
  vi.mocked(savePgMatchingPolicyAction).mockResolvedValue({ ok: true });
  vi.mocked(savePgMatchingDefaultsAction).mockResolvedValue({ ok: true });
  const form = PolicyForm({ groupId, sellers: [], returnTo: '/pg-recommendations' });
  const data = new FormData();
  data.set('risk', 'white');
  data.append('candidate', PG_A);
  data.append('candidate', PG_B);
  data.set(`${PG_A}:annualFeeWon`, '0');
  for (const fee of ['123000', '']) {
    data.set(`${PG_B}:annualFeeWon`, fee);
    await expect(form.props.action(data)).rejects.toThrow('NEXT_REDIRECT');
    const policy = groupId
      ? vi.mocked(savePgMatchingPolicyAction).mock.lastCall![1].policy
      : vi.mocked(savePgMatchingDefaultsAction).mock.lastCall![1] as typeof bookPolicy;
    expect(policy.candidates[0]).toHaveProperty('annualFeeWon', 0);
    if (fee) expect(policy.candidates[1]).toHaveProperty('annualFeeWon', 123000);
    else expect(policy.candidates[1]).not.toHaveProperty('annualFeeWon');
  }
});

it('가맹점 선택 순서를 저장하고 전부 지우면 자동 추천으로 복원한다', async () => {
  vi.mocked(savePgMatchingPolicyAction).mockResolvedValue({ ok: true });
  const form = PolicyForm({ groupId: BOOK, sellers: [], returnTo: '/pg-recommendations' });
  const data = new FormData();
  data.set('candidate', PG_A);
  data.set('risk', 'white');
  for (const name of ['디올', '', '무신사']) data.append(`${PG_A}:customer`, name);
  const save = async () => {
    await expect(form.props.action(data)).rejects.toThrow('NEXT_REDIRECT');
    return vi.mocked(savePgMatchingPolicyAction).mock.lastCall![1].policy.candidates[0];
  };
  expect(await save()).toHaveProperty('customerNames', ['디올', '무신사']);
  data.set(`${PG_A}:customer`, '');
  expect(await save()).not.toHaveProperty('customerNames');
});
