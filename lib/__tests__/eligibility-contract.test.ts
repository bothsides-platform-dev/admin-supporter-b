import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { it, expect } from 'vitest';

// Update both repositories together after running the shared behavior tests.
it.each([
  ['product-eligibility.ts', 'af25f947caa7259f3937101a51833966ff4352c62c7b85b85961568d7e0cbede'],
  ['product-routing.ts', '95c368396df0fdbc44695588c2d2987f25663a542e80b40eb596fded18d0d51c'],
  ['db/schema/pg-eligibility.ts', '9131828949b81b88a2de06edc5d9371e91819c7c6941fbfcf94d22fb2eecae88'],
])('구매사와 어드민이 같은 계약을 사용한다 · %s', (file, expected) => {
  const source = readFileSync('lib/' + file, 'utf8').replaceAll('\r\n', '\n');
  expect(createHash('sha256').update(source).digest('hex')).toBe(expected);
});
