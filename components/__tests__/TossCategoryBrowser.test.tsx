// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { TossCategoryBrowser, type TossCategoryBrowserEntry } from '../TossCategoryBrowser';

afterEach(cleanup);

// 모두 지어낸 값이다 — 토스 분류 값이 아니다.
const entry = (id: string, name: string, groupName: string, cautionName: string | null, changed: string[] | null, keywords: string[] = []): TossCategoryBrowserEntry => ({
  id, code: `${id.toUpperCase()}-001`, name, groupName, keywords, description: null, cautionName, changed,
  href: `/pg-recommendations/toss-categories/${id}`,
});
const entries = [
  entry('aaaa', '연습 물건', '가상 묶음', '되는 것', [], ['연습']),
  entry('bbbb', '고친 물건', '가상 묶음', '안 되는 것', ['이름', '검색어']),
  entry('cccc', '더한 물건', '다른 묶음', null, null),
];

const shown = () => screen.getAllByRole('listitem').map(item => item.querySelector('strong')?.textContent);

it('이름·코드·검색어로 찾고 개수를 알린다', () => {
  render(<TossCategoryBrowser entries={entries} />);
  expect(shown()).toEqual(['연습 물건', '고친 물건', '더한 물건']);
  const search = screen.getByRole('searchbox', { name: '분류 검색' });
  fireEvent.change(search, { target: { value: '연습' } });
  expect(shown()).toEqual(['연습 물건']);
  fireEvent.change(search, { target: { value: 'cccc-001' } });
  expect(shown()).toEqual(['더한 물건']);
  expect(screen.getByRole('status').textContent).toContain('1');
  fireEvent.change(search, { target: { value: '없는 분류' } });
  expect(screen.queryAllByRole('listitem')).toEqual([]);
  expect(screen.getByText(/조건에 맞는 분류가 없어요/)).toBeTruthy();
});

it('묶음·취급 구분·토스 원본과의 차이로 거른다', () => {
  render(<TossCategoryBrowser entries={entries} />);
  fireEvent.change(screen.getByRole('combobox', { name: '묶음' }), { target: { value: '가상 묶음' } });
  expect(shown()).toEqual(['연습 물건', '고친 물건']);
  fireEvent.change(screen.getByRole('combobox', { name: '취급 구분' }), { target: { value: '안 되는 것' } });
  expect(shown()).toEqual(['고친 물건']);
  fireEvent.change(screen.getByRole('combobox', { name: '묶음' }), { target: { value: '' } });
  fireEvent.change(screen.getByRole('combobox', { name: '취급 구분' }), { target: { value: '' } });
  const origin = screen.getByRole('combobox', { name: '토스 원본과 비교' });
  fireEvent.change(origin, { target: { value: 'changed' } });
  expect(shown()).toEqual(['고친 물건']);
  fireEvent.change(origin, { target: { value: 'untouched' } });
  expect(shown()).toEqual(['연습 물건']);
  fireEvent.change(origin, { target: { value: 'added' } });
  expect(shown()).toEqual(['더한 물건']);
});

it('고친 칸과 더한 분류를 줄에 표시하고, 줄을 누르면 그 분류의 수정 화면으로 간다', () => {
  render(<TossCategoryBrowser entries={entries} />);
  expect(screen.getByText('고침: 이름, 검색어')).toBeTruthy();
  expect(screen.getByText('여기서 더함')).toBeTruthy();
  const links = screen.getAllByRole('link');
  expect(links.map(link => link.getAttribute('href'))).toEqual([
    '/pg-recommendations/toss-categories/aaaa',
    '/pg-recommendations/toss-categories/bbbb',
    '/pg-recommendations/toss-categories/cccc',
  ]);
  expect(links[2].textContent).toContain('더한 물건');
});
