'use client';

import { useId, useState } from 'react';
import { NAV_COLLAPSED_COOKIE, parseCollapsedGroups, serializeCollapsedGroups, type AdminNavigationGroupId } from '@/lib/admin-navigation';

const YEAR = 60 * 60 * 24 * 365;

function savedCollapsed(): string[] | undefined {
  const entry = document.cookie.split('; ').find(c => c.startsWith(NAV_COLLAPSED_COOKIE + '='));
  return entry === undefined ? undefined : parseCollapsedGroups(decodeURIComponent(entry.slice(NAV_COLLAPSED_COOKIE.length + 1)));
}

/** 사용자가 직접 접거나 펼칠 때만 저장한다. 현재 화면 때문에 자동으로 열린 것은 남기지 않는다. */
function remember(id: AdminNavigationGroupId, collapsed: boolean, fallback: readonly string[]) {
  const next = new Set(savedCollapsed() ?? fallback);
  if (collapsed) next.add(id); else next.delete(id);
  const secure = location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `${NAV_COLLAPSED_COOKIE}=${serializeCollapsedGroups(next)}; Path=/; Max-Age=${YEAR}; SameSite=Lax${secure}`;
}

/**
 * 사이드바의 접을 수 있는 메뉴 그룹. 링크는 `AdminShell` 이 만들어 children 으로 넘긴다.
 * 내비게이션 안의 하위 목록이라 `<details>` 대신 `aria-expanded` 버튼을 쓴다.
 */
export function AdminNavGroup({ id, label, open: initiallyOpen, containsActive, pending = 0, savedFallback, children }: {
  id: AdminNavigationGroupId;
  label: string;
  /** 첫 화면에서 펼쳐 둘지. 현재 화면이 속한 그룹이면 항상 펼친다. */
  open: boolean;
  containsActive: boolean;
  /** 접혔을 때 머리글에 합쳐 보여줄 대기 건수. */
  pending?: number;
  /** 아직 쿠키가 없을 때 저장의 출발점이 되는 접힘 목록(서버가 정한 기본값). */
  savedFallback: readonly string[];
  children: React.ReactNode;
}) {
  const listId = useId();
  const [open, setOpen] = useState(initiallyOpen);
  const [wasActive, setWasActive] = useState(containsActive);
  // 레이아웃은 이동해도 다시 그려지지 않으므로, 다른 그룹의 화면으로 옮겨 가면 여기서 펼친다.
  if (containsActive !== wasActive) {
    setWasActive(containsActive);
    if (containsActive) setOpen(true);
  }

  return (
    <div className="mb-3">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => {
          const next = !open;
          setOpen(next);
          remember(id, !next, savedFallback);
        }}
        className="flex w-full items-center gap-1 py-1 pl-2 pr-5 text-left text-label-small text-on-surface-variant hover:text-on-surface active:scale-100"
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          className={`h-3 w-3 flex-shrink-0 motion-safe:transition-transform ${open ? '' : '-rotate-90'}`}
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
        <span>{label}</span>
        {!open && pending > 0 && (
          <span
            aria-label={`접힌 메뉴에 처리할 건 ${pending}개`}
            className="md-numeric ml-auto rounded-full bg-primary px-1.5 text-label-small text-on-primary"
          >
            {pending > 99 ? '99+' : pending}
          </span>
        )}
      </button>
      <div id={listId} hidden={!open}>
        {children}
      </div>
    </div>
  );
}
