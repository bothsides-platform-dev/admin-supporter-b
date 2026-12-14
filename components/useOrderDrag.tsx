'use client';

import { useState } from 'react';

type Drag = { from: number; to: number; start: number; offset: number; steps: number[] };

export function useOrderDrag(length: number, move: (from: number, to: number) => void, disabled = false) {
  const [drag, setDrag] = useState<Drag | null>(null);

  function rowProps(index: number) {
    const moving = drag?.from === index;
    const shift = drag && index > drag.from && index <= drag.to ? -1
      : drag && index < drag.from && index >= drag.to ? 1 : 0;
    const offset = moving ? drag.offset : drag && shift * drag.steps[drag.from];
    return {
      className: `relative flex items-center rounded border bg-surface pr-2 ${moving ? 'z-10 border-primary shadow-md' : 'border-outline-variant motion-safe:transition-transform'}`,
      style: { transform: offset ? `translateY(${offset}px)` : undefined },
    };
  }

  function handle(index: number, name: string) {
    const moving = drag?.from === index;
    return <button type="button" aria-label={`${name} 순서 이동`}
      className="grid size-11 shrink-0 touch-none cursor-grab place-items-center text-on-surface-variant active:cursor-grabbing disabled:cursor-default"
      disabled={disabled || length < 2}
      onPointerDown={e => {
        if (e.button !== 0 || !e.isPrimary || e.currentTarget.matches(':disabled')) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        const list = e.currentTarget.closest('ol')!;
        const gap = parseFloat(getComputedStyle(list).rowGap) || 0;
        const steps = Array.from(list.children, row => (row as HTMLElement).offsetHeight + gap);
        setDrag({ from: index, to: index, start: e.clientY, offset: 0, steps });
      }}
      onPointerMove={e => {
        if (!moving || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
        const distance = e.clientY - drag.start;
        const direction = distance < 0 ? -1 : 1;
        let limit = 0;
        let to = index;
        for (let i = index + direction; i >= 0 && i < length; i += direction) {
          if (Math.abs(distance) >= limit + drag.steps[i] / 2) to = i;
          limit += drag.steps[i];
        }
        setDrag({ ...drag, offset: direction * Math.min(limit, Math.abs(distance)), to });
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
          move(index, Math.max(0, Math.min(length - 1, index + (e.key === 'ArrowUp' ? -1 : 1))));
        }
      }}>
      <svg aria-hidden="true" width="16" height="22" fill="currentColor">
        {[4, 11, 18].map(y => <g key={y}><circle cx="5" cy={y} r="1.7" /><circle cx="11" cy={y} r="1.7" /></g>)}
      </svg>
    </button>;
  }

  return { rowProps, handle, dragging: !!drag, cancel: () => setDrag(null) };
}
