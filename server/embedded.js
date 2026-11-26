import { isAbsolute } from 'node:path';
import { createApp, uploadRequestTimeout } from './app.js';
import { startScheduler } from './scheduler.js';

// The admin host owns the listener. It attaches the workspace before listening
// and drains HTTP requests and scheduled jobs before closing the database.
export function mountMarketing({ server, dataDir, origin, verifyAdmin, env = {} }) {
  if (!server || server.listening || !isAbsolute(dataDir || '') || !origin || typeof verifyAdmin !== 'function')
    throw new Error('관리자 서버, 공개 주소, 절대 데이터 경로와 관리자 세션 검증 함수가 필요합니다.');

  const app = createApp({ httpServer: server, dataDir, origin, verifyAdmin, env });
  server.requestTimeout = uploadRequestTimeout;
  let stopJobs;
  server.once('listening', () => { stopJobs = startScheduler(app); });

  return {
    handleRequest: app.handleRequest,
    stopJobs: () => stopJobs?.(),
    close: app.close,
  };
}
