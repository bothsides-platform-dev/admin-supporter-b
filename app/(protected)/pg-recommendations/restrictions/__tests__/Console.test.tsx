// @vitest-environment jsdom
import '@/instrumentation-client';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkSample, emptyState, newDraft, type State, type Revision } from '@/lib/eligibility-editor';
import { useState } from 'react';
import { Preview } from '../Preview';
import { Directory, PgEditor } from '../Console';

const save = vi.hoisted(() => vi.fn());
vi.mock('@/lib/server/actions/admin/pgEligibility', () => ({ editEligibility: save }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const catalog = {
  products: [],
  groups: [],
  partners: [],
  defaults: [],
  billing: [],
  white: [],
  candidates: {},
};
const id = crypto.randomUUID();
const initial = () => {
  const s = emptyState();
  s.revision = 1;
  s.drafts = [newDraft(id, '피규어', s.profile)];
  return s;
};
const row = (state: State) => ({ id: 'testpg', name: '대상 PG', status: 'active', state });
function editor(state = initial(), history: Revision[] = []) {
  const pg = row(state);
  return render(
    <PgEditor
      pg={pg}
      rows={[pg]}
      catalog={catalog}
      history={history}
      canEdit
      initialItem={id}
      reference={[
        {
          id: 'r1',
          code: 'TEST',
          name: '다른 분류',
          classification: '주의',
          description: '검토용',
          captured: '2026-12-02',
        },
      ]}
    />,
  );
}
const field = (name: RegExp) => screen.getByLabelText<HTMLInputElement>(name);
const input = (name: RegExp, value: string) => fireEvent.change(field(name), { target: { value } });
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
afterEach(() => {
  cleanup();
  save.mockReset();
  vi.restoreAllMocks();
});

describe('PG별 자료와 항목 편집', () => {
  it('입력 중인 표현을 보호하고 두 목록의 변경을 초안 저장 후 별도로 적용한다', async () => {
    const state = initial();
    const draft = state.drafts[0];
    const q = draft.rule.question!;
    draft.rule.channels = ['signup'];
    draft.review = 'block';
    draft.coverage = 'admission';
    draft.source = '심사 기준표';
    draft.note = '제휴 가입 제외';
    draft.confirmed = draft.rule.starts;
    draft.restricted.mainProducts = '피규어';
    const questionId = checkSample(draft, 'testpg', catalog, draft.restricted).questions[0].id;
    draft.restricted.productAnswers = [{ questionId, choices: [{ id: 'yes' }] }];
    draft.normal.mainProducts = '수집용 모형 보관함';
    editor(state);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    input(/^새 등록 표현$/, '수집용 모형');
    click('항목을 추가해요');
    expect(confirm).toHaveBeenCalledOnce();
    expect(field(/^판정 기준/).disabled).toBe(true);
    expect(field(/^질문 불러오기/).disabled).toBe(true);
    input(/^초안 변경 사유/, '유사어와 예외 보강');
    fireEvent.click(screen.getByRole('button', { name: /^예외 표현/ }));
    input(/^새 예외 표현$/, '수집용 모형 보관함');
    click('추가');
    expect(screen.getByRole('button', { name: '초안을 저장해요' }).matches(':disabled')).toBe(true);
    expect(screen.getByRole('button', { name: '검수를 마치고 적용해요' }).matches(':disabled')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: /^등록 표현/ }));
    expect(field(/^새 등록 표현$/).value).toBe('수집용 모형');
    click('추가');
    const updated = structuredClone(state);
    updated.revision++;
    updated.drafts[0].rule.revision++;
    updated.drafts[0].rule.question!.triggers = ['수집용 모형', ...q.triggers];
    updated.drafts[0].rule.question!.exceptions = ['수집용 모형 보관함', ...q.exceptions];
    save.mockResolvedValueOnce({ ok: true, itemId: id, state: updated });
    click('초안을 저장해요');
    await screen.findByText(/초안을 저장했어요/);
    expect(save).toHaveBeenCalledExactlyOnceWith({
      pgId: 'testpg',
      revision: 1,
      reason: '유사어와 예외 보강',
      change: {
        op: 'draft',
        draft: { ...draft, rule: { ...draft.rule, question: updated.drafts[0].rule.question } },
      },
    });
    expect(screen.queryByRole('button', { name: '표현 변경 취소' })).toBeNull();
    expect(screen.getByRole('button', { name: '수집용 모형 삭제' })).toBeTruthy();
    input(/^적용 사유/, '정상 상품과 제외 예문 확인');
    const publish = screen.getByRole('button', { name: '검수를 마치고 적용해요' });
    expect(publish.matches(':disabled')).toBe(false);
    input(/^새 등록 표현$/, '작성 중');
    expect(publish.matches(':disabled')).toBe(true);
    input(/^새 등록 표현$/, '');
    save.mockResolvedValueOnce({
      ok: true,
      itemId: id,
      state: { ...updated, revision: 3, published: [updated.drafts[0].rule] },
    });
    fireEvent.click(publish);
    await screen.findByText('이미 적용한 판본이에요.');
    expect(save).toHaveBeenLastCalledWith({
      pgId: 'testpg',
      revision: 2,
      reason: '정상 상품과 제외 예문 확인',
      change: { op: 'publish', id },
    });
  });

  it('저장과 적용의 필수 조건을 분리하고 판정 기준을 되돌리면 편집한 질문을 복원한다', () => {
    editor();
    input(/^전달받은 원문/, '');
    expect(screen.getByText(/초안 저장에 필요한 항목/).textContent).toContain('전달받은 원문');
    expect(screen.getByText(/초안 저장에 필요한 항목/).textContent).toContain('변경 사유');
    input(/구매사에게 표시할 질문/, '판매하는 상품이 무엇인가요?');
    input(/^판정 기준/, 'product');
    input(/^판정 기준/, 'question');
    expect(field(/구매사에게 표시할 질문/).value).toBe('판매하는 상품이 무엇인가요?');
    input(/^전달받은 원문/, '검토 자료');
    input(/^초안 변경 사유/, '확인 중');
    expect((screen.getByRole('button', { name: '초안을 저장해요' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
    expect(
      (screen.getByRole('button', { name: '검수를 마치고 적용해요' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('초안을 저장해도 붙여넣기와 수신 상태를 유지하고 6만 자 초과를 잘라내지 않는다', async () => {
    const state = initial();
    editor(state);
    input(/^담당자$/, '수신 담당');
    input(/항목마다 줄/, '가'.repeat(60001));
    expect(field(/항목마다 줄/).hasAttribute('maxlength')).toBe(false);
    expect(screen.getByText(/60,000자까지/)).toBeTruthy();
    input(/^초안 변경 사유/, '메모 확인');
    input(/^전달받은 원문/, '메모');
    save.mockResolvedValueOnce({ ok: true, itemId: id, state: { ...state, revision: 2 } });
    click('초안을 저장해요');
    await screen.findByText(/초안을 저장했어요/);
    expect(field(/항목마다 줄/).value.length).toBe(60001);
    expect(field(/^담당자$/).value).toBe('수신 담당');
    expect(field(/^초안 변경 사유/).value).toBe('');
    expect(screen.getByText('다른 분류').closest('a')?.target).toBe('_blank');
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const link = document.createElement('a');
    link.href = '/other';
    document.body.append(link);
    expect(fireEvent.click(link)).toBe(false);
    expect(confirm).toHaveBeenCalledOnce();
    link.remove();
  });

  it('저장 충돌 시 변경된 필드와 최신 값을 보여주고 현재 입력으로 다시 저장한다', async () => {
    const updated = initial();
    updated.revision = 2;
    updated.profile.owner = '동료';
    editor();
    input(/^전달받은 원문/, '내가 쓴 원문');
    input(/^초안 변경 사유/, '내가 쓴 이유');
    save.mockResolvedValueOnce({ ok: false, error: '다른 관리자가 먼저 저장했어요.', latest: updated });
    click('초안을 저장해요');
    await screen.findByText(/다른 관리자가 먼저 저장/);
    expect(screen.getByText(/담당자.*동료/)).toBeTruthy();
    click('최신 판본에서 내 입력을 이어가요');
    expect(field(/^전달받은 원문/).value).toBe('내가 쓴 원문');
    expect(field(/^담당자$/).value).toBe('동료');
    save.mockResolvedValueOnce({ ok: true, itemId: id, state: { ...updated, revision: 3 } });
    click('초안을 저장해요');
    await waitFor(() =>
      expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ revision: 2, reason: '내가 쓴 이유' })),
    );
    await screen.findByText(/초안을 저장했어요/);
  });

  it('잘못 가져온 초안만 선택해 삭제하며 확인을 취소하면 서버로 보내지 않는다', async () => {
    const state = initial();
    const another = newDraft(crypto.randomUUID(), '중지한 항목', state.profile);
    state.drafts.push(another);
    state.pausedIds = [another.rule.id];
    editor(state);
    expect(screen.queryByLabelText('중지한 항목 삭제 선택')).toBeNull();
    fireEvent.click(screen.getByLabelText('피규어 삭제 선택'));
    input(/^초안 삭제 사유/, '대상 PG 오류');
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
    click('선택한 초안 1개를 삭제해요');
    expect(confirm).toHaveBeenCalledOnce();
    expect(save).not.toHaveBeenCalled();
    save.mockResolvedValueOnce({ ok: true, state: { ...state, drafts: [another], revision: 2 } });
    click('선택한 초안 1개를 삭제해요');
    await screen.findByText(/초안 1개를 삭제했어요/);
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ reason: '대상 PG 오류', change: { op: 'discard', ids: [id] } }),
    );
  });
  it('예약과 중지 상태를 적용 중과 구분하며 복구와 중지를 확인한다', () => {
    const s = initial();
    const d = s.drafts[0];
    d.rule.starts = '2099-01-01';
    d.rule.channels = ['signup'];
    s.published = [d.rule];
    const pg = row(s);
    const v = render(<Directory rows={[pg]} catalog={catalog} products initialQuery="" />);
    expect(screen.getAllByText(/적용 예정/).length).toBeGreaterThan(0);
    v.unmount();
    editor(s, [
      {
        id: 'log',
        action: 'pg_eligibility.publish',
        actor: 'tester',
        at: '2026-01-01',
        reason: '검수',
        version: 1,
        draft: d,
      },
    ]);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    expect(screen.getByText(/이미 예약한 판본/)).toBeTruthy();
    input(/^중지 사유/, '잘못된 예약');
    click('적용을 중지해요');
    fireEvent.click(screen.getByText('최근 변경 이력 · 1건'));
    click('이 판본을 초안으로 복구해요');
    expect(confirm).toHaveBeenCalledTimes(2);
    for (const [message] of confirm.mock.calls) {
      expect(message).toContain('제휴 가입');
      expect(message).toContain('2099-01-01');
      expect(message).toContain('제외할 답');
    }
    expect(save).not.toHaveBeenCalled();
  });
});

function liveState() {
  const state = initial();
  const rule = state.drafts[0].rule;
  rule.channels = ['consult', 'signup'];
  state.published = [structuredClone(rule)];
  return state;
}

it('예문을 수정하다가 게시를 중지하고 저장하지 않은 예문과 다른 사유는 보존한다', async () => {
  const s = liveState();
  editor(s);
  input(/^정상 판매 상품 예문/, '피규어 진열장');
  input(/^초안 변경 사유/, '추가 문의');
  input(/^적용 사유/, '별도 재검수');
  input(/^중지 사유/, '잘못된 기준');
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
  click('적용을 중지해요');
  expect(confirm).toHaveBeenCalledOnce();
  expect(save).not.toHaveBeenCalled();
  expect(field(/^중지 사유/).value).toBe('잘못된 기준');
  save.mockResolvedValueOnce({
    ok: true,
    itemId: id,
    state: { ...s, revision: 2, published: [], pausedIds: [id] },
  });
  click('적용을 중지해요');
  await screen.findByText(/이 항목의 적용을 중지했어요/);
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({ reason: '잘못된 기준', change: { op: 'pause', id } }),
  );
  expect(field(/^정상 판매 상품 예문/).value).toBe('피규어 진열장');
  expect(field(/^초안 변경 사유/).value).toBe('추가 문의');
  expect(field(/^적용 사유/).value).toBe('별도 재검수');
});

it('초안을 저장해도 적용과 중지 사유를 잃지 않고 채택한 변경 사유만 비운다', async () => {
  const s = liveState();
  editor(s);
  input(/^초안 변경 사유/, '표기 정정');
  input(/^전달받은 원문/, '바꾼 원문');
  input(/^적용 사유/, '검토 내용');
  input(/^중지 사유/, '한시 중지');
  const saved = structuredClone(s);
  saved.revision = saved.drafts[0].rule.revision = 2;
  saved.drafts[0].original = '바꾼 원문';
  save.mockResolvedValueOnce({ ok: true, itemId: id, state: saved });
  click('초안을 저장해요');
  await screen.findByText(/초안을 저장했어요/);
  expect(field(/^초안 변경 사유/).value).toBe('');
  expect(field(/^적용 사유/).value).toBe('검토 내용');
  expect(field(/^중지 사유/).value).toBe('한시 중지');
  expect((screen.getByRole('button', { name: '초안을 저장해요' }) as HTMLButtonElement).disabled).toBe(true);
});

it('충돌에서 내 입력 유지를 취소해도 그 항목만 최신 초안으로 바꾸고 다른 영역은 보존한다', async () => {
  const s = initial();
  editor(s);
  input(/^담당자$/, '수신 담당자');
  input(/항목마다 줄/, '입력한 자료');
  input(/^초안 변경 사유/, '저장 사유');
  input(/^전달받은 원문/, '내 수정');
  const latest = structuredClone(s);
  latest.revision = latest.drafts[0].rule.revision = 2;
  latest.drafts[0].original = '동료가 저장한 원문';
  save.mockResolvedValueOnce({ ok: false, error: '다른 관리자가 먼저 저장했어요.', latest });
  click('초안을 저장해요');
  await screen.findByText(/다른 관리자가 먼저 저장/);
  vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
  click('최신 판본에서 내 입력을 이어가요');
  expect(field(/^전달받은 원문/).value).toBe('내 수정');
  click('이 항목만 최신 초안으로 바꿔요');
  expect(field(/^전달받은 원문/).value).toBe('동료가 저장한 원문');
  expect(field(/^초안 변경 사유/).value).toBe('');
  expect(field(/^담당자$/).value).toBe('수신 담당자');
  expect(field(/항목마다 줄/).value).toBe('입력한 자료');
  expect(screen.queryByRole('region', { name: '동시 저장 변경 내용' })).toBeNull();
  input(/^수신 상태 변경 사유/, '담당자 배정');
  save.mockResolvedValueOnce({ ok: true, state: { ...latest, revision: 3 } });
  click('자료 상태를 저장해요');
  await waitFor(() => expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ revision: 2 })));
});

