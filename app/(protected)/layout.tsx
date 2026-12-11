import { cookies } from 'next/headers';
import { requireAdminSession } from '@/lib/auth/admin-session';
import { AdminShell } from '@/components/AdminShell';
import { NAV_COLLAPSED_COOKIE, resolveCollapsedGroups } from '@/lib/admin-navigation';
import { navigationCounts } from '@/lib/server/navigation-counts';

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const session = await requireAdminSession();
  const [counts, cookieStore] = await Promise.all([navigationCounts(), cookies()]);
  // 서버에서 접힘 상태를 정해야 첫 화면이 펼쳐졌다 접히며 깜빡이지 않는다.
  const collapsed = resolveCollapsedGroups(cookieStore.get(NAV_COLLAPSED_COOKIE)?.value);
  return <AdminShell role={session.role} adminId={session.adminId} counts={counts} collapsed={collapsed} marketingEnabled={!!process.env.MARKETING_DATA_DIR}>{children}</AdminShell>;
}
