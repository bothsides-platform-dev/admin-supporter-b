import { useId, useMemo, useRef, useState } from 'react';
import type { Draft } from '@/lib/eligibility-editor';
import { cn } from '@/lib/utils';
import {
  comparisonKey,
  type Catalog,
  type EligibilityRule,
  type QuestionDefinition,
} from '@/lib/product-eligibility';
import { additions, detect, limit, lists, names, type List } from './expressionList';
import { box, primary } from './styles';

type Expressions = Pick<QuestionDefinition, List>;
type Context = { draft: Draft; live?: EligibilityRule; pgId: string; catalog: Catalog };
type Props = Context & {
  original?: QuestionDefinition;
  readOnly: boolean;
  onChange: (expressions: Expressions) => void;
  onPending: (pending: boolean) => void;
};

function Detection({ draft, live, pgId, catalog, text }: Context & { text: string }) {
  const [before, after] = useMemo(() => {
    if (!text) return [];
    return [
      live?.question && detect({ ...draft, rule: live }, pgId, catalog, text),
      detect(draft, pgId, catalog, text),
    ];
  }, [draft, live, pgId, catalog, text]);
  return (
    <div aria-live="polite" className="flex flex-wrap items-center gap-x-2 gap-y-1 text-on-surface-variant">
      {after ? (
        <>
          {before && before.label !== after.label && <span>현재 {before.label} →</span>}
          <span className="rounded bg-surface px-2 py-1 font-semibold text-primary">{after.label}</span>
          <span>{after.detail}</span>
        </>
      ) : (
        '태그를 누르거나 판매 상품을 입력해 보세요.'
      )}
    </div>
  );
}

const chip =
  'inline-flex max-w-full items-center rounded-md border border-outline-variant bg-surface-container-low font-medium wrap-anywhere';