it('항목 차이가 없는 저장 충돌도 안내한다', async () => {
  const state = initial();
  editor(state);
  input(/^수신 상태 변경 사유/, '검수');
  save.mockResolvedValueOnce({
    ok: false,
    error: '다른 관리자가 먼저 저장했어요.',
    latest: { ...state, revision: 2 },
  });
  click('자료 상태를 저장해요');
  expect(await screen.findByText(/표시할 변경 내역이 없어요/)).toBeTruthy();
});

it('자료 저장과 목록 추가, 삭제에 필요한 입력을 각 버튼과 연결한다', () => {
  editor();
  const hint = (name: string) => {
    const button = screen.getByRole('button', { name });
    const ref = button.getAttribute('aria-describedby');
    expect(ref).toBeTruthy();
    return document.getElementById(ref!)?.textContent;
  };
  expect(hint('자료 상태를 저장해요')).toContain('변경 사유');
  input(/^자료 상태$/, 'received');
  expect(hint('자료 상태를 저장해요')).toContain('최근 수신일');
  fireEvent.click(screen.getByText('목록을 한 번에 붙여 넣기'));
  expect(hint('자료를 보관하고 새 항목을 추가해요')).toContain('자료명과 판본');
  input(/항목마다 줄/, '가'.repeat(60001));
  expect(hint('자료를 보관하고 새 항목을 추가해요')).toContain('60,000자');
  fireEvent.click(screen.getByLabelText('피규어 삭제 선택'));
  expect(hint('선택한 초안 1개를 삭제해요')).toContain('삭제 사유');
});

