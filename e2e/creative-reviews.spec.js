import { test, expect } from '@playwright/test';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.js';
test('a customer approves the saved card edition; PDF downloads, then a text edit requires another approval', async ({
  page,
  browser,
}) => {
  const dir = await mkdtemp(join(tmpdir(), 'creative-ui-')),
    app = createApp({ dataDir: dir, env: {}, origin: 'http://127.0.0.1:0' });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + app.server.address().port;
  const client = await browser.newContext(),
    customer = await client.newPage();
  try {
    async function add(p, name) {
      const r = await p.request.post(base + '/api/register', {
        data: { name, email: name + '@example.test', password: 'approved-content-fixture' },
      });
      expect(r.ok()).toBeTruthy();
      return await (await p.request.get(base + '/api/session')).json();
    }
    const own = await add(page, 'owner'),
      cli = await add(customer, 'client'),
      w = own.workspaces[0].id;
    app.db.prepare("INSERT INTO members VALUES(?,?,'client')").run(w, cli.user.id);
    const conf = await page.request.patch(base + '/api/approvals/settings', {
      headers: { 'X-Workspace-Id': w },
      data: {
        version: 0,
        mode: 'one',
        approvers: [cli.user.id],
        reviewers: [],
        clientViews: [{ id: cli.user.id, kind: 'carousel' }],
      },
    });
    expect(conf.ok()).toBeTruthy();
    await page.goto(base + '/#carousels');
    await page.locator('[data-source]').fill('여름 기획전\n전시 일정');
    await page.getByRole('button', { name: '원문으로 시작' }).click();
    await page.getByRole('button', { name: 'PDF', exact: true }).click();
    await expect(page.locator('[data-errors]')).toContainText('다운로드 승인');
    await page.getByRole('button', { name: '카드뉴스 승인 요청' }).click();
    await expect
      .poll(
        () => app.db.prepare("SELECT count(*) n FROM creative_reviews WHERE stage='approval'").get().n,
      )
      .toBe(1);
    await customer.goto(base + '/?notificationWorkspace=' + w + '#approvals');
    await expect(customer.getByText('여름 기획전', { exact: true })).toBeVisible();
    await customer.getByText('검토할 내용과 변경 비교').click();
    await expect(customer.getByRole('img', { name: '현재 1장' })).toBeVisible();
    await customer.getByRole('button', { name: '승인', exact: true }).click();
    await expect
      .poll(() => app.db.prepare('SELECT stage FROM creative_reviews').get().stage)
      .toBe('approved');
    const file = page.waitForEvent('download');
    await page.getByRole('button', { name: 'PDF', exact: true }).click();
    expect((await readFile(await (await file).path())).subarray(0, 5).toString()).toEqual('%PDF-');
    await page.locator('[data-key=title]').fill('수정한 기획전');
    await page.getByRole('button', { name: 'PNG 묶음 ZIP' }).click();
    await expect(page.locator('[data-errors]')).toContainText('다운로드 승인');
    await page.locator('[data-design=format]').selectOption('story');
    await page.getByText('채널별 ZIP과 슬라이드 영상').click();
    await page.locator('[data-platform]').selectOption('xiaohongshu');
    await page.locator('[data-copy=title]').fill('新展览');
    await page.getByRole('button', { name: '채널 원고·표지 승인 요청' }).click();
    await expect
      .poll(
        () =>
          app.db.prepare("SELECT stage FROM creative_reviews WHERE variant='xiaohongshu'").get()?.stage,
      )
      .toBe('approval');
    await customer.reload();
    await customer.getByRole('button', { name: '승인', exact: true }).click();
    await expect
      .poll(
        () =>
          app.db.prepare("SELECT stage FROM creative_reviews WHERE variant='xiaohongshu'").get()?.stage,
      )
      .toBe('approved');
    const packed = page.waitForEvent('download');
    await page.getByRole('button', { name: '채널용 ZIP 받기' }).click();
    const bytes = await readFile(await (await packed).path());
    expect(bytes.includes(Buffer.from('新展览'))).toBeTruthy();
    expect(
      app.db.prepare("SELECT count(*) n FROM creative_media_origins WHERE layout='tall'").get().n,
    ).toBe(1);
  } finally {
    await client.close();
    app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
