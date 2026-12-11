import { describe, expect, it } from 'vitest';
import { orderProductsByCategory, productCategories } from '../product-category-order';

// 구매사 앱(bidit)과 같은 표를 쓴다.
const parse = (spec: string) => spec.split(', ').map(item => { const [name, category] = item.split(':'); return { name, category }; });

describe('orderProductsByCategory', () => {
  it.each([
    [1, 'a1:A, b1:B, a2:A', [], 'a1, a2, b1'],
    [2, 'a1:A, b1:B, a2:A', ['B', 'A'], 'b1, a1, a2'],
    [3, 'a1:A, c1:C, b1:B', ['B', 'A'], 'b1, a1, c1'],
    [4, 'c1:C, a1:A, d1:D, b1:B', ['B'], 'b1, c1, a1, d1'],
    [5, 'a1:A, b1:B', ['Z', 'B', 'A'], 'b1, a1'],
    [6, 'a2:A, b1:B, a1:A', ['B', 'A'], 'b1, a2, a1'],
  ])('공유 사례 %i', (_n, products, order, expected) => {
    expect(orderProductsByCategory(parse(products), order).map(product => product.name).join(', ')).toBe(expected);
  });

  it('입력을 바꾸지 않는다', () => {
    const products = parse('a1:A, b1:B');
    orderProductsByCategory(products, ['B', 'A']);
    expect(products.map(product => product.name)).toEqual(['a1', 'b1']);
  });
});

describe('productCategories', () => {
  it('처음 나오는 순서대로 중복 없이 모은다', () => {
    expect(productCategories(parse('c1:C, a1:A, c2:C, b1:B, a2:A'))).toEqual(['C', 'A', 'B']);
    expect(productCategories([])).toEqual([]);
  });
});