it('같은 문서에서 뒤로 이동할 때 취소하면 편집 화면을 보존하고 확인하면 이동한다', () => {
  const initial = window.location.href;
  window.history.replaceState({ page: 'editor' }, '', '/restrictions?pg=1');
  const view = editor();
  const navigated = vi.fn();
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
  window.addEventListener('popstate', navigated);
  try {
    input(/항목마다 줄/, '저장하지 않은 목록');
    window.history.replaceState(null, '', '/restrictions');
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(confirm).toHaveBeenCalledOnce();
    expect(navigated).not.toHaveBeenCalled();
    expect(window.location.search).toBe('?pg=1');
    expect(window.history.state).toEqual({ page: 'editor' });
    expect(field(/항목마다 줄/).value).toBe('저장하지 않은 목록');
    window.history.replaceState(null, '', '/restrictions');
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(navigated).toHaveBeenCalledOnce();
    expect(confirm).toHaveBeenCalledTimes(2);
    view.unmount();
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(confirm).toHaveBeenCalledTimes(2);
  } finally {
    window.removeEventListener('popstate', navigated);
    window.history.replaceState(null, '', initial);
  }
});

it('동료가 먼저 중지했다면 충돌을 풀기 전에 재확인하지 않고 숨은 사유로 이탈을 막지 않는다', async () => {
  const s = liveState();
  editor(s);
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
  const latest = { ...s, revision: 2, pausedIds: [id], published: [] };
  save.mockResolvedValueOnce({ ok: false, error: '다른 관리자가 먼저 중지했어요.', latest });
  input(/^중지 사유/, '일시 중지');
  click('적용을 중지해요');
  await screen.findByText(/다른 관리자가 먼저 중지/);
  const pause = screen.getByRole('button', { name: '적용을 중지해요' });
  expect(pause.matches(':disabled')).toBe(true);
  expect(document.getElementById('pause-rule-hint')?.textContent).toContain('최신 판본');
  fireEvent.click(pause);
  expect(confirm).toHaveBeenCalledOnce();
  expect(save).toHaveBeenCalledOnce();
  click('최신 판본에서 내 입력을 이어가요');
  expect(screen.queryByLabelText(/^중지 사유/)).toBeNull();
  expect(document.querySelector('[data-pending-edit]')).toBeNull();
  const leave = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(leave);
  expect(leave.defaultPrevented).toBe(false);
});

