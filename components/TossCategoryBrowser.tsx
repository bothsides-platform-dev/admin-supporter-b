"use client";
import Link from 'next/link';
import { useState } from 'react';

export type TossCategoryBrowserEntry = {
  id: string;
  code: string;
  name: string;
  groupName: string;
  keywords: string[];
  description: string | null;
  cautionName: string | null;
  /** 토스 원본과 달라진 칸. 원본이 없는 행(콘솔에서 더한 행)은 null. */
  changed: string[] | null;
  href: string;
};

type Origin = 'all' | 'changed' | 'untouched' | 'added';

/** 토스 상품 분류 목록. 줄을 누르면 그 분류의 수정 화면으로 간다. */
export function TossCategoryBrowser({ entries }: { entries: TossCategoryBrowserEntry[] }) {
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState('');
  const [caution, setCaution] = useState('');
  const [origin, setOrigin] = useState<Origin>('all');
  const terms = query.normalize('NFKC').trim().toLowerCase().split(/\s+/).filter(Boolean);
  const visible = (entry: TossCategoryBrowserEntry) => {
    if (group && entry.groupName !== group) return false;
    if (caution && (entry.cautionName ?? '') !== caution) return false;
    if (origin === 'changed' && !(entry.changed && entry.changed.length > 0)) return false;
    if (origin === 'untouched' && !(entry.changed && entry.changed.length === 0)) return false;
    if (origin === 'added' && entry.changed !== null) return false;
    const text = `${entry.code} ${entry.name} ${entry.groupName} ${entry.keywords.join(' ')} ${entry.description ?? ''}`.normalize('NFKC').toLowerCase();
    return terms.every(term => text.includes(term));
  };
  const groups = [...new Set(entries.map(entry => entry.groupName))];
  const cautions = [...new Set(entries.map(entry => entry.cautionName).filter((name): name is string => Boolean(name)))];
  const shownEntries = entries.filter(visible);
  const count = shownEntries.length;
  const fieldClass = 'w-full rounded border border-outline-variant bg-surface px-3 py-2';
  return <div className="space-y-3">
    <div className="grid gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)]">
      <label className="block space-y-1 text-body-small"><span>분류 검색</span>
        <input type="search" placeholder="이름, 코드, 묶음, 검색어, 설명으로 찾아요" value={query} onChange={event => setQuery(event.target.value)} className={fieldClass} />
      </label>
      <label className="block space-y-1 text-body-small"><span>묶음</span>
        <select value={group} onChange={event => setGroup(event.target.value)} className={fieldClass}>
          <option value="">전체 묶음</option>
          {groups.map(value => <option key={value} value={value}>{value}</option>)}
        </select>
      </label>
      <label className="block space-y-1 text-body-small"><span>취급 구분</span>
        <select value={caution} onChange={event => setCaution(event.target.value)} className={fieldClass}>
          <option value="">전체</option>
          {cautions.map(value => <option key={value} value={value}>{value}</option>)}
        </select>
      </label>
      <label className="block space-y-1 text-body-small"><span>토스 원본과 비교</span>
        <select value={origin} onChange={event => setOrigin(event.target.value as Origin)} className={fieldClass}>
          <option value="all">전체</option>
          <option value="changed">고친 분류</option>
          <option value="untouched">원본 그대로인 분류</option>
          <option value="added">여기서 더한 분류</option>
        </select>
      </label>
    </div>
    <p role="status" className="text-body-small text-on-surface-variant">분류 <span className="md-numeric">{count}</span>개</p>
    {count === 0 && <p className="rounded border border-outline-variant px-4 py-8 text-center text-body-small text-on-surface-variant">조건에 맞는 분류가 없어요. 검색어나 필터를 바꿔 보세요.</p>}
    {count > 0 && <ul className="divide-y divide-outline-variant rounded border border-outline-variant">
      {shownEntries.map(entry => <li key={entry.id}>
        <Link href={entry.href} className="block px-3 py-2 text-body-small hover:bg-surface-container">
          <strong>{entry.name}</strong> <span className="text-on-surface-variant">· {entry.groupName} · <span className="md-numeric">{entry.code}</span> · {entry.cautionName ?? '취급 구분 없음'}</span>
          {entry.changed === null
            ? <span className="ml-2 text-label-small text-on-surface-variant">여기서 더함</span>
            : entry.changed.length > 0 && <span className="ml-2 text-label-small text-on-surface-variant">고침: {entry.changed.join(', ')}</span>}
        </Link>
      </li>)}
    </ul>}
  </div>;
}
