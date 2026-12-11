import { isCollapsedByDefault, visibleAccountNavigation, visibleNavigation } from '@/lib/admin-navigation';
import { requireAdminPermission } from '@/lib/auth/admin-session';
import { ROLE_LABELS } from '@/lib/auth/permissions';
import { fromMarketingHost } from '@/lib/server/marketing-host';
import { navigationCounts } from '@/lib/server/navigation-counts';

/** The marketing workspace draws the console sidebar from this, so both show the same menu. */
export async function GET(request: Request) {
  if (!fromMarketingHost(request)) {
    return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  }
  const { role, adminId } = await requireAdminPermission('marketing.manage');
  const counts = await navigationCounts();
  return Response.json({
    role: ROLE_LABELS[role],
    account: adminId,
    // 마케팅 서버는 로그인 쿠키만 넘겨주므로 접힘 쿠키는 브라우저가 읽는다. 기본값만 여기서 정한다.
    groups: visibleNavigation(role, true).map(group => ({
      id: group.id,
      label: group.label,
      collapsedByDefault: isCollapsedByDefault(group.id),
      items: group.items.map(({ href, label, countKey }) => ({ href, label, count: countKey ? counts[countKey] ?? 0 : 0 })),
    })),
    accountItems: visibleAccountNavigation(role).map(({ href, label }) => ({ href, label })),
  }, { headers: { 'Cache-Control': 'private, no-store' } });
}
