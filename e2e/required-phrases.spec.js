import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.js';

test('brand phrases are placed in new card news and confirmed before download and render', async ({ page }) => {
  const dir = await mkdtemp(join(tmpdir(), 'required-phrases-web-'));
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
          data: { name: 'phrases', email: 'phrases@local.test', password: 'fixture-667788' },
        })
      ).ok(),
    ).toBeTruthy();
    const ws = (await (await page.request.get(url + '/api/session')).json()).workspaces[0].id;
    expect(
      (
        await page.request.put(url + '/api/personas/settings', {
          headers: { 'x-workspace-id': ws },
          data: {
            version: 0,
            terms: [],
            locales: [],
            phrases: [
              { text: '(주)온에어', at: 'cover', languages: [] },
              { text: '문의 1588-0000', at: 'closing', languages: [] },
              { text: '광고 포함', at: 'every', languages: [] },
              { text: '#온에어', at: 'caption', languages: [] },
            ],
          },
        })
      ).ok(),
    ).toBeTruthy();

    // A new deck from text already has the phrases, so nothing is reported.
    await page.goto(url + '/#carousels');
    await page.locator('[data-source]').fill('첫 장\n반갑습니다\n\n둘째 장\n자세한 내용');
    await page.getByRole('button', { name: '원문으로 시작' }).click();
    const phrases = page.locator('[data-phrases]');
    await expect(page.locator('[data-key="body"]')).toHaveValue('반갑습니다\n(주)온에어');
    await expect(page.locator('[data-design="footer"]')).toHaveValue('광고 포함');
    await expect(phrases).toBeHidden();

    // Removing the cover phrase is reported and asked about before anything is downloaded.
    await page.locator('[data-key="body"]').fill('반갑습니다');
    await expect(phrases).toContainText('필수 문구 1개를 확인하세요');
    await page.getByRole('button', { name: '2장', exact: true }).click();
    await page.getByRole('button', { name: '"(주)온에어" · 표지에서 빠졌어요' }).click();
    await expect(page.getByRole('button', { name: '1장', exact: true })).toHaveAttribute('aria-pressed', 'true');
    const dialog = page.getByRole('dialog', { name: '필수 문구를 확인해 주세요' });
    let downloads = 0;
    page.on('download', () => downloads++);
    await page.getByRole('button', { name: 'PNG 묶음 ZIP' }).click();
    await expect(dialog).toContainText('"(주)온에어" · 표지에서 빠졌어요');
    await dialog.getByRole('button', { name: '돌아가서 고치기' }).click();
    await expect(dialog).toHaveCount(0);
    expect(downloads).toBe(0);
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'PNG 묶음 ZIP' }).click();
    await dialog.getByRole('button', { name: '그래도 내려받기' }).click();
    expect((await download).suggestedFilename()).toMatch(/\.zip$/);
    await page.getByRole('button', { name: 'PDF' }).click();
    await expect(dialog.getByRole('button', { name: '그래도 내려받기' })).toBeVisible();
    await dialog.getByRole('button', { name: '돌아가서 고치기' }).click();
    // Making a post asks the same question, and the caption phrase ends the post text.
    await page.getByRole('button', { name: '게시물로 사용' }).click();
    await dialog.getByRole('button', { name: '그래도 게시물 만들기' }).click();
    await expect(page.getByLabel('공통 원고')).toHaveValue('첫 장\n\n#온에어');

    // Scene videos: an empty new edit is missing the cover and closing phrases.
    await page.goto(url + '/#videos');
    await page.getByRole('button', { name: '대본으로 영상 만들기' }).click();
    const scenePhrases = page.locator('[data-scene-view] [data-phrases]');
    await expect(scenePhrases).toContainText('필수 문구 2개를 확인하세요');
    await page.locator('[data-field=text]').fill('(주)온에어 문의 1588-0000');
    await expect(scenePhrases).toBeHidden();
    await page.locator('[data-field=text]').fill('(주)온에어');
    await page.getByRole('button', { name: /세로 MP4 내보내기/ }).click();
    await expect(dialog).toContainText('"문의 1588-0000" · 마무리에서 빠졌어요');
    await dialog.getByRole('button', { name: '돌아가서 고치기' }).click();
    expect(app.db.prepare('SELECT count(*) n FROM video_projects').get().n).toBe(0);
  } finally {
    app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
