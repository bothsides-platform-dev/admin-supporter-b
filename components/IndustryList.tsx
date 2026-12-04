"use client";
import Link from 'next/link';
import { useState } from 'react';
import { industryDisplay, matchesIndustry } from '@/lib/industry-display';

export type IndustryListEntry = {
  id: string;
  name: string;
  mccCode: string | null;
  risk: 'unconfigured' | 'white' | 'gray' | 'black';
  /** 추천 순서대로. */
  pgNames: string[];
  productNames: string[];
};

const RISK_FILTERS: { value: IndustryListEntry['risk']; label: string }[] = [
  { value: 'unconfigured', label: '미설정' },
  { value: 'white', label: 'White' },
  { value: 'gray', label: 'Gray' },
  { value: 'black', label: 'Black' },
];
const RISK_TEXT: Record<IndustryListEntry['risk'], string> = {
  unconfigured: '미설정', white: 'White · 일반', gray: 'Gray · 추가 검토', black: 'Black · 접수 불가',
};
const RISK_CLASS: Record<IndustryListEntry['risk'], string> = {
  unconfigured: 'border-outline-variant text-on-surface-variant',
  white: 'border-outline-variant text-on-surface',
  gray: 'border-outline text-on-surface',
  black: 'border-error text-error',
};

/** 업종 목록. 업종 이름·예시뿐 아니라 그 업종에 속한 판매 상품과 추천 PG사 이름으로도 찾는다. */
export function IndustryList({ entries }: { entries: IndustryListEntry[] }) {
  const [query, setQuery] = useState('');
  const [risk, setRisk] = useState<IndustryListEntry['risk'] | null>(null);
  const terms = query.normalize('NFKC').trim().toLowerCase().split(/\s+/).filter(Boolean);
  const visible = entries.filter(entry => {
    if (risk && entry.risk !== risk) return false;
    if (terms.length === 0 || matchesIndustry(entry, query)) return true;
    const related = [...entry.productNames, ...entry.pgNames].join(' ').normalize('NFKC').toLowerCase();
    return terms.every(term => related.includes(term));
  });
  return <div className="space-y-3">
    <div className="flex flex-wrap items-end gap-3">
      <label className="block min-w-0 flex-1 space-y-1 text-body-small"><span>업종 검색</span>
        <input type="search" placeholder="업종, 판매 상품, PG사 이름으로 찾아요" value={query} onChange={event => setQuery(event.target.value)} className="w-full rounded border border-outline-variant bg-surface px-3 py-2" />
      </label>
      <div role="group" aria-label="접수 기준으로 보기" className="flex flex-wrap gap-1">
        <button type="button" aria-pressed={risk === null} onClick={() => setRisk(null)} className="rounded border border-outline-variant px-3 py-2 text-label-small aria-pressed:bg-surface-container aria-pressed:font-semibold">전체</button>
        {RISK_FILTERS.map(item => <button type="button" key={item.value} aria-pressed={risk === item.value} onClick={() => setRisk(item.value)} className="rounded border border-outline-variant px-3 py-2 text-label-small aria-pressed:bg-surface-container aria-pressed:font-semibold">{item.label} <span className="md-numeric">{entries.filter(entry => entry.risk === item.value).length}</span></button>)}
      </div>
    </div>
    <p role="status" className="text-body-small text-on-surface-variant">업종 <span className="md-numeric">{visible.length}</span>개</p>
    {visible.length === 0
      ? <p className="rounded border border-outline-variant px-4 py-8 text-center text-body-small text-on-surface-variant">조건에 맞는 업종이 없어요. 검색어나 접수 기준을 바꿔 보세요.</p>
      : <ul className="divide-y divide-outline-variant rounded border border-outline-variant">
        {visible.map(entry => {
          const display = industryDisplay(entry);
          return <li key={entry.id}>
            <Link href={`/pg-recommendations/${entry.id}`} className="grid gap-x-4 gap-y-1 px-4 py-3 hover:bg-surface-container sm:grid-cols-[minmax(0,2fr)_auto_minmax(0,2fr)_auto] sm:items-center">
              <span className="min-w-0">
                <span className="block truncate text-title-small">{display.displayName}</span>
                {display.displayName !== entry.name && <span className="block truncate text-body-small text-on-surface-variant">{entry.name}</span>}
              </span>
              <span className={`w-fit rounded border px-2 py-0.5 text-label-small ${RISK_CLASS[entry.risk]}`}>{RISK_TEXT[entry.risk]}</span>
              <span className="min-w-0 truncate text-body-small">{entry.pgNames.length > 0 ? entry.pgNames.join(' → ') : <span className="text-on-surface-variant">추천 PG 없음 — 기본 추천 PG 사용</span>}</span>
              <span className="text-body-small text-on-surface-variant">상품 <span className="md-numeric">{entry.productNames.length}</span>개</span>
            </Link>
          </li>;
        })}
      </ul>}
  </div>;
}
