export const reviewStates = {
  unrequested: '승인 요청 전',
  review: '검토 대기',
  approval: '승인 대기',
  changes: '수정 요청',
  approved: '승인 완료',
};
export async function approvedExport(api, kind, id, body = {}) {
  const route = '/api/creative-reviews/' + kind + '/' + id + '/';
  const status = await api(route + 'status', { method: 'POST', body });
  if (status.enabled && status.mine && status.stage === 'approval') {
    if (!window.confirm('확인한 현재 판을 승인하고 다운로드할까요?'))
      throw new Error('다운로드를 취소했습니다.');
    await api('/api/approvals/' + status.id + '/decision', {
      method: 'POST',
      body: { version: status.version, action: 'approve' },
    });
  }
  return api(route + 'check', { method: 'POST', body });
}
