import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdminSession: vi.fn(),
  list: vi.fn(),
  actionDb: vi.fn(),
  save: vi.fn(),
  remove: vi.fn(),
}));
// redirect 는 이동할 주소를 담아 던진다 — 서버 함수가 어디로 보내는지 그대로 읽는다.
vi.mock('next/navigation', () => ({
  redirect: (url: string) => { throw new Error(`REDIRECT ${url}`); },
  notFound: () => { throw new Error('NOT_FOUND'); },
}));
vi.mock('@/lib/auth/admin-session', () => ({ requireAdminSession: mocks.requireAdminSession }));
vi.mock('@/lib/server/queries/admin/tossProductCategories', () => ({ listTossProductCategories: mocks.list }));
vi.mock('@/lib/server/actions/auth/_shared', () => ({ actionDb: mocks.actionDb }));
vi.mock('@/lib/server/actions/admin/tossProductCategories', () => ({
  saveTossProductCategoryAction: mocks.save, deleteTossProductCategoryAction: mocks.remove,
}));
// _forms 가 가져오는 업종 관리 액션 — 이 화면은 쓰지 않는다.
vi.mock('@/lib/server/actions/admin/pgRecommendationGroups', () => ({ savePgRecommendationGroupAction: vi.fn() }));
vi.mock('@/lib/server/actions/admin/pgMatchingPolicy', () => ({ savePgMatchingPolicyAction: vi.fn(), savePgMatchingDefaultsAction: vi.fn() }));

import TossCategoryPage from '../toss-categories/page';
import TossCategoryDetailPage from '../toss-categories/[id]/page';
import { TossCategoryForm } from '../toss-categories/_forms';
import { tossCategoryOptions } from '@/lib/toss-product-categories';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { ConfirmButton } from '@/components/ConfirmButton';
import type { TossProductCategoryRow } from '@/lib/toss-product-categories';

// 모두 지어낸 값이다 — 토스 분류 값이 아니다.
const base: TossProductCategoryRow = {
  id: '10000000-0000-4000-8000-000000000001', code: 'GRPA-001', sortOrder: 1, fullName: '가상 묶음 > 연습 물건',
  originName: '연습 물건', groupCode: 'GRPA', groupName: '가상 묶음', keywords: ['하나'], description: null, disclaimer: null,
  cautionCode: 'C_OK', cautionName: '되는 것', shapeCode: null, shapeName: null, wirelessCode: null, wirelessName: null,
  liquidityCode: null, liquidityName: null, isLiquidity: false,
  raw: { code: 'GRPA-001', originName: '연습 물건', categoryDepth: [{ code: 'GRPA', name: '가상 묶음', level: 1 }], keywords: ['하나'],
    description: null, disclaimer: null, cautionLevel: { code: 'C_OK', name: '되는 것' }, shapeType: null, wirelessProductType: null,
    liquidityProductType: null, isLiquidity: false },
  source: 'https://example.test/seed', capturedOn: '2026-12-10',
};
const edited: TossProductCategoryRow = { ...base, id: '10000000-0000-4000-8000-000000000002', code: 'GRPA-002', sortOrder: 2,
  originName: '고친 물건', raw: { ...(base.raw as object), code: 'GRPA-002', originName: '원래 물건' } };
const added: TossProductCategoryRow = { ...base, id: '10000000-0000-4000-8000-000000000003', code: 'GRPA-003', sortOrder: 3,
  originName: '더한 물건', raw: null, source: null, capturedOn: null };

const text = (html: string) => html.replace(/<[^>]+>/g, '');
const render = async (params: Record<string, string> = {}) => renderToStaticMarkup(await TossCategoryPage({ searchParams: Promise.resolve(params) }));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAdminSession.mockResolvedValue({ adminId: 'ops@example.com', role: 'finance' });
  mocks.list.mockResolvedValue({ status: 'ready', rows: [base, edited, added] });
});

