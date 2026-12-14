'use client';
import { useOrderDrag } from './useOrderDrag';
import { useEffect, useRef, useState } from 'react';

export type ProductCategoryOrderItem = { name: string; count: number };

const buttonClass = 'shrink-0 rounded border border-outline-variant px-2 py-1 text-label-small hover:bg-surface-variant disabled:cursor-not-allowed disabled:opacity-50';

/**
 * 판매 상품 분류 순서 편집. 손잡이나 위·아래 버튼으로 옮기고, 저장하면 지금 순서의 분류 이름을 `category` 로 모아 보낸다.
 * 이름은 다듬지 않고 그대로 보낸다 — 서버가 저장된 분류와 글자까지 비교한다.
 */
export function ProductCategoryOrderEditor({ categories, disabled, action }: {
  categories: ProductCategoryOrderItem[];
  disabled: boolean;
  action: (form: FormData) => void | Promise<void>;
}) {
  const initial = categories.map(category => category.name);
  const [order, setOrder] = useState(initial);
  const [announcement, setAnnouncement] = useState('');
  const [moves, setMoves] = useState(0);
  const focusTarget = useRef<{ name: string; direction: 'up' | 'down' } | null>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const counts = new Map(categories.map(category => [category.name, category.count]));
  const changed = order.some((name, index) => name !== initial[index]);

  const move = (name: string, delta: number, focusButton = true) => {
    const from = order.indexOf(name);
    const to = from + delta;
    if (disabled || !delta || from < 0 || to < 0 || to >= order.length) return;
    const next = [...order];
    next.splice(from, 1);
    next.splice(to, 0, name);
    setOrder(next);
    setAnnouncement(`‘${name}’ ${to + 1}번째`);
    if (!focusButton) return;
    focusTarget.current = { name, direction: delta < 0 ? 'up' : 'down' };
    setMoves(count => count + 1);
  };

  // 옮긴 행의 같은 버튼에 포커스를 둔다. 경계에서 그 버튼이 꺼지면 같은 행의 다른 버튼으로 넘긴다.
  useEffect(() => {
    const target = focusTarget.current;
    if (!target) return;
    focusTarget.current = null;
    const same = buttons.current.get(`${target.name}:${target.direction}`);
    const other = buttons.current.get(`${target.name}:${target.direction === 'up' ? 'down' : 'up'}`);
    (same && !same.disabled ? same : other)?.focus();
  }, [moves]);

  const register = (key: string) => (element: HTMLButtonElement | null) => {
    if (element) buttons.current.set(key, element);
    else buttons.current.delete(key);
  };

  const { rowProps, handle, dragging } = useOrderDrag(order.length, (from, to) => move(order[from], to - from, false), disabled);

  return <form action={action} className="space-y-3">
    {!disabled && <p className="text-body-small text-on-surface-variant">왼쪽 손잡이를 끌거나 위로·아래로 버튼을 눌러 분류 순서를 바꾸세요.</p>}
    <ol aria-label="분류 순서" className="flex flex-col gap-2">
      {order.map((name, index) => {
        const row = rowProps(index);
        return <li key={name} {...row} className={`${row.className} gap-1 py-1 text-body-small sm:gap-3`}>
          {handle(index, name)}
          <input type="hidden" name="category" value={name} />
          <span className="md-numeric w-6 text-right text-on-surface-variant">{index + 1}</span>
          <span className="min-w-0 flex-1 break-words font-semibold">{name}</span>
          <span className="text-on-surface-variant">상품 <span className="md-numeric">{counts.get(name) ?? 0}</span>개</span>
          <button type="button" ref={register(`${name}:up`)} aria-label={`‘${name}’ 위로`} disabled={disabled || dragging || index === 0} onClick={() => move(name, -1)} className={buttonClass}>위로</button>
          <button type="button" ref={register(`${name}:down`)} aria-label={`‘${name}’ 아래로`} disabled={disabled || dragging || index === order.length - 1} onClick={() => move(name, 1)} className={buttonClass}>아래로</button>
        </li>;
      })}
    </ol>
    <p role="status" className="sr-only">{announcement}</p>
    {!disabled && <div className="flex items-center gap-3">
      <button type="submit" className="rounded bg-primary px-4 py-2 text-label-small text-on-primary hover:bg-primary/90">순서 저장</button>
      <button type="button" disabled={dragging || !changed} onClick={() => { setOrder(initial); setAnnouncement(''); }} className="text-label-small text-primary hover:underline disabled:cursor-not-allowed disabled:opacity-50 disabled:no-underline">처음대로</button>
    </div>}
  </form>;
}
