// @vitest-environment jsdom
import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { emptyState, newDraft, type Draft } from '@/lib/eligibility-editor';
import { templates } from '@/lib/product-eligibility';
import { ExpressionTags } from '../ExpressionTags';
import { additions } from '../expressionList';

afterEach(cleanup);

const draftFor = (name = '테스트 상품') => newDraft(crypto.randomUUID(), name, emptyState().profile);
const catalog = { products: [], groups: [] };

function mount(original = draftFor(), readOnly = false) {
  const onPending = vi.fn();
  function Editor() {
    const [draft, set] = useState<Draft>(original);
    return (
      <ExpressionTags
        draft={draft}
        original={original.rule.question}
        live={original.rule}
        pgId="pg"
        catalog={catalog}
        readOnly={readOnly}
        onPending={onPending}
        onChange={(patch) =>
          set({ ...draft, rule: { ...draft.rule, question: { ...draft.rule.question!, ...patch } } })
        }
      />
    );
  }
  render(<Editor />);
  return onPending;
}
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const field = (name: string) => screen.getByLabelText<HTMLInputElement>(name);
const enter = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });

it('한글 조합 중인 Enter는 건너뛰고 여러 줄과 전각 쉼표를 처리하며 중복은 한 번만 넣는다', () => {
  const pending = mount();
  const input = field('새 등록 표현');
  enter('새 등록 표현', '체탱，AI챗\n챗, chat, ＣＨＡＴ, a i-챗');
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
  fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
  expect(button(/^등록 표현 1/)).toBeTruthy();
  expect(pending).toHaveBeenLastCalledWith(true);
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(input.value).toBe('');
  expect(document.activeElement).toBe(input);
  expect(pending).toHaveBeenLastCalledWith(false);
  expect(button('등록 표현 5')).toBeTruthy();
  expect(screen.getByText('4개 추가 예정 · 중복 2개 제외')).toBeTruthy();
  expect(field('표현 감지 미리보기').value).toBe('체탱');
  expect(screen.getByText('질문 표시')).toBeTruthy();
  expect(screen.getByText(/현재 질문 없음/)).toBeTruthy();
  enter('표현 목록에서 찾기', 'Ａｉ-챗');
  expect(screen.queryByRole('button', { name: '챗 삭제' })).toBeNull();
  fireEvent.click(button('AI챗'));
  expect(field('표현 감지 미리보기').value).toBe('AI챗');
  fireEvent.click(button('AI챗 삭제'));
  expect(screen.getByText('일치하는 표현이 없어요.')).toBeTruthy();
  enter('표현 목록에서 찾기', '');
  expect(button('챗 삭제')).toBeTruthy();
  expect(button('chat 삭제')).toBeTruthy();
  expect(button('등록 표현 4')).toBeTruthy();
});

it('등록 표현과 예외를 별도로 편집하고 미리보기는 예외 구절 외의 상품도 검사한다', () => {
  mount();
  enter('새 등록 표현', '모형');
  fireEvent.click(button('추가'));
  fireEvent.click(button(/^예외 표현/));
  enter('새 예외 표현', '모형 보관함, 모-형');
  fireEvent.click(button('추가'));
  expect(screen.getByRole('alert').textContent).toContain('등록 표현에 있어요');
  expect(field('새 예외 표현').value).toBe('모형 보관함, 모-형');
  expect(button(/^예외 표현 0/)).toBeTruthy();
  enter('새 예외 표현', '모형 보관함');
  fireEvent.click(button('추가'));
  expect(screen.getByText('질문 없음')).toBeTruthy();
  enter('표현 감지 미리보기', '모형 보관함, 모형');
  expect(screen.getByText('질문 표시')).toBeTruthy();
  fireEvent.click(button('표현 변경 취소'));
  expect(button('등록 표현 1')).toBeTruthy();
  expect(button('예외 표현 0')).toBeTruthy();
  expect(screen.queryByRole('button', { name: '표현 변경 취소' })).toBeNull();
});

