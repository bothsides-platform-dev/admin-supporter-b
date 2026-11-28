import { createApp } from './app.js';
import { startScheduler } from './scheduler.js';

const app = createApp();
const port = Number(process.env.PORT || 4317);
const host = process.env.HOST || '127.0.0.1';
let stopScheduler;
app.server.listen(port, host, () => {
  stopScheduler = startScheduler(app);
  console.log('워크스페이스가 열렸습니다. ' + (process.env.APP_ORIGIN || 'http://localhost:' + port));
});

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  await Promise.all([new Promise(done => app.server.close(done)), stopScheduler?.()]);
  app.close();
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
