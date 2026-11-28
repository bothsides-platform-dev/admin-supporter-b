import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.js';

test('affiliate channel visit leads to a referred signup and trial visible in the partner dashboard', async ({
  page,
  browser,
}) => {
  const dir = await mkdtemp(join(tmpdir(), 'aff-browser-')),
    app = createApp({ dataDir: dir, env: { BILLING_MODE: 'managed' }, origin: 'http://127.0.0.1:0' });
  try {
    await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
    const origin = 'http://127.0.0.1:' + app.server.address().port;
    await page.request.post(origin + '/api/register', {
      data: { name: '제휴 운영자', email: 'partner@example.test', password: 'test password 1234' },
    });
    await page.goto(origin + '/#affiliate');
    await page.getByLabel('추천 코드', { exact: true }).fill('Browser24');
    await page.getByLabel('제휴 프로그램 약관과 참여 자격을 확인했습니다.').check();
    await page.getByRole('button', { name: '동의하고 참여하기' }).click();
    await page.getByLabel('채널 이름').fill('소식지');
    await page.getByRole('button', { name: '채널 링크 만들기' }).click();
    const ref = await page.getByText(/\/r\/affiliate\/Browser24\?channel=/).innerText();
    await page.getByLabel('수취인 이름').fill('수취인');
    await page.getByLabel('정산 이메일').fill('payee@example.test');
    await page.getByLabel('거주 국가').fill('대한민국');
    await page.getByRole('button', { name: '정산 정보 저장' }).click();
    const customer = await browser.newContext();
    try {
      const p = await customer.newPage();
      await p.goto(ref);
      await p.getByRole('button', { name: '회원가입' }).click();
      await p.getByLabel('이름', { exact: true }).fill('소개 고객');
      await p.getByLabel('이메일', { exact: true }).fill('newbuyer@example.test');
      await p.getByLabel('비밀번호', { exact: true }).fill('test password 1234');
      await p.getByRole('button', { name: '워크스페이스 만들기' }).click();
      await p.getByLabel('체험할 플랜').selectOption('pro');
      p.once('dialog', (d) => d.accept());
      await p.getByRole('button', { name: '이 조직에서 체험 시작' }).click();
      await expect(p.getByText('소개 고객의 조직 · Pro', { exact: true })).toBeVisible();
    } finally {
      await customer.close();
    }
    await page.reload();
    await expect(page.getByText(/링크 가입 1명 · 체험 시작 1명/)).toBeVisible();
    await expect(page.getByLabel('수취인 이름')).toHaveValue('수취인');
    await expect(page.getByText('newbuyer@example.test')).toHaveCount(0);
  } finally {
    app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
