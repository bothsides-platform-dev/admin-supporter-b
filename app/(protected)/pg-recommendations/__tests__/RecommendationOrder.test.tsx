// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { RecommendationOrder } from '../RecommendationOrder';

it('드래그와 버튼 이동 후 저장 순위를 갱신하고 다시 선택한 PG를 끝에 붙인다', () => {
  const sellers = ['A', 'B', 'C'].map(id => ({ id, name: id }));
  const { container } = render(<form><RecommendationOrder initial={sellers}>
    <input type="checkbox" name="candidate" value="B" data-name="B" defaultChecked />
  </RecommendationOrder></form>);
  const ranks = () => {
    const data = new FormData(container.querySelector('form')!);
    return sellers.map(s => data.get(`${s.id}:order`));
  };
  const handle = screen.getByRole('button', { name: 'A 순서 이동' });
  handle.setPointerCapture = vi.fn();
  handle.hasPointerCapture = () => true;
  for (const row of screen.getAllByRole('listitem')) Object.defineProperty(row, 'offsetHeight', { value: 48 });
  screen.getByRole('list').style.rowGap = '4px';
  fireEvent.pointerDown(handle, { pointerId: 1, isPrimary: true, button: 0, clientY: 10 });
  fireEvent.pointerMove(handle, { pointerId: 1, clientY: 115 });
  fireEvent.pointerUp(handle, { pointerId: 1 });
  expect(ranks()).toEqual(['3', '1', '2']);
  fireEvent.click(screen.getByRole('button', { name: 'A 위로' }));
  expect(ranks()).toEqual(['2', '1', '3']);
  fireEvent.click(screen.getByRole('checkbox'));
  expect(ranks()).toEqual(['1', null, '2']);
  fireEvent.click(screen.getByRole('checkbox'));
  expect(ranks()).toEqual(['1', '3', '2']);
});
