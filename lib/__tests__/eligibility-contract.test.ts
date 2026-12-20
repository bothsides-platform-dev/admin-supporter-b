import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { it, expect } from 'vitest';

// Update both repositories together after running the shared behavior tests.
it.each([
  ['product-eligibility.ts', 'd9791294a133898df49ce640f46c3ab40cdf546f108ce25bdb06cc6d5468db7b'],
  ['product-routing.ts', '95c368396df0fdbc44695588c2d2987f25663a542e80b40eb596fded18d0d51c'],
  ['db/schema/pg-eligibility.ts', '7803673ec652553671eabd717d1ce7fd9b68042e503869348e0493d4e6d21435'],
])('구매사와 어드민이 같은 계약을 사용한다 · %s', (file, expected) => {
  const source = readFileSync('lib/' + file, 'utf8').replaceAll('\r\n', '\n');
  const peer = process.env.PG_ELIGIBILITY_PEER_DIR;
  if (peer) {
    const other = readFileSync(join(peer, 'lib', file), 'utf8').replaceAll('\r\n', '\n');
    expect(other, '두 저장소의 ' + file + ' 내용이 다릅니다.').toBe(source);
  }
  expect(createHash('sha256').update(source).digest('hex')).toBe(expected);
});