describe('토스 상품 분류 목록', () => {
  it('분류마다 수정 화면으로 가는 줄과 추가 폼을 보여주고, 구매사 화면에는 쓰이지 않는다고 알린다', async () => {
    const html = await render();
    expect(text(html)).toContain('아직 구매사 화면·PG 추천·판매 상품에는 쓰이지 않아요');
    expect(text(html)).toContain('등록된 분류 (3개)');
    expect(html).toContain('href="/pg-recommendations"');
    expect(html).toContain(`href="/pg-recommendations/toss-categories/${edited.id}"`);
    expect(text(html)).toContain('고침: 이름');
    expect(text(html)).toContain('여기서 더함');
    expect(text(html)).toContain('분류 추가');
    // 목록은 가볍게 — 분류마다 수정 폼이나 원본을 그리지 않는다.
    expect(html.match(/<form/g)).toHaveLength(1);
    expect(text(html)).not.toContain('토스 원본 ·');
    // 구분 값은 테이블에 있는 값에서 만든다.
    expect(html).toContain('<option value="C_OK"');
    expect(text(html)).toContain('되는 것 (C_OK)');
  });

  it('수정 권한이 없으면 추가 폼 없이 조회만 한다', async () => {
    mocks.requireAdminSession.mockResolvedValue({ adminId: 'ops@example.com', role: 'viewer' });
    const html = await render();
    expect(text(html)).toContain('조회 전용입니다');
    expect(text(html)).not.toContain('분류 추가');
    expect(html).not.toContain('<form');
  });

  it('테이블이 아직 없으면 DDL 안내만 보여준다', async () => {
    mocks.list.mockResolvedValue({ status: 'missing' });
    const html = await render();
    expect(text(html)).toContain('분류를 담을 테이블이 아직 없어요');
    expect(text(html)).toContain('20261210-toss-product-categories.sql');
    expect(text(html)).not.toContain('분류 추가');
  });

  it('비어 있으면 토스 목록부터 넣으라고 안내한다', async () => {
    mocks.list.mockResolvedValue({ status: 'ready', rows: [] });
    const html = await render();
    expect(text(html)).toContain('여기서 먼저 추가하면 그 스크립트가 넣지 않으니');
  });

  it('삭제 뒤에는 감사 로그 안내를, 오류는 이 화면의 문구를 보여준다', async () => {
    expect(text(await render({ saved: '1', deleted: '1' }))).toContain('이전 값은 감사 로그에 남아요');
    expect(text(await render({ error: 'DUPLICATE_GROUP_CODE' }))).toContain('같은 코드의 묶음이 이미 있어요');
  });

  it('인증이 실패하면 아무것도 읽지 않는다', async () => {
    mocks.requireAdminSession.mockRejectedValue(new Error('UNAUTHENTICATED'));
    await expect(render()).rejects.toThrow('UNAUTHENTICATED');
    expect(mocks.list).not.toHaveBeenCalled();
  });
});

