import { isValidElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

const pathRef = vi.hoisted(() => ({ value: '/name-change-requests' }));
vi.mock('next/navigation', () => ({ usePathname: () => pathRef.value }));
vi.mock('@/app/login/actions', () => ({ logoutAction: vi.fn() }));

import { AdminNavGroup } from '../AdminNavGroup';
import { AdminShell } from '../AdminShell';

type ElementProps = Record<string, unknown> & { children?: ReactNode };

function links(node: ReactNode): ElementProps[] {
  if (Array.isArray(node)) return node.flatMap(links);
  if (!isValidElement(node)) return [];
  const props = node.props as ElementProps;
  return [
    ...('href' in props ? [props] : []),
    ...links(props.children),
  ];
}

function text(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(text).join('');
  if (!isValidElement(node)) return '';
  return text((node.props as ElementProps).children);
}

/** AdminShell 이 각 메뉴 그룹에 넘긴 props. 접힘 상태는 그룹 컴포넌트 안에서만 바뀐다. */
function groups(node: ReactNode): ElementProps[] {
  if (Array.isArray(node)) return node.flatMap(groups);
  if (!isValidElement(node)) return [];
  const props = node.props as ElementProps;
  return [...(node.type === AdminNavGroup ? [props] : []), ...groups(props.children)];
}

describe('AdminShell', () => {
  it('마케팅 권한을 가진 운영자에게 워크스페이스로 이동하는 링크를 표시한다', () => {
    const menu = (role: 'operator' | 'viewer', marketingEnabled = true) => links(AdminShell({ children: null, role, marketingEnabled }))
      .find(props => props.href === '/marketing/');
    expect(text(menu('operator')?.children)).toBe('마케팅툴');
    expect(menu('viewer')).toBeUndefined();
    expect(menu('operator', false)).toBeUndefined();
  });

  it('대기 건이 있는 심사 메뉴에만 건수를 붙인다', () => {
    pathRef.value = '/';
    const items = links(AdminShell({ children: null, counts: { review: 3, nameChange: 0, pgMembers: 120 } }));
    const label = (href: string) => text(items.find((props) => props.href === href)?.children);

    expect(label('/review')).toBe('입점 심사3');
    expect(label('/name-change-requests')).toBe('이름 변경 심사');
    expect(label('/admin/pg-members')).toBe('PG 담당자 승인99+');
    expect(label('/buyers')).toBe('구매사');
  });

  it('이름 변경 심사 링크를 노출하고 현재 경로로 표시한다', () => {
    pathRef.value = '/name-change-requests';
    const item = links(AdminShell({ children: null }))
      .find((props) => props.href === '/name-change-requests');

    expect(item).toBeDefined();
    expect(item?.['aria-current']).toBe('page');
  });

  it('하위 경로에서도 이름 변경 심사 메뉴를 활성 상태로 유지한다', () => {
    pathRef.value = '/name-change-requests/history';
    const item = links(AdminShell({ children: null }))
      .find((props) => props.href === '/name-change-requests');

    expect(item?.['aria-current']).toBe('page');
  });

  it('접힌 그룹은 닫아서 그리되, 지금 보는 화면이 속한 그룹은 펼친다', () => {
    pathRef.value = '/review/abc';
    const open = Object.fromEntries(groups(AdminShell({ children: null, collapsed: ['queues', 'system'] }))
      .map(props => [props.id, props.open]));

    expect(open).toMatchObject({ home: true, queues: true, records: true, system: false });
  });

  it('접힌 그룹 머리글에 묶일 대기 건수를 그룹별로 합쳐 넘긴다', () => {
    pathRef.value = '/';
    const pending = Object.fromEntries(groups(AdminShell({ children: null, counts: { review: 3, nameChange: 1, pgMembers: 2 } }))
      .map(props => [props.id, props.pending]));

    expect(pending).toMatchObject({ home: 0, queues: 6, records: 0 });
  });

  it('내 패스키는 업무 메뉴 밖 계정 영역에 두고 현재 화면이면 표시한다', () => {
    pathRef.value = '/passkeys';
    const tree = AdminShell({ children: null });
    const inGroups = groups(tree).flatMap(props => links(props.children)).map(props => props.href);
    const passkeys = links(tree).find(props => props.href === '/passkeys');

    expect(inGroups).not.toContain('/passkeys');
    expect(passkeys?.['aria-current']).toBe('page');
  });
});