export function ExpressionTags({
  draft,
  original,
  live,
  pgId,
  catalog,
  readOnly,
  onChange,
  onPending,
}: Props) {
  const q = draft.rule.question!;
  const [initial] = useState(q);
  const base = original?.key === q.key ? original : initial;
  const [list, select] = useState<List>('triggers');
  const [inputs, setInputs] = useState({ triggers: '', exceptions: '' });
  const [search, setSearch] = useState('');
  const [trial, setTrial] = useState<string>();
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const input = useRef<HTMLTextAreaElement>(null);
  const tags = useRef<HTMLUListElement>(null);
  const hintId = useId();
  const isTrigger = list === 'triggers';
  const value = inputs[list];
  const words = q[list];
  const key = comparisonKey(search);
  const visible = words
    .map((word, index) => ({ word, index }))
    .filter(({ word }) => comparisonKey(word).includes(key));
  const sample = trial ?? words[0] ?? '';
  const changed = lists.filter((kind) => JSON.stringify(base[kind]) !== JSON.stringify(q[kind]));

  const updateInput = (text: string) => {
    const next = { ...inputs, [list]: text };
    setInputs(next);
    onPending(!!(next.triggers.trim() || next.exceptions.trim()));
    setError('');
    setMessage('');
  };
  const changeWords = (next: string[]) => {
    onChange({ triggers: q.triggers, exceptions: q.exceptions, [list]: next });
    setError('');
    setMessage('');
  };
  const add = () => {
    const result = additions(q, list, value);
    if (!result.added) {
      setError(result.error);
      input.current?.focus();
      return;
    }
    changeWords([...result.added, ...words]);
    updateInput('');
    setSearch('');
    setTrial(result.added[0]);
    setMessage(
      result.added.length +
        '개 추가 예정' +
        (result.duplicates ? ' · 중복 ' + result.duplicates + '개 제외' : ''),
    );
    if (tags.current) tags.current.scrollTop = 0;
    input.current?.focus();
  };
  const remove = (index: number) => {
    if (isTrigger && draft.rule.target === 'question' && words.length === 1) {
      setError('질문할 표현을 하나 이상 남겨 주세요.');
      return;
    }
    changeWords(words.filter((_, i) => i !== index));
    setTrial(words[index]);
    setMessage('‘' + words[index] + '’ ' + (base[list].includes(words[index]) ? '삭제 예정' : '추가 취소'));
    input.current?.focus({ preventScroll: true });
  };

  if (readOnly)
    return (
      <div id="expression-tags" className="space-y-3">
        {lists.map((kind) => (
          <div key={kind}>
            <h4 className="mb-1 font-semibold">
              {names[kind]} {q[kind].length}
            </h4>
            <ul className="flex flex-wrap gap-1.5">
              {q[kind].map((word, index) => (
                <li className={chip + ' px-2 py-1'} key={index}>
                  {word}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    );

  return (
    <section
      id="expression-tags"
      aria-label="유사어 관리"
      className="min-w-0 scroll-mt-20 space-y-2.5 rounded-lg border border-outline-variant p-3 sm:p-4"
    >
      <h4 className="font-semibold">유사어 관리</h4>
      <div role="group" aria-label="표현 목록" className="flex gap-1 rounded-lg bg-surface-container p-1">
        {lists.map((kind) => (
          <button
            type="button"
            key={kind}
            aria-pressed={list === kind}
            className="flex min-h-9 flex-1 items-center justify-center gap-2 rounded-md border border-transparent px-1 text-on-surface-variant hover:text-primary aria-pressed:border-outline-variant aria-pressed:bg-surface aria-pressed:font-semibold aria-pressed:text-on-surface"
            onClick={() => {
              if (list === kind) return;
              select(kind);
              setTrial(undefined);
              setSearch('');
              setError('');
              setMessage('');
            }}
          >
            {names[kind]} <span className="text-label-small tabular-nums">{q[kind].length}</span>
            {inputs[kind].trim() && <span className="text-label-small text-primary">입력 중</span>}
          </button>
        ))}
      </div>
      <p className="text-on-surface-variant">
        {isTrigger
          ? '유사어와 오타도 함께 등록해 주세요. 질문에 대한 답에 따라 이 PG사를 제외해요.'
          : '일치하는 구절만 건너뛰어요. 같은 문장에 다른 상품이 있으면 따로 확인해요.'}
      </p>
      <div className="flex items-start gap-1.5">
        <textarea
          ref={input}
          className={cn(box, 'mt-0 min-w-0 flex-1 resize-y')}
          rows={Math.min(4, value.split('\n').length)}
          aria-label={'새 ' + names[list]}
          aria-invalid={!!error}
          aria-describedby={hintId}
          autoComplete="off"
          placeholder={isTrigger ? '유사어, 오타, 영문 표현' : '예외로 둘 구절'}
          value={value}
          onChange={(e) => updateInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return;
            e.preventDefault();
            add();
          }}
        />
        <button type="button" className={primary + ' gap-1'} onClick={add}>
          <span aria-hidden="true">＋</span>추가
        </button>
      </div>
      <div id={hintId} className="space-y-1 text-label-small text-on-surface-variant">
        <div className="flex flex-wrap justify-between gap-x-2">
          <span>쉼표나 줄바꿈으로 여러 개를 추가해요.</span>
          <span className="tabular-nums">
            {words.length} / {limit}개
          </span>
        </div>
        {error && (
          <p role="alert" className="text-error wrap-anywhere">
            {error}
          </p>
        )}
        <p role="status" className="text-primary wrap-anywhere empty:hidden">
          {message}
        </p>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="flex min-h-8 w-52 max-w-full items-center gap-1.5 rounded-md bg-surface-container-low px-2 text-on-surface-variant focus-within:ring-2 focus-within:ring-primary">
          <svg
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden="true"
          >
            <circle cx="10" cy="10" r="7" />
            <path d="m15 15 6 6" />
          </svg>
          <input
            type="search"
            aria-label="표현 목록에서 찾기"
            placeholder="목록에서 찾기"
            className="min-w-0 flex-1 bg-transparent py-1 text-on-surface outline-none"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <a href="#restriction-preview" className="font-medium text-primary hover:underline">
          판정 테스트 ↓
        </a>
      </div>
      <ul
        ref={tags}
        key={list}
        aria-label={names[list] + ' 태그'}
        className="flex max-h-[202px] flex-wrap gap-1.5 overflow-y-auto p-1 [scrollbar-width:thin]"
      >
        {visible.map(({ word, index }) => (
          <li
            key={word + ':' + index}
            className={cn(
              chip,
              'hover:text-primary',
              !base[list].includes(word) && 'border-primary/50 bg-primary/10 text-primary',
            )}
          >
            <button
              type="button"
              className="min-w-0 py-1.5 pr-1 pl-2 text-left wrap-anywhere"
              title={word + ' 감지 확인'}
              onClick={() => setTrial(word)}
            >
              {word}
            </button>
            <button
              type="button"
              className="flex min-h-8 w-7 shrink-0 items-center justify-center text-on-surface-variant hover:text-error"
              aria-label={word + ' 삭제'}
              onClick={() => remove(index)}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 16 16"
                stroke="currentColor"
                strokeWidth="1.6"
                aria-hidden="true"
              >
                <path d="m3 3 10 10M3 13 13 3" />
              </svg>
            </button>
          </li>
        ))}
        {!visible.length && (
          <li className="text-on-surface-variant">
            {search ? '일치하는 표현이 없어요.' : '등록된 표현이 없어요.'}
          </li>
        )}
      </ul>
      <div className="space-y-2 rounded-lg bg-surface-container-low p-3">
        <label className="block font-medium">
          표현 감지 미리보기
          <input
            className={box}
            maxLength={200}
            placeholder="판매 상품 입력"
            value={sample}
            onChange={(e) => setTrial(e.target.value)}
          />
        </label>
        <Detection {...{ draft, live, pgId, catalog }} text={sample.trim()} />
        <p className="text-label-small text-on-surface-variant">
          이 항목과 공통 질문만 확인해요. 실제 제외 여부는 판정 테스트에서 확인해 주세요.
        </p>
      </div>
      {!!changed.length && (
        <div className="space-y-1.5 wrap-anywhere">
          {changed.map((kind) => {
            const added = q[kind].filter((word) => !base[kind].includes(word));
            const removed = base[kind].filter((word) => !q[kind].includes(word));
            return (
              <div key={kind}>
                {!!added.length && (
                  <p className="text-primary">
                    {names[kind]} 추가 · {added.join(', ')}
                  </p>
                )}
                {!!removed.length && (
                  <p className="text-error">
                    {names[kind]} 삭제 · {removed.join(', ')}
                  </p>
                )}
              </div>
            );
          })}
          <button
            type="button"
            className="font-medium text-primary hover:underline"
            onClick={() => {
              onChange({ triggers: base.triggers, exceptions: base.exceptions });
              setSearch('');
              setError('');
              setMessage('두 목록의 태그 변경을 취소했어요.');
            }}
          >
            표현 변경 취소
          </button>
        </div>
      )}
    </section>
  );
}
