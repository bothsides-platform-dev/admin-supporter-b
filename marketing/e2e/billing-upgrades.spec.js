import { test, expect } from '@playwright/test';
import { upgradeFixture } from './fixtures/billing-upgrades.js';

test('owner reviews the immediate charge, completes authentication and recovers their subscription change', async ({
  page,
}) => {
  const f = await upgradeFixture();
  try {
    f.state.response = 'open';
    const [name, value] = f.actor.cookie.split('=');
    await page.context().addCookies([{ name, value, url: f.origin }]);
    await page.goto(f.origin + '/#billing');
    await expect(page.getByRole('heading', { name: '구독과 크레딧' })).toBeVisible();
    await page.getByRole('combobox', { name: '플랜', exact: true }).selectOption('pro');
    await page.getByLabel('추가 팀원 수').fill('1');
    await page.getByRole('button', { name: '구독 변경 금액 확인' }).click();
    await expect(page.getByRole('heading', { name: '즉시 적용할 변경 견적' })).toBeVisible();
    await expect(page.getByText('다음 결제일', { exact: true })).toBeVisible();
    expect(f.state.charges).toBe(0);
    await page.getByRole('button', { name: /33,500 결제 및 상향 승인/ }).click();
    await expect(page.getByRole('link', { name: /Stripe에서 결제 인증/ })).toHaveAttribute(
      'href',
      'https://invoice.stripe.com/i/fixture',
    );
    await page.reload();
    await expect(page.getByRole('heading', { name: '상향 결제 상태' })).toBeVisible();
    expect((await f.bill()).plan).toBe('creator');
    expect(f.state.charges).toBe(1);
    f.state.pay();
    await page.getByRole('button', { name: '기존 결제 요청 확인' }).click();
    await expect(page.getByRole('heading', { name: 'owner의 조직 · Pro' })).toBeVisible();
    expect((await f.bill()).limits.seats).toBe(4);
    expect(f.state.charges).toBe(1);
  } finally {
    await f.close();
  }
});
