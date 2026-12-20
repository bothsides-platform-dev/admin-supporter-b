import { receiptLabels, reviewLabels, type Draft, type State } from '@/lib/eligibility-editor';
import { channelNames } from '@/lib/product-eligibility';
import { primary, secondary, section } from './styles';

const fields = {
  status: '자료 상태',
  owner: '담당자',
  source: '자료 출처',
  scope: '확인 범위',
  requested: '요청일',
  due: '회신 예정일',
  received: '수신일',
  next: '다음 검토일',
} as const;
const draftFields = {
  original: '원문',
  source: '자료 출처',
  owner: '확인 담당자',
  confirmed: '확인일',
  note: '근거',
  next: '다음 검토일',
  conflict: '확인할 사항',
  resolution: '재확인 내용',
  review: '검토 결과',
  coverage: '제한 대상',
} as const;
const coverageLabels = { unconfirmed: '범위 확인 중', admission: '입점 자체 불가', limited: '일부 제한' };
function describe(d: Draft) {
  const r = d.rule;
  return [
    '판본 ' + r.revision,
    r.title,
    r.starts + ' ~ ' + (r.ends || '중지 시까지'),
    r.channels.map((c) => channelNames[c]).join(', ') || '경로 미지정',
    r.question?.prompt,
    r.question?.choices
      .filter((c) => r.disallow.includes(c.id))
      .map((c) => c.label)
      .join(', '),
  ]
    .filter(Boolean)
    .join(' · ');
}
export function describeChanges(before: State, latest: State) {
  const lines: string[] = [];
  function change(label: string, a: string | undefined, b: string | undefined) {
    if (a !== b) lines.push(label + ' · ' + (a || '없음') + ' → ' + (b || '없음'));
  }
  for (const key of Object.keys(fields) as (keyof typeof fields)[]) {
    const value = (s: State) => (key === 'status' ? receiptLabels[s.profile.status] : s.profile[key]);
    change(fields[key], value(before), value(latest));
  }
  for (const m of latest.profile.materials) {
    if (!before.profile.materials.some((old) => old.id === m.id))
      lines.push('수신 자료 추가 · ' + m.title + ' · ' + m.source);
  }
  const oldById = new Map(before.drafts.map((d) => [d.rule.id, d]));
  const current = new Map(latest.drafts.map((d) => [d.rule.id, d]));
  for (const id of new Set([...oldById.keys(), ...current.keys()])) {
    const a = oldById.get(id),
      b = current.get(id);
    if (!a || !b) {
      lines.push(b ? '초안 추가 · ' + b.rule.title : '초안 삭제 · ' + a?.rule.title);
      continue;
    }
    const title = b.rule.title;
    if (a.rule.revision !== b.rule.revision) {
      change('초안', describe(a), describe(b));
      for (const key of Object.keys(draftFields) as (keyof typeof draftFields)[]) {
        const value = (d: Draft) =>
          key === 'review'
            ? reviewLabels[d.review]
            : key === 'coverage'
              ? coverageLabels[d.coverage]
              : d[key];
        change(title + ' · ' + draftFields[key], value(a), value(b));
      }
      change(
        title + ' · 질문할 표현',
        a.rule.question?.triggers.join(', '),
        b.rule.question?.triggers.join(', '),
      );
      change(
        title + ' · 예외 표현',
        a.rule.question?.exceptions.join(', '),
        b.rule.question?.exceptions.join(', '),
      );
      change(title + ' · 불가 예문', a.restricted.mainProducts, b.restricted.mainProducts);
      change(title + ' · 정상 예문', a.normal.mainProducts, b.normal.mainProducts);
    }
    const applied = (s: State) =>
      s.published
        .filter((r) => r.id === id)
        .map((r) => '판본 ' + r.revision + ' (' + r.starts + ' ~ ' + (r.ends || '중지 시까지') + ')')
        .join(', ') || (s.pausedIds?.includes(id) ? '적용 중지' : '');
    change(title + ' · 적용 상태', applied(before), applied(latest));
  }
  return lines;
}

export function Changes({
  before,
  latest,
  accept,
  replaceRule,
  deleted,
}: {
  before: State;
  latest: State;
  accept: () => void;
  replaceRule?: () => void;
  deleted: boolean;
}) {
  const differences = describeChanges(before, latest);
  return (
    <section aria-label="동시 저장 변경 내용" className={section}>
      <h2 className="font-semibold">
        다른 관리자가 변경한 내용 · 판본 {before.revision} → {latest.revision}
      </h2>
      {differences.length ? (
        <ul className="max-h-64 list-disc space-y-1 overflow-auto break-words pl-5">
          {differences.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ul>
      ) : (
        <p>표시할 변경 내역이 없어요. 최신 판본을 불러온 뒤 다시 저장해 주세요.</p>
      )}
      <p>
        작성 중인 내용을 유지하고 최신 목록을 불러와요. 같은 항목을 수정했다면 변경 내용을 대조한 뒤 다시
        저장해 주세요.
      </p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={primary} onClick={accept}>
          최신 판본에서 내 입력을 이어가요
        </button>
        {replaceRule && (
          <button type="button" className={secondary} onClick={replaceRule}>
            {deleted ? '삭제된 초안 편집을 그만둬요' : '이 항목만 최신 초안으로 바꿔요'}
          </button>
        )}
      </div>
    </section>
  );
}
