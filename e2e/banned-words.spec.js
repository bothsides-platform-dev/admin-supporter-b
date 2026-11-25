import { test, expect } from '@playwright/test';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.js';
import { seal } from '../server/social.js';

test('banned expressions warn the writer and the approver but do not block publishing', async ({ page, browser }) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'banned-words-'));
  const app = createApp({
    dataDir,
    origin: 'http://127.0.0.1:0',
    env: {},
    request: async () => {
      throw Error('Nothing is published before approval');
    },
  });
  const coworker = await browser.newContext();
  try {
    await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
    const url = 'http://127.0.0.1:' + app.server.address().port;
    async function register(actor, name) {
      expect(
        (
          await actor.request.post(url + '/api/register', {
            data: { name, email: name + '@local.test', password: 'fixture-778899' },
          })
        ).ok(),
      ).toBeTruthy();
      return (await actor.request.get(url + '/api/session')).json();
    }
    const author = await register(page, 'author'),
      reviewer = await register(coworker, 'reviewer'),
      ws = author.workspaces[0].id;
    app.db.prepare("INSERT INTO members VALUES(?,?,'member')").run(ws, reviewer.user.id);
    app.db
      .prepare('INSERT INTO social_accounts VALUES(?,?,?,?,?,?)')
      .run('th', ws, 'threads', '991', '매장', seal({ access: 'fixture' }, await readFile(join(dataDir, 'credential.key'))));
    app.db
      .prepare('INSERT INTO social_accounts VALUES(?,?,?,?,?,?)')
      .run('yt', ws, 'youtube', 'UC1', '채널', seal({ access: 'fixture' }, await readFile(join(dataDir, 'credential.key'))));
    const headers = { 'x-workspace-id': ws };
    expect(
      (
        await page.request.patch(url + '/api/approvals/settings', {
          headers,
          data: { mode: 'one', approvers: [reviewer.user.id], version: 0 },
        })
      ).ok(),
    ).toBeTruthy();
    expect(
      (
        await page.request.put(url + '/api/personas/settings', {
          headers,
          data: { version: 0, terms: ['최저가', '업계 1위'], locales: [] },
        })
      ).ok(),
    ).toBeTruthy();

    await page.goto(url + '/#studio');
    await page.getByRole('button', { name: 'Threads · 매장', exact: true }).click();
    const warning = page.locator('.post-banned');
    await expect(warning).toBeHidden();
    await page.getByLabel('공통 원고').fill('업계1위 매장의 주말 행사 https://shop.test/최저가');
    await expect(warning).toContainText('금칙어 1곳');
    await expect(warning).toContainText('공통 원고 · 업계 1위 — 업계1위 매장의 주말 행사');
    await page.getByRole('button', { name: '이어 쓸 글 추가' }).click();
    await page.getByLabel('2번째 글', { exact: true }).fill('오늘만 최저가');
    await expect(warning).toContainText('금칙어 2곳');
    await expect(warning).toContainText('Threads · 매장 2번째 글 · 최저가');

    let asked = '';
    page.once('dialog', (dialog) => {
      asked = dialog.message();
      dialog.dismiss();
    });
    await page.getByRole('button', { name: '지금 발행' }).click();
    await expect.poll(() => asked).toBe('금칙어 2곳이 남아 있습니다. 그래도 발행할까요?');
    await expect(page.getByRole('button', { name: '지금 발행' })).toBeEnabled();
    expect(app.db.prepare('SELECT count(*) n FROM posts').get().n).toBe(0);
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: '지금 발행' }).click();
    await expect(page.getByRole('heading', { name: '게시물', exact: true })).toBeVisible();
    expect(app.db.prepare('SELECT status FROM posts').get().status).toBe('pending_approval');

    const review = await coworker.newPage();
    await review.goto(url + '/#approvals');
    await review.getByLabel('워크스페이스 선택').selectOption(ws);
    await expect(review.locator('.approval-banned')).toHaveText('금칙어 2곳 · 원고 "업계1위", 2번째 글 "최저가"');

    // Per-channel text, a YouTube title and a first comment are checked too.
    await page.goto(url + '/#studio');
    await page.getByRole('button', { name: 'YouTube · 채널', exact: true }).click();
    await page.getByLabel('공통 원고').fill('새 영상');
    await expect(warning).toBeHidden();
    await page.getByLabel('이 채널의 원고를 따로 작성').check();
    await page.getByLabel('YouTube 원고').fill('업계 1위 리뷰');
    await page.getByLabel('동영상 제목').fill('최저가 비교');
    await page.getByLabel('YouTube 첫 댓글').fill('오늘 최저가 링크');
    await expect(warning).toContainText('금칙어 3곳');
    await expect(warning).toContainText('YouTube · 채널 원고 · 업계 1위 — 업계 1위 리뷰');
    await expect(warning).toContainText('YouTube · 채널 첫 댓글 · 최저가 — 오늘 최저가 링크');
    await expect(warning).toContainText('YouTube · 채널 제목 · 최저가 — 최저가 비교');
    await page.getByLabel('동영상 제목').fill('가격 비교');
    await expect(warning).toContainText('금칙어 2곳');
  } finally {
    await coworker.close();
    app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});