describe('토스 상품 분류 수정 화면', () => {
  const renderDetail = async (id: string, params: Record<string, string> = {}) =>
    renderToStaticMarkup(await TossCategoryDetailPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve(params) }));

  it('고칠 폼 옆에 토스 원본을 두고, 달라진 칸을 머리에 표시한다', async () => {
    const html = await renderDetail(edited.id);
    expect(text(html)).toContain('고침: 이름');
    expect(text(html)).toContain('GRPA-002');
    expect(html).toContain('href="/pg-recommendations/toss-categories"');
    expect(html).toContain(`name="id" value="${edited.id}"`);
    expect(html).toContain('value="고친 물건"');
    expect(text(html)).toContain('토스 원본 · 2026-12-10에 받음');
    expect(text(html)).toContain('원래 물건');
    expect(text(html)).toContain('분류 삭제');
    expect(html).not.toMatch(/<fieldset[^>]*\sdisabled=""/);
  });

  it('여기서 더한 분류는 원본이 없다고 알린다', async () => {
    const html = await renderDetail(added.id);
    expect(text(html)).toContain('여기서 더함');
    expect(text(html)).toContain('여기서 더한 분류라 토스 원본이 없어요');
  });

  it('추가한 직후에는 정해진 코드를, 오류는 이 화면의 문구를 보여준다', async () => {
    expect(text(await renderDetail(added.id, { saved: '1', created: '1' }))).toContain('분류 코드는 GRPA-003예요');
    expect(text(await renderDetail(added.id, { error: 'INVALID_CHOICE' }))).toContain('고른 구분 값이 목록에 없어요');
  });

  it('수정 권한이 없으면 폼을 잠그고 삭제를 숨긴다', async () => {
    mocks.requireAdminSession.mockResolvedValue({ adminId: 'ops@example.com', role: 'viewer' });
    const html = await renderDetail(base.id);
    expect(text(html)).toContain('조회 전용입니다');
    expect(html).toMatch(/<fieldset[^>]*\sdisabled=""/);
    expect(text(html)).not.toContain('분류 삭제');
  });

  it('없는 분류와 잘못된 ID는 404로 끝내고, 잘못된 ID로는 읽지 않는다', async () => {
    await expect(renderDetail('10000000-0000-4000-8000-00000000ffff')).rejects.toThrow('NOT_FOUND');
    await expect(renderDetail('not-a-uuid')).rejects.toThrow('NOT_FOUND');
    expect(mocks.list).toHaveBeenCalledTimes(1);
  });

  it('테이블이 없으면 목록 화면으로 보낸다', async () => {
    mocks.list.mockResolvedValue({ status: 'missing' });
    await expect(renderDetail(base.id)).rejects.toThrow('REDIRECT /pg-recommendations/toss-categories');
  });
});

