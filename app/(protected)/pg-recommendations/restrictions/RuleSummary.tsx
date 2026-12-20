import {
  channelNames,
  effective,
  kstDay,
  ruleProblem,
  type EligibilityRule,
} from '@/lib/product-eligibility';
import type { Draft, PreviewCatalog, State } from '@/lib/eligibility-editor';

export function ruleStatus(rule: EligibilityRule, today = kstDay()) {
  return rule.starts > today ? '적용 예정' : effective(rule, today) ? '적용 중' : '기간 종료';
}

export function canDiscard(state: State, id: string) {
  return !state.pausedIds?.includes(id) && !state.published.some((rule) => rule.id === id);
}

export function draftStatuses(state: State, draft: Draft, today: string) {
  const versions = state.published.filter((r) => r.id === draft.rule.id);
  if (versions.length)
    return versions.map((rule) => ruleStatus(rule, today) + ' · 판본 ' + rule.revision).join(' / ');
  return state.pausedIds?.includes(draft.rule.id) ? '적용 중지' : '미적용';
}

function excludedAnswers(rule: EligibilityRule) {
  return rule.question?.choices.filter((c) => rule.disallow.includes(c.id)).map((c) => c.label) ?? [];
}

export function ruleConfirmationDetails(rule: EligibilityRule) {
  const paths = rule.channels.map((c) => channelNames[c]).join(', ') || '경로 미지정';
  const excluded =
    excludedAnswers(rule).join(', ') || (rule.question ? '미지정' : '조건 없이 해당 상품·업종 전체');
  return [
    rule.title + ' · 판본 ' + rule.revision + ' · ' + paths,
    '제외할 답 · ' + excluded,
    rule.starts + '부터 ' + (rule.ends ? rule.ends + '까지' : '별도 중지 시까지'),
  ].join('\n');
}

export function RuleSummary({
  rule,
  catalog,
  published = false,
}: {
  rule: EligibilityRule;
  catalog: PreviewCatalog;
  published?: boolean;
}) {
  const excluded = excludedAnswers(rule);
  const issue = published ? ruleProblem(rule, catalog) : undefined;
  return (
    <div className="min-w-0 space-y-1 break-words text-body-small">
      <p>
        {published && ruleStatus(rule) + ' · '}판본 {rule.revision} ·{' '}
        {rule.channels.map((c) => channelNames[c]).join(', ') || '경로 미지정'}
      </p>
      {!!excluded?.length && <p>제외할 답 · {excluded.join(', ')}</p>}
      <p>
        {rule.starts}부터 {rule.ends ? rule.ends + '까지' : '별도 중지 시까지'}
      </p>
      {issue && <p className="text-error">판정 기준 확인 필요 · {issue}</p>}
    </div>
  );
}
