'use client';

import { useRef, useState, type ReactNode } from 'react';
import type { EligibilityChange } from '@/lib/server/actions/admin/pgEligibility';
import {
  channelNames,
  comparisonKey,
  sameQuestion,
  channels,
  effective,
  kstDay,
  periodPrompt,
  templates,
  yesNoQuestion,
  type PeriodCondition,
  type EligibilityRule,
  type QuestionDefinition,
} from '@/lib/product-eligibility';
import {
  draftSchema,
  newDraft,
  releaseProblem,
  reviewLabels,
  type Draft,
  type PgRow,
  type PreviewCatalog,
} from '@/lib/eligibility-editor';
import { RuleSummary, ruleConfirmationDetails, ruleStatus } from './RuleSummary';
import { Preview } from './Preview';
import { ExpressionTags } from './ExpressionTags';
import { box, primary, secondary, section } from './styles';

const presets: Record<string, { name: string; value: QuestionDefinition }> = {
  chat: { name: '대화 서비스', value: templates.chat },
  random: { name: '랜덤 상품', value: templates.random },
  usedPhone: { name: '중고 휴대폰', value: templates.usedPhone },
  figure: { name: '피규어', value: templates.figure },
  introduction: { name: '소개팅', value: templates.introduction },
  animal: { name: '동물 분양', value: templates.animal },
  points: { name: '포인트 충전', value: templates.points },
  cosmetics: { name: '화장품 방문판매', value: templates.cosmetics },
  proxy: { name: '구매대행', value: templates.proxy },
  delivery: { name: '배송 기간 6주 초과', value: templates.delivery },
};
type Props = {
  draft: Draft;
  saved: boolean;
  disabled: boolean;
  conflictPending: boolean;
  readOnly: boolean;
  pgId: string;
  rows: PgRow[];
  catalog: PreviewCatalog;
  save: (c: EligibilityChange, reason: string, onSaved?: () => void) => void;
};
function words(value: string) {
  return value
    .split(/[,\n]/)
    .map((v) => v.trim())
    .filter(Boolean);
}
function Words({
  value,
  title,
  onChange,
}: {
  value: string[];
  title: string;
  onChange: (v: string[]) => void;
}) {
  return (
    <label className="block">
      {title}
      <textarea
        className={box}
        rows={2}
        defaultValue={value.join(', ')}
        onChange={(e) => onChange(words(e.target.value))}
      />
    </label>
  );
}
function QuestionFields({
  q,
  disallow,
  catalog,
  change,
  children,
}: {
  q: QuestionDefinition;
  disallow: string[];
  catalog: PreviewCatalog;
  change: (q: QuestionDefinition, d: string[]) => void;
  children: ReactNode;
}) {
  const update = (v: Partial<QuestionDefinition>) => change({ ...q, ...v }, disallow);
  const period = q.period;
  const changePeriod = (patch: Partial<PeriodCondition>) => {
    if (!period) return;
    const next = { ...period, ...patch };
    update({ period: next, prompt: periodPrompt(next) });
  };
  return (
    <div className="space-y-3">
      {period && (
        <fieldset className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <legend className="mb-2 font-semibold">입점 불가 기준 기간</legend>
          <label>
            기간 종류
            <select
              className={box}
              value={period.subject}
              onChange={(e) => changePeriod({ subject: e.target.value as PeriodCondition['subject'] })}
            >
              <option value="delivery">상품 배송</option>
              <option value="service">서비스 제공</option>
            </select>
          </label>
          <label>
            기간
            <input
              className={box}
              type="number"
              min={1}
              max={3650}
              step={1}
              value={period.amount || ''}
              onChange={(e) => changePeriod({ amount: Number(e.target.value) })}
            />
          </label>
          <label>
            단위
            <select
              className={box}
              value={period.unit}
              onChange={(e) => changePeriod({ unit: e.target.value as PeriodCondition['unit'] })}
            >
              <option value="day">일</option>
              <option value="week">주</option>
              <option value="month">개월</option>
            </select>
          </label>
          <label>
            조건
            <select
              className={box}
              value={period.comparison}
              onChange={(e) => changePeriod({ comparison: e.target.value as PeriodCondition['comparison'] })}
            >
              <option value="gt">초과</option>
              <option value="gte">이상</option>
            </select>
          </label>
        </fieldset>
      )}
      <label className="block">
        구매사에게 표시할 질문
        <input
          className={box}
          readOnly={!!period}
          maxLength={160}
          value={q.prompt}
          onChange={(e) => update({ prompt: e.target.value })}
        />
      </label>
      {children}
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          disabled={!!period}
          checked={q.multi}
          onChange={(e) => update({ multi: e.target.checked })}
        />
        여러 상품을 함께 고를 수 있어요
      </label>
      <fieldset className="space-y-2">
        <legend className="font-medium">다음 정보가 바뀌면 이 질문의 답을 다시 확인해요</legend>
        <div className="flex flex-wrap gap-3">
          {(
            [
              ['deliveryPeriod', '배송·서비스 기간'],
              ['salesMethods', '판매 방식'],
              ['cashConvertible', '환금성'],
              ['hasMarketplaceSellers', '입점 판매자'],
            ] as const
          ).map(([field, label]) => (
            <label className="flex items-center gap-2" key={field}>
              <input
                type="checkbox"
                checked={!!q.recheckOn?.includes(field)}
                onChange={(e) =>
                  update({
                    recheckOn: e.target.checked
                      ? [...(q.recheckOn ?? []), field]
                      : q.recheckOn?.filter((k) => k !== field),
                  })
                }
              />
              {label}
            </label>
          ))}
        </div>
      </fieldset>
      {period ? (
        <p>기간을 정확히 비교할 수 없으면 구매사에게 질문해요. ‘네’라고 확인하면 이 PG사를 제외해요.</p>
      ) : (
        <>
          <h4 className="font-semibold">보기별 적용 조건</h4>
          {q.choices.map((c) => {
            const edit = (patch: Partial<typeof c>) =>
              update({ choices: q.choices.map((o) => (o.id === c.id ? { ...o, ...patch } : o)) });
            return (
              <div key={c.id} className="space-y-2 rounded border border-outline-variant p-3">
                <div className="flex flex-wrap items-end gap-3">
                  <label className="min-w-44 flex-1">
                    보기
                    <input
                      className={box}
                      value={c.label}
                      maxLength={100}
                      onChange={(e) => edit({ label: e.target.value })}
                    />
                  </label>
                  <label className="flex min-h-10 items-center gap-2">
                    <input
                      type="checkbox"
                      checked={disallow.includes(c.id)}
                      onChange={(e) =>
                        change(q, e.target.checked ? [...disallow, c.id] : disallow.filter((x) => x !== c.id))
                      }
                    />
                    이 답이면 제외
                  </label>
                </div>
                <details>
                  <summary className="cursor-pointer text-primary">상품 연결과 필수 답변 표현</summary>
                  <div className="mt-2 space-y-3">
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={!!c.detail}
                        onChange={(e) => edit({ detail: e.target.checked, productId: undefined })}
                      />
                      실제 상품을 직접 입력받아요
                    </label>
                    {!c.detail && (
                      <label className="block">
                        이 답으로 확인할 상품
                        <select
                          className={box}
                          value={c.productId ?? ''}
                          onChange={(e) => edit({ productId: e.target.value || undefined })}
                        >
                          <option value="">보기 자체로 확인</option>
                          {catalog.products.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    <Words
                      title="이 보기를 반드시 확인할 표현"
                      value={c.requiredBy ?? []}
                      onChange={(requiredBy) => edit({ requiredBy })}
                    />
                    {q.choices.length > 2 && (
                      <button
                        type="button"
                        className={secondary}
                        onClick={() =>
                          change(
                            { ...q, choices: q.choices.filter((x) => x.id !== c.id) },
                            disallow.filter((x) => x !== c.id),
                          )
                        }
                      >
                        이 보기를 빼요
                      </button>
                    )}
                  </div>
                </details>
              </div>
            );
          })}
          {q.choices.length < 12 && (
            <button
              type="button"
              className={secondary}
              onClick={() => update({ choices: [...q.choices, { id: crypto.randomUUID(), label: '' }] })}
            >
              보기를 추가해요
            </button>
          )}
        </>
      )}
    </div>
  );
}

export function RuleEditor({ draft, saved, pgId, rows, catalog, save, disabled, conflictPending, readOnly }: Props) {
  const [working, set] = useState<Draft>();
  const d = working ?? draft;
  const byTarget = useRef<
    Partial<Record<EligibilityRule['target'], Pick<EligibilityRule, 'targetId' | 'question' | 'disallow'>>>
  >({});
  const [publishReason, setPublishReason] = useState('');
  const [pause, setPause] = useState<{ versions: string; reason: string; changed?: boolean }>();
  const [reason, explain] = useState('');
  const [templateKey, reset] = useState(0);
  const [pendingExpression, setPendingExpression] = useState(false);
  const expressionHint = pendingExpression
    ? '유사어 관리에서 입력 중인 표현을 추가하거나 입력란을 비워 주세요.'
    : undefined;
  const rule = d.rule;
  const pg = rows.find((r) => r.id === pgId)!;
  const published = pg.state.published.filter((r) => r.id === rule.id);
  const toPause = published.filter((r) => ruleStatus(r) !== '기간 종료');
  const versions = toPause
    .map((r) => r.revision)
    .sort()
    .join(',');
  // A pause reason only applies to the exact set the operator reviewed.
  // Discard it on a version change, including a return to an earlier set.
  if (pause && pause.versions !== versions) {
    setPause(
      versions && (pause.reason.trim() || pause.changed)
        ? { versions, reason: '', changed: true }
        : undefined,
    );
  }
  const pauseReason = versions && pause?.versions === versions ? pause.reason : '';
  const conflict = conflictPending ? '화면 위에서 최신 판본을 먼저 불러와 주세요.' : undefined;
  const dirty = pendingExpression || JSON.stringify(draft) !== JSON.stringify(d);
  const unsaved = dirty || !!(reason.trim() || publishReason.trim() || pauseReason.trim());
  const applied = published.find((p) => p.revision === rule.revision);
  const missing = [
    !rule.title.trim() && '항목 이름',
    !d.original.trim() && '전달받은 원문',
    !rule.starts && '시작일',
    !reason.trim() && '변경 사유',
  ].filter(Boolean);
  const valid = draftSchema.safeParse(d);
  const saveIssue =
    expressionHint ??
    (missing.length
      ? '초안 저장에 필요한 항목 · ' + missing.join(', ')
      : !valid.success
        ? '날짜와 질문, 보기, 예문의 입력 형식을 확인해 주세요.'
        : saved && !dirty
          ? '저장한 초안과 같아요.'
          : undefined);
  const related = rows.filter((r) => r.id !== pgId).flatMap((r) => r.state.published);
  const problem =
    expressionHint ??
    (!saved || dirty
      ? '수정한 내용을 초안으로 저장한 뒤 적용해 주세요.'
      : applied
        ? applied.starts > kstDay()
          ? '이미 예약한 판본이에요.'
          : '이미 적용한 판본이에요.'
        : pg.state.profile.status === 'none'
          ? '자료 상태가 불가 항목 없음으로 기록돼 있어요. 수신 상태를 먼저 확인해 주세요.'
          : (releaseProblem(d, catalog, pgId, pg.state.published, related) ??
            (!publishReason.trim() ? '적용 사유를 적어 주세요.' : undefined)));
  const reusable = rows.flatMap((r) =>
    r.state.published
      .filter((p) => p.question && effective(p, kstDay()))
      .map((p) => ({
        label: r.name + ' · ' + p.title + ' (판본 ' + p.revision + ')',
        question: p.question!,
      })),
  );
  const changeRule = (patch: Partial<EligibilityRule>) => set({ ...d, rule: { ...rule, ...patch } });
  const preset = (q?: QuestionDefinition) => {
    reset((n) => n + 1);
    changeRule({ question: q, disallow: q ? [q.choices[0].id] : [] });
  };
  const q = rule.question;
  const relatedQuestions = q
    ? rows.flatMap((row) =>
        row.state.published.flatMap((other) => {
          if (
            !other.question ||
            (other.id === rule.id && row.id === pgId) ||
            (other.ends && (other.ends < rule.starts || other.ends < kstDay())) ||
            (rule.ends && other.starts > rule.ends)
          )
            return [];
          const label =
            row.name +
            ' · ' +
            other.title +
            ' (' +
            other.channels.map((c) => channelNames[c]).join(', ') +
            ')';
          return [{ label, question: other.question }];
        }),
      )
    : [];
  const shared = relatedQuestions.filter((other) => q && sameQuestion(q, other.question)).map((other) => other.label);
  const repeated = relatedQuestions
    .filter((other) => q && q.prompt.trim() === other.question.prompt.trim() && !sameQuestion(q, other.question))
    .map((other) => other.label);
  const chat = q?.key === 'chat' && rule.target === 'question';
  const aliases = new Set(q?.triggers.map(comparisonKey));
  const omitted = chat ? templates.chat.triggers.filter((t) => !aliases.has(comparisonKey(t))) : [];
  const values = ['original', 'source', 'confirmed', 'owner', 'next', 'note', 'conflict'] as const;
  const labels = {
    original: '전달받은 원문',
    source: '자료명과 내부 출처',
    confirmed: 'PG사 확인일',
    owner: '확인 담당자',
    next: '다음 검토일',
    note: '적용 근거와 예외',
    conflict: '내용이 다른 자료와 확인할 사항',
  };
  return (
    <fieldset
      data-unsaved-rule={unsaved ? 'true' : undefined}
      data-pending-edit={unsaved ? 'rule' : undefined}
      className="min-w-0 space-y-4"
      disabled={disabled}
    >
      <div className={section}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-title-small font-semibold">{saved ? draft.rule.title : '새 항목'}</h2>
          <div className="flex flex-wrap gap-3 text-primary underline underline-offset-4">
            {q && <a href="#expression-tags">유사어 관리로 이동</a>}
            <a href="#restriction-preview">적용 전후 확인으로 이동</a>
          </div>
        </div>
        {published.map((version) => (
          <div key={version.revision} className="rounded bg-surface-container-low p-3">
            <RuleSummary rule={version} catalog={catalog} published />
          </div>
        ))}
        {pg.state.pausedIds?.includes(rule.id) && <p>적용 중지 · 다시 적용하려면 검수 후 적용해 주세요.</p>}
        <div className="grid gap-3 sm:grid-cols-2">
          <label>
            관리할 항목 이름 (필수)
            <input
              className={box}
              maxLength={120}
              value={rule.title}
              onChange={(e) => changeRule({ title: e.target.value })}
              onBlur={() => {
                if (
                  saved ||
                  pendingExpression ||
                  !rule.title.trim() ||
                  rule.target !== 'question' ||
                  JSON.stringify(rule.question) !== JSON.stringify(draft.rule.question)
                )
                  return;
                const suggested = newDraft(rule.id, rule.title.trim(), pg.state.profile);
                reset((n) => n + 1);
                changeRule({ question: suggested.rule.question, disallow: suggested.rule.disallow });
              }}
            />
          </label>
          <label>
            검토 결과
            <select
              className={box}
              value={d.review}
              onChange={(e) => {
                const review = e.target.value as Draft['review'];
                set({
                  ...d,
                  review,
                  rule: { ...rule, kind: review === 'conditional' ? 'conditional' : 'block' },
                });
              }}
            >
              {Object.entries(reviewLabels).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="sm:col-span-2">
            제한 대상
            <select
              className={box}
              value={d.coverage}
              onChange={(e) => {
                const coverage = e.target.value as Draft['coverage'];
                set({ ...d, coverage, review: coverage === 'limited' ? 'reference' : d.review });
              }}
            >
              <option value="unconfirmed">범위 확인 중</option>
              <option value="admission">입점 자체가 불가한 상품 또는 조건</option>
              <option value="limited">일부 결제수단·요율·한도 제한이나 개별 거절 사례</option>
            </select>
          </label>
          {values.map((key) => (
            <label
              key={key}
              className={['original', 'source', 'note', 'conflict'].includes(key) ? 'sm:col-span-2' : ''}
            >
              {labels[key]}
              {key === 'original' && ' (필수)'}
              {['original', 'note', 'conflict'].includes(key) ? (
                <textarea
                  className={box}
                  rows={2}
                  maxLength={key === 'conflict' ? 500 : 1000}
                  value={d[key]}
                  onChange={(e) => set({ ...d, [key]: e.target.value })}
                />
              ) : (
                <input
                  className={box}
                  type={key === 'confirmed' || key === 'next' ? 'date' : 'text'}
                  value={d[key]}
                  onChange={(e) => set({ ...d, [key]: e.target.value })}
                />
              )}
            </label>
          ))}
        </div>
        {d.conflict && (
          <label className="block">
            PG사에 재확인한 범위와 근거
            <textarea
              className={box}
              maxLength={1000}
              value={d.resolution}
              onChange={(e) => set({ ...d, resolution: e.target.value })}
            />
          </label>
        )}
        <p className="text-on-surface-variant">
          심사 강화나 특정 결제수단·요율에만 해당하는 조건은 참고로 남겨 주세요. 재확인이 필요한 자료는
          적용되지 않아요.
        </p>
      </div>

      <div className={section}>
        <h3 className="font-semibold">적용 범위</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          <label>
            시작일 (필수)
            <input
              className={box}
              type="date"
              value={rule.starts}
              onChange={(e) => changeRule({ starts: e.target.value })}
            />
          </label>
          <label>
            종료일 (선택)
            <input
              className={box}
              type="date"
              value={rule.ends ?? ''}
              onChange={(e) => changeRule({ ends: e.target.value || undefined })}
            />
          </label>
        </div>
        <fieldset>
          <legend className="mb-2">제외할 신청 경로</legend>
          <div className="flex flex-wrap gap-4">
            {channels.map((c) => (
              <label key={c} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={rule.channels.includes(c)}
                  onChange={(e) =>
                    changeRule({
                      channels: e.target.checked
                        ? [...rule.channels, c]
                        : rule.channels.filter((x) => x !== c),
                    })
                  }
                />
                {channelNames[c]}
              </label>
            ))}
          </div>
        </fieldset>
        {rule.channels.includes('signup') && catalog.partners.includes(pgId) && (
          <p>같은 제휴 주소를 쓰는 신규 즉시 견적에도 적용돼요.</p>
        )}
        {expressionHint && <p className="text-on-surface-variant">{expressionHint}</p>}
        <label className="block">
          판정 기준
          <select
            className={box}
            disabled={pendingExpression}
            value={rule.target}
            onChange={(e) => {
              const target = e.target.value as EligibilityRule['target'];
              byTarget.current[rule.target] = {
                targetId: rule.targetId,
                question: rule.question,
                disallow: rule.disallow,
              };
              const suggested = newDraft(rule.id, rule.title, pg.state.profile).rule;
              reset((n) => n + 1);
              changeRule({
                target,
                targetId: undefined,
                question: undefined,
                disallow: [],
                ...(byTarget.current[target] ??
                  (target === 'question'
                    ? {
                        question: suggested.question,
                        disallow: suggested.disallow,
                      }
                    : {})),
              });
            }}
          >
            <option value="question">확인 질문에 대한 답</option>
            <option value="product">등록 상품</option>
            <option value="industry">업종 전체</option>
          </select>
        </label>
        {rule.target !== 'question' && (
          <label className="block">
            {rule.target === 'product' ? '판매 상품' : '업종'}
            <select
              className={box}
              value={rule.targetId ?? ''}
              onChange={(e) => changeRule({ targetId: e.target.value || undefined })}
            >
              <option value="">선택해 주세요</option>
              {(rule.target === 'product' ? catalog.products : catalog.groups).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="block">
          질문 불러오기
          <select
            className={box}
            disabled={pendingExpression}
            value=""
            onChange={(e) => {
              const key = e.target.value;
              if (!key) return;
              if (key === 'off') preset();
              else if (key === 'new')
                preset(
                  yesNoQuestion(
                    'sale-' + rule.id,
                    '고객이 ‘' + rule.title.slice(0, 80) + '’ 상품을 구매하나요?',
                    rule.title ? [rule.title.slice(0, 80)] : [],
                  ),
                );
              else if (key.startsWith('copy-')) {
                const q = reusable[Number(key.slice(5))]?.question;
                if (q) {
                  reset((n) => n + 1);
                  changeRule({ question: structuredClone(q), disallow: q.period ? ['yes'] : [] });
                }
              } else preset(presets[key].value);
            }}
          >
            <option value="">{rule.question ? '질문을 바꾸려면 선택해 주세요' : '추가 질문 없음'}</option>
            {rule.target !== 'question' && <option value="off">추가 질문 없이 적용</option>}
            <option value="new">직접 만들기</option>
            <optgroup label="기본 질문">
              {Object.entries(presets).map(([k, p]) => (
                <option key={k} value={k}>
                  {p.name}
                </option>
              ))}
            </optgroup>
            {!!reusable.length && (
              <optgroup label="검수한 질문 복사">
                {reusable.map((q, index) => (
                  <option key={index} value={'copy-' + index}>
                    {q.label}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </label>
        {shared.length > 0 && (
          <p>
            같은 질문을 쓰는 항목 · {shared.join(' / ')}. 변경 내용은 이 항목을 검수해 적용한 뒤에만 반영돼요.
          </p>
        )}
        {repeated.length > 0 && (
          <p role="status" className="text-error">
            질문 문구는 같고 보기나 적용 조건이 달라 구매사에게 같은 질문이 두 번 나올 수 있어요.{' '}
            {repeated.join(' / ')}. 같은 답을 쓰려면 기존 질문을 선택해 주세요. 다른 내용이라면 질문 문구도 바꿔 주세요.
          </p>
        )}
        {chat && q && omitted.length > 0 && (
          <p role="status" className="text-on-surface-variant">
            {sameQuestion(q, templates.chat)
              ? '기본 표현을 빼도 구매사가 기본 질문에 답하면 이 항목을 적용해요. 이 PG사에서 예외로 둘 표현은 아래 예외에 등록해 주세요.'
              : '이 판본은 기본 대화 질문과 답을 공유하지 않아요. 뺀 표현에서도 확인하려면 질문할 표현에 다시 넣어 주세요.'}
            {' '}빠진 표현 · {omitted.join(', ')}
          </p>
        )}
        {q && (
          <QuestionFields
            key={templateKey}
            q={q}
            disallow={rule.disallow}
            catalog={catalog}
            change={(question, disallow) => changeRule({ question, disallow })}
          >
            <ExpressionTags
              draft={d}
              live={published.find((r) => effective(r, kstDay()))}
              original={draft.rule.question}
              {...{ pgId, catalog, readOnly }}
              onPending={(pending) => {
                // Preserve the question this input belongs to when keeping a local edit after a conflict.
                if (pending) set((current) => current ?? draft);
                setPendingExpression(pending);
              }}
              onChange={(expressions) => changeRule({ question: { ...q, ...expressions } })}
            />
          </QuestionFields>
        )}
      </div>
      <div className={section}>
        <h3 className="scroll-mt-20 font-semibold" id="restriction-preview">
          적용 전후 확인
        </h3>
        <p className="text-on-surface-variant">
          불가 예문과 정상 예문을 모두 확인해 주세요. 현재 또는 예약 적용일 기준으로 상품 제한을 비교하며
          구매사의 계약·등급 등 개별 자격은 실제 추천에서 확인해요.
        </p>
        {(['restricted', 'normal'] as const).map((sample) => (
          <Preview
            key={sample}
            {...{ pgId, rows, catalog, sample }}
            draft={d}
            onChange={(value) => set({ ...d, [sample]: value })}
          />
        ))}
      </div>
      {!readOnly && (
        <>
          <div className="grid gap-4 md:grid-cols-2">
            <section className={section}>
              <h3 className="font-semibold">초안 저장</h3>
              <label className="block">
                초안 변경 사유 (필수)
                <input
                  className={box}
                  value={reason}
                  maxLength={500}
                  onChange={(e) => explain(e.target.value)}
                />
              </label>
              <p role="status" id="save-rule-hint">
                {conflict ?? saveIssue ?? '저장한 초안은 검수 후 적용해야 추천에 반영돼요.'}
              </p>
              <button
                type="button"
                disabled={conflictPending || !!saveIssue}
                aria-describedby="save-rule-hint"
                className={secondary}
                onClick={() =>
                  save({ op: 'draft', draft: d }, reason, () => {
                    set(undefined);
                    reset((n) => n + 1);
                    explain('');
                  })
                }
              >
                초안을 저장해요
              </button>
            </section>
            <section className={section}>
              <h3 className="font-semibold">구매사에 적용</h3>
              <label className="block">
                적용 사유 (필수)
                <input
                  className={box}
                  value={publishReason}
                  maxLength={500}
                  onChange={(e) => setPublishReason(e.target.value)}
                />
              </label>
              <p role="status" id="apply-rule-hint">
                {conflict ?? problem ??
                  (rule.starts > kstDay()
                    ? rule.starts + '부터 적용할 수 있어요.'
                    : '예문 검사를 통과했어요. 지금 적용할 수 있어요.')}
              </p>
              <button
                type="button"
                className={primary}
                disabled={conflictPending || !!problem}
                aria-describedby="apply-rule-hint"
                onClick={() =>
                  save({ op: 'publish', id: rule.id }, publishReason, () => setPublishReason(''))
                }
              >
                검수를 마치고 적용해요
              </button>
            </section>
          </div>
          {toPause.length > 0 && (
            <section className={section}>
              <h3 className="font-semibold">적용 중지</h3>
              {pause?.changed && (
                <p
                  role="status"
                  id="pause-versions-changed"
                  className="text-body-small text-on-surface-variant"
                >
                  적용 중인 판본이나 예약이 바뀌어 이전 중지 사유를 비웠어요. 중지할 판본을 확인하고 사유를
                  다시 적어 주세요.
                </p>
              )}
              <p id="pause-rule-hint">
                현재 적용 중인 판본과 예약을 함께 중지해요.{' '}
                {dirty && '편집한 내용은 저장하지 않고 화면에 유지해요. '}
                {conflict ?? (!pauseReason.trim() && '중지 사유를 적어 주세요.')}
              </p>
              <label className="block">
                중지 사유 (필수)
                <input
                  className={box}
                  value={pauseReason}
                  aria-describedby={
                    pause?.changed ? 'pause-versions-changed pause-rule-hint' : 'pause-rule-hint'
                  }
                  maxLength={500}
                  onChange={(e) => setPause({ versions, reason: e.target.value })}
                />
              </label>
              <button
                type="button"
                className={secondary + ' text-error'}
                disabled={conflictPending || !pauseReason.trim()}
                aria-describedby="pause-rule-hint"
                onClick={() => {
                  const message = [
                    pg.name + '의 적용과 예약을 모두 중지할까요?',
                    ...toPause.map(ruleConfirmationDetails),
                    '지금부터 추천과 신청 경로가 달라질 수 있어요.',
                    ...(dirty ? ['편집한 내용은 저장하지 않고 화면에 유지해요.'] : []),
                  ].join('\n\n');
                  if (window.confirm(message))
                    save({ op: 'pause', id: rule.id }, pauseReason, () => setPause(undefined));
                }}
              >
                적용을 중지해요
              </button>
            </section>
          )}
        </>
      )}
    </fieldset>
  );
}
