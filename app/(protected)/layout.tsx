import { requireAdminSession } from '@/lib/auth/admin-session';
import { AdminShell } from '@/components/AdminShell';
import { navigationCounts } from '@/lib/server/navigation-counts';

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const session = await requireAdminSession();
  const counts = await navigationCounts();
  return <AdminShell role={session.role} adminId={session.adminId} counts={counts} marketingEnabled={!!process.env.MARKETING_DATA_DIR}>{children}</AdminShell>;
}
