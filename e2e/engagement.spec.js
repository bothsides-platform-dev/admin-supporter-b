import { test, expect } from '@playwright/test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createHmac } from 'node:crypto';
import { createApp } from '../server/app.js';
import { seal } from '../server/social.js';

test('create a keyword rule, receive an Instagram DM, view its answer, and switch off the rule in Chrome', async ({
  page,
}) => {
  const dir = await mkdtemp(join(tmpdir(), 'engagement-ui-'));
  const sends = [];
  const app = createApp({
    dataDir: dir,
    origin: 'http://127.0.0.1:0',
    env: {
      SOCIAL_MESSAGING: '1',
      INSTAGRAM_CLIENT_SECRET: 'fixture',
      META_WEBHOOK_VERIFY_TOKEN: 'verify',
    },
    request: async (url, init) => {
      const path = new URL(url).pathname;
      if (path.endsWith('/me')) return Response.json({ id: 'linked-page' });
      if (path.endsWith('/subscribed_apps')) return Response.json({ success: true });
      sends.push(JSON.parse(init.body));
      return Response.json({ message_id: 'out-' + sends.length });
    },
  });
  try {
    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    const url = 'http://127.0.0.1:' + app.server.address().port;
    await page.request.post(url + '/api/register', {
      data: { name: '운영팀', email: 'dm-ui@example.test', password: 'workspace-fixture-message' },
    });
    const ws = (await (await page.request.get(url + '/api/session')).json()).workspaces[0].id;
    app.db
      .prepare('INSERT INTO social_accounts VALUES(?,?,?,?,?,?)')
      .run(
        'ig',
        ws,
        'instagram',
        'our-ig',
        '서울 스튜디오',
        seal({ access: 'user', page: 'page' }, await readFile(join(dir, 'credential.key'))),
      );
    await page.goto(url + '/#engagement');
    await page.getByRole('button', { name: '수신 시작' }).click();
    await expect(page.getByRole('button', { name: '수신 중지' })).toBeVisible();
    await page.getByRole('button', { name: '규칙 만들기' }).click();
    await page.getByLabel('규칙 이름').fill('영업 시간');
    await page.getByLabel('감지할 이벤트').selectOption('dm');
    await expect(page.getByLabel('공개 답글')).toBeHidden();
    await page.getByLabel('키워드 (쉼표로 구분)').fill('시간, 언제');
    await page.getByLabel('보낼 DM', { exact: true }).fill('평일 9시에 문을 엽니다.');
    await page.getByRole('button', { name: '규칙 저장' }).click();
    await expect(page.locator('#notice')).toContainText('저장했습니다');
    const payload = JSON.stringify({
      object: 'instagram',
      entry: [
        {
          id: 'our-ig',
          messaging: [
            {
              sender: { id: 'visitor' },
              recipient: { id: 'our-ig' },
              timestamp: Date.now(),
              message: { mid: 'real-flow-fixture', text: '영업 시간 궁금해요' },
            },
          ],
        },
      ],
    });
    const hook = await page.request.post(url + '/webhooks/meta/instagram', {
      data: payload,
      headers: {
        'X-Hub-Signature-256': 'sha256=' + createHmac('sha256', 'fixture').update(payload).digest('hex'),
      },
    });
    expect(hook.status()).toBe(200);
    expect(await app.runEngagementQueue()).toBe(true);
    await page.reload();
    await page.getByRole('button', { name: '대화 열기' }).click();
    await expect(page.getByText('평일 9시에 문을 엽니다.', { exact: true })).toBeVisible();
    await page.getByLabel('답장 내용').fill('토요일은 쉽니다.');
    await page.getByRole('button', { name: '답장 보내기' }).click();
    await expect(page.locator('#notice')).toContainText('전송 대기열');
    expect(await app.runEngagementQueue()).toBe(true);
    expect(sends.length).toBe(2);
    await page.getByRole('button', { name: '중지', exact: true }).click();
    await expect(page.getByRole('button', { name: '사용', exact: true })).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
      true,
    );
  } finally {
    app.server.closeAllConnections();
    await new Promise((done) => app.server.close(done));
    app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
