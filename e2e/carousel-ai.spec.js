import { test, expect } from '@playwright/test';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.js';

const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAACXBIWXMAAAABAAAAAQBPJcTWAAAAEElEQVR4nGP8w4AALAxEcQAz1AEKG5dMywAAAABJRU5ErkJggg==';
test('a reference uploaded in the editor produces a reusable template and an editable card with a saved AI image', async ({
  page,
}) => {
  const dir = await mkdtemp(join(tmpdir(), 'carousel-ai-web-'));
  const calls = [];
  const app = createApp({
    dataDir: dir,
    origin: 'http://127.0.0.1:0',
    env: {
      AI_BASE_URL: 'https://studio-ai.example/v1',
      AI_API_KEY: 'fixture',
      AI_IMAGE_MODEL: 'paint',
      AI_VISION_MODEL: 'vision',
    },
    request: async (url, opts) => {
      calls.push({ url, opts });
      if (url.endsWith('/chat/completions'))
        return Response.json({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  name: '짙은 녹색',
                  background: '#114423',
                  foreground: '#eeeeee',
                  accent: '#ee2345',
                  align: 'center',
                  photoPosition: 'bottom',
                  font: 'serif',
                  format: 'tall',
                }),
              },
            },
          ],
        });
      if (url.endsWith('/images/edits')) return Response.json({ data: [{ b64_json: png }] });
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
          data: {
            name: '사진 편집자',
            email: 'visual@example.test',
            password: 'fixture-edit-workspace',
          },
        })
      ).ok(),
    ).toBeTruthy();
    await page.goto(url + '/#carousels');
    await page.locator('[data-source]').fill('전시회\n초대합니다.\n\n다음 주\n21일부터');
    await page.getByRole('button', { name: '원문으로 시작' }).click();
    await page.getByText('AI 이미지와 참고 템플릿', { exact: true }).click();
    await expect(page.locator('[data-ai-image-provider]')).toContainText('studio-ai.example');
    await page.locator('[data-local-reference]').setInputFiles({
      name: 'reference.png',
      mimeType: 'image/png',
      buffer: Buffer.from(png, 'base64'),
    });
    await expect(page.getByRole('button', { name: '참고 스타일 추출해 템플릿 저장' })).toBeEnabled();
    await page.getByRole('button', { name: '참고 스타일 추출해 템플릿 저장' }).click();
    await expect(page.locator('[data-ai-status]')).toContainText('템플릿을 저장');
    await expect(page.locator('[data-swatches]')).toContainText('#114423');
    await page.getByRole('button', { name: '전체 장에 템플릿 적용' }).click();
    await expect(page.locator('[data-design=align]')).toHaveValue('center');
    await expect(page.locator('[data-design=photoPosition]')).toHaveValue('bottom');
    await page.getByText('AI 이미지와 참고 템플릿', { exact: true }).click();
    await page
      .getByRole('combobox', { name: '참고 이미지', exact: true })
      .selectOption({ label: 'reference.png' });
    await page.getByLabel('현재 장에 만들 이미지').fill('꽃 모형 전시');
    await page.getByRole('button', { name: '현재 장 이미지 생성' }).click();
    await expect(page.getByRole('button', { name: '사진 제거' })).toBeVisible();
    await page.getByRole('button', { name: '저장', exact: true }).click();
    await expect(page.locator('[data-status]')).toHaveText('저장됨');
    await page.reload();
    await page.locator('[data-record]').first().click();
    await expect(page.locator('[data-design=align]')).toHaveValue('center');
    await expect(page.getByRole('button', { name: '사진 제거' })).toBeVisible();
    await page.getByRole('button', { name: '2장', exact: true }).click();
    await expect(page.getByRole('button', { name: '사진 제거' })).toHaveCount(0);
    expect(
      app.db
        .prepare('SELECT name FROM media ORDER BY rowid')
        .all()
        .map((r) => r.name),
    ).toEqual(['reference.png', 'AI 카드 이미지 - 꽃 모형 전시.png']);
    expect(calls.map((c) => new URL(c.url).pathname)).toEqual([
      '/v1/chat/completions',
      '/v1/images/edits',
    ]);
  } finally {
    app.server.closeAllConnections();
    await new Promise((done) => app.server.close(done));
    app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
