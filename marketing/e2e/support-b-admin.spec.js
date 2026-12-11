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
    shell: {
      tokens: ':root { --md-sys-color-surface: #fbfbfc; --shell-subnav: 200px; } .dark { --md-sys-color-surface: #0f1011; }',
      font: join(dir, 'console.woff2'),
      load: () => Response.json({ role: '운영자', account: 'editor@example.test', groups: [
        { id: 'home', label: '홈', items: [{ href: '/', label: '대시보드' }, { href: '/marketing/', label: '마케팅툴' }] },
        { id: 'queues', label: '처리 대기', items: [{ href: '/review', label: '입점 심사', count: 3 }] },
        { id: 'system', collapsedByDefault: true, label: '시스템', items: [{ href: '/audit-log', label: '감사 로그' }] },
      ], accountItems: [{ href: '/passkeys', label: '내 패스키' }] }),
    },
  });
  let signOut;
  server.on('request', (req, res) => {
    if (req.url !== '/logout') return app.handleRequest(req, res);
    signOut = { method: req.method, site: req.headers['sec-fetch-site'] };
    res.end();
  }).listen(0, '127.0.0.1');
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
    await expect(page).toHaveTitle('마케팅툴 · 서포트비 어드민');
    const menu = page.getByRole('navigation', { name: '관리 메뉴' });
    await expect(menu.getByRole('link', { name: '마케팅툴' })).toHaveAttribute('aria-current', 'page');
    await expect(menu.getByRole('link', { name: '입점 심사' })).toHaveAttribute('href', '/review');
    await expect(menu.getByLabel('대기 3건')).toHaveText('3');
    // Groups fold: the console's default closes 시스템, and the current page keeps 홈 open.
    const group = name => menu.getByRole('button', { name });
    await expect(group('시스템')).toHaveAttribute('aria-expanded', 'false');
    await expect(menu.getByRole('link', { name: '감사 로그' })).toBeHidden();
    await expect(group('홈')).toHaveAttribute('aria-expanded', 'true');
    await group('처리 대기').click();
    await expect(group('처리 대기')).toHaveAttribute('aria-expanded', 'false');
    await expect(menu.getByRole('link', { name: '입점 심사' })).toBeHidden();
    await expect(menu.getByLabel('접힌 메뉴에 처리할 건 3개')).toHaveText('3');
    expect((await context.cookies(url)).find(c => c.name === 'admin-nav-collapsed')?.value).toBe('system.queues');
    await page.reload();
    await expect(menu.getByRole('link', { name: '입점 심사' })).toBeHidden();
    await group('처리 대기').click();
    await expect(menu.getByRole('link', { name: '입점 심사' })).toBeVisible();
    await expect(page.locator('.admin-personal').getByRole('link', { name: '내 패스키' })).toHaveAttribute('href', '/passkeys');
    await expect(page.getByRole('link', { name: '서포트비 어드민' })).toHaveAttribute('href', '/');
    const workspaceMenu = page.getByRole('navigation', { name: '워크스페이스 메뉴' });
    await expect(workspaceMenu.getByRole('link', { name: '내 계정' })).toBeVisible();
    await expect(workspaceMenu.getByRole('link', { name: /요금제|제휴|무료 도구/ })).toHaveCount(0);
    await expect(page.locator('.admin-account')).toContainText('운영자editor@example.test');
    await expect(page.locator('form[action="/logout"][method="post"]').getByRole('button', { name: '로그아웃' })).toBeVisible();
    const surface = () => page.locator('.admin-side').evaluate(node => getComputedStyle(node).backgroundColor);
    expect(await surface()).toBe('rgb(251, 251, 252)');
    await page.getByRole('button', { name: '테마 전환' }).click();
    expect(await surface()).toBe('rgb(15, 16, 17)');
    expect(await page.evaluate(() => localStorage.getItem('admin-theme'))).toBe('dark');
    await page.reload();
    await expect(page.locator('html')).toHaveClass('dark');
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
    // Signing out is the console's own route; the browser must mark the post as same-origin.
    await page.getByRole('button', { name: '로그아웃' }).click();
    await page.waitForURL(url + '/logout');
    expect(signOut).toEqual({ method: 'POST', site: 'same-origin' });
  } finally {
    await page.close();
    await Promise.all([new Promise(done => server.close(done)), app.stopJobs()]);
    app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
