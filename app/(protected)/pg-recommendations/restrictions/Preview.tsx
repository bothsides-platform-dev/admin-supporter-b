'use client';
import {
  channelNames,
  channels,
  kstDay,
  productOriginSchema,
  type ProductFacts,
  type ProductAnswer,
  type PurchaserQuestion,
} from '@/lib/product-eligibility';
import {
  checkSample,
  previewRules,
  type Draft,
  type PgRow,
  type PreviewCatalog,
} from '@/lib/eligibility-editor';
import { previewRoutes } from '@/lib/eligibility-preview';
import { box } from './styles';

type Props = {
  draft: Draft;
  pgId: string;
  rows: PgRow[];
  catalog: PreviewCatalog;
  sample: 'restricted' | 'normal';
  onChange: (s: ProductFacts) => void;
};
function questionsFor(d: Draft, pgId: string, c: PreviewCatalog, facts: ProductFacts) {
  const questions = new Map<string, PurchaserQuestion>();
  for (let i = 0; i <= (facts.productAnswers?.length ?? 0); i++) {
    const result = checkSample(d, pgId, c, { ...facts, productAnswers: facts.productAnswers?.slice(0, i) });
    for (const q of result.questions) questions.set(q.id, q);
  }
  return [...questions.values()];
}
export function Preview({ draft, pgId, rows, catalog, sample, onChange }: Props) {
  const facts = draft[sample];
  const date = draft.rule.starts > kstDay() ? draft.rule.starts : kstDay();
  const existing = rows.map((r) => ({ pgId: r.id, rules: r.state.published }));
  const updated = previewRules(rows, draft, pgId);
  const setAnswer = (question: PurchaserQuestion, choiceId: string, checked: boolean, detail?: string) => {
    const answers = facts.productAnswers ?? [];
    const old = answers.find((a) => a.questionId === question.id);
    const choices = question.multi ? (old?.choices ?? []).filter((c) => c.id !== choiceId) : [];
    if (checked) choices.push({ id: choiceId, detail });
    const rest = answers.filter((a) => a.questionId !== question.id);
    const result: ProductAnswer = { questionId: question.id, choices };
    onChange({ ...facts, productAnswers: choices.length ? [...rest, result] : rest });
  };
  const thisRule = checkSample(draft, pgId, catalog, facts);
  const parameters = { rows, catalog, pgId, facts, day: date };
  const before = previewRoutes({ ...parameters, policies: existing });
  const after = previewRoutes({ ...parameters, policies: updated });
  const separateInstant =
    before.instantRecheck !== before.channels.instant || after.instantRecheck !== after.channels.instant;
  const routes = channels.flatMap((c) => {
    const current = { key: c, label: channelNames[c], before: before.channels[c], after: after.channels[c] };
    if (c !== 'instant' || !separateInstant) return [current];
    return [
      { ...current, label: '즉시 견적 제안' },
      {
        key: 'instantRecheck',
        label: '기존 견적 재확인',
        before: before.instantRecheck,
        after: after.instantRecheck,
      },
    ];
  });
  const questions = new Map(questionsFor(draft, pgId, catalog, facts).map((q) => [q.id, q]));
  for (const q of [...before.questions, ...after.questions]) questions.set(q.id, q);
  for (const answer of facts.productAnswers ?? []) {
    if (questions.has(answer.questionId)) continue;
    const without = { ...facts, productAnswers: facts.productAnswers?.filter((a) => a !== answer) };
    for (const policies of [existing, updated]) {
      const q = previewRoutes({ ...parameters, policies, facts: without }).questions.find(
        (q) => q.id === answer.questionId,
      );
      if (q) {
        questions.set(q.id, q);
        break;
      }
    }
  }
  return (
    <div className="space-y-3 rounded border border-outline-variant bg-surface-container-low p-3">
      <label className="block">
        {sample === 'restricted' ? '제외할 판매 상품 예문' : '정상 판매 상품 예문'}
        <input
          maxLength={200}
          className={box}
          value={facts.mainProducts}
          onChange={(e) => onChange({ ...facts, mainProducts: e.target.value, productAnswers: undefined })}
        />
      </label>
      <label className="block">
        판정할 상품
        <select
          className={box}
          value={facts.productId ?? ''}
          onChange={(e) => {
            const product = catalog.products.find((p) => p.id === e.target.value);
            onChange({
              mainProducts: facts.mainProducts || product?.name || '',
              conditions: facts.conditions,
              productId: product?.id,
              productOrigin: product ? 'manual' : undefined,
              industryGroupId: product?.groupId ?? undefined,
            });
          }}
        >
          <option value="">상품을 지정하지 않음</option>
          {catalog.products.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      {!facts.productId && (
        <label className="block">
          {sample === 'restricted' ? '제외 예문의 등록 업종' : '정상 예문의 등록 업종'}
          <select
            className={box}
            value={facts.industryGroupId ?? ''}
            onChange={(e) =>
              onChange({
                mainProducts: facts.mainProducts,
                conditions: facts.conditions,
                industryGroupId: e.target.value || undefined,
                productOrigin: e.target.value ? 'analysis' : undefined,
              })
            }
          >
            <option value="">문장이나 직접 입력한 업종으로 확인</option>
            {catalog.groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {(facts.productId || facts.industryGroupId) && (
        <label className="block">
          {sample === 'restricted' ? '제외 예문의' : '정상 예문의'} {facts.productId ? '상품' : '업종'} 선택
          경위
          <select
            className={box}
            value={facts.productOrigin ?? ''}
            onChange={(e) =>
              onChange({
                ...facts,
                productOrigin: e.target.value ? productOriginSchema.parse(e.target.value) : undefined,
                productAnswers: undefined,
              })
            }
          >
            <option value="manual">직접 선택</option>
            <option value="auto">자동 선택</option>
            <option value="analysis">홈페이지 분석</option>
            <option value="unknown">선택 경위 모름</option>
            <option value="">이전 초안 · 기록 없음</option>
          </select>
        </label>
      )}
      {!facts.productId && !facts.industryGroupId && (
        <label className="block">
          {sample === 'restricted' ? '제외 예문의 직접 입력 업종' : '정상 예문의 직접 입력 업종'} (선택)
          <input
            maxLength={100}
            className={box}
            placeholder="비워 두면 판매 상품명으로 확인해요"
            value={facts.customIndustryName ?? ''}
            onChange={(e) =>
              onChange({
                ...facts,
                industryGroupId: undefined,
                customIndustryName: e.target.value || undefined,
                productAnswers: undefined,
              })
            }
          />
        </label>
      )}
      {draft.rule.question?.period && (
        <label className="block">
          이미 확인한 기간 (선택)
          <input
            className={box}
            maxLength={100}
            placeholder="예) 배송 7주, 서비스 12개월"
            value={facts.conditions?.deliveryPeriod ?? ''}
            onChange={(e) =>
              onChange({
                ...facts,
                conditions: { deliveryPeriod: e.target.value || undefined },
                productAnswers: undefined,
              })
            }
          />
        </label>
      )}
      {facts.mainProducts && (
        <>
          {[...questions.values()].map((q) => (
            <fieldset key={q.id} className="space-y-2">
              <legend className="font-medium">{q.prompt}</legend>
              {q.choices.map((c) => {
                const item = facts.productAnswers
                  ?.find((a) => a.questionId === q.id)
                  ?.choices.find((x) => x.id === c.id);
                return (
                  <div key={c.id}>
                    <label className="flex items-center gap-2">
                      <input
                        type={q.multi ? 'checkbox' : 'radio'}
                        name={sample + q.id}
                        checked={!!item}
                        onChange={(e) => setAnswer(q, c.id, e.target.checked)}
                      />
                      {c.label}
                    </label>
                    {item && c.detail && (
                      <input
                        aria-label={c.label + ' 상품명'}
                        className={box}
                        value={item.detail ?? ''}
                        maxLength={100}
                        onChange={(e) => setAnswer(q, c.id, true, e.target.value)}
                      />
                    )}
                  </div>
                );
              })}
            </fieldset>
          ))}
          <div aria-live="polite" className="space-y-1 text-body-small">
            <p className="font-semibold">
              이 항목만 검사 ·{' '}
              {thisRule.configurationError
                ? '설정 확인 필요'
                : thisRule.black
                  ? '전체 접수 불가'
                  : thisRule.questions.length || thisRule.error
                    ? '답변 확인 필요'
                    : thisRule.blocked.length
                      ? 'PG사 제외'
                      : '통과'}
            </p>
            {!!thisRule.questions[0]?.error && <p className="text-error">{thisRule.questions[0].error}</p>}
            <p>확인한 상품 · {thisRule.names.join(', ') || facts.mainProducts}</p>
            <p>
              연결 업종 ·{' '}
              {thisRule.groupIds.map((id) => catalog.groups.find((g) => g.id === id)?.name).join(', ') ||
                '미연결'}
            </p>
            <p className="pt-2 text-on-surface-variant">
              {date} 신규 계약 기준 · 실제 신청은 주소와 견적 조건을 추가로 확인해요.
            </p>
            <div className="overflow-x-auto">
              <table className="w-full table-fixed text-left text-body-small">
                <thead>
                  <tr>
                    <th className="w-20 py-2">구분</th>
                    <th>현재 설정</th>
                    <th>적용 후</th>
                  </tr>
                </thead>
                <tbody className="[&_td]:break-words [&_td]:p-1 [&_tr]:border-t [&_tr]:border-outline-variant">
                  <tr>
                    <th>추천</th>
                    <td>{before.entry}</td>
                    <td>{after.entry}</td>
                  </tr>
                  {routes.map((row) => (
                    <tr key={row.key}>
                      <th scope="row">{row.label}</th>
                      <td>{row.before}</td>
                      <td className={row.before !== row.after ? 'font-semibold text-primary' : ''}>
                        {row.after}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {separateInstant && (
              <p className="text-on-surface-variant">
                즉시 견적을 처음 제안할 때는 모든 후보의 조건을 확인해요. 이미 받은 견적의 가입 링크를 열 때는
                해당 PG사의 조건만 다시 확인해요.
              </p>
            )}
            {after.evidence.map((e, i) => (
              <p key={i} className="break-words">
                {e}
              </p>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
