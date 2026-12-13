import { describe, expect, it } from 'vitest';
import {
  ACCOUNT_NAVIGATION,
  ADMIN_NAVIGATION,
  ADMIN_NAVIGATION_GROUP_IDS,
  parseCollapsedGroups,
  resolveCollapsedGroups,
  serializeCollapsedGroups,
  visibleAccountNavigation,
  visibleNavigation,
} from '../admin-navigation';

describe('관리 메뉴 구성', () => {
  it('모든 화면이 업무 메뉴나 계정 메뉴 중 한 곳에 한 번씩만 있다', () => {
    const hrefs = [...ADMIN_NAVIGATION.flatMap(group => group.items), ...ACCOUNT_NAVIGATION].map(item => item.href);
    expect(new Set(hrefs).size).toBe(hrefs.length);
    expect([...hrefs].sort()).toEqual([
      '/', '/admin/pg-members', '/admins', '/agreement-rates', '/audit-log', '/buyers', '/consultations',
      '/docs-chat', '/docs-content/articles', '/docs-content/authors', '/docs-content/glossary', '/guest-journeys', '/instant-quotes', '/marketing/', '/metrics', '/name-change-requests',
      '/observability', '/passkeys', '/pg-recommendations', '/pg-status', '/review', '/rfps', '/search',
      '/sellers', '/tasks', '/users',
    ]);
  });

  it('그룹 키와 라벨이 겹치지 않고 키 목록과 순서가 같다', () => {
    expect(ADMIN_NAVIGATION.map(group => group.id)).toEqual([...ADMIN_NAVIGATION_GROUP_IDS]);
    expect(new Set(ADMIN_NAVIGATION.map(group => group.label)).size).toBe(ADMIN_NAVIGATION.length);
  });

  it('대기 건수가 붙는 메뉴는 모두 처리 대기 그룹에 있다', () => {
    const counted = ADMIN_NAVIGATION.flatMap(group => group.items.filter(item => item.countKey).map(() => group.id));
    expect(counted).toEqual(['queues', 'queues', 'queues']);
  });

  it('권한으로 메뉴가 모두 가려진 그룹은 머리글도 내보내지 않는다', () => {
    for (const role of ['viewer', 'reviewer', 'finance', 'operator', 'super_admin'] as const) {
      for (const marketing of [true, false]) {
        expect(visibleNavigation(role, marketing).every(group => group.items.length > 0)).toBe(true);
      }
    }
    // 조회 담당자는 시스템 관측·관리자 계정을 못 보지만 감사 로그가 남아 시스템 그룹은 유지된다.
    const system = visibleNavigation('viewer', false).find(group => group.id === 'system');
    expect(system?.items.map(item => item.href)).toEqual(['/audit-log']);
    expect(visibleNavigation('viewer', false).find(group => group.id === 'home')?.items.map(item => item.href)).toEqual(['/', '/search']);
  });

  it('내 패스키는 계정 메뉴로 모든 역할에게 보인다', () => {
    expect(visibleAccountNavigation('viewer').map(item => item.href)).toEqual(['/passkeys']);
  });
});

describe('접힌 그룹 쿠키', () => {
  it('알려진 그룹 키만 읽고 중복과 순서를 정리한다', () => {
    expect(parseCollapsedGroups('system.unknown.queues.system')).toEqual(['queues', 'system']);
    expect(parseCollapsedGroups('')).toEqual([]);
    expect(serializeCollapsedGroups(new Set(['system', 'home', 'bogus']))).toBe('home.system');
  });

  it('쿠키가 없으면 서비스 설정·시스템만 접고, 빈 값은 전부 펼친 상태로 본다', () => {
    expect(resolveCollapsedGroups(undefined)).toEqual(['settings', 'system']);
    expect(resolveCollapsedGroups('')).toEqual([]);
    expect(resolveCollapsedGroups('records')).toEqual(['records']);
  });
});
