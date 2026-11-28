import { visibleNavigation } from '@/lib/admin-navigation';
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
    groups: visibleNavigation(role, true).map(group => ({
      label: group.label,
      items: group.items.map(({ href, label, countKey }) => ({ href, label, count: countKey ? counts[countKey] ?? 0 : 0 })),
    })),
  }, { headers: { 'Cache-Control': 'private, no-store' } });
}
