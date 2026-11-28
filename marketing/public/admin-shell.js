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
  { label: '운영 현황', items: [{ href: '/', label: '대시보드' }, { href: appPath('/'), label: '마케팅툴' }] },
];

export function adminSidebar(shell) {
  return el(
    'aside',
    { className: 'admin-side' },
    el('a', { className: 'admin-brand', href: '/' }, el('span', { className: 'admin-logo', 'aria-hidden': 'true' }), '서포트비 어드민'),
    el(
      'nav',
      { 'aria-label': '관리 메뉴' },
      ...(shell?.groups || fallback).map((group) =>
        el(
          'div',
          { className: 'admin-group' },
          el('p', {}, group.label),
          ...group.items.map((item) => {
            const a = el(
              'a',
              { href: item.href },
              el('span', {}, item.label),
              item.count
                ? el('span', { className: 'admin-count', 'aria-label': `대기 ${item.count}건` }, item.count > 99 ? '99+' : String(item.count))
                : null,
            );
            if (item.href === appPath('/')) a.setAttribute('aria-current', 'page');
            return a;
          }),
        ),
      ),
    ),
    shell && el('div', { className: 'admin-account' }, el('span', {}, shell.role), el('p', { title: shell.account }, shell.account)),
    el('form', { className: 'admin-foot', method: 'post', action: '/logout' }, el('button', { type: 'submit' }, '로그아웃'), themeToggle()),
  );
}
