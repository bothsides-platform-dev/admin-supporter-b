import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import Restrictions from '../page';

vi.mock('@/lib/auth/admin-session', () => ({
  requireAdminPermission: async () => ({ role: 'finance' }),
}));
vi.mock('@/lib/server/queries/admin/pgEligibility', () => ({
  listEligibility: async () => null,
}));
vi.mock('@/lib/server/queries/admin/tossProductCategories', () => ({}));
vi.mock('../Console', () => ({}));

it('입점 제한 테이블이나 열이 없으면 최신 마이그레이션을 다시 실행하도록 안내한다', async () => {
  const html = renderToStaticMarkup(await Restrictions({ searchParams: Promise.resolve({}) }));
  const text = html.replace(/<[^>]+>/g, '');
  expect(html).toContain('role="alert"');
  expect(text).toContain('테이블이나 열이 없어요');
  expect(text).toContain('20261220-pg-product-eligibility.sql');
  expect(text).toContain('이전에 적용했다면 최신 파일로 다시 실행해 주세요.');
});
