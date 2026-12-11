// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { AdminNavGroup } from '../AdminNavGroup';

const savedCookie = () => document.cookie.split('; ').find(c => c.startsWith('admin-nav-collapsed='));

afterEach(() => {
  cleanup();
  document.cookie = 'admin-nav-collapsed=; Path=/; Max-Age=0';
});

function group(props: { open?: boolean; containsActive?: boolean; savedFallback?: string[] } = {}) {
  const { open = true, containsActive = false, savedFallback = [] } = props;
  return (
    <AdminNavGroup id="queues" label="처리 대기" open={open} containsActive={containsActive} pending={2} savedFallback={savedFallback}>
      <span>입점 심사</span>
    </AdminNavGroup>
  );
}

describe('AdminNavGroup 접기', () => {
  it('머리글을 누르면 목록을 숨기고, 다시 누르면 보여준다', () => {
    render(group());
    const toggle = screen.getByRole('button', { name: /처리 대기/ });
    const list = document.getElementById(toggle.getAttribute('aria-controls')!)!;

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(list.hidden).toBe(true);
    expect(screen.getByLabelText('접힌 메뉴에 처리할 건 2개')).toBeTruthy();

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(list.hidden).toBe(false);
  });

  it('쿠키가 없으면 서버가 정한 기본 접힘 목록에서 출발해 저장한다', () => {
    render(group({ savedFallback: ['system'] }));
    fireEvent.click(screen.getByRole('button', { name: /처리 대기/ }));
    expect(savedCookie()).toBe('admin-nav-collapsed=queues.system');
  });

  it('모두 다시 펼치면 쿠키를 지우지 않고 빈 값으로 남겨 기본값으로 돌아가지 않게 한다', () => {
    render(group({ savedFallback: ['system'] }));
    document.cookie = 'admin-nav-collapsed=queues; Path=/';
    const toggle = screen.getByRole('button', { name: /처리 대기/ });
    fireEvent.click(toggle); // 접힘 → 저장값에서 그대로
    fireEvent.click(toggle); // 다시 펼침
    expect(savedCookie()).toBe('admin-nav-collapsed=');
  });

  it('접어 둔 그룹의 화면으로 이동하면 펼치되, 그 펼침은 저장하지 않는다', () => {
    const { rerender } = render(group({ open: false }));
    expect(screen.getByRole('button', { name: /처리 대기/ }).getAttribute('aria-expanded')).toBe('false');

    rerender(group({ open: false, containsActive: true }));
    expect(screen.getByRole('button', { name: /처리 대기/ }).getAttribute('aria-expanded')).toBe('true');
    expect(savedCookie()).toBeUndefined();
  });
});
