// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptyState, newDraft, type State, type Revision } from '@/lib/eligibility-editor';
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
    expect(save).not.toHaveBeenCalled();
  });
});
