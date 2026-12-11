// 토스 상품 분류 화면이 쓰는 순수 함수. 분류 값·선택지는 코드에 두지 않는다 — 모두 테이블에서 읽는다
// (토스 목록은 레포에 넣지 않는다. 구매사 저장소 docs/DEPLOY_LIGHTSAIL.md 의 `토스 상품 분류` 절).

export type TossChoice = { code: string; name: string };

/** 화면과 저장이 다루는 한 행. raw 는 토스 원본(콘솔에서 더한 행은 null)이고 콘솔은 바꾸지 않는다. */
export type TossProductCategoryRow = {
  id: string;
  code: string;
  sortOrder: number;
  fullName: string;
  originName: string;
  groupCode: string;
  groupName: string;
  keywords: string[];
  description: string | null;
  disclaimer: string | null;
  cautionCode: string | null;
  cautionName: string | null;
  shapeCode: string | null;
  shapeName: string | null;
  wirelessCode: string | null;
  wirelessName: string | null;
  liquidityCode: string | null;
  liquidityName: string | null;
  isLiquidity: boolean;
  raw: unknown;
  source: string | null;
  capturedOn: string | null;
};

/** 토스 원본의 구분 칸 이름. 뜻을 우리 말로 바꿔 부르지 않고 토스 필드 이름을 같이 보여준다. */
export const TOSS_CHOICE_FIELDS = [
  { key: 'caution', label: '취급 구분', tossField: 'cautionLevel' },
  { key: 'shape', label: '형태 구분', tossField: 'shapeType' },
  { key: 'wireless', label: '무선 구분', tossField: 'wirelessProductType' },
  { key: 'liquidity', label: '환금성 구분', tossField: 'liquidityProductType' },
] as const;
export type TossChoiceKey = (typeof TOSS_CHOICE_FIELDS)[number]['key'];

export type TossCategoryOptions = { groups: TossChoice[] } & Record<TossChoiceKey, TossChoice[]>;

const pairOf = (row: TossProductCategoryRow, key: TossChoiceKey): TossChoice | null => {
  const code = row[`${key}Code`];
  const name = row[`${key}Name`];
  return code && name ? { code, name } : null;
};

/** 테이블에 있는 묶음과 구분 값. 처음 나온 순서(표시 순서)대로, 코드마다 하나다. */
export function tossCategoryOptions(rows: readonly TossProductCategoryRow[]): TossCategoryOptions {
  const collect = (pick: (row: TossProductCategoryRow) => TossChoice | null) => {
    const seen = new Map<string, TossChoice>();
    for (const row of [...rows].sort((a, b) => a.sortOrder - b.sortOrder)) {
      const pair = pick(row);
      if (pair && !seen.has(pair.code)) seen.set(pair.code, pair);
    }
    return [...seen.values()];
  };
  return {
    groups: collect((row) => ({ code: row.groupCode, name: row.groupName })),
    caution: collect((row) => pairOf(row, 'caution')),
    shape: collect((row) => pairOf(row, 'shape')),
    wireless: collect((row) => pairOf(row, 'wireless')),
    liquidity: collect((row) => pairOf(row, 'liquidity')),
  };
}

/** 묶음과 이름으로 만든 전체 이름. 토스 원본은 이 모양이지만 몇 행은 글자가 다르다 — 그 행은 이름이나 묶음을 바꿀 때만 다시 만든다. */
export const tossFullName = (groupName: string, originName: string) => `${groupName} > ${originName}`;

type TossOriginal = {
  originName: string;
  groupCode: string;
  groupName: string;
  keywords: string[];
  description: string | null;
  disclaimer: string | null;
} & Record<`${TossChoiceKey}Code`, string | null>;

const text = (value: unknown) => (typeof value === 'string' && value !== '' ? value : null);
const codeOf = (value: unknown) => (value && typeof value === 'object' ? text((value as { code?: unknown }).code) : null);

/** 토스 원본(raw)에서 콘솔이 고칠 수 있는 칸만 꺼낸다. 원본이 없거나 모양이 다르면 null. 빈 문자열은 비어 있는 것으로 본다(적재와 같다). */
export function tossOriginal(raw: unknown): TossOriginal | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const group = Array.isArray(r.categoryDepth) ? (r.categoryDepth[0] as Record<string, unknown> | undefined) : undefined;
  const originName = text(r.originName);
  const groupCode = text(group?.code);
  const groupName = text(group?.name);
  if (!originName || !groupCode || !groupName || !Array.isArray(r.keywords)) return null;
  return {
    originName, groupCode, groupName,
    keywords: r.keywords.filter((k): k is string => typeof k === 'string'),
    description: text(r.description),
    disclaimer: text(r.disclaimer),
    cautionCode: codeOf(r.cautionLevel),
    shapeCode: codeOf(r.shapeType),
    wirelessCode: codeOf(r.wirelessProductType),
    liquidityCode: codeOf(r.liquidityProductType),
  };
}

/** 토스 원본과 달라진 칸의 이름. 원본이 없는 행(콘솔에서 더한 행)은 null. */
export function changedFromToss(row: TossProductCategoryRow): string[] | null {
  const original = tossOriginal(row.raw);
  if (!original) return null;
  const changed: string[] = [];
  if (row.originName !== original.originName) changed.push('이름');
  if (row.groupCode !== original.groupCode || row.groupName !== original.groupName) changed.push('묶음');
  if (JSON.stringify(row.keywords) !== JSON.stringify(original.keywords)) changed.push('검색어');
  if (row.description !== original.description) changed.push('설명');
  if (row.disclaimer !== original.disclaimer) changed.push('안내문');
  for (const field of TOSS_CHOICE_FIELDS) {
    if (row[`${field.key}Code`] !== original[`${field.key}Code`]) changed.push(field.label);
  }
  return changed;
}
