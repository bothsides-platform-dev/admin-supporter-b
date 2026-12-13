import { hasPermission, type AdminPermission, type AdminRole } from './auth/permissions';
/** 메뉴 옆에 대기 건수를 붙일 항목의 키. */
export type AdminNavigationCountKey = 'review' | 'nameChange' | 'pgMembers';
export type AdminNavigationCounts = Partial<Record<AdminNavigationCountKey, number>>;
export type AdminNavigationItem = { href: string; label: string; permission: AdminPermission; countKey?: AdminNavigationCountKey; fullPage?: boolean };
/** 접힘 상태를 쿠키에 남길 때 쓰는 그룹 키. 라벨을 바꿔도 저장된 상태가 유지되도록 따로 둔다. */
export const ADMIN_NAVIGATION_GROUP_IDS = ['home', 'queues', 'records', 'insights', 'content', 'settings', 'system'] as const;
export type AdminNavigationGroupId = typeof ADMIN_NAVIGATION_GROUP_IDS[number];
export type AdminNavigationGroup = { id: AdminNavigationGroupId; label: string; items: AdminNavigationItem[] };
/** 운영자가 그 화면에서 하는 일로 묶는다: 시작점, 비워야 할 큐, 찾아보는 기록, 지켜보는 흐름, docs 콘텐츠, 서비스 규칙, 관리자·보안. */
export const ADMIN_NAVIGATION: AdminNavigationGroup[] = [
  { id: 'home', label: '홈', items: [
    { href: '/', label: '대시보드', permission: 'data.view' },
    { href: '/search', label: '고객 검색', permission: 'data.view' },
    { href: '/marketing/', label: '마케팅툴', permission: 'marketing.manage', fullPage: true },
  ] },
  { id: 'queues', label: '처리 대기', items: [
    { href: '/review', label: '입점 심사', permission: 'data.view', countKey: 'review' },
    { href: '/name-change-requests', label: '이름 변경 심사', permission: 'data.view', countKey: 'nameChange' },
    { href: '/admin/pg-members', label: 'PG 담당자 승인', permission: 'data.view', countKey: 'pgMembers' },
    { href: '/consultations', label: 'PG 상담 배정·지연', permission: 'data.view' },
    { href: '/tasks', label: '후속 업무', permission: 'data.view' },
  ] },
  { id: 'records', label: '고객·거래', items: [
    { href: '/buyers', label: '구매사', permission: 'data.view' },
    { href: '/sellers', label: '판매사', permission: 'data.view' },
    { href: '/users', label: '회원', permission: 'data.view' },
    { href: '/rfps', label: 'RFP', permission: 'data.view' },
  ] },
  { id: 'insights', label: '분석', items: [
    { href: '/metrics', label: '핵심 지표', permission: 'data.view' },
    { href: '/pg-status', label: 'PG사별 현황', permission: 'data.view' },
    { href: '/guest-journeys', label: '견적 작성 여정', permission: 'data.view' },
    { href: '/docs-chat', label: '문서 사이트 대화', permission: 'data.view' },
  ] },
  { id: 'content', label: '문서 사이트', items: [
    { href: '/docs-content/articles', label: '도입 가이드', permission: 'docs.edit' },
    { href: '/docs-content/glossary', label: '용어 사전', permission: 'docs.edit' },
    { href: '/docs-content/authors', label: '저자', permission: 'docs.edit' },
  ] },
  { id: 'settings', label: '서비스 설정', items: [
    { href: '/pg-recommendations', label: '업종 관리', permission: 'data.view' },
    { href: '/instant-quotes', label: 'PG 즉시 가입 견적', permission: 'data.view' },
    { href: '/agreement-rates', label: '장기합의서 수수료 기준', permission: 'data.view' },
  ] },
  { id: 'system', label: '시스템', items: [
    { href: '/observability', label: '시스템 관측', permission: 'observability.view' },
    { href: '/audit-log', label: '감사 로그', permission: 'audit.view' },
    { href: '/admins', label: '관리자 계정', permission: 'admin.manage' },
  ] },
];
/** 업무 메뉴가 아닌 개인 설정. 사이드바 아래 계정 정보 옆에 둔다. */
export const ACCOUNT_NAVIGATION: AdminNavigationItem[] = [
  { href: '/passkeys', label: '내 패스키', permission: 'data.view' },
];
/** The menu one role sees. The console shell and the marketing workspace both draw it from here. */
export function visibleNavigation(role: AdminRole, marketingEnabled: boolean) {
  return ADMIN_NAVIGATION.map(group => ({
    id: group.id,
    label: group.label,
    items: group.items.filter(item => hasPermission({ role }, item.permission) &&
      (item.permission !== 'marketing.manage' || marketingEnabled)),
  })).filter(group => group.items.length > 0); // 권한으로 다 가려진 그룹은 머리글도 남기지 않는다.
}
export function visibleAccountNavigation(role: AdminRole) {
  return ACCOUNT_NAVIGATION.filter(item => hasPermission({ role }, item.permission));
}
/** `/` 는 홈에서만, 나머지는 하위 경로까지 현재 메뉴로 본다. */
export function isActiveHref(pathname: string, href: string) {
  return href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(href + '/');
}

/**
 * 접은 그룹 목록. 콘솔과 마케팅툴 사이드바가 같은 출처에서 함께 쓴다.
 * 값은 그룹 키를 `.` 으로 잇는다(쿠키 값에 쉼표를 쓸 수 없다). 빈 값은 "전부 펼침"을 저장한 것이고,
 * 쿠키가 아예 없으면 아직 아무것도 접어본 적 없는 관리자라서 기본값을 쓴다.
 */
export const NAV_COLLAPSED_COOKIE = 'admin-nav-collapsed';
export function parseCollapsedGroups(value: string): AdminNavigationGroupId[] {
  const saved = new Set(value.split('.'));
  return ADMIN_NAVIGATION_GROUP_IDS.filter(id => saved.has(id));
}
export function serializeCollapsedGroups(ids: Iterable<string>): string {
  const keep = new Set(ids);
  return ADMIN_NAVIGATION_GROUP_IDS.filter(id => keep.has(id)).join('.');
}

/** 자주 열지 않는 설정·관리 그룹. 접기 상태를 한 번도 저장하지 않은 관리자에게는 접어 보여준다. */
const DEFAULT_COLLAPSED_GROUPS: ReadonlySet<AdminNavigationGroupId> = new Set(['settings', 'system']);

/** 서버에서만 정해 콘솔에는 초기 상태로, 마케팅툴에는 메뉴 응답의 `collapsedByDefault` 로 전달한다. */
export function isCollapsedByDefault(id: AdminNavigationGroupId): boolean {
  return DEFAULT_COLLAPSED_GROUPS.has(id);
}

/** 쿠키 값(없으면 undefined)에서 이번 요청의 접힌 그룹을 정한다. */
export function resolveCollapsedGroups(cookieValue: string | undefined): AdminNavigationGroupId[] {
  if (cookieValue === undefined) return ADMIN_NAVIGATION_GROUP_IDS.filter(isCollapsedByDefault);
  return parseCollapsedGroups(cookieValue);
}
