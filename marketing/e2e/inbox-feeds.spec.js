import { test, expect } from '@playwright/test';
import { inboxFixture } from './fixtures/inbox-feeds.js';

test('a team member authorizes X DM, manually refreshes conversations and mentions, and replies to each through the inbox', async ({
  page,
}) => {
  const f = await inboxFixture();
  try {
    const [name, value] = f.owner.cookie.split('=');
    await page.context().addCookies([{ name, value, url: f.url }]);
    await page.route('https://x.com/i/oauth2/authorize**', async (route) => {
      const q = new URL(route.request().url()).searchParams;
      expect(q.get('scope').split(' ')).toContain('dm.write');
      await route.fulfill({
        status: 302,
        headers: { Location: f.url + '/oauth/x/callback?code=mock&state=' + q.get('state') },
      });
    });
    await page.goto(f.url + '/#inbox');
    await page.getByRole('button', { name: 'X DM 연결', exact: true }).click();
    await page.getByRole('button', { name: 'X DM 새로고침' }).click();
    await expect(page.getByRole('status').filter({ hasText: '새 DM 3건' })).toBeVisible();
    const row = page.getByRole('button', { name: /주말에도 여나요/ });
    await row.click();
    await expect(page.getByText('매장 문의', { exact: true })).toBeVisible();
    await page.getByLabel('DM 답장', { exact: true }).fill('네, 토요일도 엽니다.');
    await page.getByRole('button', { name: 'DM 답장 보내기' }).click();
    await expect(page.getByText('네, 토요일도 엽니다.', { exact: true })).toBeVisible();
    await page.getByLabel('처리 상태').selectOption('unanswered');
    await expect(row).toHaveCount(0);
    await page.getByRole('button', { name: 'X 멘션 새로고침' }).click();
    await page.getByRole('button', { name: /공개 멘션/ }).click();
    await page.getByLabel('답글', { exact: true }).fill('언급 감사합니다.');
    await page.getByRole('button', { name: '채널에 답글 보내기' }).click();
    await expect(page.getByText('언급 감사합니다.', { exact: true })).toBeVisible();
    expect(f.state.sends).toEqual([
      { path: '/2/dm_conversations/10-30/messages', payload: { text: '네, 토요일도 엽니다.' } },
      {
        path: '/2/tweets',
        payload: { text: '언급 감사합니다.', reply: { in_reply_to_tweet_id: '200' } },
      },
    ]);
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
      true,
    );
  } finally {
    await f.close();
  }
});

test('a signed Instagram mention is read-only and a Threads mention can be answered from the same filter', async ({
  page,
}) => {
  const f = await inboxFixture();
  try {
    const [name, value] = f.owner.cookie.split('=');
    await page.context().addCookies([{ name, value, url: f.url }]);
    await f.owner.call('/api/inbox/sync', { enabled: true }, f.owner.ws);
    await f.owner.call('/api/engagement/accounts/account-ig', { enabled: true }, f.owner.ws);
    expect((await f.hook()).status).toBe(200);
    for (let i = 0; i < 3; i++) await f.app.runInboxQueue();
    await page.goto(f.url + '/#inbox');
    await page.getByLabel('대화 종류').selectOption('mention');
    await page.getByRole('button', { name: /@studio 캡션/ }).click();
    await expect(page.getByText('Instagram에서 원본 멘션을 확인하고 답장하세요.')).toBeVisible();
    await expect(page.getByRole('button', { name: '채널에 답글 보내기' })).toHaveCount(0);
    await page.getByLabel('채널', { exact: true }).selectOption('threads');
    await page.getByRole('button', { name: /Threads에서 언급했어요/ }).click();
    await page.getByLabel('답글', { exact: true }).fill('감사합니다');
    await page.getByRole('button', { name: '채널에 답글 보내기' }).click();
    await expect(page.getByText('감사합니다', { exact: true })).toBeVisible();
    expect(f.state.sends[0].payload.reply_to_id).toBe('300');
  } finally {
    await f.close();
  }
});
