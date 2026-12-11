import { describe, expect, it } from 'vitest';
import { changedFromToss, tossCategoryOptions, tossFullName, tossOriginal, type TossProductCategoryRow } from '../toss-product-categories';

// 모두 지어낸 값이다 — 토스 분류 값이 아니다.
const raw = {
  code: 'GRPA-001', fullName: '가상 묶음 > 연습 물건', originName: '연습 물건',
  categoryDepth: [{ code: 'GRPA', name: '가상 묶음', level: 1 }, { code: 'GRPA-001', name: '연습 물건', level: 2 }],
  keywords: ['하나', '둘'], description: '', disclaimer: null,
  cautionLevel: { code: 'C_OK', name: '되는 것' }, liquidityProductType: null,
  shapeType: { code: 'S_ONE', name: '모양 하나' }, wirelessProductType: { code: 'W_ONE', name: '무선 하나' }, isLiquidity: false,
};
const row = (over: Partial<TossProductCategoryRow> = {}): TossProductCategoryRow => ({
  id: 'id-1', code: 'GRPA-001', sortOrder: 1, fullName: '가상 묶음 > 연습 물건', originName: '연습 물건', groupCode: 'GRPA', groupName: '가상 묶음',
  keywords: ['하나', '둘'], description: null, disclaimer: null, cautionCode: 'C_OK', cautionName: '되는 것', shapeCode: 'S_ONE', shapeName: '모양 하나',
  wirelessCode: 'W_ONE', wirelessName: '무선 하나', liquidityCode: null, liquidityName: null, isLiquidity: false,
  raw, source: 'https://example.test/seed', capturedOn: '2026-12-10', ...over,
});

describe('tossOriginal', () => {
  it('원본에서 고칠 수 있는 칸만 꺼내고 빈 문자열은 비어 있는 것으로 본다', () => {
    expect(tossOriginal(raw)).toEqual({
      originName: '연습 물건', groupCode: 'GRPA', groupName: '가상 묶음', keywords: ['하나', '둘'], description: null, disclaimer: null,
      cautionCode: 'C_OK', shapeCode: 'S_ONE', wirelessCode: 'W_ONE', liquidityCode: null,
    });
  });
  it('원본이 없거나 모양이 다르면 null', () => {
    expect(tossOriginal(null)).toBeNull();
    expect(tossOriginal([raw])).toBeNull();
    expect(tossOriginal({ ...raw, categoryDepth: [] })).toBeNull();
    expect(tossOriginal({ ...raw, keywords: '하나' })).toBeNull();
  });
});

describe('changedFromToss', () => {
  it('원본 그대로면 빈 목록, 달라진 칸은 이름으로, 원본이 없으면 null', () => {
    expect(changedFromToss(row())).toEqual([]);
    expect(changedFromToss(row({ keywords: ['둘', '하나'] }))).toEqual(['검색어']);
    expect(changedFromToss(row({ groupName: '바뀐 묶음', liquidityCode: 'L_ONE', description: '설명' }))).toEqual(['묶음', '설명', '환금성 구분']);
    expect(changedFromToss(row({ raw: null }))).toBeNull();
  });
  it('전체 이름은 비교하지 않는다 — 콘솔이 이름을 바꿀 때 다시 만드는 값이다', () => {
    expect(changedFromToss(row({ fullName: '다른 글자' }))).toEqual([]);
    expect(tossFullName('가상 묶음', '연습 물건')).toBe('가상 묶음 > 연습 물건');
  });
});

describe('tossCategoryOptions', () => {
  it('묶음과 구분 값을 표시 순서대로 코드마다 하나씩 모은다', () => {
    const rows = [
      row({ id: '3', sortOrder: 3, groupCode: 'GRPB', groupName: '다른 묶음', cautionCode: 'C_NO', cautionName: '안 되는 것', liquidityCode: 'L_ONE', liquidityName: '환금 하나' }),
      row({ id: '1', sortOrder: 1 }),
      row({ id: '2', sortOrder: 2, shapeCode: null, shapeName: null }),
    ];
    expect(tossCategoryOptions(rows)).toEqual({
      groups: [{ code: 'GRPA', name: '가상 묶음' }, { code: 'GRPB', name: '다른 묶음' }],
      caution: [{ code: 'C_OK', name: '되는 것' }, { code: 'C_NO', name: '안 되는 것' }],
      shape: [{ code: 'S_ONE', name: '모양 하나' }],
      wireless: [{ code: 'W_ONE', name: '무선 하나' }],
      liquidity: [{ code: 'L_ONE', name: '환금 하나' }],
    });
    expect(tossCategoryOptions([])).toEqual({ groups: [], caution: [], shape: [], wireless: [], liquidity: [] });
  });
});