it('히스토리 위치를 아는 브라우저에서는 매번 취소한 만큼 복귀하고 라우터에 두 이벤트를 전달하지 않는다', () => {
  const initial = window.location.href;
  const state = window.history.state;
  const currentEntry = { index: 4 };
  vi.stubGlobal('navigation', { currentEntry });
  const go = vi.spyOn(window.history, 'go').mockImplementation(() => {});
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  const navigated = vi.fn();
  const move = (index: number, url: string) => {
    currentEntry.index = index;
    window.history.replaceState(null, '', url);
    window.dispatchEvent(new PopStateEvent('popstate'));
  };
  window.history.replaceState(null, '', '/restrictions?pg=1');
  const view = editor();
  window.addEventListener('popstate', navigated);
  try {
    input(/항목마다 줄/, '저장하지 않은 목록');
    for (const index of [2, 3, 5]) {
      move(index, '/restrictions');
      expect(go).toHaveBeenLastCalledWith(4 - index);
      move(4, '/restrictions?pg=1');
      expect(navigated).not.toHaveBeenCalled();
      expect(field(/항목마다 줄/).value).toBe('저장하지 않은 목록');
    }
    expect(go).toHaveBeenCalledTimes(3);
    expect(confirm).toHaveBeenCalledTimes(3);
    confirm.mockReturnValue(true);
    move(3, '/restrictions');
    expect(navigated).toHaveBeenCalledOnce();
  } finally {
    view.unmount();
    window.removeEventListener('popstate', navigated);
    window.history.replaceState(state, '', initial);
    vi.unstubAllGlobals();
  }
});

