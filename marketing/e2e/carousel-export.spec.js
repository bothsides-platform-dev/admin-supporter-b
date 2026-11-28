import { test, expect } from '@playwright/test';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createApp } from '../server/app.js';

test('downloads the China channel artwork and a playable MP4 from the carousel editor', async ({
  page,
}) => {
  test.skip(
    spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status !== 0,
    'FFmpeg is required for an actual MP4',
  );
  const dir = await mkdtemp(join(tmpdir(), 'carousel-browser-'));
  const app = createApp({ dataDir: dir, env: {}, origin: 'http://127.0.0.1:0' });
  try {
    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    const url = 'http://127.0.0.1:' + app.server.address().port;
    expect(
      (
        await page.request.post(url + '/api/register', {
          data: { name: '편집자', email: 'cards@example.test', password: 'secure-cards-fixture' },
        })
      ).ok(),
    ).toBeTruthy();
    await page.goto(url + '/#carousels');
    await page.locator('[data-source]').fill('서울 전시\n전시 일정 안내\n\n작가 소개\n작가와의 대화');
    await page.getByRole('button', { name: '원문으로 시작' }).click();
    await page.locator('[data-design=format]').selectOption('story');
    await page.getByText('채널별 ZIP과 슬라이드 영상', { exact: true }).click();
    await page.getByRole('combobox', { name: '채널', exact: true }).selectOption('xiaohongshu');
    await page.locator('[data-copy=title]').fill('去看展');
    await page.locator('[data-copy=caption]').fill('一起去看展览吧。');
    await page.locator('[data-copy=tags]').fill('#艺术');
    await page.getByRole('combobox', { name: '표지', exact: true }).selectOption('1');
    await expect(page.getByLabel('3:4로 재배치해 받기')).toBeChecked();
    async function download(button) {
      const [file] = await Promise.all([page.waitForEvent('download'), button.click()]);
      expect(await file.failure()).toBeNull();
      return { bytes: await readFile(await file.path()), name: file.suggestedFilename() };
    }
    const zip = await download(page.getByRole('button', { name: '채널용 ZIP 받기' }));
    expect(zip.name).toBe('서울 전시-xiaohongshu.zip');
    const files = {};
    for (let i = 0; zip.bytes.readUInt32LE(i) === 0x04034b50; ) {
      const length = zip.bytes.readUInt32LE(i + 18),
        start = i + 30 + zip.bytes.readUInt16LE(i + 26);
      files[zip.bytes.toString('utf8', i + 30, start)] = zip.bytes.subarray(start, start + length);
      i = start + length;
    }
    expect(files['02.jpg'].equals(files['cover.jpg'])).toBeTruthy();
    expect(files['copy.txt'].toString()).toContain('一起去看展览吧。');
    const dimensions = await page.evaluate(async (base64) => {
      const image = await createImageBitmap(
        new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], { type: 'image/jpeg' }),
      );
      return [image.width, image.height];
    }, files['01.jpg'].toString('base64'));
    expect(dimensions).toEqual([1080, 1440]);
    expect(await page.locator('[data-design=format]').inputValue()).toBe('story');
    await page.getByRole('combobox', { name: '채널', exact: true }).selectOption('douyin');
    expect((await download(page.getByRole('button', { name: '채널용 ZIP 받기' }))).name).toBe(
      '서울 전시-douyin.zip',
    );
    await page.getByRole('combobox', { name: '채널', exact: true }).selectOption('xiaohongshu');
    await expect(page.locator('[data-copy=title]')).toHaveValue('去看展');
    await page.getByLabel('장 길이').selectOption('1');
    await page.getByLabel('장 넘김').selectOption('fade');
    const video = await download(page.getByRole('button', { name: '슬라이드 MP4 만들기' }));
    expect(video.name).toBe('서울 전시.mp4');
    expect(video.bytes.toString('ascii', 4, 8)).toBe('ftyp');
    await expect(page.locator('[data-render]')).toContainText('완성');
    await page.locator('nav a[href="#media"]').click();
    await expect(page.getByText('서울 전시.mp4', { exact: true })).toBeVisible();
  } finally {
    app.server.closeAllConnections();
    await new Promise((done) => app.server.close(done));
    app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
