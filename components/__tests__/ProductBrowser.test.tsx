// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ProductBrowser, type ProductBrowserEntry } from '../ProductBrowser';

afterEach(cleanup);

const entry = (id: string, name: string, category: string, groupName: string | null, keywords: string[] = []): ProductBrowserEntry => ({
  id, name, category, examples: '', keywords, groupName,
  content: <input aria-label={`${name} 메모`} defaultValue="" />,
});
const entries = [
  entry('ebook', '전자책', '도서·문구', '서점과 도서', ['이북']),
  entry('voucher', '모바일 상품권', '상품권·환금성 상품', null),
  entry('pen', '필기구', '도서·문구', null),
];

/** hidden 인 행은 접근성 트리에서 빠지므로 보이는 상품 이름만 모인다. */
const shown = () => screen.getAllByRole('listitem').map(item => item.querySelector('strong')?.textContent);

it('이름·검색어·연결 업종으로 찾고 개수를 알린다', () => {
  render(<ProductBrowser entries={entries} />);
  expect(shown()).toEqual(['전자책', '모바일 상품권', '필기구']);
  const search = screen.getByRole('searchbox', { name: '상품 검색' });
  fireEvent.change(search, { target: { value: '이북' } });
  expect(shown()).toEqual(['전자책']);
  fireEvent.change(search, { target: { value: '서점' } });
  expect(shown()).toEqual(['전자책']);
  expect(screen.getByRole('status').textContent).toContain('1');
  fireEvent.change(search, { target: { value: '없는 상품' } });
  expect(screen.queryAllByRole('listitem')).toEqual([]);
  expect(screen.getByText(/조건에 맞는 상품이 없어요/)).toBeTruthy();
});

it('분류와 업종 연결 여부로 거른다', () => {
  render(<ProductBrowser entries={entries} />);
  fireEvent.change(screen.getByRole('combobox', { name: '분류' }), { target: { value: '도서·문구' } });
  expect(shown()).toEqual(['전자책', '필기구']);
  fireEvent.change(screen.getByRole('combobox', { name: '업종 연결' }), { target: { value: 'unlinked' } });
  expect(shown()).toEqual(['필기구']);
  fireEvent.change(screen.getByRole('combobox', { name: '분류' }), { target: { value: '' } });
  expect(shown()).toEqual(['모바일 상품권', '필기구']);
});

it('연결 없는 상품은 기본 추천 PG로 안내한다고 적는다', () => {
  render(<ProductBrowser entries={entries} />);
  expect(screen.getAllByRole('listitem')[1].textContent).toContain('연결 없음 — 기본 추천 PG');
  expect(screen.getAllByRole('listitem')[0].textContent).toContain('업종: 서점과 도서');
});

it('필터로 가려졌다 돌아와도 입력 중이던 수정 값을 유지한다', () => {
  render(<ProductBrowser entries={entries} />);
  fireEvent.change(screen.getByLabelText('필기구 메모'), { target: { value: '작성 중' } });
  fireEvent.change(screen.getByRole('combobox', { name: '업종 연결' }), { target: { value: 'linked' } });
  expect(shown()).toEqual(['전자책']);
  fireEvent.change(screen.getByRole('combobox', { name: '업종 연결' }), { target: { value: 'all' } });
  expect((screen.getByLabelText('필기구 메모') as HTMLInputElement).value).toBe('작성 중');
});
