// The Support-B console sidebar, drawn from the menu the console reports for this admin.
import { appPath } from './app-path.js';
import { el } from './ui.js';

const sun = [
  ['circle', { cx: 12, cy: 12, r: 4 }],
  ...[
    [12, 2, 12, 4], [12, 20, 12, 22], [2, 12, 4, 12], [20, 12, 22, 12],
    [4.22, 4.22, 5.64, 5.64], [18.36, 18.36, 19.78, 19.78], [4.22, 19.78, 5.64, 18.36], [18.36, 5.64, 19.78, 4.22],
  ].map(([x1, y1, x2, y2]) => ['line', { x1, y1, x2, y2 }]),
];
const moon = [['path', { d: 'M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z' }]];

function icon(shapes) {
  const make = (tag, attrs) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
    return node;
  };
  const svg = make('svg', {
    viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'aria-hidden': 'true',
  });
  svg.append(...shapes.map(([tag, attrs]) => make(tag, attrs)));
  return svg;
}

function themeToggle() {
  const root = document.documentElement;
  const toggle = el('button', { type: 'button', className: 'admin-theme', 'aria-label': '테마 전환' });
  const draw = () => toggle.replaceChildren(icon(root.classList.contains('dark') ? sun : moon));
  toggle.addEventListener('click', () => {
    const next = root.classList.contains('dark') ? 'light' : 'dark';
    try {
      localStorage.setItem('admin-theme', next);
    } catch {}
    root.classList.toggle('dark', next === 'dark');
    draw();
  });
  draw();
  return toggle;
}

// Without the console's menu the sidebar still leads back to it.
const fallback = [
  { label: '홈', items: [{ href: '/', label: '대시보드' }, { href: appPath('/'), label: '마케팅툴' }] },
];

// Shared with the console (same origin, same cookie): group keys joined by '.', an empty value
// means "all open", and no cookie at all means the console's defaults apply.
const collapsedCookie = 'admin-nav-collapsed';
function savedCollapsed() {
  const entry = document.cookie.split('; ').find((c) => c.startsWith(collapsedCookie + '='));
  if (entry === undefined) return undefined;
  return decodeURIComponent(entry.slice(collapsedCookie.length + 1)).split('.').filter((id) => /^[a-z]{1,20}$/.test(id));
}
function remember(id, collapsed, fallbackIds) {
  const next = new Set(savedCollapsed() ?? fallbackIds);
  if (collapsed) next.add(id);
  else next.delete(id);
  const secure = location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `${collapsedCookie}=${[...next].join('.')}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`;
}

const count = (value, label) =>
  el('span', { className: 'admin-count', 'aria-label': label }, value > 99 ? '99+' : String(value));

function menuLink(item) {
  const a = el('a', { href: item.href }, el('span', {}, item.label), item.count ? count(item.count, `대기 ${item.count}건`) : null);
  if (item.href === appPath('/')) a.setAttribute('aria-current', 'page');
  return a;
}

// A group the console keyed can fold; the fallback menu and older payloads keep a plain heading.
function menuGroup(group, defaults) {
  const links = group.items.map(menuLink);
  if (!group.id) return el('div', { className: 'admin-group' }, el('p', {}, group.label), ...links);
  const here = group.items.some((item) => item.href === appPath('/'));
  const pending = group.items.reduce((sum, item) => sum + (item.count || 0), 0);
  const list = el('div', { id: 'admin-group-' + group.id }, ...links);
  const badge = pending ? count(pending, `접힌 메뉴에 처리할 건 ${pending}개`) : null;
  const toggle = el(
    'button',
    { type: 'button', 'aria-controls': list.id },
    icon([['path', { d: 'm6 9 6 6 6-6' }]]),
    el('span', {}, group.label),
    badge,
  );
  const show = (open) => {
    toggle.setAttribute('aria-expanded', String(open));
    list.hidden = !open;
    if (badge) badge.hidden = open;
  };
  show(here || !(savedCollapsed() ?? defaults).includes(group.id));
  toggle.addEventListener('click', () => {
    const open = toggle.getAttribute('aria-expanded') !== 'true';
    show(open);
    remember(group.id, !open, defaults);
  });
  return el('div', { className: 'admin-group' }, toggle, list);
}

export function adminSidebar(shell) {
  const groups = shell?.groups || fallback;
  const defaults = groups.filter((group) => group.id && group.collapsedByDefault).map((group) => group.id);
  return el(
    'aside',
    { className: 'admin-side' },
    el('a', { className: 'admin-brand', href: '/' }, el('span', { className: 'admin-logo', 'aria-hidden': 'true' }), '서포트비 어드민'),
    el('nav', { 'aria-label': '관리 메뉴' }, ...groups.map((group) => menuGroup(group, defaults))),
    shell && el('div', { className: 'admin-account' }, el('span', {}, shell.role), el('p', { title: shell.account }, shell.account)),
    shell?.accountItems?.length
      ? el('div', { className: 'admin-personal' }, ...shell.accountItems.map((item) => el('a', { href: item.href }, item.label)))
      : null,
    el('form', { className: 'admin-foot', method: 'post', action: '/logout' }, el('button', { type: 'submit' }, '로그아웃'), themeToggle()),
  );
}
