import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AdminNavGroup } from '../AdminNavGroup';

const render = (open: boolean, pending = 0) => renderToStaticMarkup(
  <AdminNavGroup id="queues" label="처리 대기" open={open} containsActive={false} pending={pending} savedFallback={[]}>
    <span>입점 심사</span>
  </AdminNavGroup>,
);

describe('AdminNavGroup', () => {
  it('펼친 그룹은 버튼에 펼침 상태를 알리고 목록을 보여준다', () => {
    const html = render(true, 3);
    expect(html).toContain('aria-expanded="true"');
    expect(html).not.toContain('hidden=""');
    // 펼쳐 있으면 메뉴마다 건수가 보이므로 머리글에 합계를 다시 붙이지 않는다.
    expect(html).not.toContain('접힌 메뉴에');
  });

  it('접힌 그룹은 목록을 숨기고 머리글에 대기 합계를 붙인다', () => {
    const html = render(false, 120);
    expect(html).toContain('aria-expanded="false"');
    expect(html).toMatch(/<div id="[^"]+" hidden="">/);
    expect(html).toContain('aria-label="접힌 메뉴에 처리할 건 120개"');
    expect(html).toContain('99+');
    // 메뉴 항목의 `대기 N건` 라벨과 겹치면 라벨로 찾는 테스트가 두 곳을 잡는다.
    expect(html).not.toMatch(/대기 \d+건/);
  });

  it('버튼이 제어하는 목록을 가리킨다', () => {
    const html = render(true);
    const controls = html.match(/aria-controls="([^"]+)"/)?.[1];
    expect(controls).toBeTruthy();
    expect(html).toContain(`id="${controls}"`);
  });
});
