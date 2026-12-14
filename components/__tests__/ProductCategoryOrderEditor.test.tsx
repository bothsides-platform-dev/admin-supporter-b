// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ProductCategoryOrderEditor } from '../ProductCategoryOrderEditor';

afterEach(cleanup);

const categories = [{ name: '도서·문구', count: 2 }, { name: '식품·음료', count: 1 }, { name: '상품권', count: 3 }];
const names = () => screen.getAllByRole('listitem').map(item => item.querySelector('.font-semibold')?.textContent);
const hidden = (container: HTMLElement) => [...container.querySelectorAll<HTMLInputElement>('input[type="hidden"][name="category"]')].map(input => input.value);

it('위로·아래로 버튼이 보이는 순서와 보내는 순서를 함께 바꾼다', () => {
  const { container } = render(<ProductCategoryOrderEditor categories={categories} disabled={false} action={vi.fn()} />);
  expect(names()).toEqual(['도서·문구', '식품·음료', '상품권']);
  fireEvent.click(screen.getByRole('button', { name: '‘상품권’ 위로' }));
  expect(names()).toEqual(['도서·문구', '상품권', '식품·음료']);
  expect(hidden(container)).toEqual(['도서·문구', '상품권', '식품·음료']);
  fireEvent.click(screen.getByRole('button', { name: '‘도서·문구’ 아래로' }));
  expect(hidden(container)).toEqual(['상품권', '도서·문구', '식품·음료']);
  expect(screen.getAllByRole('listitem')[0].textContent).toContain('상품 3개');
});

it('첫 행의 위로와 마지막 행의 아래로는 꺼져 있다', () => {
  render(<ProductCategoryOrderEditor categories={categories} disabled={false} action={vi.fn()} />);
  expect((screen.getByRole('button', { name: '‘도서·문구’ 위로' }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: '‘상품권’ 아래로' }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: '‘식품·음료’ 위로' }) as HTMLButtonElement).disabled).toBe(false);
});

it('옮기면 새 위치를 알리고, 같은 버튼에 포커스를 둔다', () => {
  render(<ProductCategoryOrderEditor categories={categories} disabled={false} action={vi.fn()} />);
  const up = screen.getByRole('button', { name: '‘상품권’ 위로' });
  up.focus();
  fireEvent.click(up);
  expect(screen.getByRole('status').textContent).toBe('‘상품권’ 2번째');
  expect(document.activeElement).toBe(screen.getByRole('button', { name: '‘상품권’ 위로' }));
});

it('경계에서 눌렀던 버튼이 꺼지면 같은 행의 다른 버튼에 포커스를 둔다', () => {
  render(<ProductCategoryOrderEditor categories={categories} disabled={false} action={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: '‘식품·음료’ 위로' }));
  expect(screen.getByRole('status').textContent).toBe('‘식품·음료’ 1번째');
  expect(document.activeElement).toBe(screen.getByRole('button', { name: '‘식품·음료’ 아래로' }));
});

it('처음대로는 바뀐 뒤에만 켜지고 처음 순서로 되돌린다', () => {
  const { container } = render(<ProductCategoryOrderEditor categories={categories} disabled={false} action={vi.fn()} />);
  const reset = screen.getByRole('button', { name: '처음대로' }) as HTMLButtonElement;
  expect(reset.disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: '‘상품권’ 위로' }));
  expect(reset.disabled).toBe(false);
  fireEvent.click(reset);
  expect(hidden(container)).toEqual(['도서·문구', '식품·음료', '상품권']);
  expect(reset.disabled).toBe(true);
});

it('조회 전용이면 모든 버튼이 꺼지고 저장 버튼이 없다', () => {
  render(<ProductCategoryOrderEditor categories={categories} disabled action={vi.fn()} />);
  expect(screen.getAllByRole('button').every(button => (button as HTMLButtonElement).disabled)).toBe(true);
  expect(screen.queryByRole('button', { name: '순서 저장' })).toBeNull();
});

it('저장하면 지금 순서의 분류를 폼 액션으로 보낸다', () => {
  const action = vi.fn();
  render(<ProductCategoryOrderEditor categories={categories} disabled={false} action={action} />);
  fireEvent.click(screen.getByRole('button', { name: '‘상품권’ 위로' }));
  fireEvent.click(screen.getByRole('button', { name: '순서 저장' }));
  expect(action).toHaveBeenCalledTimes(1);
  expect((action.mock.calls[0][0] as FormData).getAll('category')).toEqual(['도서·문구', '상품권', '식품·음료']);
});

it('손잡이로 여러 칸을 옮기고 처음대로 되돌린다', () => {
  const { container } = render(<ProductCategoryOrderEditor categories={categories} disabled={false} action={vi.fn()} />);
  const handle = screen.getByRole('button', { name: '상품권 순서 이동' });
  handle.setPointerCapture = vi.fn();
  handle.hasPointerCapture = () => true;
  screen.getAllByRole('listitem').forEach((row, index) => {
    Object.defineProperty(row, 'offsetHeight', { value: index === 1 ? 72 : 48 });
  });
  fireEvent.pointerDown(handle, { pointerId: 1, isPrimary: true, button: 0, clientY: 160 });
  fireEvent.pointerMove(handle, { pointerId: 1, clientY: 30 });
  fireEvent.pointerUp(handle, { pointerId: 1 });
  expect(hidden(container)).toEqual(['상품권', '도서·문구', '식품·음료']);
  fireEvent.click(screen.getByRole('button', { name: '처음대로' }));
  expect(hidden(container)).toEqual(categories.map(category => category.name));
});
