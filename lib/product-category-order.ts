// 판매 상품 분류 순서 규칙. 구매사 앱(bidit)의 lib/rfp/product-selection.ts 와 똑같이 유지한다.
// products 는 (표시 순서, 이름) 순으로, categoryOrder 는 저장한 순서(표시 순서, 분류 이름)로 들어온다.
// 저장한 분류가 먼저, 저장하지 않은 분류는 상품 목록에 처음 나오는 순서로 뒤에 놓인다. 한 분류 안의 상품 순서는 그대로다.
export function orderProductsByCategory<T extends { category: string }>(products: readonly T[], categoryOrder: readonly string[]): T[] {
  const saved = new Map(categoryOrder.map((category, index) => [category, index]));
  const firstSeen = new Map<string, number>();
  for (const product of products) if (!firstSeen.has(product.category)) firstSeen.set(product.category, firstSeen.size);
  const rank = (category: string) => saved.get(category) ?? categoryOrder.length + firstSeen.get(category)!;
  return products
    .map((product, index) => ({ product, index }))
    .sort((a, b) => rank(a.product.category) - rank(b.product.category) || a.index - b.index)
    .map(({ product }) => product);
}

/** 상품 목록에 처음 나오는 순서대로 모은 분류. */
export function productCategories(products: readonly { category: string }[]): string[] {
  return [...new Set(products.map(product => product.category))];
}
