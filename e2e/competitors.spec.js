import { test, expect } from '@playwright/test';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.js';
import { seal } from '../server/social.js';
import ExcelJS from 'exceljs';

test('a workspace searches a public competitor, tags it, compares and exports posts, and opens a brand draft', async ({
  page,
}) => {
  const dir = await mkdtemp(join(tmpdir(), 'competitors-ui-'));
  const app = createApp({
    dataDir: dir,
    origin: 'http://127.0.0.1:0',
    env: { COMPETITOR_THREADS: '1' },
    request: async (url, opts) => {
      expect(opts.headers.Authorization).toBe('Bearer fixture-access');
      if (url.pathname.endsWith('profile_lookup'))
        return Response.json({
          username: 'gallery',
          name: '갤러리',
          follower_count: 240,
          reposts_count: 6,
          likes_count: 21,
        });
      if (url.pathname.endsWith('profile_posts'))
        return Response.json({
          data: [
            {
              id: 'public1',
              username: 'gallery',
              text: '이번 전시는 새로운 색을 탐구합니다.',
              timestamp: new Date().toISOString(),
              media_type: 'TEXT_POST',
              permalink: 'https://www.threads.com/@gallery/post/abc',
            },
          ],
        });
      throw Error('Unexpected provider route');
    },
  });
  try {
    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    const url = 'http://127.0.0.1:' + app.server.address().port;
    expect(
      (
        await page.request.post(url + '/api/register', {
          data: { name: '편집팀', email: 'compare@example.test', password: 'workspace-compare-fixture' },
        })
      ).ok(),
    ).toBeTruthy();
    const session = await (await page.request.get(url + '/api/session')).json(),
      ws = session.workspaces[0].id;
    const credentials = seal(
      { access: 'fixture-access', expires: Date.now() + 30 * 86400000 },
      await readFile(join(dir, 'credential.key')),
    );
    app.db
      .prepare('INSERT INTO social_accounts VALUES(?,?,?,?,?,?)')
      .run('source', ws, 'threads', 'self', '전시 계정', credentials);
    await page.goto(url + '/#competitors');
    await expect(page.getByRole('heading', { name: '경쟁사 분석' })).toBeVisible();
    await page.getByText('태그 관리', { exact: true }).click();
    await page.getByRole('textbox', { name: '태그 이름' }).fill('시각예술');
    await page.getByRole('button', { name: '태그 만들기' }).click();
    await page.getByText('경쟁 계정 추가', { exact: true }).click();
    await page.getByRole('textbox', { name: '사용자명' }).fill('gallery');
    await page.getByRole('button', { name: '공개 계정 검색' }).click();
    await expect(page.locator('.cp-preview')).toContainText('240');
    await page.locator('.cp-preview').getByRole('checkbox', { name: '시각예술' }).check();
    await page.getByRole('button', { name: '경쟁 계정 등록' }).click();
    await expect(page.locator('.cp-profile')).toContainText('시각예술');
    await expect(page.getByRole('heading', { name: '게시물 비교 · 1' })).toBeVisible();
    await page.getByRole('combobox', { name: '태그 필터' }).selectOption({ label: '시각예술' });
    await page.getByRole('button', { name: '필터 적용' }).click();
    await page.getByRole('button', { name: '그리드 보기' }).click();
    await expect(page.locator('.cp-grid')).toContainText('좋아요 —');
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'XLSX 받기' }).click(),
    ]);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await readFile(await download.path()));
    expect(book.worksheets[0].getCell('G2').value).toBe('이번 전시는 새로운 색을 탐구합니다.');
    await page.getByRole('button', { name: '내 말투로 초안 쓰기' }).click();
    await expect(page).toHaveURL(/#writer$/);
    await expect(page.locator('main textarea').first()).toHaveValue(/이번 전시는 새로운 색/);
  } finally {
    app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
