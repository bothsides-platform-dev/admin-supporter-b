import { beforeEach, describe, expect, it, vi } from 'vitest';
import { listAuditLogs } from '../audit-log';
import { listBuyersPage } from '../buyers';
import { listAllRfpsPage } from '../rfps';
import { listSellersPage } from '../sellers';
import { listUsersPage } from '../users';

const mocks = vi.hoisted(() => ({ permission: vi.fn(), select: vi.fn() }));
vi.mock('@/lib/auth/admin-session', () => ({ requireAdminPermission: mocks.permission }));
vi.mock('@/lib/server/actions/auth/_shared', () => ({ actionDb: () => ({ select: mocks.select }) }));

beforeEach(() => {
  mocks.permission.mockReset();
  mocks.select.mockReset();
});

// 메뉴로 이동할 때는 레이아웃이 다시 실행되지 않는다. 레이아웃의 세션 확인만 믿으면
// 삭제된 관리자도 열어 둔 탭에서 목록을 계속 볼 수 있어, 쿼리가 직접 확인해야 한다.
describe('목록 조회 권한', () => {
  it.each([
    ['구매사', 'data.view', () => listBuyersPage()],
    ['판매사', 'data.view', () => listSellersPage()],
    ['회원', 'data.view', () => listUsersPage()],
    ['RFP', 'data.view', () => listAllRfpsPage()],
    ['감사 로그', 'audit.view', () => listAuditLogs()],
    ['감사 로그(잘못된 필터)', 'audit.view', () => listAuditLogs({ entityId: 'not-a-uuid' })],
  ] as const)('%s 목록은 DB 조회보다 %s 확인을 먼저 한다', async (_name, permission, list) => {
    const denial = new Error('NEXT_REDIRECT to login');
    mocks.permission.mockRejectedValue(denial);
    await expect(list()).rejects.toBe(denial);
    expect(mocks.permission).toHaveBeenCalledWith(permission);
    expect(mocks.select).not.toHaveBeenCalled();
  });
});