it('질문 기준의 마지막 태그를 지키되 등록 상품에 붙인 질문은 표현을 비울 수 있다', () => {
  const d = draftFor();
  mount(d);
  fireEvent.click(button('테스트 상품 삭제'));
  expect(screen.getByRole('alert').textContent).toContain('하나 이상');
  expect(button('등록 표현 1')).toBeTruthy();
  cleanup();
  d.rule.target = 'product';
  mount(d);
  fireEvent.click(button('테스트 상품 삭제'));
  expect(button('등록 표현 0')).toBeTruthy();
});

it('기본 대화 질문은 태그만 빼도 남고 영문 부분 일치는 감지하지 않는다', () => {
  mount(draftFor('채팅'));
  fireEvent.click(button('채팅 삭제'));
  expect(screen.getByText('질문 표시')).toBeTruthy();
  expect(screen.getByText(/기본 대화 질문은/)).toBeTruthy();
  fireEvent.click(button(/^예외 표현/));
  enter('새 예외 표현', '채팅');
  fireEvent.click(button('추가'));
  expect(screen.getByText('공통 질문 표시')).toBeTruthy();
  expect(screen.getByText(/이 구절만으로는/)).toBeTruthy();
  enter('표현 감지 미리보기', '채팅, 랜덤톡');
  expect(screen.getByText('질문 표시')).toBeTruthy();
  enter('표현 감지 미리보기', 'ChatGPT 이용 교육');
  expect(screen.getByText('질문 없음')).toBeTruthy();
  enter('표현 감지 미리보기', '의류, 문의는 채팅으로');
  expect(screen.getByText('질문 없음')).toBeTruthy();
});

it('조회 권한으로는 두 목록을 모두 확인할 수 있고 편집할 수 없다', () => {
  mount(draftFor('채팅'), true);
  expect(screen.getByText('채팅')).toBeTruthy();
  expect(screen.getByText('문의는 채팅으로')).toBeTruthy();
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
});

it('등록 표현과 예외가 각각 60개를 넘어도 여러 태그를 추가하고 검색할 수 있다', () => {
  const draft = draftFor();
  const q = draft.rule.question!;
  q.triggers = Array.from({ length: 60 }, (_, i) => '표현' + i);
  q.exceptions = Array.from({ length: 60 }, (_, i) => '예외' + i);
  mount(draft);
  enter('새 등록 표현', 'chatroom, CHATROOM, 체띵, 쳇');
  fireEvent.click(button('추가'));
  expect(button('등록 표현 63')).toBeTruthy();
  expect(screen.getByText('3개 추가 예정 · 중복 1개 제외')).toBeTruthy();
  enter('표현 목록에서 찾기', 'CHATROOM');
  expect(button('chatroom 삭제')).toBeTruthy();
  fireEvent.click(button('예외 표현 60'));
  enter('새 예외 표현', '쳇바퀴');
  fireEvent.click(button('추가'));
  expect(button('예외 표현 61')).toBeTruthy();
  expect(screen.getByText('질문 없음')).toBeTruthy();
});

it('빈 표현, 정규화 중복, 반대 목록과 필수 답변 충돌 및 길이 초과를 막는다', () => {
  const chat = templates.chat;
  for (const value of [',\n', '정상, !!!', '가'.repeat(81)]) {
    expect(additions(chat, 'triggers', value).error).toContain('80자');
  }
  expect(additions(chat, 'triggers', 'C.H A-T').error).toContain('이미 등록');
  expect(additions(chat, 'triggers', '정상, 문의는채팅으로').error).toContain('예외 표현');
  expect(additions(chat, 'exceptions', '유료 채팅 이용권').error).toContain('필수 답변');
  const many = { ...chat, triggers: Array.from({ length: 59 }, (_, i) => '표현' + i) };
  expect(additions(many, 'triggers', '신규, 표-현1, 신규')).toEqual({ added: ['신규'], duplicates: 2 });
  expect(additions(many, 'triggers', '가'.repeat(80)).added).toHaveLength(1);
  expect(many.triggers).toHaveLength(59);
});
