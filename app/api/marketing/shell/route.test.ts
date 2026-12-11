import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requireAdminPermission } from '@/lib/auth/admin-session';
import { GET } from './route';

vi.mock('@/lib/auth/admin-session', () => ({ requireAdminPermission: vi.fn() }));
vi.mock('@/lib/server/navigation-counts', () => ({ navigationCounts: async () => ({ review: 3 }) }));

describe('마케팅툴에 그릴 관리자 메뉴', () => {
  const request = (key = 'test-key') => new Request('http://localhost/api/marketing/shell', {
    headers: { 'x-admin-marketing-token': key },
  });
  beforeEach(() => vi.stubEnv('ADMIN_MARKETING_INTERNAL_TOKEN', 'test-key'));
  afterEach(() => vi.unstubAllEnvs());

  it('서버 내부에서 보낸 요청에만 응답한다', async () => {
    expect((await GET(request('unknown'))).status).toBe(404);
    expect(requireAdminPermission).not.toHaveBeenCalled();
  });

  it('역할이 볼 수 있는 메뉴와 대기 건수, 계정을 반환한다', async () => {
    vi.mocked(requireAdminPermission).mockResolvedValueOnce({
      adminId: 'editor@example.test', adminUserId: 'admin-id', role: 'operator',
    });
    const response = await GET(request());
    expect(requireAdminPermission).toHaveBeenCalledWith('marketing.manage');
    expect(response.headers.get('cache-control')).toContain('no-store');
    const shell = await response.json();
    expect(shell).toMatchObject({ role: '운영자', account: 'editor@example.test' });
    const items = shell.groups.flatMap((group: { items: { href: string; count: number }[] }) => group.items);
    expect(items).toContainEqual({ href: '/marketing/', label: '마케팅툴', count: 0 });
    expect(items).toContainEqual({ href: '/review', label: '입점 심사', count: 3 });
    expect(items.map((item: { href: string }) => item.href)).not.toContain('/admins');
    // 접힘 쿠키는 브라우저가 읽고, 처음 접어 둘 그룹은 콘솔이 정해 보낸다.
    const folded = shell.groups.filter((group: { collapsedByDefault: boolean }) => group.collapsedByDefault)
      .map((group: { id: string }) => group.id);
    expect(folded).toEqual(['settings', 'system']);
    expect(shell.accountItems).toEqual([{ href: '/passkeys', label: '내 패스키' }]);
  });
});
