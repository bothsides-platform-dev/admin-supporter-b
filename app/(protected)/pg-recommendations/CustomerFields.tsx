'use client';

import { useState } from 'react';

export function CustomerFields({ id, options, automatic, initial }: {
  id: string;
  options: readonly string[];
  automatic?: string[];
  initial?: string[];
}) {
  const [names, setNames] = useState(() => [0, 1, 2].map(i => initial?.[i] ?? ''));
  const selected = names.filter(Boolean);
  return (
    <fieldset className="min-w-0 space-y-2 sm:col-span-2">
      <legend className="text-body-small">추천 카드에 표시할 가맹점</legend>
      <p className="text-body-small text-on-surface-variant">
        비워 두면 업종에 맞춰 자동으로 보여줘요. 직접 고르면 선택한 가맹점만 차례대로 표시해요.
      </p>
      <div className="grid gap-2 sm:grid-cols-3">
        {names.map((value, index) => (
          <label key={index} className="text-body-small">
            가맹점 {index + 1}
            <select name={`${id}:customer`} value={value}
              className="block w-full rounded border border-outline-variant bg-surface px-3 py-2 text-on-surface"
              onChange={event => setNames(names.map((name, i) => i === index ? event.target.value : name))}>
              <option value="">선택 안 함</option>
              {options.map(name => <option key={name} disabled={value !== name && selected.includes(name)}>{name}</option>)}
            </select>
          </label>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-body-small">
        <span>{selected.length ? selected.join(' · ') : automatic ? '자동 추천 · ' + automatic.join(' · ') : '업종별 자동 추천'}</span>
        {selected.length > 0 && <button type="button" className="text-primary underline" onClick={() => setNames(['', '', ''])}>자동 추천으로 되돌리기</button>}
      </div>
    </fieldset>
  );
}
