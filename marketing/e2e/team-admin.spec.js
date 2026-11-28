import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createApp } from '../server/app.js';

test('an owner invites a coworker, makes account groups, previews a move and transfers just that channel', async ({
  page,
  browser,
}) => {
  const dir = await mkdtemp(join(tmpdir(), 'team-browser-'));
  const app = createApp({ dataDir: dir, env: {}, origin: 'http://127.0.0.1:0' });
  const coworker = await browser.newContext();
  try {
    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    const url = 'http://127.0.0.1:' + app.server.address().port;
    const register = async (context, name) => {
      const r = await context.request.post(url + '/api/register', {
        data: { name, email: name + '@test.local', password: 'team-fixture-123' },
      });
      expect(r.ok()).toBeTruthy();
    };
    await register(page, 'owner');
    await register(coworker, 'member');
    const { workspaces } = await (await page.request.get(url + '/api/session')).json();
    const ws = workspaces[0].id;
    const dest = await (
      await page.request.post(url + '/api/team-admin/workspaces', { data: { name: '클라이언트 B' } })
    ).json();
    app.db
      .prepare('INSERT INTO social_accounts VALUES(?,?,?,?,?,?)')
      .run('x-page', ws, 'x', 'x-local', '편집팀', 'unused');
    app.db
      .prepare('INSERT INTO social_accounts VALUES(?,?,?,?,?,?)')
      .run('threads-page', ws, 'threads', 'threads-local', '브랜드', 'unused');
    page.on('dialog', (d) => d.accept());
    await page.goto(url + '/#settings');
    await page.getByRole('link', { name: '팀 관리', exact: true }).last().click();
    await page.getByLabel('초대 이메일').fill('member@test.local');
    await page.getByLabel('초대 역할').selectOption('member');
    await page.getByRole('button', { name: '초대 만들기' }).click();
    const link = page.locator('output a');
    await expect(link).toBeVisible();
    const guest = await coworker.newPage();
    await guest.goto(await link.getAttribute('href'));
    await guest.getByRole('button', { name: /초대 수락|참여/ }).click();
    await page.reload();
    await expect(page.getByText('멤버 · 수락', { exact: false })).toBeVisible();
    await page.getByLabel('member의 역할').selectOption('admin');
    await page
      .getByText('member', { exact: true })
      .locator('..')
      .locator('..')
      .getByRole('button', { name: '역할 저장' })
      .click();
    await expect(page.getByText('member@test.local · 관리자', { exact: true })).toBeVisible();
    for (const name of ['기획', '홍보']) {
      await page.getByLabel('새 그룹 이름').fill(name);
      await page.getByRole('button', { name: '그룹 만들기' }).click();
      await expect(page.getByRole('button', { name: name + ' 그룹 삭제' })).toBeVisible();
    }
    for (const [name, group] of [
      ['편집팀', '기획'],
      ['브랜드', '홍보'],
    ]) {
      const panel = page
        .locator('section')
        .filter({ has: page.getByRole('heading', { name: new RegExp(name + ' ·') }) });
      await panel.getByLabel('계정 그룹').selectOption({ label: group });
      const saved = page.waitForResponse(
        (r) => r.url().endsWith('/group') && r.request().method() === 'PATCH',
      );
      await panel.getByRole('button', { name: '계정 그룹 저장' }).click();
      expect((await saved).ok()).toBeTruthy();
      await expect(panel.getByLabel('계정 그룹')).toHaveValue(
        await panel.getByRole('option', { name: group, exact: true }).getAttribute('value'),
      );
    }
    await page.locator('nav a[href="#studio"]').click();
    await page.getByRole('button', { name: 'Threads · 브랜드' }).click();
    await page.getByRole('button', { name: 'X · 편집팀' }).click();
    await expect(page.getByRole('status').filter({ hasText: '여러 그룹의 계정' })).toBeVisible();
    await page.getByLabel('공통 원고').fill('이동할 테스트');
    await page.getByRole('button', { name: '임시 저장', exact: true }).click();
    await page.locator('nav a[href="#accounts"]').click();
    await page.getByRole('link', { name: '계정 그룹과 워크스페이스 이동' }).click();
    const panel = page
      .locator('section')
      .filter({ has: page.getByRole('heading', { name: '편집팀 · x' }) });
    await panel.getByLabel('받는 워크스페이스').selectOption(dest.id);
    await panel.getByRole('button', { name: '이동할 내용 확인' }).click();
    await expect(panel.getByText(/공유 게시물 1건/)).toBeVisible();
    await panel.getByRole('button', { name: '계정 이동', exact: true }).click();
    await expect(panel).toHaveCount(0);
    expect(
      app.db.prepare('SELECT workspace_id FROM social_accounts WHERE id=?').get('x-page').workspace_id,
    ).toBe(dest.id);
    expect(app.db.prepare('SELECT count(*) AS n FROM posts WHERE workspace_id=?').get(dest.id).n).toBe(
      1,
    );
  } finally {
    await coworker.close();
    app.server.closeAllConnections();
    await new Promise((d) => app.server.close(d));
    app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