describe('분류 저장·삭제 뒤 이동', () => {
  const HERE = '/pg-recommendations/toss-categories';
  const options = () => tossCategoryOptions([base, edited, added]);
  const actionOf = (element: ReactElement) => (element.props as { action: (form: FormData) => Promise<void> }).action;
  const formData = (fields: Record<string, string>) => {
    const form = new FormData();
    for (const [key, value] of Object.entries(fields)) form.set(key, value);
    return form;
  };
  const filled = { originName: ' 새 물건 ', groupCode: 'GRPA', keywords: '하나, , 둘 ', description: '', disclaimer: '', cautionCode: 'C_OK', shapeCode: '', wirelessCode: '', liquidityCode: '', sortOrder: '7' };

  it('추가하면 폼 값을 그대로 넘기고 새 분류의 화면에서 코드를 알린다', async () => {
    mocks.save.mockResolvedValue({ ok: true, id: added.id, code: 'GRPA-004' });
    const save = actionOf(TossCategoryForm({ options: options(), nextOrder: 4 }));
    await expect(save(formData(filled))).rejects.toThrow(`REDIRECT ${HERE}/${added.id}?saved=1&created=1`);
    expect(mocks.save).toHaveBeenCalledWith(undefined, {
      id: undefined, originName: ' 새 물건 ', groupCode: 'GRPA', keywords: ['하나', '둘'], description: '', disclaimer: '',
      cautionCode: 'C_OK', shapeCode: null, wirelessCode: null, liquidityCode: null, sortOrder: 7,
    });
  });

  it('새 묶음을 고르면 적은 코드와 이름을 넘긴다', async () => {
    mocks.save.mockResolvedValue({ ok: true, id: added.id, code: 'NEWG-001' });
    const save = actionOf(TossCategoryForm({ options: options(), nextOrder: 4 }));
    await expect(save(formData({ ...filled, groupCode: '__new__', newGroupCode: 'newg', newGroupName: '새 묶음' }))).rejects.toThrow('REDIRECT');
    expect(mocks.save.mock.calls[0][1]).toMatchObject({ groupCode: 'newg', newGroupName: '새 묶음' });
  });

  it('고른 묶음이 있으면 새 묶음 칸에 적힌 값은 넘기지 않는다', async () => {
    mocks.save.mockResolvedValue({ ok: true, id: added.id, code: 'GRPA-004' });
    const save = actionOf(TossCategoryForm({ options: options(), nextOrder: 4 }));
    await expect(save(formData({ ...filled, newGroupCode: 'NEWG', newGroupName: '남은 값' }))).rejects.toThrow('REDIRECT');
    expect(mocks.save.mock.calls[0][1]).not.toHaveProperty('newGroupName');
    expect(mocks.save.mock.calls[0][1]).toMatchObject({ groupCode: 'GRPA' });
  });

  it('고치면 그 분류의 화면으로, 오류는 폼이 있던 화면으로 돌아간다', async () => {
    const save = actionOf(TossCategoryForm({ row: edited, options: options(), nextOrder: 4 }));
    mocks.save.mockResolvedValue({ ok: true, id: edited.id, code: edited.code });
    await expect(save(formData({ ...filled, id: edited.id }))).rejects.toThrow(`REDIRECT ${HERE}/${edited.id}?saved=1`);
    expect(mocks.save.mock.calls[0][1]).toMatchObject({ id: edited.id });
    mocks.save.mockResolvedValue({ ok: false, error: 'INVALID_CHOICE' });
    await expect(save(formData({ ...filled, id: edited.id }))).rejects.toThrow(`REDIRECT ${HERE}/${edited.id}?error=INVALID_CHOICE`);
    const create = actionOf(TossCategoryForm({ options: options(), nextOrder: 4 }));
    await expect(create(formData(filled))).rejects.toThrow(`REDIRECT ${HERE}?error=INVALID_CHOICE`);
  });

  it('고치는 사이 분류가 지워졌으면 404 화면 대신 목록에서 알린다', async () => {
    mocks.save.mockResolvedValue({ ok: false, error: 'CATEGORY_NOT_FOUND' });
    const save = actionOf(TossCategoryForm({ row: edited, options: options(), nextOrder: 4 }));
    await expect(save(formData({ ...filled, id: edited.id }))).rejects.toThrow(`REDIRECT ${HERE}?error=CATEGORY_NOT_FOUND`);
  });

  it('지우면 목록에서 알리고, 이미 지워졌어도 목록으로, 다른 오류는 그 분류의 화면으로 보낸다', async () => {
    const findRemove = (node: ReactNode): (() => Promise<void>) | undefined => {
      if (Array.isArray(node)) { for (const child of node) { const found = findRemove(child); if (found) return found; } return undefined; }
      if (!isValidElement(node)) return undefined;
      const props = node.props as { action?: () => Promise<void>; children?: ReactNode };
      if (node.type === ConfirmButton) return props.action;
      return findRemove(props.children);
    };
    const remove = findRemove(await TossCategoryDetailPage({ params: Promise.resolve({ id: edited.id }), searchParams: Promise.resolve({}) }))!;
    mocks.remove.mockResolvedValue({ ok: true });
    await expect(remove()).rejects.toThrow(`REDIRECT ${HERE}?saved=1&deleted=1`);
    expect(mocks.remove).toHaveBeenCalledWith(undefined, edited.id);
    mocks.remove.mockResolvedValue({ ok: false, error: 'CATEGORY_NOT_FOUND' });
    await expect(remove()).rejects.toThrow(`REDIRECT ${HERE}?error=CATEGORY_NOT_FOUND`);
    mocks.remove.mockResolvedValue({ ok: false, error: 'INVALID_INPUT' });
    await expect(remove()).rejects.toThrow(`REDIRECT ${HERE}/${edited.id}?error=INVALID_INPUT`);
  });
});
