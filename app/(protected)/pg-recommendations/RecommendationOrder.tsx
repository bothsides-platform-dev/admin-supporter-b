'use client';

import { useOrderDrag } from '@/components/useOrderDrag';
import { useState, type ReactNode } from 'react';

type Seller = { id: string; name: string };

export function RecommendationOrder({ initial, industry = false, children }: { initial: Seller[]; industry?: boolean; children: ReactNode }) {
  const [order, setOrder] = useState(initial);
  const { rowProps, handle, dragging, cancel } = useOrderDrag(order.length, move);

  function move(from: number, to: number) {
    const next = [...order];
    next.splice(to, 0, ...next.splice(from, 1));
    setOrder(next);
  }

  return <>
    <div className="space-y-2 text-body-small">
      <h3 className="font-semibold">추천 순서</h3>
      <p className="text-on-surface-variant">왼쪽 손잡이를 끌거나 화살표를 눌러 순서를 바꾸세요. 저장하면 위에서부터 차례로 추천해요.</p>
      <ol aria-label="추천 순서" className="flex flex-col gap-1">
        {order.map(({ id, name }, index) => {
          const row = rowProps(index);
          return <li key={id} {...row} className={`${row.className} h-12 gap-2`}>
            <input type="hidden" name={`${id}:order`} value={index + 1} />
            {handle(index, name)}
            <span className="md-numeric font-semibold text-primary">{index + 1}</span>
            <strong className="min-w-0 flex-1 truncate">{name}</strong>
            {[-1, 1].map(delta => <button key={delta} type="button"
              className="size-9 rounded text-lg hover:bg-surface-container disabled:opacity-25"
              aria-label={`${name} ${delta < 0 ? '위로' : '아래로'}`}
              disabled={dragging || index + delta < 0 || index + delta >= order.length}
              onClick={() => move(index, index + delta)}>{delta < 0 ? '↑' : '↓'}</button>)}
          </li>;
        })}
      </ol>
      <p role="status" className="text-on-surface-variant">{order.length ? <span className="sr-only">지금 추천하는 PG사: {order.map(s => s.name).join(' → ')}</span> : industry ? '추천하는 PG사가 없어요. 고르지 않으면 기본 추천 PG를 안내해요.' : '추천하는 PG사가 없어요.'}</p>
      <p className="text-on-surface-variant">아래에서 PG사를 펼쳐 ‘추천에 포함하기’를 선택하면 목록 끝에 추가돼요.</p>
    </div>
    <div onChange={e => {
      const input = e.target;
      if (!(input instanceof HTMLInputElement) || input.name !== 'candidate') return;
      cancel();
      setOrder(current => input.checked ? [...current, { id: input.value, name: input.dataset.name! }]
        : current.filter(s => s.id !== input.value));
    }}>{children}</div>
  </>;
}
