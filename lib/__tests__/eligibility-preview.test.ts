import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  sampleFacts,
  checkSample,
  releaseProblem,
  emptyState,
  newDraft,
  type PgRow,
  type PreviewCatalog,
} from '../eligibility-editor';
import { kstDay, templates, type EligibilityRule, type ProductFacts } from '../product-eligibility';
import { previewRoutes } from '../eligibility-preview';
import { tossReference } from '../toss-eligibility-reference';

const pgId = randomUUID(),
  other = randomUUID(),
  groupId = randomUUID(),
  productId = randomUUID();
const rows: PgRow[] = [
  { id: pgId, name: '가 결제', status: 'active', state: emptyState() },
  { id: other, name: '나 결제', status: 'active', state: emptyState() },
  { id: randomUUID(), name: '테스트 결제', status: 'active', state: emptyState() },
  { id: randomUUID(), name: '다 결제', status: 'suspended', state: emptyState() },
];
const catalog: PreviewCatalog = {
  groups: [{ id: groupId, name: '쇼핑몰', black: false }],
  products: [{ id: productId, name: '의류', groupId }],
  candidates: { [groupId]: [pgId] },
  partners: [pgId, other],
  defaults: rows.map((p) => p.id),
  white: [groupId],
  billing: [pgId],
};
const rule: EligibilityRule = {
  id: randomUUID(),
  revision: 2,
  kind: 'block',
  title: '의류',
  starts: '2026-12-01',
  channels: ['consult', 'signup', 'instant', 'billing'],
  target: 'product',
  targetId: productId,
  disallow: [],
};
const preview = (rules: EligibilityRule[], facts: ProductFacts = { mainProducts: '의류' }) =>
  previewRoutes({ rows, catalog, pgId, day: '2026-12-20', facts, policies: [{ pgId, rules }] });

