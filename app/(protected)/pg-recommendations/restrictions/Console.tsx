'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, useTransition } from 'react';
import { editEligibility, type EligibilityChange } from '@/lib/server/actions/admin/pgEligibility';
import {
  channelNames,
  comparisonKey,
  effective,
  kstDay,
  ruleProblem,
  type EligibilityRule,
} from '@/lib/product-eligibility';
import {
  importDiff,
  newDraft,
  receiptLabels,
  reviewLabels,
  type Draft,
  type PgRow,
  type PreviewCatalog,
  type Receipt,
  type Revision,
  type Material,
  type State,
} from '@/lib/eligibility-editor';
import type { TossReference } from '@/lib/toss-eligibility-reference';
import { Changes } from './Changes';
import { usePendingEditWarning } from './usePendingEditWarning';
import { RuleSummary, canDiscard, draftStatuses, ruleConfirmationDetails, ruleStatus } from './RuleSummary';
import { RuleEditor } from './RuleEditor';
import { box, primary, secondary, section } from './styles';

const path = '/pg-recommendations/restrictions';
const overdue = (p: Receipt, today: string) =>
  !!p.due && p.due < today && ['requested', 'partial'].includes(p.status);
const pill = 'inline-block rounded border border-outline-variant px-2 py-1 text-label-small';
const table =
  'w-full text-left text-body-small [&_th]:whitespace-nowrap [&_th]:bg-surface-container-low [&_th]:font-medium [&_th]:px-3 [&_th]:py-3 [&_td]:px-3 [&_td]:py-3 [&_tr]:border-b [&_tr]:border-outline-variant';
