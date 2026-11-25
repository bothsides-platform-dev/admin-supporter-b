import { createApp } from './app.js';

const app = createApp();
const port = Number(process.env.PORT || 4317);
const host = process.env.HOST || '127.0.0.1';
const active = new Set(),
  timers = [];
function schedule(label, run, interval) {
  let busy = false;
  const cycle = () => {
    if (busy) return;
    busy = true;
    const task = run()
      .catch((err) => console.error(label, err.status || err.code || err.name))
      .finally(() => {
        busy = false;
        active.delete(task);
      });
    active.add(task);
  };
  timers.push(setInterval(cycle, interval));
}
schedule(
  '예약 발행',
  async () => {
    for (let i = 0; i < 20; i++) if (!(await app.runDue())) break;
  },
  3000,
);
schedule('예약 재게시', app.runRepostQueue, 3000);
schedule(
  '첫 댓글',
  async () => {
    for (let i = 0; i < 10; i++) if (!(await app.runFirstComments())) break;
  },
  3000,
);
schedule('Threads 토큰 갱신', app.maintainTokens, 6 * 3600000);
schedule('채널 게시 결과', app.reconcileVideo, 5000);
schedule('영상 렌더', app.runVideoQueue, 2000);
schedule('댓글 수집', app.runInboxQueue, 15000);
schedule(
  '알림 전송',
  async () => {
    for (let i = 0; i < 10; i++) if (!(await app.runNotificationQueue())) break;
  },
  15000,
);
schedule(
  '탈퇴한 계정의 파일 삭제',
  async () => {
    for (let i = 0; i < 100; i++) if (!(await app.runRetiredMedia())) break;
  },
  10000,
);
schedule(
  '메시지 전송',
  async () => {
    for (let i = 0; i < 20; i++) if (!(await app.runEngagementQueue())) break;
  },
  2000,
);
schedule('성과 수집', app.runAnalyticsQueue, 15000);
schedule('경쟁사 지표 수집', app.runCompetitorQueue, 15000);
schedule('네이버 모바일 검색결과', app.runRankMobile, 5000);
schedule('네이버 순위 측정', app.runRankQueue, 5000);
schedule('피드 수신', app.runFeedQueue, 10000);
app.server.listen(port, host, () =>
  console.log('워크스페이스가 열렸습니다. ' + (process.env.APP_ORIGIN || 'http://localhost:' + port)),
);
async function shutdown() {
  timers.forEach(clearInterval);
  await new Promise((done) => app.server.close(done));
  await Promise.allSettled(active);
  app.close();
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
