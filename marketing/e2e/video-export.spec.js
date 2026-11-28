import { test, expect } from '@playwright/test';
import { execFileSync, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.js';

test('edit a video and download the selected Chinese platform package and timed SRT', async ({
  page,
}) => {
  test.skip(
    ['ffmpeg', 'ffprobe', 'unzip'].some(
      (bin) => spawnSync(bin, [bin === 'unzip' ? '-v' : '-version'], { stdio: 'ignore' }).status !== 0,
    ),
  );
  const dir = await mkdtemp(join(tmpdir(), 'video-export-browser-'));
  const app = createApp({ dataDir: dir, env: {}, origin: 'http://127.0.0.1:0' });
  try {
    const input = join(dir, 'interview.mp4');
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=green:s=64x48:r=30:d=2',
      '-c:v',
      'libx264',
      input,
    ]);
    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    const url = 'http://127.0.0.1:' + app.server.address().port;
    await page.request.post(url + '/api/register', {
      data: { name: '영상 편집자', email: 'movies@example.test', password: 'local-movies-password' },
    });
    await page.goto(url + '/#videos');
    await page.getByLabel('영상 업로드').setInputFiles(input);
    await expect(page.getByLabel('클립 이름')).toHaveValue('interview 클립');
    await page.getByLabel('클립 이름').fill('서울 인터뷰');
    await page.locator('[name=start]').fill('0');
    await page.locator('[name=end]').fill('1.5');
    await page.getByLabel('SRT 또는 VTT 파일').setInputFiles({
      name: 'text.srt',
      mimeType: 'application/x-subrip',
      buffer: Buffer.from('1\n00:00:00,100 --> 00:00:01,300\n인터뷰 원문\n'),
    });
    await page.getByRole('button', { name: 'MP4 만들기' }).click();
    await expect(page.locator('[data-message]')).toContainText('대기열');
    expect(await app.runVideoQueue()).toBe(true);
    await page.getByRole('button', { name: '영상 내보내기' }).click();
    const dialog = page.getByRole('dialog', { name: '영상 내보내기' });
    await dialog.getByLabel('게시 제목').fill('首尔访谈');
    await dialog.getByLabel('게시 본문').fill('见面聊聊');
    await dialog.getByLabel('표지 시각 (초)').fill('0.5');
    const resultId = app.db.prepare('SELECT result_id FROM video_clips').get().result_id;
    const workspace = app.db.prepare('SELECT id FROM workspaces').get().id;
    expect(
      (
        await page.request.post(url + '/api/videos/exports/' + resultId, {
          headers: { 'X-Workspace-Id': workspace },
          data: { platform: 'bilibili', coverSecond: 99 },
        })
      ).status(),
    ).toBe(400);
    const other = await page.request.post(url + '/api/workspaces', { data: { name: '다른 팀' } });
    expect(other.ok()).toBe(true);
    expect(
      (
        await page.request.get(url + '/api/videos/exports/' + resultId + '/subtitles', {
          headers: { 'X-Workspace-Id': (await other.json()).id },
        })
      ).status(),
    ).toBe(404);
    for (const platform of ['bilibili', 'douyin', 'xiaohongshu']) {
      await dialog.getByLabel('게시 채널').selectOption(platform);
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        dialog.getByRole('button', { name: '채널용 ZIP 다운로드' }).click(),
      ]);
      expect(download.suggestedFilename()).toBe('서울 인터뷰-' + platform + '.zip');
      const zip = await download.path();
      const entry = (name) => execFileSync('unzip', ['-p', zip, name], { maxBuffer: 10 * 1024 ** 2 });
      expect(entry('cover.jpg').subarray(0, 2).toString('hex')).toBe('ffd8');
      expect(entry('video.mp4').equals(await readFile(join(dir, 'media', resultId)))).toBe(true);
      expect(entry('copy.txt').toString()).toContain('首尔访谈');
      expect(entry('subtitles.srt').toString()).toContain('인터뷰 원문');
      expect(entry('checklist.txt').toString()).toContain(platform + '.com');
    }
    const [srt] = await Promise.all([
      page.waitForEvent('download'),
      dialog.getByRole('button', { name: '자막 파일만 받기 (SRT)' }).click(),
    ]);
    expect(srt.suggestedFilename()).toBe('서울 인터뷰.srt');
    expect(await readFile(await srt.path(), 'utf8')).toContain('00:00:00,100 --> 00:00:01,300');
  } finally {
    app.server.closeAllConnections();
    await new Promise((resolve) => app.server.close(resolve));
    app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