it('기본 대화 별칭의 적용 범위와 같은 문구를 쓰는 다른 판본의 영향 경로를 알려 준다', () => {
  const s = initial();
  s.drafts = [newDraft(id, '채팅', s.profile)];
  const other = structuredClone(s.drafts[0].rule);
  other.id = crypto.randomUUID();
  other.title = '대화권';
  other.channels = ['signup'];
  s.published = [other];
  editor(s);
  click('채팅 삭제');
  expect(screen.getByText(/기본 표현을 빼도/).textContent).toContain('채팅');
  expect(screen.queryByText(/같은 질문이 두 번/)).toBeNull();
  fireEvent.change(screen.getByDisplayValue('AI와 대화하는 서비스'), { target: { value: 'AI 통화' } });
  const warning = screen.getByText(/같은 질문이 두 번/);
  expect(warning.textContent).toContain('대상 PG · 대화권 (제휴 가입)');
  expect(screen.queryByText(/기본 표현을 빼도/)).toBeNull();
  expect(screen.getByText(/기본 대화 질문과 답을 공유하지/)).toBeTruthy();
  input(/구매사에게 표시할 질문/, '영상 통화 비용을 결제하나요?');
  expect(screen.queryByText(/같은 질문이 두 번/)).toBeNull();
});

it('미리 보기에 직접 입력한 업종도 판정하고 입력을 바꾸면 답만 다시 확인한다', () => {
  const s = initial();
  s.drafts[0].rule.channels = ['signup'];
  editor(s);
  input(/^제외할 판매 상품 예문/, '캐릭터 소품');
  expect(screen.queryByText(/이 항목만 검사 · 답변 확인 필요/)).toBeNull();
  input(/^제외 예문의 직접 입력 업종/, '피규어');
  expect(screen.getByText(/이 항목만 검사 · 답변 확인 필요/)).toBeTruthy();
  const yes = screen.getAllByRole('radio')[0];
  fireEvent.click(yes);
  expect(screen.getByText(/이 항목만 검사 · PG사 제외/)).toBeTruthy();
  input(/^제외할 판매 상품 예문/, '소품');
  expect(field(/^제외 예문의 직접 입력 업종/).value).toBe('피규어');
  expect(screen.getByText(/이 항목만 검사 · 답변 확인 필요/)).toBeTruthy();
});

