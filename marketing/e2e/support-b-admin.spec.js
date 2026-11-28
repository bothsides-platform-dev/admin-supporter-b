import { test, expect } from '@playwright/test';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mountMarketing } from '../server/embedded.js';

test('관리자 메뉴 경로에서 원고를 저장하고 다시 열 수 있다', async ({ page, context }) => {
  const dir = await mkdtemp(join(tmpdir(), 'onair-admin-browser-'));
  const server = createServer();
  const app = mountMarketing({
    server, dataDir: dir, origin: 'http://127.0.0.1:0',
    verifyAdmin(cookie) {
      if (cookie !== 'admin-mfa=browser-fixture') return new Response(null, { status: 401 });
      return Response.json({
        id: 'e4ffa115-20f2-4b4e-a352-4b57374afd34', email: 'editor@example.test', binding: 'a'.repeat(64),
      });
    },
  });
  server.on('request', app.handleRequest).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port;
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', req => {
    if (req.url().startsWith(url + '/') && !req.url().startsWith(url + '/marketing/')) errors.push(req.url());
  });
  try {
    await context.addCookies([{ name: 'admin-mfa', value: 'browser-fixture', url, httpOnly: true }]);
    await page.goto(url + '/marketing/');
    await expect(page.getByRole('heading', { name: '작업 공간' })).toBeVisible();
    await expect(page.getByRole('link', { name: '관리자 콘솔로 돌아가기' })).toHaveAttribute('href', '/');
    const sw = await page.evaluate(async () => (await navigator.serviceWorker.ready).scope);
    expect(sw).toBe(url + '/marketing/');
    await page.locator('nav a[href="#studio"]').click();
    await page.getByLabel('관리용 제목').fill('서포트비 캠페인');
    await page.getByLabel('공통 원고').fill('이번 주 콘텐츠 초안');
    await page.getByRole('button', { name: '임시 저장', exact: true }).click();
    await expect(page.locator('#notice')).toContainText('임시 저장');
    await page.goto(url + '/marketing/#posts');
    await page.reload();
    await expect(page.locator('main')).toContainText('서포트비 캠페인');
    await page.locator('nav a[href="#settings"]').click();
    await expect(page.locator('main')).toContainText(url + '/marketing/mcp');
    await page.locator('nav a[href="#profile"]').click();
    await expect(page.getByRole('heading', { name: '내 계정' })).toBeVisible();
    await expect(page.getByRole('button', { name: '탈퇴 시작' })).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
    await Promise.all([new Promise(done => server.close(done)), app.stopJobs()]);
    app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
