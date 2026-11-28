import { test, expect } from '@playwright/test';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.js';
import { seal } from '../server/social.js';
import { standardDisclosure } from '../public/coupang.js';

test('a writer chooses the first Threads topic and marks only the linked reply; the approver and publisher see the same post', async ({
  page,
  browser,
}) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'coupang-disclosure-'));
  const requests = [];
  const app = createApp({
    dataDir,
    origin: 'http://127.0.0.1:0',
    env: {},
    request: async (raw, opts) => {
      const u = new URL(raw);
      expect(u.origin).toBe('https://graph.threads.net');
      if (u.pathname.endsWith('/me/threads')) requests.push(Object.fromEntries(opts.body));
      return Response.json({ id: String(500 + requests.length) });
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
            data: { name, email: name + '@local.test', password: 'fixture-445566' },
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
      .run(
        'th',
        ws,
        'threads',
        '991',
        '매장',
        seal({ access: 'fixture' }, await readFile(join(dataDir, 'credential.key'))),
      );
    expect(
      (
        await page.request.patch(url + '/api/approvals/settings', {
          data: { mode: 'one', approvers: [reviewer.user.id], version: 0 },
        })
      ).ok(),
    ).toBeTruthy();
    await page.goto(url + '/#brand');
    await page.getByLabel('쿠팡 파트너스 기본 표시').selectOption('topic');
    await page.getByRole('button', { name: '브랜드 규칙 저장' }).click();
    await expect(page.getByText('브랜드 보이스를 저장했습니다.')).toBeVisible();
    await page.locator('nav a[href="#studio"]').click();
    await page.getByRole('button', { name: 'Threads · 매장', exact: true }).click();
    const disclosure = page.getByLabel('쿠팡 파트너스 대가성 표시');
    await page.getByLabel('공통 원고').fill('주말 캠핑');
    await page.getByLabel('첫 글 주제 태그').fill('야외 캠핑');
    await page.getByRole('button', { name: '이어 쓸 글 추가' }).click();
    const retail = 'https://www.coupang.com/vp/products/123';
    await page.getByLabel('2번째 글', { exact: true }).fill(retail);
    await expect(disclosure).toBeHidden();
    const affiliate = 'https://link.coupang.com/a/TestABC';
    await page.getByLabel('2번째 글', { exact: true }).fill('구매 링크 ' + affiliate);
    await expect(disclosure).toHaveValue('topic');
    const previews = page.locator('.post-preview-card');
    await expect(previews.first().getByText('주제 · 광고')).toBeVisible();
    await expect(previews.first().locator('.post-preview-text')).toHaveText('주말 캠핑');
    await expect(previews.nth(1).locator('.post-preview-text')).toHaveText(
      '[광고] 구매 링크 ' + affiliate,
    );
    await expect(page.getByLabel('첫 글 주제 태그')).toBeDisabled();
    await disclosure.selectOption('standard');
    await expect(previews.first().locator('.post-preview-text')).toContainText(standardDisclosure);
    await expect(page.getByLabel('첫 글 주제 태그')).toHaveValue('야외 캠핑');
    await disclosure.selectOption('short');
    await expect(previews.first().locator('.post-preview-text')).toHaveText('[광고] 주말 캠핑');
    await disclosure.selectOption('topic');
    await page.getByRole('button', { name: '이어 쓸 글 추가' }).click();
    await page.getByLabel('3번째 글', { exact: true }).fill('행사 끝');
    await page.getByRole('button', { name: '지금 발행' }).click();
    await expect(page.getByRole('heading', { name: '게시물', exact: true })).toBeVisible();
    expect(await app.runDue()).toBe(false);
    const review = await coworker.newPage();
    await review.goto(url + '/#approvals');
    await review.getByLabel('워크스페이스 선택').selectOption(ws);
    await expect(review.getByText('주제 · 광고')).toBeVisible();
    await expect(review.getByText('[광고] 구매 링크 ' + affiliate, { exact: true })).toBeVisible();
    const done = review.waitForResponse(
      (r) => r.url().endsWith('/decision') && r.request().method() === 'POST',
    );
    await review.getByRole('button', { name: '승인하고 지금 발행' }).click();
    expect((await done).ok()).toBeTruthy();
    expect(await app.runDue()).toBe(true);
    expect(requests.map((x) => x.text)).toEqual([
      '주말 캠핑',
      '[광고] 구매 링크 ' + affiliate,
      '행사 끝',
    ]);
    expect(requests[0].topic_tag).toBe('광고');
  } finally {
    await coworker.close();
    app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});