it('중지할 판본이 바뀌면 사유를 비운 이유를 알리고 새 사유를 요구한다', async () => {
  const s = liveState();
  editor(s);
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  const latest = {
    ...s,
    revision: 2,
    published: s.published.map((rule) => ({ ...rule, revision: rule.revision + 1 })),
  };
  save.mockResolvedValueOnce({ ok: false, error: '다른 관리자가 먼저 적용했어요.', latest });
  input(/^중지 사유/, '기존 정책 중지');
  click('적용을 중지해요');
  await screen.findByText(/다른 관리자가 먼저 적용/);
  click('최신 판본에서 내 입력을 이어가요');
  const reason = field(/^중지 사유/);
  const explanation = screen.getByText(/이전 중지 사유를 비웠어요/);
  expect(reason.value).toBe('');
  expect(reason.getAttribute('aria-describedby')).toContain(explanation.id);
  expect(screen.getByRole('button', { name: '적용을 중지해요' }).matches(':disabled')).toBe(true);
  expect(document.querySelector('[data-pending-edit]')).toBeNull();
  input(/^중지 사유/, '새 판본 재확인');
  expect(screen.queryByText(/이전 중지 사유를 비웠어요/)).toBeNull();
  expect(screen.getByRole('button', { name: '적용을 중지해요' }).matches(':disabled')).toBe(false);
});

