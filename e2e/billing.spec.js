import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.js';

test('an organization owner starts a card-free trial and saves their billing profile in the browser', async ({
  page,
}) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'billing-browser-'));
  const app = createApp({
    dataDir,
    origin: 'http://127.0.0.1:0',
    env: { BILLING_MODE: 'managed', BILLING_TRIAL_CREDITS: '25' },
  });
  try {
    await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + app.server.address().port;
    expect(
      (
        await page.request.post(origin + '/api/register', {
          data: { name: '편집팀', email: 'owner@example.test', password: 'test password 1234' },
        })
      ).ok(),
    ).toBeTruthy();
    await page.goto(origin);
    await page.getByRole('link', { name: /요금제와 크레딧/ }).click();
    await expect(page.getByRole('heading', { name: '구독과 크레딧' })).toBeVisible();
    await page.getByLabel('체험할 플랜').selectOption('pro');
    page.once('dialog', (d) => d.accept());
    await page.getByRole('button', { name: '이 조직에서 체험 시작' }).click();
    await expect(page.getByRole('heading', { name: '편집팀의 조직 · Pro' })).toBeVisible();
    await expect(page.getByText('이번 기간 25', { exact: false })).toBeVisible();
    await page.getByLabel('회사명').fill('콘텐츠 편집실');
    await page.getByLabel('청구 이메일').fill('finance@example.test');
    await page.getByRole('button', { name: '청구 정보 저장' }).click();
    await expect(page.getByText('청구 정보를 저장했습니다.')).toBeVisible();
    await page.reload();
    await expect(page.getByLabel('회사명')).toHaveValue('콘텐츠 편집실');
    await expect(page.getByRole('button', { name: '이 조직에서 체험 시작' })).toHaveCount(0);
  } finally {
    await new Promise((resolve) => app.server.close(resolve));
    app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});