function ruleMatch(
  rule: EligibilityRule,
  catalog: PreviewCatalog,
  match: (value: string) => boolean,
  searching: boolean,
) {
  const target =
    rule.target === 'product'
      ? catalog.products.find((p) => p.id === rule.targetId)?.name
      : rule.target === 'industry'
        ? catalog.groups.find((g) => g.id === rule.targetId)?.name
        : undefined;
  const q = rule.question;
  const choices = searching
    ? (q?.choices.filter(
        (c) =>
          match(c.label) ||
          c.requiredBy?.some(match) ||
          (c.productId && catalog.products.some((p) => p.id === c.productId && match(p.name))),
      ) ?? [])
    : [];
  const exceptions = searching ? (q?.exceptions.filter(match) ?? []) : [];
  const general = !searching || match(rule.title) || (target && match(target)) || q?.triggers.some(match);
  return {
    rule,
    found: !!general || choices.length > 0 || exceptions.length > 0,
    choices:
      choices.length || !general ? choices : (q?.choices.filter((c) => rule.disallow.includes(c.id)) ?? []),
    exceptions,
  };
}
export function Directory({
  rows,
  catalog,
  products,
  initialQuery,
}: {
  rows: PgRow[];
  catalog: PreviewCatalog;
  products: boolean;
  initialQuery: string;
}) {
  const [q, setQ] = useState(initialQuery);
  const [filter, setFilter] = useState('');
  const today = kstDay();
  const search = comparisonKey(q);
  const terms = q.split(/\s+/).map(comparisonKey).filter(Boolean);
  const match = (value: string) => {
    const key = comparisonKey(value);
    return key.includes(search) || (products && terms.length > 1 && terms.every((t) => key.includes(t)));
  };
  const filtered = rows.filter(({ name, state: s }) => {
    if (!products && !match(name)) return false;
    if (filter === 'late') return overdue(s.profile, today);
    if (filter === 'conflict') return s.drafts.some((d) => d.conflict && !d.resolution);
    if (filter === 'review') return s.drafts.some((d) => d.review === 'review');
    if (filter === 'due')
      return (!!s.profile.next && s.profile.next <= today) || s.drafts.some((d) => d.next && d.next <= today);
    return !filter || s.profile.status === filter;
  });
  return (
    <div className="space-y-4">
      <nav aria-label="불가 항목 보기" className="flex flex-wrap gap-2">
        <Link
          className={products ? secondary : primary}
          aria-current={!products ? 'page' : undefined}
          href={path}
        >
          PG사별 보기
        </Link>
        <Link
          className={products ? primary : secondary}
          aria-current={products ? 'page' : undefined}
          href={path + '?view=products'}
        >
          상품별 비교
        </Link>
      </nav>
      <div className="flex flex-wrap items-end gap-3">
        <label className="min-w-44 flex-1 space-y-1">
          {products ? '상품명·업종·표현' : 'PG사 이름'}
          <input
            className={box}
            type="search"
            value={q}
            placeholder={products ? '예) 채팅, 중고폰' : 'PG사를 검색해요'}
            onChange={(e) => setQ(e.target.value)}
          />
        </label>
        <label className="space-y-1">
          자료 상태
          <select value={filter} onChange={(e) => setFilter(e.target.value)} className={box}>
            <option value="">모든 상태</option>
            {Object.entries(receiptLabels).map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
            <option value="late">회신 기한 경과</option>
            <option value="conflict">근거 충돌</option>
            <option value="review">재확인 필요</option>
            <option value="due">검토일 도래</option>
          </select>
        </label>
      </div>
      <p className="text-body-small text-on-surface-variant">
        {filtered.length}곳 · 회신 기한을 넘긴 PG사{' '}
        {rows.filter((r) => overdue(r.state.profile, today)).length}곳
      </p>
      {!!catalog.missingSignupDefaults?.length && (
        <p className="rounded border border-outline-variant p-3 text-body-small">
          제휴 가입 확인 필요 · {catalog.missingSignupDefaults.join(', ')}. 활성 기본 PG사에 없어 업종을 찾지
          못한 상품은 직접 가입 주소에서도 진행할 수 없어요.
        </p>
      )}
      <div className="overflow-x-auto rounded border border-outline-variant">
        <table
          className={
            table +
            ' max-md:block max-md:[&_thead]:sr-only max-md:[&_tbody]:block max-md:[&_tr]:grid max-md:[&_tr]:grid-cols-2 max-md:[&_td]:min-w-0 max-md:[&_td]:break-words max-md:[&_td]:py-2'
          }
        >
          <thead>
            <tr>
              <th>PG사</th>
              <th>자료 상태</th>
              {products ? (
                <>
                  <th>해당 항목과 예외</th>
                  <th>적용 경로</th>
                </>
              ) : (
                <>
                  <th>담당자</th>
                  <th>요청일</th>
                  <th>회신 예정일</th>
                  <th>수신일</th>
                  <th>적용 중</th>
                  <th>재확인</th>
                  <th>다음 검토일</th>
                </>
              )}
            </tr>
          </thead>
          <tbody>
            {filtered.map(({ id, name, status, state: s }) => {
              const p = s.profile;
              const live = s.published.filter((r) => effective(r, today));
              const upcoming = s.published.filter((r) => r.starts > today);
              const visible = [...live, ...upcoming];
              const errors = visible.filter((r) => ruleProblem(r, catalog));
              const next = [p.next, ...s.drafts.map((d) => d.next)].filter(Boolean).sort()[0];
              const matches = products
                ? s.published.map((rule) => ruleMatch(rule, catalog, match, !!search)).filter((r) => r.found)
                : [];
              const all = products
                ? s.drafts.filter(
                    (d) =>
                      matches.some((r) => r.rule.id === d.rule.id) ||
                      match(d.original) ||
                      ruleMatch(d.rule, catalog, match, !!search).found,
                  )
                : [];
              const href = path + '?pg=' + id;
              return (
                <tr key={id} className="align-top hover:bg-surface-container-low">
                  <td>
                    <Link className="break-words font-semibold text-primary hover:underline" href={href}>
                      {name}
                    </Link>
                    {status !== 'active' && <p className="text-xs">비활성</p>}
                    {!!errors.length && (
                      <p className="text-error">기준 확인 필요 · {errors.map((e) => e.title).join(', ')}</p>
                    )}
                  </td>
                  <td>{receiptLabels[p.status]}</td>
                  {products ? (
                    <>
                      <td className="max-md:col-span-2">
                        {all.length
                          ? all.map((d) => {
                              const versions = matches.filter(({ rule }) => rule.id === d.rule.id);
                              const active =
                                versions.find(({ rule }) => effective(rule, today))?.rule ??
                                versions.find(({ rule }) => rule.starts > today)?.rule;
                              const draftOnly =
                                !versions.length && s.published.some((r) => r.id === d.rule.id);
                              return (
                                <div key={d.rule.id} className="mb-2">
                                  <Link
                                    className="text-primary hover:underline"
                                    href={href + '&item=' + d.rule.id}
                                  >
                                    {active?.title ?? d.rule.title}
                                  </Link>
                                  <p>
                                    {draftOnly
                                      ? '초안·원문만 일치'
                                      : versions.length
                                        ? versions
                                            .map(
                                              ({ rule }) =>
                                                ruleStatus(rule, today) + ' · 판본 ' + rule.revision,
                                            )
                                            .join(' / ')
                                        : draftStatuses(s, d, today)}{' '}
                                    · {reviewLabels[d.review]}
                                  </p>
                                  {active?.question?.exceptions.length ? (
                                    <details className="mt-1">
                                      <summary className="cursor-pointer py-2 text-primary">
                                        질문을 생략하는 표현 일부 · {active.question.exceptions.length}개
                                      </summary>
                                      <p className="mb-2 text-on-surface-variant">
                                        입력한 문장에서 아래 구절과 일치하는 부분만 제외해요. 뒤에 다른 말이
                                        이어질 수 있어요.
                                      </p>
                                      <ul className="flex flex-wrap gap-1">
                                        {active.question.exceptions.map((text, i) => (
                                          <li className={pill} key={i}>
                                            {text}
                                          </li>
                                        ))}
                                      </ul>
                                    </details>
                                  ) : null}
                                </div>
                              );
                            })
                          : p.status === 'none'
                            ? '불가 항목 없음 · ' + p.scope
                            : '미확인'}
                      </td>
                      <td className="max-md:col-span-2">
                        {matches
                          .filter(({ rule }) => effective(rule, today) || rule.starts > today)
                          .map(({ rule: r, choices, exceptions }) => (
                            <div key={r.id + ':' + r.revision} className="mb-2 space-y-1">
                              <p>
                                {ruleStatus(r, today)} · 판본 {r.revision} · {r.starts}부터 · {r.title} ·{' '}
                                {r.channels.map((c) => channelNames[c]).join(', ')}
                              </p>
                              {choices.map((c) => (
                                <p key={c.id}>
                                  {r.disallow.includes(c.id) ? '제외할 답' : '이 답만으로는 제외하지 않음'} ·{' '}
                                  {c.label}
                                </p>
                              ))}
                              {exceptions.map((e, i) => (
                                <p key={'exception-' + i}>질문 생략 구절 · {e}</p>
                              ))}
                            </div>
                          ))}
                      </td>
                    </>
                  ) : (
                    <>
                      <td>
                        <span className="block text-on-surface-variant md:hidden">담당자</span>
                        {p.owner || '—'}
                      </td>
                      <td>
                        <span className="block text-on-surface-variant md:hidden">요청일</span>
                        {p.requested || '—'}
                      </td>
                      <td className={overdue(p, today) ? 'text-error' : ''}>
                        <span className="block text-on-surface-variant md:hidden">회신 예정일</span>
                        {p.due || '—'}
                        {overdue(p, today) && ' · 기한 경과'}
                      </td>
                      <td>
                        <span className="block text-on-surface-variant md:hidden">수신일</span>
                        {p.received || '—'}
                      </td>
                      <td>
                        <span className="md:hidden">적용 중 </span>
                        {live.length}건{!!upcoming.length && <p>적용 예정 {upcoming.length}건</p>}
                        {!!s.pausedIds?.length && <p>중지 {s.pausedIds.length}건</p>}
                      </td>
                      <td>
                        <span className="md:hidden">재확인 </span>
                        {s.drafts.filter((d) => d.review === 'review').length}건
                      </td>
                      <td className="max-md:col-span-2">
                        <span className="md:hidden">다음 검토일 · </span>
                        {next || '—'}
                      </td>
                    </>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
        {!filtered.length && <p className="px-4 py-8 text-center">조건에 맞는 PG사가 없어요.</p>}
      </div>
    </div>
  );
}

function Profile({
  initial,
  save,
}: {
  initial: Receipt;
  save: (c: EligibilityChange, reason: string) => void;
}) {
  const [edits, set] = useState<Partial<Receipt>>({});
  const p = { ...initial, ...edits };
  const [text, change] = useState('');
  const fields = [
    ['owner', '담당자'],
    ['requested', '요청일'],
    ['due', '회신 예정일'],
    ['received', '최근 수신일'],
    ['next', '다음 검토일'],
    ['scope', '확인한 상품·경로 범위'],
    ['source', '자료명과 내부 출처'],
  ] as const;
  const needsSource = ['partial', 'received', 'none'].includes(p.status);
  const requiredFields = fields.filter(
    ([key]) => needsSource && ['received', 'source', 'scope'].includes(key),
  );
  const missing: string[] = requiredFields.filter(([key]) => !p[key].trim()).map(([, label]) => label);
  if (!text.trim()) missing.push('수신 상태 변경 사유');
  const issue = missing.length
    ? '저장하려면 다음 항목을 입력해 주세요 · ' + missing.join(', ')
    : p.received > kstDay()
      ? '최근 수신일은 오늘까지 입력해 주세요.'
      : p.due && p.requested && p.due < p.requested
        ? '회신 예정일이 요청일보다 빨라요.'
        : '';
  const pending =
    !!text.trim() || fields.some(([key]) => p[key] !== initial[key]) || p.status !== initial.status;
  return (
    <details
      className={section}
      data-pending-edit={pending ? 'profile' : undefined}
      open={initial.status === 'unknown'}
    >
      <summary className="cursor-pointer font-semibold">
        자료 수신 관리 · {receiptLabels[initial.status]}
      </summary>
      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <label>
          자료 상태
          <select
            className={box}
            value={p.status}
            onChange={(e) => set({ ...edits, status: e.target.value as Receipt['status'] })}
          >
            {Object.entries(receiptLabels).map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </select>
        </label>
        {fields.map(([key, name]) => (
          <label key={key} className={key === 'source' ? 'sm:col-span-2' : ''}>
            {name}
            {requiredFields.some(([field]) => field === key) && ' (필수)'}
            <input
              className={box}
              value={p[key]}
              maxLength={key === 'owner' ? 80 : 500}
              type={['owner', 'source', 'scope'].includes(key) ? 'text' : 'date'}
              onChange={(e) => set({ ...edits, [key]: e.target.value })}
            />
          </label>
        ))}
      </div>
      <label>
        수신 상태 변경 사유 (필수)
        <input className={box} value={text} maxLength={500} onChange={(e) => change(e.target.value)} />
      </label>
      <p role="status" id="profile-hint">
        {issue || '자료 상태를 저장할 수 있어요.'}
      </p>
      <button
        type="button"
        className={primary}
        aria-describedby="profile-hint"
        disabled={!!issue}
        onClick={() => save({ op: 'profile', profile: { ...p, materials: [] } }, text)}
      >
        자료 상태를 저장해요
      </button>
    </details>
  );
}

function ReferenceList({
  rows,
  select,
}: {
  rows: TossReference[];
  select?: (items: TossReference[]) => void;
}) {
  const [filter, setFilter] = useState('');
  const [term, setTerm] = useState('');
  const filtered = rows.filter(
    (r) =>
      (!filter || r.classification === filter) &&
      comparisonKey(r.name + ' ' + r.code + ' ' + r.description).includes(comparisonKey(term)),
  );
  return (
    <details className="space-y-3 rounded border border-outline-variant p-3">
      <summary className="cursor-pointer font-semibold">
        토스 원본 분류표와 대조하기 · {rows.length}개
      </summary>
      <p>원본의 취급 구분을 기준으로 봐요. 무선 결제 제한과 콘솔에서 수정한 분류는 포함하지 않아요.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label>
          원본 취급 구분
          <select className={box} value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="">전체 선택</option>
            {[...new Set(rows.map((r) => r.classification))].map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label>
          원본 상품명·설명·코드
          <input className={box} type="search" value={term} onChange={(e) => setTerm(e.target.value)} />
        </label>
      </div>
      <div className="max-h-64 overflow-auto">
        <table className={table}>
          <thead>
            <tr>
              <th>원본 상품</th>
              <th>취급 구분</th>
              <th>설명과 예외</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((r) => (
              <tr key={r.id}>
                <td>
                  <Link
                    className="text-primary underline"
                    target="_blank"
                    rel="noopener noreferrer"
                    title="분류표를 새 탭에서 열어요"
                    href={'/pg-recommendations/toss-categories/' + r.id}
                  >
                    {r.name}
                  </Link>
                  <p>
                    {r.code} · {r.captured || '기록일 미상'}
                  </p>
                </td>
                <td>{r.classification}</td>
                <td>{r.description || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {select && (
        <>
          <p>목록에 추가해도 바로 적용되지 않아요. 자료를 저장한 뒤 PG사에 확인한 항목만 검수해 주세요.</p>
          <button
            type="button"
            className={secondary}
            disabled={!filtered.length || !filter}
            onClick={() => select(filtered)}
          >
            {filter
              ? '현재 결과 ' + filtered.length + '개를 아래 목록에 추가해요'
              : '취급 구분을 먼저 선택해 주세요'}
          </button>
        </>
      )}
    </details>
  );
}

function ImportItems({
  drafts,
  profile,
  save,
  reference,
}: {
  drafts: Draft[];
  profile: Receipt;
  reference?: TossReference[];
  save: (c: EligibilityChange, reason: string) => void;
}) {
  const [text, set] = useState('');
  const [defaults] = useState<Material>({
    title: '',
    source: profile.source,
    owner: profile.owner,
    received: profile.received || kstDay(),
    asOf: '',
    scope: profile.scope,
  });
  const [material, update] = useState(defaults);
  const pending = !!text || JSON.stringify(material) !== JSON.stringify(defaults);
  const fields = [
    ['title', '자료명과 판본'],
    ['source', '내부 출처'],
    ['received', '수신일'],
    ['asOf', '적용 기준일 (선택)'],
    ['owner', '자료 담당자'],
    ['scope', '적용 범위'],
  ] as const;
  const missing: string[] = fields
    .filter(([k]) => k !== 'asOf' && !material[k].trim())
    .map(([, label]) => label);
  if (!text.trim()) missing.push('항목 목록');
  const tooLong = text.length > 60000;
  const diff = importDiff(drafts, tooLong ? '' : text);
  const tooMany = drafts.length + diff.added.length > 500;
  const tooWide = diff.added.some((line) => line.length > 1000);
  const limit = tooLong
    ? '자료는 한 번에 60,000자까지 추가할 수 있어요.'
    : tooMany
      ? '새 항목을 추가하면 500개를 넘어요. 목록을 나누거나 미적용 초안을 정리해 주세요.'
      : tooWide
        ? '항목 하나는 1,000자 이내로 적어 주세요.'
        : '';
  const issue =
    limit ||
    (missing.length
      ? '자료를 보관하려면 다음 항목을 입력해 주세요 · ' + missing.join(', ')
      : material.received > kstDay()
        ? '수신일은 오늘까지 입력해 주세요.'
        : '');
  return (
    <details className={section} data-pending-edit={pending ? 'import' : undefined}>
      <summary className="cursor-pointer font-semibold">목록을 한 번에 붙여 넣기</summary>
      {!!reference?.length && (
        <ReferenceList
          rows={reference}
          select={(items) => {
            const added = items.map((r) => '[분류 ' + r.code + '] ' + r.name);
            set([...new Set([...text.split('\n'), ...added].filter(Boolean))].join('\n'));
            update({
              ...material,
              title: material.title || '토스 상품 분류표 대조',
              source: material.source || '토스 원본 분류표 · 취급 구분 ' + items[0].classification,
            });
          }}
        />
      )}
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        {fields.map(([key, name]) => (
          <label key={key}>
            {name}
            {key !== 'asOf' && ' (필수)'}
            <input
              className={box}
              value={material[key]}
              type={key === 'asOf' || key === 'received' ? 'date' : 'text'}
              maxLength={key === 'title' ? 120 : key === 'owner' ? 80 : 500}
              onChange={(e) => update({ ...material, [key]: e.target.value })}
            />
          </label>
        ))}
      </div>
      <label>
        항목마다 줄을 바꿔 주세요. 괄호나 쉼표는 그대로 저장해요.
        <textarea className={box} value={text} rows={5} onChange={(e) => set(e.target.value)} />
      </label>
      <p>
        입력 {text.length.toLocaleString('ko-KR')}자 / 60,000자 · 수신 상태와 담당자는 따로 저장해 주세요.
      </p>
      {!!text && !tooLong && (
        <div className="space-y-2 break-words" role="status">
          <p>
            새 항목 {diff.added.length}개 · 중복 {diff.duplicates}개 · 표기만 다른 항목 {diff.changed.length}
            개 · 이번 자료에 없는 항목 {diff.missing.length}개
          </p>
          {!!diff.changed.length && (
            <p>표기 차이는 수신 자료에만 기록하고 기존 초안은 유지해요 · {diff.changed.join(' / ')}</p>
          )}
          {!!diff.missing.length && <p>기존 항목 유지 · {diff.missing.join(' / ')}</p>}
        </div>
      )}
      <p role={limit ? 'alert' : 'status'} className={limit ? 'text-error' : undefined} id="import-hint">
        {issue || '자료를 보관할 수 있어요. 등록한 초안은 검수 후 적용해 주세요.'}
      </p>
      <button
        type="button"
        className={primary}
        aria-describedby="import-hint"
        disabled={!!issue}
        onClick={() =>
          save(
            { op: 'import', text, material },
            material.title + ' 수신 · 새 항목 ' + diff.added.length + '개를 초안으로 등록',
          )
        }
      >
        자료를 보관하고 새 항목을 추가해요
      </button>
    </details>
  );
}
const actionName: Record<string, string> = {
  profile: '자료 수정',
  import: '목록 추가',
  discard: '미적용 초안 삭제',
  draft: '초안 저장',
  publish: '적용',
  pause: '중지',
  restore: '초안 복구',
};

export function PgEditor({
  pg,
  rows,
  catalog,
  history,
  canEdit,
  initialItem,
  reference,
}: {
  pg: PgRow;
  rows: PgRow[];
  catalog: PreviewCatalog;
  history: Revision[];
  reference?: TossReference[];
  canEdit: boolean;
  initialItem?: string;
}) {
  const router = useRouter();
  const [data, setData] = useState(pg.state);
  const [latest, setLatest] = useState<State>();
  const [reset, setReset] = useState({ profile: 0, import: 0, rule: 0 });
  const [marked, mark] = useState<string[]>([]);
  const [discardReason, explainDiscard] = useState('');
  const root = useRef<HTMLDivElement>(null);
  const notice = useRef<HTMLDivElement>(null);
  usePendingEditWarning(root);
  useEffect(() => {
    if (latest) notice.current?.focus();
  }, [latest]);
  const removable = data.drafts.filter((d) => canDiscard(data, d.rule.id)).map((d) => d.rule.id);
  const selected = marked.filter((id) => removable.includes(id));
  const [item, select] = useState(initialItem);
  const [added, newItem] = useState<Draft>();
  const [status, setStatus] = useState<{ ok: boolean; message: string }>();
  const [busy, start] = useTransition();
  const draft = data.drafts.find((d) => d.rule.id === item) ?? added;
  const today = kstDay();
  const dirtyRule = () => !!root.current?.querySelector('[data-unsaved-rule]');
  const canLeave = () =>
    !dirtyRule() || window.confirm('저장하지 않은 항목 수정 내용이 사라져요. 계속할까요?');
  const latestDraft = latest?.drafts.find((d) => d.rule.id === item);
  const sameRuleChanged = !!(latest && item && draft && latestDraft?.rule.revision !== draft.rule.revision);
  const acceptLatest = (keepRule: boolean) => {
    if (!latest) return;
    if (sameRuleChanged && draft) {
      if (!keepRule) {
        if (
          dirtyRule() &&
          !window.confirm('이 항목의 저장하지 않은 수정 내용과 사유를 버릴까요? 다른 입력은 유지돼요.')
        )
          return;
        setReset((old) => ({ ...old, rule: latest.revision }));
        newItem(undefined);
      } else if (dirtyRule()) {
        const message = latestDraft
          ? '같은 항목을 다른 관리자도 수정했어요. 내 초안을 유지할까요? 다시 저장하면 해당 항목의 최신 초안을 바꿔요.'
          : '다른 관리자가 이 초안을 삭제했어요. 내 입력을 새 초안으로 유지할까요?';
        if (!window.confirm(message)) return;
        if (!latestDraft) newItem(draft);
      } else {
        setReset((old) => ({ ...old, rule: latest.revision }));
      }
    }
    if (item && !latestDraft) select(undefined);
    setData(latest);
    setLatest(undefined);
    setStatus({ ok: true, message: '최신 판본을 불러왔어요. 입력한 내용을 확인한 뒤 다시 저장해 주세요.' });
    router.refresh();
  };
  const save = (change: EligibilityChange, reason: string, onSaved?: () => void) => {
    if (!canEdit || busy) return;
    if (latest) {
      notice.current?.focus();
      return;
    }
    if (change.op === 'restore') {
      const version = history.find((h) => h.id === change.historyId)?.draft;
      if (
        !version ||
        !window.confirm(
          [
            pg.name + '의 현재 초안을 이 판본으로 바꿀까요?',
            ruleConfirmationDetails(version.rule),
            '편집 중인 항목의 저장하지 않은 내용은 사라져요. 적용 중인 판본은 그대로 유지돼요.',
          ].join('\n\n'),
        )
      )
        return;
    }
    if (change.op === 'discard') {
      const names = data.drafts.filter((d) => change.ids.includes(d.rule.id)).map((d) => d.rule.title);
      const losesEdits = item && change.ids.includes(item) && dirtyRule();
      if (
        !window.confirm(
          pg.name +
            '의 미적용 초안 ' +
            names.length +
            '개를 삭제할까요? ' +
            names.slice(0, 3).join(', ') +
            (names.length > 3 ? ' 외 ' + (names.length - 3) + '개' : '') +
            (losesEdits ? ' 편집 중인 내용도 사라져요.' : '') +
            ' 수신 자료와 삭제 이력은 남아요.',
        )
      )
        return;
    }
    setStatus(undefined);
    start(async () => {
      try {
        const result = await editEligibility({ pgId: pg.id, revision: data.revision, reason, change });
        if (!result.ok) {
          setLatest(result.latest);
          setStatus({ ok: false, message: result.error });
          return;
        }
        setData(result.state);
        onSaved?.();
        if (change.op === 'profile' || change.op === 'import') {
          setReset((old) => ({ ...old, [change.op]: result.state.revision }));
        }
        if (change.op === 'discard') {
          mark([]);
          explainDiscard('');
          if (item && change.ids.includes(item)) select(undefined);
        }
        if (result.itemId) {
          // A pause affects publication only. Keep edits and unrelated reasons in the mounted editor.
          if (change.op === 'restore') setReset((old) => ({ ...old, rule: result.state.revision }));
          select(result.itemId);
          newItem(undefined);
        }
        setStatus({
          ok: true,
          message:
            change.op === 'discard'
              ? '미적용 초안 ' + change.ids.length + '개를 삭제했어요. 수신 자료는 유지돼요.'
              : change.op === 'restore'
                ? '이전 판본을 초안으로 복구했어요. 검수 후 적용해 주세요.'
                : change.op === 'draft'
                  ? '초안을 저장했어요. 검수 후 적용해야 추천에 반영돼요.'
                  : change.op === 'profile'
                    ? '자료 상태를 저장했어요.'
                    : change.op === 'import'
                      ? '자료를 보관했어요. 추가한 항목은 검수 후 적용해 주세요.'
                      : change.op === 'publish'
                        ? '검수한 판본이 설정한 기간에 적용돼요.'
                        : '이 항목의 적용을 중지했어요.',
        });
        router.refresh();
      } catch {
        setStatus({ ok: false, message: '저장하지 못했어요. 권한과 연결을 확인한 뒤 다시 시도해 주세요.' });
      }
    });
  };
  const currentRows = rows.map((r) => (r.id === pg.id ? { ...r, state: data } : r));
  return (
    <div ref={root} className="space-y-5">
      {status && (
        <p
          role={status.ok ? 'status' : 'alert'}
          className={
            'sticky top-2 z-10 rounded border bg-surface px-4 py-3 text-body-small ' +
            (status.ok ? 'border-outline-variant' : 'border-error text-error')
          }
        >
          {status.message}
        </p>
      )}
      {latest && (
        <div ref={notice} tabIndex={-1}>
          <Changes
            before={data}
            latest={latest}
            accept={() => acceptLatest(true)}
            replaceRule={sameRuleChanged ? () => acceptLatest(false) : undefined}
            deleted={!latestDraft}
          />
        </div>
      )}
      <fieldset className="min-w-0 space-y-3" disabled={!canEdit || busy || !!latest}>
        <Profile key={'profile' + reset.profile} initial={data.profile} save={save} />
        {canEdit ? (
          <ImportItems
            key={'import' + reset.import}
            drafts={data.drafts}
            profile={data.profile}
            reference={reference}
            save={save}
          />
        ) : (
          !!reference?.length && <ReferenceList rows={reference} />
        )}
        {data.profile.materials.length > 0 && (
          <details className={section}>
            <summary className="cursor-pointer font-semibold">
              수신 자료와 원문 · {data.profile.materials.length}건
            </summary>
            <div className="grid min-w-0 gap-3 sm:grid-cols-2">
              {data.profile.materials.toReversed().map((m) => (
                <article key={m.id} className="min-w-0 space-y-2 rounded border border-outline-variant p-3">
                  <h3 className="break-words font-medium">
                    {m.title} · 판본 {m.revision}
                  </h3>
                  <p className="break-all">{m.source}</p>
                  <p>
                    {m.owner} · {m.received} 수신 · 기준일 {m.asOf || '미확인'}
                  </p>
                  <p>{m.scope}</p>
                  <p className="max-h-60 overflow-auto whitespace-pre-wrap break-words">{m.original}</p>
                </article>
              ))}
            </div>
          </details>
        )}
      </fieldset>
      <div className="grid items-start gap-5 lg:grid-cols-[15rem_minmax(0,1fr)]">
        <section className="space-y-3">
          <h2 className="text-title-small font-semibold">불가 항목과 검토 자료 · {data.drafts.length}</h2>
          {canEdit && (
            <button
              type="button"
              disabled={busy || !!latest}
              className={secondary + ' w-full'}
              onClick={() => {
                if (!canLeave()) return;
                select(undefined);
                newItem(newDraft(crypto.randomUUID(), '', data.profile));
                setStatus(undefined);
              }}
            >
              항목을 추가해요
            </button>
          )}
          {!data.drafts.length && (
            <p className="text-body-small text-on-surface-variant">등록한 항목이 없어요.</p>
          )}
          {canEdit && removable.length > 0 && (
            <fieldset
              disabled={busy || !!latest}
              data-pending-edit={discardReason.trim() ? 'discard' : undefined}
              className="min-w-0 space-y-2 rounded border border-outline-variant p-3 text-body-small"
            >
              <label className="flex min-h-10 items-center gap-2">
                <input
                  type="checkbox"
                  checked={selected.length === removable.length}
                  onChange={(e) => mark(e.target.checked ? removable : [])}
                />
                미적용 초안 전체 선택 ({removable.length}개)
              </label>
              {selected.length > 0 && (
                <>
                  <label className="block">
                    초안 삭제 사유 (필수)
                    <input
                      className={box}
                      value={discardReason}
                      maxLength={500}
                      onChange={(e) => explainDiscard(e.target.value)}
                    />
                  </label>
                  <p id="discard-hint" role="status">
                    {discardReason.trim()
                      ? '삭제해도 수신 자료와 이력은 남아요.'
                      : '삭제 사유를 적어 주세요.'}
                  </p>
                  <button
                    type="button"
                    className={secondary + ' text-error'}
                    aria-describedby="discard-hint"
                    disabled={!discardReason.trim()}
                    onClick={() => save({ op: 'discard', ids: selected }, discardReason)}
                  >
                    선택한 초안 {selected.length}개를 삭제해요
                  </button>
                </>
              )}
            </fieldset>
          )}
          <ul className="max-h-72 divide-y divide-outline-variant overflow-auto lg:max-h-[70vh]">
            {data.drafts.map((d) => {
              const live = data.published.find((r) => r.id === d.rule.id && effective(r, today));
              const future = data.published.some((r) => r.id === d.rule.id && r.starts > today);
              return (
                <li key={d.rule.id} className="flex items-start">
                  {canEdit && removable.includes(d.rule.id) && (
                    <label className="flex min-h-11 min-w-9 items-center justify-center">
                      <input
                        type="checkbox"
                        aria-label={d.rule.title + ' 삭제 선택'}
                        disabled={busy || !!latest}
                        checked={selected.includes(d.rule.id)}
                        onChange={(e) =>
                          mark(
                            e.target.checked
                              ? [...selected, d.rule.id]
                              : selected.filter((id) => id !== d.rule.id),
                          )
                        }
                      />
                    </label>
                  )}
                  <button
                    type="button"
                    disabled={busy || !!latest}
                    className="min-w-0 flex-1 space-y-2 rounded px-3 py-3 text-left hover:bg-surface-container-low aria-pressed:bg-surface-container"
                    aria-pressed={item === d.rule.id}
                    onClick={() => {
                      if (d.rule.id !== item && !canLeave()) return;
                      select(d.rule.id);
                      newItem(undefined);
                      setStatus(undefined);
                    }}
                  >
                    <span className="block break-words text-body-small font-medium">{d.rule.title}</span>
                    <span className={pill}>{draftStatuses(data, d, today)}</span>
                    <span className="block text-label-small">
                      {reviewLabels[d.review]}
                      {live && live.revision !== d.rule.revision && !future && ' · 수정 중'}
                    </span>
                    {data.published.some((r) => r.id === d.rule.id && ruleProblem(r, catalog)) && (
                      <span className="block text-label-small text-error">판정 기준 확인 필요</span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
        {draft ? (
          <RuleEditor
            key={draft.rule.id + ':' + reset.rule}
            draft={draft}
            saved={!!item}
            pgId={pg.id}
            rows={currentRows}
            catalog={catalog}
            save={save}
            disabled={!canEdit || busy}
            conflictPending={!!latest}
            readOnly={!canEdit}
          />
        ) : (
          <p className={section}>항목을 고르면 근거와 조건, 적용 전후의 결과를 확인할 수 있어요.</p>
        )}
      </div>
      {history.length > 0 && (
        <details className={section}>
          <summary className="cursor-pointer font-semibold">최근 변경 이력 · {history.length}건</summary>
          <ul className="divide-y divide-outline-variant">
            {history.map((h) => (
              <li key={h.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div>
                  <p>
                    #{h.version} · {actionName[h.action.split('.').at(-1) ?? '']} {h.draft?.rule.title} ·{' '}
                    {h.reason}
                  </p>
                  {h.draft && <RuleSummary rule={h.draft.rule} catalog={catalog} />}
                  <p className="text-on-surface-variant">
                    {new Date(h.at).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' })} · {h.actor}
                  </p>
                </div>
                {canEdit && h.draft && (
                  <button
                    className={secondary}
                    type="button"
                    disabled={busy || !!latest}
                    onClick={() =>
                      save(
                        { op: 'restore', historyId: h.id },
                        '#' + h.version + ' 판본을 재검수하기 위해 복구',
                      )
                    }
                  >
                    이 판본을 초안으로 복구해요
                  </button>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
