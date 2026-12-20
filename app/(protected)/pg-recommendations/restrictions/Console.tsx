'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { editEligibility, type EligibilityChange } from '@/lib/server/actions/admin/pgEligibility';
import {
  channelNames,
  comparisonKey,
  effective,
  kstDay,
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
} from '@/lib/eligibility-editor';
import type { TossReference } from '@/lib/toss-eligibility-reference';
import { RuleEditor } from './RuleEditor';
import { box, primary, secondary, section } from './styles';

const path = '/pg-recommendations/restrictions';
const overdue = (p: Receipt, today: string) =>
  !!p.due && p.due < today && ['requested', 'partial'].includes(p.status);
const pill = 'inline-block rounded border border-outline-variant px-2 py-1 text-label-small';
const table =
  'w-full text-left text-body-small [&_th]:whitespace-nowrap [&_th]:bg-surface-container-low [&_th]:font-medium [&_th]:px-3 [&_th]:py-3 [&_td]:px-3 [&_td]:py-3 [&_tr]:border-b [&_tr]:border-outline-variant';
function labelRule(rule: EligibilityRule, catalog: PreviewCatalog) {
  return [
    rule.title,
    rule.target === 'product'
      ? catalog.products.find((p) => p.id === rule.targetId)?.name
      : rule.target === 'industry'
        ? catalog.groups.find((g) => g.id === rule.targetId)?.name
        : '',
    ...(rule.question?.triggers ?? []),
    ...(rule.question?.exceptions ?? []),
    ...(rule.question?.choices.flatMap((c) => [c.label, ...(c.requiredBy ?? [])]) ?? []),
  ].join(' ');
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
  const match = (s: string) => comparisonKey(s).includes(comparisonKey(q));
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
      <div className="overflow-x-auto rounded border border-outline-variant">
        <table className={table}>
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
              const all = s.drafts.filter(
                (d) =>
                  match(d.original + ' ' + labelRule(d.rule, catalog)) ||
                  live.some((r) => r.id === d.rule.id && match(labelRule(r, catalog))),
              );
              const href = path + '?pg=' + id;
              return (
                <tr key={id} className="align-top hover:bg-surface-container-low">
                  <td>
                    <Link
                      className="whitespace-nowrap font-semibold text-primary hover:underline"
                      href={href}
                    >
                      {name}
                    </Link>
                    {status !== 'active' && <p className="text-xs">비활성</p>}
                  </td>
                  <td className="whitespace-nowrap">{receiptLabels[p.status]}</td>
                  {products ? (
                    <>
                      <td>
                        {all.length
                          ? all.map((d) => {
                              const active = live.find((r) => r.id === d.rule.id);
                              return (
                                <div key={d.rule.id} className="mb-2">
                                  <Link
                                    className="text-primary hover:underline"
                                    href={href + '&item=' + d.rule.id}
                                  >
                                    {active?.title ?? d.rule.title}
                                  </Link>
                                  <p>
                                    {active
                                      ? '적용 중'
                                      : d.review === 'review' || d.review === 'reference'
                                        ? reviewLabels[d.review]
                                        : '미적용'}
                                  </p>
                                  {active?.question?.exceptions.length ? (
                                    <p>예외 표현 · {active.question.exceptions.join(', ')}</p>
                                  ) : null}
                                </div>
                              );
                            })
                          : p.status === 'none'
                            ? '불가 항목 없음 · ' + p.scope
                            : '미확인'}
                      </td>
                      <td>
                        {live
                          .filter((r) => all.some((d) => d.rule.id === r.id))
                          .map((r) => (
                            <p key={r.id}>
                              {r.title} · {r.channels.map((c) => channelNames[c]).join(', ')}
                            </p>
                          ))}
                      </td>
                    </>
                  ) : (
                    <>
                      <td>{p.owner || '—'}</td>
                      <td>{p.requested || '—'}</td>
                      <td className={overdue(p, today) ? 'text-error' : ''}>
                        {p.due || '—'}
                        {overdue(p, today) && ' · 기한 경과'}
                      </td>
                      <td>{p.received || '—'}</td>
                      <td>{live.length}건</td>
                      <td>{s.drafts.filter((d) => d.review === 'review').length}건</td>
                      <td>{p.next || '—'}</td>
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
  const [p, set] = useState(initial);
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
  return (
    <details className={section} open={initial.status === 'unknown'}>
      <summary className="cursor-pointer font-semibold">
        자료 수신 관리 · {receiptLabels[initial.status]}
      </summary>
      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <label>
          자료 상태
          <select
            className={box}
            value={p.status}
            onChange={(e) => set({ ...p, status: e.target.value as Receipt['status'] })}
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
            <input
              className={box}
              value={p[key]}
              type={['owner', 'source', 'scope'].includes(key) ? 'text' : 'date'}
              onChange={(e) => set({ ...p, [key]: e.target.value })}
            />
          </label>
        ))}
      </div>
      <label>
        변경 사유
        <input className={box} value={text} maxLength={500} onChange={(e) => change(e.target.value)} />
      </label>
      <button
        type="button"
        className={primary}
        disabled={!text.trim()}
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
  const [material, update] = useState<Material>({
    title: '',
    source: profile.source,
    owner: profile.owner,
    received: profile.received || kstDay(),
    asOf: '',
    scope: profile.scope,
  });
  const fields = [
    ['title', '자료명과 판본'],
    ['source', '내부 출처'],
    ['received', '수신일'],
    ['asOf', '적용 기준일 (선택)'],
    ['owner', '담당자'],
    ['scope', '적용 범위'],
  ] as const;
  const ready = fields.every(([k]) => k === 'asOf' || material[k].trim());
  const diff = importDiff(drafts, text);
  return (
    <details className={section}>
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
        <textarea
          className={box}
          value={text}
          rows={5}
          maxLength={60000}
          onChange={(e) => set(e.target.value)}
        />
      </label>
      {!!text && (
        <div className="space-y-2" role="status">
          <p>
            새 항목 {diff.added.length}개 · 중복 {diff.duplicates}개 · 표기 변경 {diff.changed.length}개 ·
            이번 자료에 없는 항목 {diff.missing.length}개
          </p>
          {!!diff.changed.length && <p>표기 변경 · {diff.changed.join(' / ')}</p>}
          {!!diff.missing.length && <p>기존 항목 유지 · {diff.missing.join(' / ')}</p>}
        </div>
      )}
      {text.length > 60000 && (
        <p role="alert" className="text-error">
          자료는 한 번에 60,000자까지 추가할 수 있어요.
        </p>
      )}
      <button
        type="button"
        className={primary}
        disabled={!text.trim() || !ready || text.length > 60000}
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
  const [item, select] = useState(initialItem);
  const [added, newItem] = useState<Draft>();
  const [status, setStatus] = useState<{ ok: boolean; message: string }>();
  const [busy, start] = useTransition();
  const draft = data.drafts.find((d) => d.rule.id === item) ?? added;
  const today = kstDay();
  const canLeave = () =>
    !document.querySelector('[data-unsaved-rule="true"]') ||
    window.confirm('저장하지 않은 항목 수정 내용이 사라져요. 계속할까요?');
  const save = (change: EligibilityChange, reason: string) => {
    if (!canEdit || busy || (change.op !== 'draft' && !canLeave())) return;
    setStatus(undefined);
    start(async () => {
      try {
        const result = await editEligibility({ pgId: pg.id, revision: data.revision, reason, change });
        if (!result.ok) {
          setStatus({ ok: false, message: result.error });
          return;
        }
        setData(result.state);
        if (result.itemId) {
          select(result.itemId);
          newItem(undefined);
        }
        setStatus({
          ok: true,
          message:
            change.op === 'restore'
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
    <div className="space-y-5">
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
      <fieldset className="space-y-3" disabled={!canEdit || busy} key={data.revision}>
        <Profile initial={data.profile} save={save} />
        {canEdit ? (
          <ImportItems drafts={data.drafts} profile={data.profile} reference={reference} save={save} />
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
              disabled={busy}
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
          <ul className="max-h-72 divide-y divide-outline-variant overflow-auto lg:max-h-[70vh]">
            {data.drafts.map((d) => {
              const live = data.published.find((r) => r.id === d.rule.id && effective(r, today));
              const future = data.published.some((r) => r.id === d.rule.id && r.starts > today);
              return (
                <li key={d.rule.id}>
                  <button
                    type="button"
                    disabled={busy}
                    className="w-full space-y-2 rounded px-3 py-3 text-left hover:bg-surface-container-low aria-pressed:bg-surface-container"
                    aria-pressed={item === d.rule.id}
                    onClick={() => {
                      if (d.rule.id !== item && !canLeave()) return;
                      select(d.rule.id);
                      newItem(undefined);
                      setStatus(undefined);
                    }}
                  >
                    <span className="block break-words text-body-small font-medium">{d.rule.title}</span>
                    <span className={pill}>
                      {live
                        ? '적용 중 · ' + live.revision
                        : future
                          ? '적용 예정'
                          : reviewLabels[d.review] + ' · 미적용'}
                    </span>
                    {live && live.revision !== d.rule.revision && (
                      <span className="ml-2 text-label-small">{future ? '적용 예정' : '수정 중'}</span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
        {draft ? (
          <RuleEditor
            key={draft.rule.id + ':' + data.revision}
            draft={draft}
            saved={!!item}
            pgId={pg.id}
            rows={currentRows}
            catalog={catalog}
            save={save}
            disabled={!canEdit || busy}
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
                  <p className="text-on-surface-variant">
                    {new Date(h.at).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' })} · {h.actor}
                  </p>
                </div>
                {canEdit && h.draft && (
                  <button
                    className={secondary}
                    type="button"
                    disabled={busy}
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