it('상품별 비교에서 검색한 제외 보기와 일반 보기, 예외를 해당 판본의 경로와 연결한다', () => {
  const state = initial();
  const item = newDraft(id, '채팅', state.profile);
  item.rule.channels = ['signup'];
  state.drafts = [item];
  const current = structuredClone(item.rule);
  const scheduled = {
    ...structuredClone(current),
    revision: 2,
    starts: '2099-01-01',
    channels: ['billing'] as const,
    disallow: ['ai'],
  };
  current.ends = '2098-12-31';
  state.published = [current, { ...scheduled, channels: [...scheduled.channels] }];
  const pg = row(state);
  render(<Directory rows={[pg]} catalog={catalog} products initialQuery="AI 대화" />);
  const table = screen.getByRole('table');
  expect(table.textContent).toContain('이 답만으로는 제외하지 않음 · AI와 대화하는 서비스');
  expect(table.textContent).toContain('제외할 답 · AI와 대화하는 서비스');
  expect(
    screen.getByText('이 답만으로는 제외하지 않음 · AI와 대화하는 서비스').parentElement?.textContent,
  ).toContain('제휴 가입');
  expect(screen.getByText('제외할 답 · AI와 대화하는 서비스').parentElement?.textContent).toContain(
    '정기결제',
  );
  const query = screen.getByRole('searchbox');
  for (const name of ['AI 채팅', '채팅', 'AI채팅', 'ＡＩ-채팅', '채팅 AI']) {
    fireEvent.change(query, { target: { value: name } });
    expect(table.textContent).toContain('이 답만으로는 제외하지 않음 · AI와 대화하는 서비스');
    expect(table.textContent).toContain('제외할 답 · AI와 대화하는 서비스');
    if (name !== '채팅') expect(table.textContent).not.toContain('다른 사람과 대화할 때 쓰는 이용권');
  }
  fireEvent.change(query, { target: { value: '유료 대화 이용권' } });
  expect(table.textContent).toContain('제외할 답 · 다른 사람과 대화할 때 쓰는 이용권이나 포인트');
  expect(table.textContent).not.toContain('AI와 대화하는 서비스');
  fireEvent.change(query, { target: { value: '유료 채팅 이용권' } });
  expect(table.textContent).toContain('제외할 답 · 다른 사람과 대화할 때 쓰는 이용권이나 포인트');
  fireEvent.change(query, { target: { value: '문의는 채팅으로' } });
  expect(table.textContent).toContain('질문 생략 구절 · 문의는 채팅으로');
  expect(table.textContent).not.toContain('제외할 답 ·');
  fireEvent.change(query, { target: { value: '매우 다른 상품' } });
  expect(table.textContent).toContain('미확인');
  expect(table.textContent).not.toContain('제휴 가입');
});
it('초안만 바뀐 검색어에 현재 적용 중인 다른 경로를 붙이지 않는다', () => {
  const s = liveState();
  s.drafts[0].rule.title = '아직 검수할 상품';
  render(<Directory rows={[row(s)]} catalog={catalog} products initialQuery="아직 검수할 상품" />);
  expect(screen.getByRole('table').textContent).toContain('초안·원문만 일치');
  expect(screen.getByRole('table').textContent).not.toContain('제휴 가입');
});
it('다른 PG의 조건으로 신규 제안과 기존 견적 재확인이 달라지면 결과를 나란히 설명한다', () => {
  const state = initial();
  const draft = state.drafts[0];
  const pg = { ...row(state), id: crypto.randomUUID() };
  const other = { id: crypto.randomUUID(), name: '다른 PG', status: 'active', state: emptyState() };
  const groupId = crypto.randomUUID();
  const product = { id: crypto.randomUUID(), groupId, name: '의류' };
  draft.normal = {
    mainProducts: product.name,
    productOrigin: 'manual',
    productId: product.id,
    industryGroupId: groupId,
  };
  draft.rule.channels = ['instant'];
  const rule = newDraft(crypto.randomUUID(), '의류', state.profile).rule;
  other.state.published = [{ ...rule, channels: ['instant'] }];
  const data = {
    ...catalog,
    products: [product],
    groups: [{ id: groupId, name: '옷', black: false }],
    white: [groupId],
    candidates: { [groupId]: [pg.id, other.id] },
  };
  render(
    <Preview
      draft={draft}
      pgId={pg.id}
      rows={[pg, other]}
      catalog={data}
      sample="normal"
      onChange={() => {}}
    />,
  );
  expect(screen.getByRole('row', { name: /즉시 견적 제안/ }).textContent).toContain('답변 확인 필요');
  expect(screen.getByRole('row', { name: /기존 견적 재확인/ }).textContent).toContain('후보 유지');
  expect(screen.getByText(/이미 받은 견적의 가입 링크/)).toBeTruthy();
});

