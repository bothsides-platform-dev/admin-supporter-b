'use client';

import { useState, type ReactNode } from 'react';

type Seller = { id: string; name: string };

export function RecommendationOrder({ initial, industry = false, children }: { initial: Seller[]; industry?: boolean; children: ReactNode }) {
  const [order, setOrder] = useState(initial);
  const [drag, setDrag] = useState<{ from: number; to: number; start: number; offset: number } | null>(null);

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
          const moving = drag?.from === index;
          const shift = drag && index > drag.from && index <= drag.to ? -1
            : drag && index < drag.from && index >= drag.to ? 1 : 0;
          return <li key={id}
            className={`relative flex h-12 items-center gap-2 rounded border bg-surface pr-2 ${moving ? 'z-10 border-primary shadow-md' : 'border-outline-variant motion-safe:transition-transform'}`}
            style={{ transform: moving ? `translateY(${drag.offset}px)` : `translateY(calc(${shift} * (100% + 0.25rem)))` }}>
            <input type="hidden" name={`${id}:order`} value={index + 1} />
            <button type="button" aria-label={`${name} 순서 이동`}
              className="grid size-11 shrink-0 touch-none cursor-grab place-items-center text-on-surface-variant active:cursor-grabbing disabled:cursor-default"
              disabled={order.length < 2}
              onPointerDown={e => {
                if (e.button !== 0 || !e.isPrimary || e.currentTarget.matches(':disabled')) return;
                e.currentTarget.setPointerCapture(e.pointerId);
                setDrag({ from: index, to: index, start: e.clientY, offset: 0 });
              }}
              onPointerMove={e => {
                if (!moving || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
                const row = e.currentTarget.closest('li')!;
                const step = row.offsetHeight + parseFloat(getComputedStyle(row.parentElement!).rowGap);
                const offset = Math.max(-index * step, Math.min((order.length - 1 - index) * step, e.clientY - drag.start));
                setDrag({ ...drag, offset, to: index + Math.round(offset / step) });
              }}
              onPointerUp={() => {
                if (moving) move(index, drag.to);
                setDrag(null);
              }}
              onLostPointerCapture={() => setDrag(null)}
              onKeyDown={e => {
                if (e.key === 'Escape') setDrag(null);
                if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                  e.preventDefault();
                  move(index, Math.max(0, Math.min(order.length - 1, index + (e.key === 'ArrowUp' ? -1 : 1))));
                }
              }}>
              <svg aria-hidden="true" width="16" height="22" fill="currentColor">
                {[4, 11, 18].map(y => <g key={y}><circle cx="5" cy={y} r="1.7" /><circle cx="11" cy={y} r="1.7" /></g>)}
              </svg>
            </button>
            <span className="md-numeric font-semibold text-primary">{index + 1}</span>
            <strong className="min-w-0 flex-1 truncate">{name}</strong>
            {[-1, 1].map(delta => <button key={delta} type="button"
              className="size-9 rounded text-lg hover:bg-surface-container disabled:opacity-25"
              aria-label={`${name} ${delta < 0 ? '위로' : '아래로'}`}
              disabled={!!drag || index + delta < 0 || index + delta >= order.length}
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
      setDrag(null);
      setOrder(current => input.checked ? [...current, { id: input.value, name: input.dataset.name! }]
        : current.filter(s => s.id !== input.value));
    }}>{children}</div>
  </>;
}
