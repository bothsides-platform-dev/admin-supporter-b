import { test, expect } from '@playwright/test';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.js';

test('select a persona keyword, search public sources and reuse the selected result in a draft', async ({
  page,
}) => {
  const dir = await mkdtemp(join(tmpdir(), 'ideas-search-'));
  const channels = {
    youtube: 'https://www.youtube.com/watch?v=123456789ab',
    reddit: 'https://www.reddit.com/r/design/comments/abc123/design/',
    x: 'https://x.com/author/status/123',
    web: 'https://example.org/story',
  };
  let aiPrompt;
  const app = createApp({
    dataDir: dir,
    origin: 'http://127.0.0.1:0',
    env: { IDEA_SEARCH_BRAVE_KEY: 'test', AI_MODEL: 'test', AI_API_KEY: 'fixture' },
    request: async (raw, opts) => {
      const u = new URL(raw);
      if (u.hostname === 'api.openai.com') {
        aiPrompt = JSON.parse(opts.body).messages;
        return Response.json({
          choices: [{ message: { content: '["전시 공간 접근성","문화 공간 운영"]' } }],
        });
      }
      expect(u.hostname).toBe('api.search.brave.com');
      expect(opts.headers['X-Subscription-Token']).toBe('test');
      expect(u.searchParams.get('freshness')).toBe('pm');
      return Response.json({
        web: {
          results: Object.entries(channels).map(([key, url]) => ({
            url,
            title: key + ' 문화 공간',
            description: '<strong>전시 운영</strong> 사례를 알아보세요.',
          })),
        },
      });
    },
  });
  try {
    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    const url = 'http://127.0.0.1:' + app.server.address().port;
    await page.request.post(url + '/api/register', {
      data: { name: '기획자', email: 'ideas@example.test', password: 'writer-demo-password' },
    });
    const ws = app.db.prepare('SELECT id FROM workspaces').get().id;
    const persona = await page.request.post(url + '/api/personas', {
      headers: { 'X-Workspace-Id': ws },
      data: { name: '문화기획자', voice: '현장 운영 사례 중심' },
    });
    expect(persona.ok()).toBe(true);
    await page.goto(url + '/#ideas');
    await page.getByLabel('검색어를 제안할 페르소나').selectOption({ label: '문화기획자' });
    await page.getByRole('button', { name: 'AI로 검색어 제안' }).click();
    await page.getByRole('button', { name: '전시 공간 접근성' }).click();
    expect(aiPrompt[0].content).toContain('현장 운영 사례 중심');
    for (const key of ['web', 'youtube', 'reddit', 'x']) {
      await page.getByLabel('검색 채널').selectOption(key);
      await page.getByRole('button', { name: '소재 검색', exact: true }).click();
      await expect(page.getByRole('link', { name: '원문 열기' })).toHaveCount(key === 'web' ? 4 : 1);
    }
    await page.getByRole('button', { name: '이 소재 가져오기' }).click();
    await expect(page.getByLabel('제목', { exact: true })).toHaveValue('x 문화 공간');
    await page.getByRole('button', { name: '소재 저장' }).click();
    await page.getByRole('button', { name: '글 초안으로 사용' }).click();
    await expect(page.getByRole('heading', { name: '새 게시물' })).toBeVisible();
    await expect(page.getByRole('textbox', { name: '공통 원고' })).toHaveValue(
      new RegExp('/author/status/123'),
    );
    expect(app.db.prepare('SELECT source FROM ideas').get().source).toContain(channels.x);
  } finally {
    app.server.closeAllConnections();
    await new Promise((done) => app.server.close(done));
    app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('subscribe to a Telegram channel, filter its table and reuse a post', async ({ page }) => {
  const dir = await mkdtemp(join(tmpdir(), 'feed-table-')),
    app = createApp({ dataDir: dir, env: {}, origin: 'http://127.0.0.1:0' });
  try {
    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    const origin = 'http://127.0.0.1:' + app.server.address().port;
    await page.request.post(origin + '/api/register', {
      data: { name: '피드 운영자', email: 'channels@example.test', password: 'feed-owner-password' },
    });
    await page.goto(origin + '/#feeds');
    await page.getByRole('combobox', { name: '플랫폼', exact: true }).selectOption('telegram');
    await page.getByLabel('Telegram 공개 채널', { exact: true }).fill('@TelegramTips');
    await page.getByLabel('소스 이름').fill('공개 채널');
    await page.getByRole('button', { name: '피드 구독' }).click();
    await expect(page.getByText('https://t.me/s/telegramtips')).toBeVisible();
    const { refreshFeed } = await import('../server/feeds.js');
    await refreshFeed(
      { db: app.db },
      app.db.prepare('SELECT * FROM feeds').get(),
      async () =>
        '<div class="tgme_widget_message" data-post="TelegramTips/21"><div class="tgme_widget_message_text">업데이트 소식<br>예약 메시지</div><time datetime="2026-01-01T00:00:00Z"></time></div>',
    );
    await page.reload();
    await page.getByLabel('보기 방식').selectOption('table');
    await page.getByLabel('플랫폼 필터').selectOption('telegram');
    await expect(page.getByRole('table')).toContainText('예약 메시지');
    await page.getByLabel('플랫폼 필터').selectOption('youtube');
    await expect(page.getByRole('table')).toHaveCount(0);
    await page.getByLabel('플랫폼 필터').selectOption('telegram');
    await page.getByRole('button', { name: '초안으로 사용' }).click();
    await expect(page.getByRole('textbox', { name: '공통 원고' })).toHaveValue(
      /t\.me\/telegramtips\/21/,
    );
  } finally {
    app.server.closeAllConnections();
    await new Promise((done) => app.server.close(done));
    app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
