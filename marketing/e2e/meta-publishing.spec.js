import { test, expect } from '@playwright/test';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.js';
import { seal } from '../server/social.js';

test('edits and approves distinct Story and Reel formats for separate accounts', async ({
  page,
  browser,
}) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'meta-story-ui-'));
  const reviewer = await browser.newContext();
  const calls = [];
  const app = createApp({
    dataDir,
    origin: 'http://127.0.0.1:0',
    env: {},
    request: async (raw, init) => {
      const url = new URL(raw);
      calls.push({ path: url.pathname, fields: Object.fromEntries(init.body || []) });
      if (url.pathname.endsWith('/page/photos')) return Response.json({ id: 'feed-post' });
      if (url.pathname.endsWith('/iguser/media')) return Response.json({ id: 'reel-container' });
      if (url.pathname.endsWith('/reel-container')) return Response.json({ status_code: 'FINISHED' });
      if (url.pathname.endsWith('/iguser/media_publish')) return Response.json({ id: 'reel-post' });
      throw Error('Unexpected Meta request');
    },
  });
  try {
    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    const origin = 'http://127.0.0.1:' + app.server.address().port;
    expect(
      (
        await page.request.post(origin + '/api/register', {
          data: { name: '편집자', email: 'formats@example.test', password: 'meta-story-fixture' },
        })
      ).ok(),
    ).toBeTruthy();
    const session = await (await page.request.get(origin + '/api/session')).json(),
      ws = session.workspaces[0].id;
    expect(
      (
        await reviewer.request.post(origin + '/api/register', {
          data: {
            name: '승인자',
            email: 'format-reviewer@example.test',
            password: 'review-format-fixture',
          },
        })
      ).ok(),
    ).toBeTruthy();
    const manager = await (await reviewer.request.get(origin + '/api/session')).json();
    app.db.prepare('INSERT INTO members VALUES(?,?,?)').run(ws, manager.user.id, 'member');
    const insert = app.db.prepare('INSERT INTO social_accounts VALUES(?,?,?,?,?,?)');
    const creds = seal({ access: 'fixture' }, await readFile(join(dataDir, 'credential.key')));
    insert.run('fb', ws, 'facebook', 'page', '전시 페이지', creds);
    insert.run('ig', ws, 'instagram', 'iguser', '전시 사진', creds);
    app.db
      .prepare('INSERT INTO approval_settings VALUES(?,?,?,?,?)')
      .run(ws, 'one', '[]', JSON.stringify([manager.user.id]), 1);
    await page.goto(origin + '/#studio');
    await page.getByRole('textbox', { name: '관리용 제목' }).fill('전시 포맷');
    await page.getByRole('textbox', { name: '공통 원고' }).fill('전시회를 소개합니다.');
    await page.getByRole('button', { name: 'Facebook · 전시 페이지', exact: true }).click();
    await page.getByRole('combobox', { name: 'Facebook 게시 유형' }).selectOption('story');
    await expect(page.locator('.post-preview-card')).not.toContainText('전시회를 소개합니다.');
    await page.getByRole('button', { name: '미디어 URL 추가' }).click();
    await page
      .getByRole('textbox', { name: '미디어 HTTPS 주소' })
      .fill('https://cdn.example/gallery.jpg');
    await page.getByRole('button', { name: 'Instagram · 전시 사진', exact: true }).click();
    await page.getByRole('combobox', { name: 'Instagram 게시 유형' }).selectOption('reel');
    await expect(page.locator('.post-checks')).toContainText('동영상 한 개');
    await page.getByRole('button', { name: '미디어 URL 추가' }).click();
    await page
      .getByRole('textbox', { name: '미디어 HTTPS 주소' })
      .fill('https://cdn.example/trailer.mp4');
    await expect(page.getByRole('combobox', { name: '첨부 형식' })).toHaveValue('video');
    const date = new Date(Date.now() + 86400000);
    const future = new Date(date.getTime() - date.getTimezoneOffset() * 60000)
      .toISOString()
      .slice(0, 16);
    await page.locator('input[type=datetime-local]').fill(future);
    await page.getByRole('button', { name: '예약하기', exact: true }).click();
    await expect(page.locator('#notice')).toContainText('승인 대기');
    await page.locator('nav a[href="#approvals"]').click();
    await expect(page.getByText('게시 유형 스토리', { exact: true })).toBeVisible();
    await expect(page.getByText('게시 유형 릴스', { exact: true })).toBeVisible();
    const versions = () =>
      Object.fromEntries(
        app.db
          .prepare('SELECT snapshot,version FROM approval_items')
          .all()
          .map((i) => [JSON.parse(i.snapshot).channel, i.version]),
      );
    const initial = versions();
    await page.getByRole('button', { name: '게시물 열기' }).first().click();
    await page.locator('.post-tab').filter({ hasText: 'Facebook' }).click();
    await expect(page.getByRole('combobox', { name: 'Facebook 게시 유형' })).toHaveValue('story');
    await page.getByRole('combobox', { name: 'Facebook 게시 유형' }).selectOption('feed');
    await page.getByRole('button', { name: '예약 변경', exact: true }).click();
    await expect
      .poll(versions)
      .toEqual({ facebook: initial.facebook + 1, instagram: initial.instagram });
    const approval = await reviewer.newPage();
    await approval.goto(origin + '/#approvals');
    await approval.getByRole('combobox', { name: '워크스페이스 선택' }).selectOption(ws);
    await expect(approval.getByRole('button', { name: '승인', exact: true })).toHaveCount(2);
    const phase = () => app.db.prepare('SELECT status FROM posts').get().status;
    await approval.getByRole('button', { name: '승인', exact: true }).first().click();
    await expect(approval.getByRole('button', { name: '승인', exact: true })).toHaveCount(1);
    expect(phase()).toBe('pending_approval');
    await approval.getByRole('button', { name: '승인', exact: true }).click();
    await expect.poll(phase).toBe('scheduled');
    app.db.prepare('UPDATE posts SET scheduled_at=?').run(new Date(Date.now() - 1000).toISOString());
    await app.runDue();
    expect(phase()).toBe('published');
    expect(calls.find((c) => c.path.endsWith('/iguser/media')).fields.media_type).toBe('REELS');
    expect(calls.find((c) => c.path.endsWith('/page/photos')).fields.caption).toBe(
      '전시회를 소개합니다.',
    );
  } finally {
    await reviewer.close();
    app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});
