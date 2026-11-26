import { test, expect } from '@playwright/test';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createApp } from '../server/app.js';

test('author and approver preview separate X attachments, then publish the photo and reply video', async ({
  page,
  browser,
}) => {
  const dir = await mkdtemp(join(tmpdir(), 'x-studio-'));
  const reviewer = await browser.newContext();
  const files = new Map(),
    tweets = [];
  const request = async (raw, opts) => {
    const u = new URL(raw),
      p = u.pathname;
    expect(u.origin).toBe('https://api.x.com');
    if (p.endsWith('/oauth2/token'))
      return Response.json({
        access_token: 'fixture',
        scope: 'users.read tweet.write tweet.read media.write',
      });
    if (p.endsWith('/users/me')) return Response.json({ data: { id: '100', username: '편집팀' } });
    expect(opts.headers.Authorization).toBe('Bearer fixture');
    if (p.endsWith('/initialize')) {
      const id = String(1000 + files.size);
      files.set(id, { meta: JSON.parse(opts.body), chunks: [] });
      return Response.json({ data: { id, expires_after_secs: 3600 } });
    }
    const id = p.split('/')[4];
    if (p.endsWith('/append')) {
      const form = await new Request(raw, opts).formData();
      files.get(id).chunks.push(Buffer.from(await form.get('media').arrayBuffer()));
      return new Response(null, { status: 204 });
    }
    if (p.endsWith('/finalize')) {
      const pending = files.get(id).meta.media_type === 'video/mp4';
      return Response.json({
        data: { id, ...(pending ? { processing_info: { state: 'pending', check_after_secs: 2 } } : {}) },
      });
    }
    if (p.endsWith('/upload'))
      return Response.json({
        data: { id: u.searchParams.get('media_id'), processing_info: { state: 'succeeded' } },
      });
    expect(p).toBe('/2/tweets');
    tweets.push(JSON.parse(opts.body));
    return Response.json({ data: { id: String(500 + tweets.length) } });
  };
  const app = createApp({
    dataDir: dir,
    origin: 'http://127.0.0.1:0',
    env: { X_CLIENT_ID: 'fixture', X_CLIENT_SECRET: 'fixture' },
    request,
  });
  try {
    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    const url = 'http://127.0.0.1:' + app.server.address().port;
    async function register(client, name) {
      const res = await client.request.post(url + '/api/register', {
        data: { name, email: name + '@test.local', password: 'fixture-1234567' },
      });
      expect(res.ok()).toBeTruthy();
      return (await client.request.get(url + '/api/session')).json();
    }
    const author = await register(page, 'author'),
      approver = await register(reviewer, 'reviewer');
    const ws = author.workspaces[0].id;
    app.db.prepare("INSERT INTO members VALUES(?,?,'member')").run(ws, approver.user.id);
    const rule = await page.request.patch(url + '/api/approvals/settings', {
      data: { mode: 'one', approvers: [approver.user.id], version: 0 },
    });
    expect(rule.ok()).toBeTruthy();
    await page.route('https://x.com/i/oauth2/authorize?**', async (route) => {
      const grant = new URL(route.request().url());
      expect(grant.searchParams.get('scope').split(' ')).toContain('media.write');
      await route.fulfill({
        status: 302,
        headers: {
          location: url + '/oauth/x/callback?code=ok&state=' + grant.searchParams.get('state'),
        },
      });
    });
    await page.goto(url + '/#accounts');
    await page
      .locator('.record')
      .filter({ has: page.getByText('X', { exact: true }) })
      .getByRole('button', { name: '계정 연결' })
      .click();
    await expect(page.getByText('편집팀', { exact: true })).toBeVisible();
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/WZkAAAAASUVORK5CYII=',
      'base64',
    );
    const videoPath = join(dir, 'clip.mp4');
    execFileSync('ffmpeg', [
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=blue:size=96x96:rate=24',
      '-t',
      '1',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      videoPath,
    ]);
    const mp4 = await readFile(videoPath);
    for (const [name, mime, data] of [
      ['cover.png', 'image/png', png],
      ['clip.mp4', 'video/mp4', mp4],
    ]) {
      expect(
        (
          await page.request.post(url + '/api/media', {
            data,
            headers: { 'Content-Type': mime, 'X-File-Name': name },
          })
        ).ok(),
      ).toBeTruthy();
    }
    await page.locator('nav a[href="#studio"]').click();
    await page.getByRole('button', { name: 'X · 편집팀', exact: true }).click();
    await page.getByLabel('라이브러리에서 첨부').selectOption({ label: 'cover.png' });
    await page.getByRole('button', { name: '이어 쓸 글 추가' }).click();
    await page.getByLabel('2번째 글', { exact: true }).fill('영상 공개');
    await page.getByText('이 글의 미디어 0개', { exact: true }).click();
    await page.getByLabel('라이브러리에서 첨부').nth(1).selectOption({ label: 'clip.mp4' });
    const previews = page.locator('.post-preview-card');
    await expect(previews.nth(0).getByRole('link', { name: 'cover.png' })).toBeVisible();
    await expect(previews.nth(1).getByRole('link', { name: 'clip.mp4' })).toBeVisible();
    await page.getByRole('button', { name: '지금 발행', exact: true }).click();
    await expect(page.getByRole('heading', { name: '게시물', exact: true })).toBeVisible();
    expect(await app.runDue()).toBe(false);
    const review = await reviewer.newPage();
    await review.goto(url + '/#approvals');
    await review.getByLabel('워크스페이스 선택').selectOption(ws);
    await expect(review.getByRole('link', { name: 'image · 첨부 파일 열기' })).toBeVisible();
    await expect(review.getByRole('link', { name: 'video · 첨부 파일 열기' })).toBeVisible();
    const approved = review.waitForResponse(
      (r) => r.url().endsWith('/decision') && r.request().method() === 'POST',
    );
    await review.getByRole('button', { name: '승인하고 지금 발행' }).click();
    expect((await approved).ok()).toBeTruthy();
    expect(await app.runDue()).toBe(true);
    expect(tweets).toEqual([{ media: { media_ids: ['1000'] } }]);
    await expect
      .poll(async () => {
        await app.runDue();
        return tweets.length;
      })
      .toBe(2);
    expect(tweets[1]).toEqual({
      text: '영상 공개',
      media: { media_ids: ['1001'] },
      reply: { in_reply_to_tweet_id: '501' },
    });
    expect(Buffer.concat(files.get('1000').chunks)).toEqual(png);
    expect(Buffer.concat(files.get('1001').chunks)).toEqual(mp4);
    await page.locator('nav a[href="#accounts"]').click();
    await expect(page.getByText(/발행 완료.*501/)).toBeVisible();
  } finally {
    await reviewer.close();
    app.server.closeAllConnections();
    await new Promise((done) => app.server.close(done));
    app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
