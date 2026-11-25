import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.js';

const focused = (page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    return [el.dataset.key || el.dataset.field || el.name, el.selectionStart, el.selectionEnd];
  });

test('card, scene and clip editors warn about banned words and jump to them', async ({ page }) => {
  const dir = await mkdtemp(join(tmpdir(), 'banned-editors-web-'));
  const app = createApp({
    dataDir: dir,
    origin: 'http://127.0.0.1:0',
    env: {},
    request: async () => {
      throw Error('No external request is expected');
    },
  });
  try {
    await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
    const url = 'http://127.0.0.1:' + app.server.address().port;
    expect(
      (
        await page.request.post(url + '/api/register', {
          data: { name: 'editor', email: 'editor@local.test', password: 'fixture-112233' },
        })
      ).ok(),
    ).toBeTruthy();
    const ws = (await (await page.request.get(url + '/api/session')).json()).workspaces[0].id;
    expect(
      (
        await page.request.put(url + '/api/personas/settings', {
          headers: { 'x-workspace-id': ws },
          data: { version: 0, terms: ['최저가', '업계 1위'], locales: [] },
        })
      ).ok(),
    ).toBeTruthy();

    // Card news: each card's text is checked, and a line opens that card with the term selected.
    await page.goto(url + '/#carousels');
    await page.locator('[data-source]').fill('첫 장\n반갑습니다\n\n둘째 장\n오늘만 최저가');
    await page.getByRole('button', { name: '원문으로 시작' }).click();
    const cards = page.locator('[data-banned]');
    await expect(cards).toContainText('금칙어 1곳');
    await expect(page.getByRole('button', { name: '1장', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: '2장 본문 · 최저가 — 오늘만 최저가' }).click();
    await expect(page.getByRole('button', { name: '2장', exact: true })).toHaveAttribute('aria-pressed', 'true');
    expect(await focused(page)).toEqual(['body', 4, 7]);
    await page.locator('[data-key="heading"]').fill('업계1위 소식');
    await expect(cards).toContainText('금칙어 2곳');
    await page.locator('[data-key="body"]').fill('오늘만 할인');
    await page.locator('[data-key="heading"]').fill('둘째 장');
    await expect(cards).toBeHidden();

    // Scene editor: on-screen text and narration of every scene.
    await page.goto(url + '/#videos');
    await page.getByRole('button', { name: '대본으로 영상 만들기' }).click();
    const scenes = page.locator('[data-scene-view] [data-banned]');
    await page.locator('[data-field=text]').fill('최저가 안내');
    await page.getByRole('button', { name: '장면 추가' }).click();
    await page.locator('[data-field=script]').fill('저희는 업계 1위입니다');
    await expect(scenes).toContainText('금칙어 2곳');
    await page.getByRole('button', { name: '장면 1 화면 문구 · 최저가 — 최저가 안내' }).click();
    await expect(page.getByRole('button', { name: /^1장면/ })).toHaveAttribute('aria-pressed', 'true');
    expect(await focused(page)).toEqual(['text', 0, 3]);
    await page.getByRole('button', { name: '장면 2 내레이션 · 업계 1위 — 저희는 업계 1위입니다' }).click();
    expect(await focused(page)).toEqual(['script', 4, 9]);

    // Clips: the name and the subtitles shown inside the clip window.
    await page.getByRole('button', { name: '롱폼에서 클립 만들기' }).click();
    const clip = page.locator('.vc-options [data-banned]');
    await page.getByLabel('클립 이름').fill('최저가 하이라이트');
    await expect(clip).toContainText('클립 이름 · 최저가 — 최저가 하이라이트');
    await page.locator('input[name=subtitles]').setInputFiles({
      name: 'talk.srt',
      mimeType: 'application/x-subrip',
      buffer: Buffer.from(
        '1\n00:00:05,000 --> 00:00:07,000\n업계1위 서비스\n\n2\n00:01:30,000 --> 00:01:32,000\n최저가 마감\n',
      ),
    });
    await expect(clip).toContainText('금칙어 2곳');
    await expect(clip).toContainText('자막 0:05 · 업계 1위 — 업계1위 서비스');
    await expect(clip).not.toContainText('최저가 마감');
    await page.getByLabel('클립 이름').fill('하이라이트');
    await expect(clip).toContainText('금칙어 1곳');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  } finally {
    app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
