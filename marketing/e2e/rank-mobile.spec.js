import { test, expect } from '@playwright/test';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createApp } from '../server/app.js';

test('rank manager downloads a dated mobile screenshot and ZIP with the original image', async ({
  page,
}) => {
  const dir = await mkdtemp(join(tmpdir(), 'rank-proof-ui-')),
    remote = randomUUID(),
    image = await readFile(new URL('../public/icon-192.png', import.meta.url));
  const app = createApp({
    dataDir: dir,
    env: { DATAFORSEO_LOGIN: 'fixture', DATAFORSEO_PASSWORD: 'fixture' },
    origin: 'http://127.0.0.1:0',
    request: async (raw) => {
      const { pathname } = new URL(raw);
      if (pathname.startsWith('/cdn/s/')) return new Response(image);
      const reply = (data) => Response.json({ status_code: 20000, tasks: [{ id: remote, ...data }] });
      if (pathname.endsWith('task_post/')) return reply({ status_code: 20100 });
      if (pathname.endsWith(remote))
        return reply({
          status_code: 20000,
          result: [
            {
              items_count: 1,
              items: [
                {
                  type: 'paid',
                  page: 1,
                  rank_absolute: 1,
                  url: 'https://blog.naver.com/shows/123',
                  title: '전시 일정',
                },
              ],
            },
          ],
        });
      if (pathname.endsWith('/screenshot'))
        return reply({
          status_code: 20000,
          result: [{ items: [{ image: 'https://api.dataforseo.com/cdn/s/shot' }] }],
        });
      throw Error('Unexpected provider request');
    },
  });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  try {
    const origin = 'http://127.0.0.1:' + app.server.address().port;
    expect(
      (
        await page.request.post(origin + '/api/register', {
          data: { name: '미술팀', email: 'rank@test.example', password: 'fixture-password' },
        })
      ).ok(),
    ).toBeTruthy();
    await page.goto(origin + '/#ranks');
    await page.getByRole('button', { name: '키워드 추가', exact: true }).click();
    await page.getByLabel('키워드', { exact: true }).fill('사진 전시');
    await page.getByLabel('대상 링크').fill('https://m.blog.naver.com/shows/123');
    await page.getByRole('button', { name: '저장', exact: true }).click();
    await expect(page.getByRole('button', { name: '날짜별 순위' })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: '상세 관리' }).click();
    page.once('dialog', (d) => d.accept());
    await page.getByRole('button', { name: '캡처 켜기' }).click();
    await expect(page.getByRole('button', { name: '캡처 끄기' })).toBeVisible();
    await page.getByRole('button', { name: '다시 측정' }).click();
    await expect(page.getByText('측정 중', { exact: true })).toBeVisible();
    await app.runRankMobile();
    app.db.exec('UPDATE rank_mobile SET next_at=0');
    await app.runRankMobile();
    await app.runRankMobile();
    await page.getByRole('button', { name: '새로고침', exact: true }).click();
    await expect(page.getByText('첫 페이지 노출 · 광고 1위', { exact: false })).toBeVisible();
    await page.getByRole('button', { name: '날짜별 순위' }).click();
    const daily = page.locator('table.rk-daily');
    await expect(daily.getByRole('columnheader', { name: '오늘' })).toBeVisible();
    // Without the search API the blog's general rank stays unmeasured; the ad tab shows today's mobile rank.
    await expect(daily.locator('td.rk-today')).toHaveText('–');
    await page.getByRole('button', { name: '광고 순위' }).click();
    await expect(daily.locator('td.rk-today')).toHaveText('1');
    await page.getByRole('button', { name: '상세 관리' }).click();
    await page.getByRole('button', { name: '모바일 이력' }).click();
    const panel = page
      .locator('.rk-panel')
      .filter({ has: page.getByRole('heading', { name: '사진 전시 모바일 이력' }) });
    const shot = page.waitForEvent('download');
    await panel.getByRole('link', { name: '캡처 저장' }).click();
    const png = await shot;
    expect(png.suggestedFilename()).toMatch(/^123_.*\.png$/u);
    expect(await readFile(await png.path())).toEqual(image);
    await page.getByRole('button', { name: '내보내기', exact: true }).click();
    const file = page.waitForEvent('download');
    await page.getByRole('button', { name: '캡처 ZIP 다운로드' }).click();
    const download = await file,
      bytes = await readFile(await download.path());
    expect(download.suggestedFilename()).toMatch(/\.zip$/);
    expect(bytes.subarray(0, 2).toString()).toBe('PK');
    expect(bytes.includes(image)).toBeTruthy();
  } finally {
    app.server.closeAllConnections();
    await new Promise((done) => app.server.close(done));
    app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
