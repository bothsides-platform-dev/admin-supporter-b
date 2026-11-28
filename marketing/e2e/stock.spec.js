import { test, expect } from '@playwright/test';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { Readable } from 'node:stream';
import { createApp } from '../server/app.js';

test('search stock photos in the media library and export a reopened card with a credited Unsplash photo', async ({
  page,
}) => {
  const dir = await mkdtemp(join(tmpdir(), 'stock-editor-'));
  const image = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAACXBIWXMAAAABAAAAAQBPJcTWAAAAEElEQVR4nGP8w4AALAxEcQAz1AEKG5dMywAAAABJRU5ErkJggg==',
    'base64',
  );
  const tracked = [];
  const app = createApp({
    dataDir: dir,
    env: { PEXELS_API_KEY: 'fixture', UNSPLASH_ACCESS_KEY: 'fixture' },
    origin: 'http://127.0.0.1:0',
    stockDownload: async () => Readable.from([image]),
    request: async (raw) => {
      const u = new URL(raw);
      if (u.hostname === 'api.pexels.com')
        return Response.json({
          photos: [
            {
              id: 33,
              alt: '산림',
              url: 'https://www.pexels.com/photo/33',
              photographer: '사진가',
              photographer_url: 'https://www.pexels.com/@artist',
              src: {
                medium: 'https://images.pexels.com/33-small',
                large2x: 'https://images.pexels.com/33',
              },
            },
          ],
          total_results: 1,
        });
      if (u.pathname === '/search/photos')
        return Response.json({
          results: [
            {
              id: 'card',
              alt_description: '산림',
              urls: {
                small: 'https://images.unsplash.com/card-small?ixid=stock',
                regular: 'https://images.unsplash.com/card?ixid=stock',
              },
              user: { name: '초록', links: { html: 'https://unsplash.com/@green' } },
              links: {
                html: 'https://unsplash.com/photos/card',
                download_location: 'https://api.unsplash.com/photos/card/download?ixid=chosen',
              },
            },
          ],
          total: 1,
        });
      if (u.pathname === '/photos/card/download') {
        tracked.push(u.search);
        return Response.json({});
      }
      throw Error('unexpected route');
    },
  });
  try {
    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    const url = 'http://127.0.0.1:' + app.server.address().port;
    expect(
      (
        await page.request.post(url + '/api/register', {
          data: { name: '디자이너', email: 'stock@test.local', password: 'local-stock-fixture' },
        })
      ).ok(),
    ).toBeTruthy();
    let originalViews = 0;
    await page.route(/^https:\/\/images\.(unsplash|pexels)\.com\//, async (route) => {
      if (route.request().url().includes('/card?ixid')) originalViews++;
      await route.fulfill({
        status: 200,
        headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'image/png' },
        body: image,
      });
    });
    await page.goto(url + '/#media');
    await page.getByText('스톡 사진 검색과 보관함', { exact: true }).click();
    await page.getByLabel('사진 제공사').selectOption('pexels');
    await page.getByLabel('사진 검색어').fill('숲');
    await page.getByRole('button', { name: '사진 검색', exact: true }).click();
    const pex = page
      .locator('.stock-result')
      .filter({ has: page.getByRole('link', { name: '사진가', exact: true }) });
    await expect(pex.getByRole('img')).toBeVisible();
    await pex.getByRole('button', { name: '라이브러리에 저장', exact: true }).click();
    await expect(page.getByText('pexels-33.png', { exact: true })).toBeVisible();
    await page.locator('nav a[href="#carousels"]').click();
    await page.locator('[data-source]').fill('숲 산책\n함께 걷는 날');
    await page.getByRole('button', { name: '원문으로 시작' }).click();
    await page.getByText('스톡 사진 선택', { exact: true }).click();
    await page.getByLabel('사진 제공사').selectOption('unsplash');
    await page.getByLabel('사진 검색어').fill('forest');
    await page.getByRole('button', { name: '사진 검색', exact: true }).click();
    const found = page
      .locator('.stock-result')
      .filter({ has: page.getByRole('link', { name: '초록', exact: true }) });
    await found.getByRole('button', { name: '현재 장에 적용' }).click();
    await expect(
      page.locator('[data-stock-credit]').getByRole('link', { name: '초록' }),
    ).toHaveAttribute('href', /unsplash.com\/@green\?utm_source=/);
    await expect(page.locator('[data-preview] canvas')).toBeVisible();
    await page.getByRole('button', { name: '저장', exact: true }).click();
    await expect(page.locator('[data-status]')).toHaveText('저장됨');
    await page.reload();
    await page.locator('[data-record]').filter({ hasText: '숲 산책' }).click();
    await expect(page.locator('[data-preview] canvas')).toBeVisible();
    const [file] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'PDF', exact: true }).click(),
    ]);
    expect(await file.failure()).toBeNull();
    expect((await readFile(await file.path())).toString('ascii', 0, 4)).toBe('%PDF');
    expect(tracked).toEqual(['?ixid=chosen']);
    expect(originalViews).toBeGreaterThan(0);
  } finally {
    app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
