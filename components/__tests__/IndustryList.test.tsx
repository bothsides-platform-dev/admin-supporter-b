// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { IndustryList, type IndustryListEntry } from '../IndustryList';

afterEach(cleanup);

const entries: IndustryListEntry[] = [
  { id: 'book', name: '서적 판매', mccCode: '5942', risk: 'white', pgNames: ['가나페이', '다라페이'], productNames: ['전자책', '참고서'] },
  { id: 'care', name: '방문 돌봄', mccCode: null, risk: 'black', pgNames: [], productNames: [] },
  { id: 'trip', name: '여행 상품', mccCode: null, risk: 'unconfigured', pgNames: ['다라페이'], productNames: ['패키지 여행'] },
];

const names = () => screen.getAllByRole('link').map(link => link.getAttribute('href'));

it('업종마다 상세 화면으로 가는 링크와 추천 PG 순서·상품 수를 보여준다', () => {
  render(<IndustryList entries={entries} />);
  expect(names()).toEqual(['/pg-recommendations/book', '/pg-recommendations/care', '/pg-recommendations/trip']);
  const book = screen.getAllByRole('link')[0].textContent ?? '';
  expect(book).toContain('가나페이 → 다라페이');
  expect(book).toContain('상품 2개');
  expect(screen.getAllByRole('link')[1].textContent).toContain('추천 PG 없음');
});

it('업종 이름뿐 아니라 소속 상품과 추천 PG사 이름으로도 찾는다', () => {
  render(<IndustryList entries={entries} />);
  const search = screen.getByRole('searchbox', { name: '업종 검색' });
  fireEvent.change(search, { target: { value: '전자책' } });
  expect(names()).toEqual(['/pg-recommendations/book']);
  fireEvent.change(search, { target: { value: '다라페이' } });
  expect(names()).toEqual(['/pg-recommendations/book', '/pg-recommendations/trip']);
  fireEvent.change(search, { target: { value: '돌봄' } });
  expect(names()).toEqual(['/pg-recommendations/care']);
});

it('접수 기준으로 거르고, 맞는 업종이 없으면 안내한다', () => {
  render(<IndustryList entries={entries} />);
  fireEvent.click(screen.getByRole('button', { name: /^Black/ }));
  expect(names()).toEqual(['/pg-recommendations/care']);
  expect(screen.getByRole('status').textContent).toContain('1');
  fireEvent.change(screen.getByRole('searchbox', { name: '업종 검색' }), { target: { value: '전자책' } });
  expect(screen.queryAllByRole('link')).toEqual([]);
  expect(screen.getByText(/조건에 맞는 업종이 없어요/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '전체' }));
  expect(names()).toEqual(['/pg-recommendations/book']);
});
