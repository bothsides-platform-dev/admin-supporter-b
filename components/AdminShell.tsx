'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { logoutAction } from '@/app/login/actions';
import { cn } from '@/lib/utils';
import { AdminNavGroup } from './AdminNavGroup';
import { ThemeToggle } from './ThemeToggle';

import {
  isActiveHref,
  visibleAccountNavigation,
  visibleNavigation,
  type AdminNavigationCounts,
  type AdminNavigationGroupId,
  type AdminNavigationItem,
} from '@/lib/admin-navigation';
import { ROLE_LABELS, type AdminRole } from '@/lib/auth/permissions';

const itemClass = (active: boolean, size = 'py-2 text-body-medium') => cn(
  'flex items-center justify-between gap-2 px-3 mx-2 rounded-[var(--md-sys-shape-small)]', size,
  active
    ? 'bg-secondary-container text-on-secondary-container font-medium'
    : 'text-on-surface-variant hover:bg-surface-container-highest active:bg-surface-container-highest'
);

// 훅 없이 그린다: 테스트가 이 컴포넌트를 함수로 불러 링크를 찾는다. 접기 상태는 AdminNavGroup 이 가진다.
export function AdminShell({ children, role = 'operator', adminId, counts = {}, marketingEnabled = false, collapsed = [] }: {
  children: React.ReactNode; role?: AdminRole; adminId?: string; counts?: AdminNavigationCounts; marketingEnabled?: boolean;
  /** 이 요청의 쿠키(없으면 기본값)로 서버가 정한 접힌 그룹. */
  collapsed?: readonly AdminNavigationGroupId[];
}) {
  const pathname = usePathname();
  const waitingFor = (item: AdminNavigationItem) => item.countKey ? counts[item.countKey] ?? 0 : 0;

  return (
    <div className="flex min-h-screen flex-col bg-background md:h-screen md:flex-row md:overflow-hidden">
      <aside className="w-full flex-shrink-0 border-b border-outline-variant bg-surface flex flex-col md:w-60 md:border-r md:border-b-0">
        <div className="flex items-center gap-2 px-4 py-3 border-b border-outline-variant">
          <div className="h-5 w-5 rounded bg-primary" />
          <span className="text-label-large font-semibold">서포트비 어드민</span>
        </div>
        <nav aria-label="관리 메뉴" className="max-h-48 flex-1 overflow-y-auto py-2 md:max-h-none">
          {visibleNavigation(role, marketingEnabled).map(group => {
            const containsActive = group.items.some(item => isActiveHref(pathname, item.href));
            return (
              <AdminNavGroup
                key={group.id}
                id={group.id}
                label={group.label}
                open={containsActive || !collapsed.includes(group.id)}
                containsActive={containsActive}
                pending={group.items.reduce((sum, item) => sum + waitingFor(item), 0)}
                savedFallback={collapsed}
              >
                {group.items.map((item) => {
                  const MenuLink = item.fullPage ? 'a' : Link;
                  const waiting = waitingFor(item);
                  const isActive = isActiveHref(pathname, item.href);
                  return (
                    <MenuLink
                      key={item.href}
                      href={item.href}
                      aria-current={isActive ? 'page' : undefined}
                      className={itemClass(isActive)}
                    >
                      <span>{item.label}</span>
                      {waiting > 0 && (
                        <span aria-label={`대기 ${waiting}건`} className="md-numeric rounded-full bg-primary px-1.5 text-label-small text-on-primary">
                          {waiting > 99 ? '99+' : waiting}
                        </span>
                      )}
                    </MenuLink>
                  );
                })}
              </AdminNavGroup>
            );
          })}
        </nav>
        <div className="px-5 py-2 text-body-small text-on-surface-variant">
          <span>{ROLE_LABELS[role]}</span>
          {adminId && <p className="truncate" title={adminId}>{adminId}</p>}
        </div>
        {visibleAccountNavigation(role).map(item => {
          const isActive = isActiveHref(pathname, item.href);
          return (
            <Link key={item.href} href={item.href} aria-current={isActive ? 'page' : undefined} className={cn(itemClass(isActive, 'py-1.5 text-body-small'), 'mb-1')}>
              {item.label}
            </Link>
          );
        })}
        <form action={logoutAction} className="p-3 border-t border-outline-variant flex items-center gap-2">
          <button type="submit" className="flex-1 text-left px-3 py-2 text-body-small text-on-surface-variant hover:bg-surface-container-highest active:bg-surface-container-highest active:scale-100 rounded-[var(--md-sys-shape-small)]">
            로그아웃
          </button>
          <ThemeToggle />
        </form>
      </aside>
      <main className="min-w-0 flex-1 overflow-x-auto p-4 md:overflow-y-auto md:p-6">
        {children}
      </main>
    </div>
  );
}