it('미리 보기에서 상품 선택 경위를 바꾸면 이전 답을 비우고 자동 분류를 정정할 수 있다', () => {
  const state = initial();
  const draft = state.drafts[0];
  const product = { id: crypto.randomUUID(), name: '떡', groupId: crypto.randomUUID() };
  draft.rule = {
    ...draft.rule,
    target: 'product',
    targetId: product.id,
    channels: ['consult'],
    question: undefined,
    disallow: [],
  };
  draft.normal = {
    mainProducts: '떡 문의',
    productId: product.id,
    productOrigin: 'manual',
    industryGroupId: product.groupId,
  };
  const pg = { ...row(state), id: crypto.randomUUID() };
  const data = {
    ...catalog,
    products: [product],
    groups: [{ id: product.groupId, name: '식품', black: false }],
    defaults: [pg.id],
    partners: [pg.id],
    billing: [pg.id],
    white: [product.groupId],
    candidates: { [product.groupId]: [pg.id] },
  };
  function Sample() {
    const [facts, setFacts] = useState(draft.normal);
    return (
      <Preview
        draft={{ ...draft, normal: facts }}
        pgId={pg.id}
        rows={[pg]}
        catalog={data}
        sample="normal"
        onChange={setFacts}
      />
    );
  }
  render(<Sample />);
  const origin = screen.getByRole('combobox', { name: '정상 예문의 상품 선택 경위' });
  expect((origin as HTMLSelectElement).value).toBe('manual');
  for (const choice of ['auto', 'analysis', 'unknown', '']) {
    fireEvent.change(origin, { target: { value: choice } });
    expect(screen.getByText('실제로 판매하는 상품이 ‘떡’에 해당하나요?')).toBeTruthy();
    const no = screen.getByRole('radio', { name: '아니요' });
    expect((no as HTMLInputElement).checked).toBe(false);
    fireEvent.click(no);
    expect(screen.getAllByText('상담만 가능').length).toBeGreaterThanOrEqual(3);
  }
  fireEvent.change(origin, { target: { value: 'manual' } });
  expect(screen.queryByRole('radio', { name: '아니요' })).toBeNull();
  fireEvent.change(screen.getByRole('combobox', { name: '판정할 상품' }), { target: { value: '' } });
  const industry = screen.getByRole('combobox', { name: '정상 예문의 등록 업종' });
  fireEvent.change(industry, { target: { value: product.groupId } });
  const groupOrigin = screen.getByRole('combobox', { name: '정상 예문의 업종 선택 경위' });
  expect((groupOrigin as HTMLSelectElement).value).toBe('analysis');
  expect(screen.queryByLabelText(/정상 예문의 직접 입력 업종/)).toBeNull();
  expect(screen.queryByText('실제로 판매하는 상품이 ‘떡’에 해당하나요?')).toBeNull();
  fireEvent.change(industry, { target: { value: '' } });
  expect(screen.queryByLabelText(/업종 선택 경위/)).toBeNull();
  expect(screen.getByLabelText(/정상 예문의 직접 입력 업종/)).toBeTruthy();
});

it('보기에서 연결한 상품의 이름으로도 해당 PG의 제한을 찾는다', () => {
  const s = liveState();
  const product = { id: crypto.randomUUID(), groupId: null, name: '회화 수강권' };
  const rule = s.published[0];
  rule.question!.choices[0].productId = product.id;
  render(
    <Directory
      rows={[row(s)]}
      products
      initialQuery={product.name}
      catalog={{ ...catalog, products: [product] }}
    />,
  );
  expect(screen.getByRole('link', { name: rule.title })).toBeTruthy();
  expect(screen.getByRole('table').textContent).toContain('연결 상품 · 회화 수강권');
});
