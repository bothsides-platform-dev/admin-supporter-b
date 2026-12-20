import { z } from 'zod';
import {
  assessProducts,
  channels,
  comparisonKey,
  eligibilityRuleSchema,
  kstDay,
  productFactsSchema,
  publishedSchema,
  ruleProblem,
  templates,
  yesNoQuestion,
  type Catalog,
  type EligibilityRule,
  type ProductFacts,
  type PgRules,
} from './product-eligibility';

export const receiptLabels = {
  unknown: '수신 미확인',
  requested: '요청함',
  partial: '일부 수신',
  received: '수신 완료',
  none: '불가 항목 없음 확인',
};
export const reviewLabels = {
  review: '재확인 필요',
  reference: '참고',
  block: '입점 불가',
  conditional: '조건부 불가',
};
const date = z.union([z.iso.date(), z.literal('')]).default('');
export const materialSchema = z
  .object({
    title: z.string().trim().min(1).max(120),
    source: z.string().trim().min(1).max(500),
    received: z.iso.date(),
    asOf: date,
    scope: z.string().trim().min(1).max(500),
    owner: z.string().trim().min(1).max(80),
  })
  .strict();
const receiptSchema = materialSchema.extend({
  id: z.uuid(),
  revision: z.int().positive(),
  original: z.string().max(60000),
});
export type Material = z.infer<typeof materialSchema>;
export const profileSchema = z
  .object({
    materials: z.array(receiptSchema).max(100).default([]),
    status: z.enum(['unknown', 'requested', 'partial', 'received', 'none']).default('unknown'),
    owner: z.string().trim().max(80).default(''),
    source: z.string().trim().max(500).default(''),
    scope: z.string().trim().max(500).default(''),
    requested: date,
    due: date,
    received: date,
    next: date,
  })
  .strict()
  .refine(
    (p) => !['none', 'partial', 'received'].includes(p.status) || !!(p.received && p.source && p.scope),
    {
      message: '회신을 받은 날짜, 자료 출처와 적용 범위를 적어 주세요.',
    },
  )
  .refine((p) => !p.due || !p.requested || p.requested <= p.due, {
    message: '회신 예정일이 요청일보다 빨라요.',
  });
export type Receipt = z.infer<typeof profileSchema>;
export const draftSchema = z
  .object({
    rule: eligibilityRuleSchema.extend({ channels: z.array(z.enum(channels)).max(4) }),
    review: z.enum(['review', 'reference', 'block', 'conditional']),
    coverage: z.enum(['unconfirmed', 'admission', 'limited']).default('unconfirmed'),
    original: z.string().trim().min(1).max(1000),
    source: z.string().trim().max(500),
    confirmed: date,
    note: z.string().trim().max(1000),
    next: date,
    owner: z.string().trim().max(80),
    conflict: z.string().trim().max(500),
    resolution: z.string().trim().max(1000).default(''),
    restricted: productFactsSchema,
    normal: productFactsSchema,
  })
  .strict();