describe('어드민에서 확인한 신규 계약 경로와 원본 자료', () => {
  it('채팅 질문을 생략해도 추가 판매 상품의 업종을 확인한다', () => {
    const facts = { mainProducts: '의류, ChatGPT 이용권', productOrigin: 'manual' as const, productId };
    const first = preview([], facts);
    expect(first.questions.map((q) => q.prompt)).toEqual(['‘ChatGPT 이용권’도 ‘의류’에 해당하나요?']);
    const no = preview([], {
      ...facts,
      productAnswers: [{ questionId: first.questions[0].id, choices: [{ id: 'no' }] }],
    });
    expect(no.channels).toEqual({
      consult: '후보 유지',
      instant: '상담만 가능',
      signup: '상담만 가능',
      billing: '상담만 가능',
    });
    expect(preview([], { ...facts, mainProducts: '의류, 전화 02-123-4567 문자 가능' }).channels.instant).toBe(
      '후보 유지',
    );
  });
  it('배송·부정 안내만 있을 때 미리 보기에서도 결제 대상을 확인한다', () => {
    for (const mainProducts of [
      '안내 - 술은 판매하지 않아요',
      '판매 안내 - 술은 판매하지 않습니다',
      '[공지사항] – 해외에는 판매하지 않습니다',
      '배송 안내 — 술은 판매 안 함',
      '카톡 문의 - 술은 판매하지 않아요',
      '배송은 무료 - 술은 판매하지 않아요',
      '카톡 문의 문자 문의 - 술은 판매하지 않아요',
      '참고 - 술은 판매하지 않아요',
      '술은 판매하지 않고 있어요',
      '그 외에는 판매하지 않아요',
      '해외에는 판매하지 않습니다',
      '술은 판매하지 않습니다. 배송은 2~3일 소요',
      '술은 판매하지 않아요 카톡 문의',
      '카톡 문의 술은 판매하지 않아요',
      '유료 대화권은 판매하지 않아요. 주문은 전화로만 받습니다',
      '술은 판매하지 않아요.배송은 무료',
      '무료 배송 이벤트 중',
      '배송은 무료, 카톡 문의',
    ]) {
      const sample = preview([], { mainProducts });
      expect(sample.questions.map((q) => q.prompt)).toEqual(['고객이 결제하면 무엇을 받나요?']);
      expect(sample.channels.signup).toBe('답변 확인 필요');
      expect(sample.channels.billing).toBe('답변 확인 필요');
    }
  });
  it('판매하지 않는 품목 뒤에 연락과 배송 안내를 덧붙여도 앞의 실제 상품을 유지한다', () => {
    for (const message of [
      '술은 판매하지 않아요',
      '술은 판매하지 않아요 카톡 문의',
      '술은 판매하지 않습니다. 배송은 2~3일 소요',
      '술은 판매하지 않아요(카톡 문의)',
      '술은 판매하지 않고 있어요 전화 문의',
      '술은 판매하지 않아요.배송은 무료',
      '술은 판매하지 않아요, 카톡 문의',
    ]) {
      const sample = preview([], { mainProducts: '수제 케이크 - ' + message });
      expect(sample.questions, message).toEqual([]);
      expect(sample.channels.signup, message).toBe('후보 유지');
      expect(sample.channels.billing, message).toBe('후보 유지');
      const title = preview([], { mainProducts: '안내 - ' + message });
      expect(title.channels.signup, message).toBe('답변 확인 필요');
      expect(title.channels.billing, message).toBe('답변 확인 필요');
    }
  });
  it('예전에 저장한 정상 예문에 안내만 있으면 필요한 답을 받고 다시 적용할 수 있다', () => {
    const draft = newDraft(rule.id, '피규어', emptyState().profile);
    draft.rule.channels = ['signup', 'billing'];
    draft.review = 'block';
    draft.coverage = 'admission';
    draft.source = '심사 기준표';
    draft.note = '제휴와 정기결제 가입 제외';
    draft.confirmed = draft.rule.starts;
    draft.restricted = { mainProducts: '피규어' };
    const restricted = checkSample(draft, pgId, catalog, draft.restricted).questions[0];
    draft.restricted.productAnswers = [{ questionId: restricted.id, choices: [{ id: 'yes' }] }];
    for (const mainProducts of ['술은 판매하지 않습니다', '배송은 2~3일 소요']) {
      draft.normal = { mainProducts };
      expect(releaseProblem(draft, catalog, pgId, [])).toContain('‘적용 전후 확인’에서 정상 예문');
      const question = checkSample(draft, pgId, catalog, draft.normal).questions[0];
      draft.normal.productAnswers = [{ questionId: question.id, choices: [{ id: 'name', detail: '의류' }] }];
      expect(releaseProblem(draft, catalog, pgId, [])).toBeUndefined();
    }
    draft.normal = { mainProducts: '의류, 그 외에는 판매하지 않아요' };
    expect(releaseProblem(draft, catalog, pgId, [])).toBeUndefined();
  });
  it('안내가 끝난 문장과 뒤에 실제 판매 품목이 이어지는 문장을 구분한다', () => {
    const notices = [
      '안내 - 술은 판매하지 않아요',
      '판매 안내 - 술은 판매하지 않습니다',
      '[공지사항] – 해외에는 판매하지 않습니다',
      '배송 안내 — 술은 판매 안 함',
      '카톡 문의 - 술은 판매하지 않아요',
      '배송은 무료 - 술은 판매하지 않아요',
      '카톡 문의 문자 문의 - 술은 판매하지 않아요',
      '참고 - 술은 판매하지 않아요',
      '그 외에는 판매하지 않아요',
      '의류 외에는 판매하지 않아요',
      '의류 말고는 판매 안 함',
      '해외에는 판매하지 않습니다',
      '국외에는 판매하지 않아요',
      '판매용 술은 판매하지 않아요',
      '술은 판매하지 않습니다. 배송은 2~3일 소요',
      '술은 판매하지 않아요 카톡 문의',
      '배송은 2~3일 소요',
      '배송은 2~3일 소요됩니다',
      '무료 배송 이벤트 중',
      '전국 무료 배송',
      '주문은 홈페이지에서 받습니다',
      '주문은 전화로만 받습니다',
      '상담은 채팅으로 진행',
      '술은 판매하지 않고 있어요',
    ];
    for (const note of notices) {
      const result = preview([], { mainProducts: '의류, ' + note });
      expect(result.questions).toEqual([]);
      expect(result.channels).toEqual(preview([], { mainProducts: '의류' }).channels);
      expect(result.channels.signup).toBe('후보 유지');
    }
    for (const name of [
      '배송은 택배로 하는 꽃',
      '무료 배송 이벤트 대행',
      '주문은 홈페이지에서 받는 꽃다발',
      '주문은 전화로만 받는 수제 가구',
      '상담은 채팅으로 진행하는 학습지',
      '전국 무료 배송 케이크',
    ]) {
      const result = preview([], { mainProducts: '의류, ' + name });
      expect(result.channels.signup).toBe('상담만 가능');
      expect(result.channels.billing).toBe('상담만 가능');
    }
  });
  it('최초 즉시 견적과 선택한 PG의 기존 견적 재확인을 구분한다', () => {
    const otherRule: EligibilityRule = {
      ...rule,
      kind: 'conditional',
      target: 'question',
      targetId: undefined,
      channels: ['instant'],
      disallow: ['no'],
      question: {
        key: 'more-products',
        prompt: '추가 상품은 무엇인가요?',
        multi: false,
        triggers: ['의류'],
        exceptions: [],
        choices: [
          { id: 'no', label: '제한 품목' },
          { id: 'other', label: '그 밖의 상품', detail: true },
        ],
      },
    };
    const sample = (target: string, answers?: ProductFacts['productAnswers']) =>
      previewRoutes({
        rows,
        pgId: target,
        day: '2026-12-20',
        catalog: { ...catalog, candidates: { [groupId]: [pgId, other] } },
        facts: { mainProducts: '의류', productOrigin: 'manual', productId, productAnswers: answers },
        policies: [{ pgId: other, rules: [otherRule] }],
      });
    const first = sample(pgId);
    expect(first.channels.instant).toBe('답변 확인 필요');
    expect(first.instantRecheck).toBe('후보 유지');
    expect(sample(other).instantRecheck).toBe('답변 확인 필요');
    const answers = [
      { questionId: first.questions[0].id, choices: [{ id: 'other', detail: '수제 비누, 카톡 문의' }] },
    ];
    expect(sample(pgId, answers).channels.instant).toBe('상담만 가능');
    expect(sample(pgId, answers).instantRecheck).toBe('후보 유지');
    expect(sample(other, answers).instantRecheck).toBe('상담만 가능');
  });
  it.each(['수제 비누', '수제 비누, 카톡 문의', '수제 비누, 수제 비누', '수제 비누, 전화 010-1234-5678'])(
    'PG 추가 질문에 미등록 상품 하나와 문의를 적으면 상담만 열어 둔다 · %s',
    (detail) => {
      const rules: EligibilityRule[] = [
        {
          ...rule,
          kind: 'conditional',
          target: 'question',
          targetId: undefined,
          disallow: ['excluded'],
          question: {
            key: 'more-products',
            prompt: '의류 외에 어떤 상품을 판매하나요?',
            multi: false,
            triggers: ['의류'],
            exceptions: [],
            choices: [
              { id: 'excluded', label: '제한 품목' },
              { id: 'other', label: '그 밖의 상품', detail: true },
            ],
          },
        },
      ];
      const facts: ProductFacts = {
        mainProducts: '의류',
        productOrigin: 'manual',
        productId,
        industryGroupId: groupId,
      };
      const [q] = preview(rules, facts).questions;
      const answer = { questionId: q.id, choices: [{ id: 'other', detail }] };
      const result = preview(rules, { ...facts, productAnswers: [answer] });
      expect(result.questions).toEqual([]);
      expect(result.channels).toEqual({
        consult: '후보 유지',
        instant: '상담만 가능',
        signup: '상담만 가능',
        billing: '상담만 가능',
      });
    },
  );

  it('경위가 기록되지 않은 예문은 직접 선택으로 간주하지 않고 상품 없는 분석 업종을 그대로 판정한다', () => {
    const legacy = { mainProducts: '맞춤 서비스', productId };
    expect(sampleFacts(catalog, legacy).productOrigin).toBeUndefined();
    expect(preview([rule], legacy).questions.map((q) => q.prompt)).toEqual([
      '실제로 판매하는 상품이 ‘의류’에 해당하나요?',
    ]);
    const groupSample = {
      mainProducts: '맞춤 서비스',
      industryGroupId: groupId,
      productOrigin: 'analysis' as const,
    };
    expect(sampleFacts(catalog, groupSample).productId).toBeUndefined();
    expect(
      preview([{ ...rule, target: 'industry', targetId: groupId }], groupSample).questions.map(
        (q) => q.prompt,
      ),
    ).toEqual(['실제로 판매하는 상품이 ‘쇼핑몰’에 해당하나요?']);
  });
  it('등록명 중간의 괄호와 별도 문의 문구를 구분한다', () => {
    const facts = { mainProducts: '카톡 문의 (문자 문의), 전화 010-1234-5678' };
    expect(preview([], facts).channels.signup).toBe('답변 확인 필요');
    const result = previewRoutes({
      rows,
      pgId,
      day: '2026-12-20',
      facts,
      policies: [],
      catalog: { ...catalog, products: [{ id: productId, groupId, name: '카톡 문의 문자 문의' }] },
    });
    expect(result.channels.signup).toBe('후보 유지');
    expect(result.channels.billing).toBe('후보 유지');
  });
  it.each(['상담 서비스', '전화 상담(서비스)', '전화 상담 [서비스]'])(
    '상담 상품 표기를 유지한다 · %s',
    (mainProducts) => {
      const result = preview([], { mainProducts });
      expect(result.questions).toEqual([]);
      expect(result.channels.signup).toBe('후보 유지');
      expect(result.channels.billing).toBe('후보 유지');
    },
  );
  it.each([
    '(카톡 문의, 문자 문의)',
    '카톡 문의; 기타',
    '카톡 문의 | 미정',
    '카톡 문의 (미정)',
    '카톡 문의 (문자 문의)',
    '(카톡 문의)(문자 문의)',
    '카톡 문의 ++ 문자 문의',
    '전화 010-1234-5678+ 문자 문의',
    '[카톡 문의／문자 문의]',
  ])('여러 연락 방법만 적으면 가입과 정기결제 모두 결제 대상을 다시 묻는다 · %s', (detail) => {
    const [chat] = preview([], { mainProducts: '채팅' }).questions;
    const first = preview([], { mainProducts: detail });
    expect(first.questions[0]?.prompt).toBe('고객이 결제하면 무엇을 받나요?');
    const again = preview([], {
      mainProducts: '채팅',
      productAnswers: [{ questionId: chat.id, choices: [{ id: 'other', detail }] }],
    });
    expect(again.questions[0]?.error).toBeTruthy();
    for (const result of [first, again]) {
      expect(result.channels.signup).toBe('답변 확인 필요');
      expect(result.channels.billing).toBe('답변 확인 필요');
    }
  });
  it('자동 선택한 제한 상품을 부정하고 확인된 다른 상품이 없으면 기본 상담만 남긴다', () => {
    const sample = (productAnswers?: ProductFacts['productAnswers']) =>
      previewRoutes({
        rows,
        pgId,
        day: '2026-12-20',
        policies: [{ pgId, rules: [{ ...rule, channels: ['consult'] }] }],
        facts: { mainProducts: '떡 문의', productId, productOrigin: 'auto', productAnswers },
        catalog: { ...catalog, products: [{ id: productId, name: '떡', groupId }] },
      });
    const [q] = sample().questions;
    const denied = sample([{ questionId: q.id, choices: [{ id: 'no' }] }]);
    expect(denied.entry).toBe('기본 후보 가 결제, 나 결제 · 상담만 가능');
    expect(denied.channels).toEqual({
      consult: '후보 유지',
      instant: '상담만 가능',
      signup: '상담만 가능',
      billing: '상담만 가능',
    });
  });
  it('후보가 소진되면 활성 기본 후보만 남고 특정 PG 직접 신청은 제외된다', () => {
    const before = preview([]);
    expect(before.entry).toBe('업종 후보 가 결제');
    expect(before.channels).toEqual({
      consult: '후보 유지',
      instant: '후보 유지',
      signup: '후보 유지',
      billing: '후보 유지',
    });
    const result = preview([rule]);
    expect(result.entry).toBe('기본 후보 나 결제');
    expect(result.channels).toEqual({
      consult: '후보 제외',
      instant: '후보 제외',
      signup: '후보 제외',
      billing: '후보 제외',
    });
    expect(result.evidence).toContain('의류 · 제외');
  });
  it('가운뎃점 표기가 달라도 제한 품목을 확인하고 반복·문의 문구를 별도 상품으로 세지 않는다', () => {
    const blocked = randomUUID();
    const sample = (mainProducts: string) =>
      previewRoutes({
        rows,
        pgId,
        day: '2026-12-20',
        policies: [],
        facts: { mainProducts, productId, productOrigin: 'manual' },
        catalog: {
          ...catalog,
          groups: [...catalog.groups, { id: blocked, name: '제한 업종', black: true }],
          products: [...catalog.products, { id: randomUUID(), name: '술', groupId: blocked }],
        },
      });
    for (const text of [
      '의류ㆍ술',
      '의류・제한 업종',
      '닭강정과 제한 업종',
      '약과 제한 업종',
      '치약과 술',
      '의류•술',
      '의류‧술',
      '의류、술',
      '의류／술',
      '의류, 상담 술',
    ]) {
      expect(sample(text).entry).toBe('답변 확인 필요');
    }
    for (const text of ['바지, 바지', '바지, 기타', '바지, 문의는 전화로']) {
      expect(sample(text).channels.instant).toBe('후보 유지');
    }
  });
  it('상담 상품을 추가 품목으로 보고 구매사가 적은 구분 기호를 질문에 그대로 표시한다', () => {
    const sample = (mainProducts: string) =>
      preview([], { mainProducts, productId, productOrigin: 'manual' });
    expect(sample('의류, 커피ㆍ우유').questions[0].prompt).toBe('‘커피ㆍ우유’도 ‘의류’에 해당하나요?');
    expect(sample('의류, 상담 서비스').entry).toBe('답변 확인 필요');
    expect(sample('바지, 상담 서비스').channels.instant).toBe('상담만 가능');
    for (const note of [
      '상담은 전화로',
      '문의 바랍니다',
      '상담 후 결제 가능',
      '상담 후 결제',
      '카톡 문의',
      '상담 24시간',
      '대량 구매 문의 환영',
    ]) {
      expect(sample('바지, ' + note).channels.instant).toBe('후보 유지');
      expect(sample('의류, ' + note).questions).toEqual([]);
    }
    for (const item of [
      '상담 1회권',
      '상담 60분',
      '상담 시간권',
      '대량 문자 상담',
      '상담 플랫폼',
      '전화상담 대행',
      '문의 게시판 솔루션',
      '상담 1회 5만원',
    ]) {
      expect(sample('의류, ' + item).entry).toBe('답변 확인 필요');
    }
  });
  it('직접 고른 상품에만 등록된 연락 표현도 판매 품목으로 확인한다', () => {
    const sample = previewRoutes({
      rows,
      pgId,
      day: '2026-12-20',
      policies: [],
      facts: { mainProducts: '전화 상담, 바지', productId, productOrigin: 'manual' },
      catalog: {
        ...catalog,
        products: [{ ...catalog.products[0], name: '심리 서비스', keywords: ['전화 상담'] }],
      },
    });
    expect(sample.questions.map((q) => q.prompt)).toEqual(['‘바지’도 ‘심리 서비스’에 해당하나요?']);
  });
  it('직접 고른 예시와 한 미등록 품목은 확인 답에 따라 구분하고 PG 제한은 계속 적용한다', () => {
    const run = (productAnswers?: ProductFacts['productAnswers'], rules: EligibilityRule[] = []) =>
      previewRoutes({
        rows,
        catalog: {
          ...catalog,
          products: [{ ...catalog.products[0], examples: '티셔츠', keywords: ['원피스'] }],
        },
        pgId,
        day: '2026-12-20',
        facts: {
          mainProducts: '티셔츠, 바지, 원피스',
          productId,
          productOrigin: 'manual',
          productAnswers,
        },
        policies: [{ pgId, rules }],
      });
    const initial = run();
    expect(initial.entry).toBe('답변 확인 필요');
    expect(initial.questions).toHaveLength(1);
    const answer = (id: 'yes' | 'no') => [{ questionId: initial.questions[0].id, choices: [{ id }] }];
    expect(run(answer('yes')).channels.signup).toBe('후보 유지');
    expect(run(answer('no')).channels.signup).toBe('상담만 가능');
    expect(run(answer('yes'), [rule]).channels.signup).toBe('후보 제외');
  });
  it('전체 접수 불가 업종에서도 PG 개별 규칙의 일치 근거는 구분해 보여준다', () => {
    const result = previewRoutes({
      rows,
      catalog: { ...catalog, groups: catalog.groups.map((g) => ({ ...g, black: true })) },
      facts: { mainProducts: '의류' },
      policies: [{ pgId, rules: [rule] }],
      day: '2026-12-20',
      pgId,
    });
    expect(result.entry).toBe('전체 접수 불가');
    expect(result.channels.signup).toBe('전체 접수 불가');
    expect(result.evidence).toContain('의류 · 개별 규칙만 보면 제외');
  });
  it('가입 전용 규칙은 상담과 정기결제를 허용하고 제휴 주소를 사용하는 즉시 견적을 함께 제외한다', () => {
    const result = preview([{ ...rule, channels: ['signup'] }]);
    expect(result.entry).toBe('업종 후보 가 결제');
    expect(result.channels).toEqual({
      consult: '후보 유지',
      instant: '후보 제외',
      signup: '후보 제외',
      billing: '후보 유지',
    });
  });
  it('질문과 예외에 따라 추천이 달라지고 미수신 PG의 후보 자격은 유지된다', () => {
    const draft = newDraft(rule.id, '피규어', emptyState().profile);
    // Use the same fixed window as preview(), even after its fixture date has passed.
    draft.rule.starts = rule.starts;
    draft.rule.channels = ['consult', 'signup'];
    const raw = { mainProducts: '피규어' };
    const questionId = checkSample(draft, pgId, catalog, raw).questions[0].id;
    const restricted = preview([draft.rule], {
      ...raw,
      productAnswers: [{ questionId, choices: [{ id: 'yes' }] }],
    });
    expect(restricted.entry).toBe('기본 후보 나 결제');
    const normal = preview([draft.rule], { mainProducts: '피규어 진열장' });
    expect(normal.entry).toBe('기본 후보 가 결제, 나 결제');
    expect(normal.evidence.join('')).toContain('예외 피규어 진열장');
    expect(preview([draft.rule], raw).questions).toHaveLength(1);
  });
  it('토스의 취급 구분만 원본으로 대조하며 코드가 붙은 항목도 확인 전에는 활성화하지 않는다', () => {
    const raw = {
      categoryDepth: [{ code: 'A', name: '서비스' }],
      originName: '채팅',
      keywords: [],
      cautionLevel: { code: 'C', name: '주의' },
      wirelessProductType: { code: 'X', name: '불가' },
      description: '상품에 따라 확인',
    };
    const row = { id: randomUUID(), raw, code: 'A-1', capturedOn: kstDay() };
    const source = tossReference([row, { ...row, id: randomUUID(), raw: null }]);
    expect(source).toEqual([expect.objectContaining({ classification: '주의', name: '채팅' })]);
    const draft = newDraft(randomUUID(), '[분류 A-1] 채팅', emptyState().profile);
    expect(draft.rule.question).toEqual(templates.chat);
    expect(draft.review).toBe('review');
    expect(draft.rule.channels).toEqual([]);
  });
});
