"use client";
import { useState, type ReactNode } from 'react';

export type ProductBrowserEntry = {
  id: string;
  name: string;
  category: string;
  examples: string;
  keywords: string[];
  /** 연결 업종의 표시 이름. 없으면 기본 추천 PG 로 안내하는 상품이다. */
  groupName: string | null;
  content: ReactNode;
};

/** 판매 상품 목록. 서버가 그린 수정 폼을 그대로 두고 보이는 행만 고른다 — 입력 중인 값이 검색·필터에 사라지지 않는다. */
export function ProductBrowser({ entries }: { entries: ProductBrowserEntry[] }) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('');
  const [link, setLink] = useState<'all' | 'linked' | 'unlinked'>('all');
  const terms = query.normalize('NFKC').trim().toLowerCase().split(/\s+/).filter(Boolean);
  const visible = (entry: ProductBrowserEntry) => {
    if (category && entry.category !== category) return false;
    if (link === 'linked' && !entry.groupName) return false;
    if (link === 'unlinked' && entry.groupName) return false;
    const text = `${entry.name} ${entry.category} ${entry.examples} ${entry.keywords.join(' ')} ${entry.groupName ?? ''}`.normalize('NFKC').toLowerCase();
    return terms.every(term => text.includes(term));
  };
  const categories = [...new Set(entries.map(entry => entry.category))];
  const count = entries.filter(visible).length;
  const fieldClass = 'w-full rounded border border-outline-variant bg-surface px-3 py-2';
  return <div className="space-y-3">
    <div className="grid gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)]">
      <label className="block space-y-1 text-body-small"><span>상품 검색</span>
        <input type="search" placeholder="상품 이름, 예시, 검색어, 업종으로 찾아요" value={query} onChange={event => setQuery(event.target.value)} className={fieldClass} />
      </label>
      <label className="block space-y-1 text-body-small"><span>분류</span>
        <select value={category} onChange={event => setCategory(event.target.value)} className={fieldClass}>
          <option value="">전체 분류</option>
          {categories.map(value => <option key={value} value={value}>{value}</option>)}
        </select>
      </label>
      <label className="block space-y-1 text-body-small"><span>업종 연결</span>
        <select value={link} onChange={event => setLink(event.target.value as typeof link)} className={fieldClass}>
          <option value="all">전체</option>
          <option value="linked">업종에 연결된 상품</option>
          <option value="unlinked">연결 없는 상품</option>
        </select>
      </label>
    </div>
    <p role="status" className="text-body-small text-on-surface-variant">상품 <span className="md-numeric">{count}</span>개</p>
    {count === 0 && <p className="rounded border border-outline-variant px-4 py-8 text-center text-body-small text-on-surface-variant">조건에 맞는 상품이 없어요. 검색어나 필터를 바꿔 보세요.</p>}
    <ul className="space-y-2">
      {entries.map(entry => <li key={entry.id} hidden={!visible(entry)}>
        <details className="rounded border border-outline-variant p-3">
          <summary className="cursor-pointer text-body-small">
            <strong>{entry.name}</strong> <span className="text-on-surface-variant">· {entry.category} · {entry.groupName ? `업종: ${entry.groupName}` : '연결 없음 — 기본 추천 PG'}</span>
          </summary>
          <div className="mt-3">{entry.content}</div>
        </details>
      </li>)}
    </ul>
  </div>;
}
