export const docsChatTime = (seconds: number) => new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
}).format(new Date(seconds * 1000));

export const docsChatMode: Record<string, string> = {
  answer: '답변', clarify: '추가 질문', partial: '일부 답변', abstain: '안내 보류',
  blocked: '입력 차단', unavailable: '응답 실패', general: '일반 안내',
};