export type Draft = z.infer<typeof draftSchema>;
export const stateSchema = z.object({
  revision: z.number().int().nonnegative(),
  profile: profileSchema,
  drafts: z.array(draftSchema).max(500),
  published: publishedSchema,
  // Server-owned lifecycle state. Client edits cannot clear a previous publication.
  pausedIds: z.array(z.uuid()).max(500).default([]),
});
export type State = z.infer<typeof stateSchema>;
export function emptyState(): State {
  return { revision: 0, profile: profileSchema.parse({}), drafts: [], published: [], pausedIds: [] };
}
export function newDraft(id: string, title: string, profile: Receipt): Draft {
  const name = title.replace(/^\[분류 [^\]]+\]\s*/, '').trim();
  const question =
    Object.values(templates).find((q) => q.triggers.some((t) => comparisonKey(t) === comparisonKey(name))) ??
    yesNoQuestion(
      'sale-' + id,
      '고객이 ‘' + name.slice(0, 80) + '’ 상품을 구매하나요?',
      name ? [name.slice(0, 80)] : [],
    );
  return {
    rule: {
      id,
      revision: 1,
      title: title.slice(0, 120),
      kind: 'block',
      target: 'question',
      channels: [],
      starts: kstDay(),
      question,
      disallow: [question.key === 'chat' ? 'paid' : 'yes'],
    },
    review: 'review',
    coverage: 'unconfirmed',
    original: title,
    source: profile.source,
    confirmed: '',
    note: '',
    conflict: '',
    resolution: '',
    next: profile.next,
    owner: profile.owner,
    restricted: { mainProducts: '' },
    normal: { mainProducts: '' },
  };
}
export function importDiff(drafts: Draft[], raw: string) {
  const lines = raw
    .split(/\r?\n/)
    .map((x) => x.trim().replace(/^[•*\-]\s*/, ''))
    .filter(Boolean);
  const seen = new Map(drafts.map((d) => [comparisonKey(d.original), d.original]));
  const unique = new Map<string, string>();
  for (const line of lines) if (comparisonKey(line)) unique.set(comparisonKey(line), line);
  const added = [...unique].filter(([k]) => !seen.has(k)).map(([, v]) => v);
  const changed = [...unique].filter(([k, v]) => seen.has(k) && seen.get(k) !== v).map(([, v]) => v);
  return {
    added,
    changed,
    duplicates: lines.length - added.length - changed.length,
    missing: [...seen].filter(([k]) => !unique.has(k)).map(([, v]) => v),
  };
}
// Use the same industry fields as a buyer who chose a catalog product or typed a name.
// The question identifier includes these fields, so publication must check the same input.
export function sampleFacts(catalog: Catalog, facts: ProductFacts): ProductFacts {
  const mainProducts = facts.mainProducts.trim();
  const product = catalog.products.find((p) => p.id === facts.productId);
  const industryGroupId = facts.industryGroupId ?? product?.groupId ?? undefined;
  const custom = facts.customIndustryName?.trim().replace(/\s+/g, ' ');
  return {
    ...facts,
    mainProducts,
    industryGroupId,
    customIndustryName: industryGroupId ? undefined : custom || (product?.name ?? mainProducts).slice(0, 100),
  };
}
export function checkSample(draft: Draft, pgId: string, catalog: Catalog, facts: ProductFacts) {
  const date = draft.rule.starts;
  return assessProducts(sampleFacts(catalog, facts), catalog, [{ pgId, rules: [draft.rule] }], date);
}
export function releaseProblem(
  draft: Draft,
  catalog: Catalog,
  pgId: string,
  others: EligibilityRule[],
  shared: EligibilityRule[] = [],
) {
  if (draft.coverage !== 'admission') return '입점 자체가 불가하다고 확인한 항목만 적용할 수 있어요.';
  if (
    draft.rule.question?.period &&
    (!Number.isInteger(draft.rule.question.period.amount) ||
      draft.rule.question.period.amount < 1 ||
      draft.rule.question.period.amount > 3650)
  )
    return '기간은 1~3650 사이의 정수로 입력해 주세요.';
  if (!draft.rule.channels.length) return '제외할 신청 경로를 하나 이상 선택해 주세요.';
  if (draft.review !== draft.rule.kind)
    return '참고·재확인 항목은 적용할 수 없어요. 불가 여부를 확인해 주세요.';
  if (!draft.source || !draft.confirmed || !draft.note || draft.confirmed > kstDay())
    return '확인한 자료의 출처와 확인일, 적용 근거를 적어 주세요.';
  if (draft.conflict && !draft.resolution.trim())
    return '서로 다른 자료가 있어요. PG사에 재확인한 범위와 근거를 기록해 주세요.';
  if (draft.rule.ends && draft.rule.ends < kstDay())
    return '이미 종료된 규칙이에요. 적용 기간을 확인해 주세요.';
  const issue = ruleProblem(draft.rule, catalog);
  if (issue) return issue;
  if (
    others.some((r) => r.id !== draft.rule.id && comparisonKey(r.title) === comparisonKey(draft.rule.title))
  )
    return '같은 이름의 적용 항목이 있어요. 기존 항목을 수정해 주세요.';
  const question = draft.rule.question;
  if (question) {
    const current = new Map(
      question.choices.flatMap((c) =>
        (c.requiredBy ?? []).map((word) => [comparisonKey(word), c.id] as const),
      ),
    );
    for (const other of [...others, ...shared]) {
      if (
        other.id === draft.rule.id ||
        other.question?.key !== question.key ||
        (other.ends && other.ends < draft.rule.starts) ||
        (draft.rule.ends && other.starts > draft.rule.ends) ||
        !other.channels.some((c) => draft.rule.channels.includes(c))
      )
        continue;
      for (const choice of other.question.choices)
        for (const phrase of choice.requiredBy ?? []) {
          const mapped = current.get(comparisonKey(phrase));
          if (mapped && mapped !== choice.id)
            return (
              '‘' + phrase + '’의 필수 답변이 ‘' + other.title + '’와 달라요. 같은 답으로 정리해 주세요.'
            );
        }
    }
  }
  for (const which of ['restricted', 'normal'] as const) {
    const result = checkSample(draft, pgId, catalog, draft[which]);
    if (result.questions.length) {
      const label = which === 'restricted' ? '불가 예문' : '정상 예문';
      return '‘적용 전후 확인’에서 ' + label + '의 판매 상품을 확인하고 남은 질문에 답해 주세요.';
    }
    if (
      result.configurationError ||
      result.error ||
      result.black ||
      !!result.blocked.length !== (which === 'restricted')
    ) {
      return which === 'restricted'
        ? '불가 예문에서 이 PG사가 제외되는지 확인해 주세요.'
        : '정상 예문이 이 규칙을 통과하는지 확인해 주세요.';
    }
  }
  return undefined;
}
export type PreviewCatalog = Catalog & {
  candidates: Record<string, string[]>;
  defaults: string[];
  partners: string[];
  missingSignupDefaults?: string[];
  billing: string[];
  white: string[];
};
export type PgRow = { id: string; name: string; status: string; state: State };
export type Revision = {
  id: string;
  at: string;
  actor: string;
  action: string;
  reason: string;
  version: number;
  draft?: Draft;
};
export function previewRules(rows: PgRow[], draft: Draft, pgId: string): PgRules[] {
  return rows.map((r) => ({
    pgId: r.id,
    rules:
      r.id === pgId
        ? [...r.state.published.filter((x) => x.id !== draft.rule.id), draft.rule]
        : r.state.published,
  }));
}
