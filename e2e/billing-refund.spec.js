import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHmac, randomUUID } from 'node:crypto';
import { createApp } from '../server/app.js';

test('a billing owner sees the refunded top-up, money represented by spent credit and its journal', async ({
  page,
}) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'billing-refund-browser-'));
  const secret = 'whsec_demo_refund';
  const charge = {
    id: 'ch_local',
    status: 'succeeded',
    customer: 'cus_local',
    payment_intent: 'pi_local',
    currency: 'krw',
    amount_captured: 3000,
  };
  const refund = {
    id: 're_local',
    charge: 'ch_local',
    payment_intent: 'pi_local',
    currency: 'krw',
    status: 'succeeded',
    amount: 3000,
    created: Math.floor(Date.now() / 1000),
  };
  const app = createApp({
    dataDir,
    origin: 'http://127.0.0.1:0',
    env: {
      BILLING_MODE: 'managed',
      STRIPE_WEBHOOK_SECRET: secret,
      STRIPE_SECRET_KEY: 'sk_test_offline',
      AI_API_KEY: 'fixture',
      AI_BASE_URL: 'https://ai.fixture/v1',
      AI_MODEL: 'fixture',
    },
    request: async (raw) => {
      const u = new URL(raw);
      if (u.origin === 'https://ai.fixture')
        return Response.json({ choices: [{ message: { content: '작성 완료' } }] });
      expect(u.origin).toBe('https://api.stripe.com');
      if (u.pathname === '/v1/charges/ch_local') return Response.json(charge);
      if (u.pathname === '/v1/refunds') return Response.json({ data: [refund], has_more: false });
      throw Error('unknown offline endpoint');
    },
  });
  try {
    await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
    const url = 'http://127.0.0.1:' + app.server.address().port;
    async function hook(type, object) {
      const body = JSON.stringify({
        id: 'evt_' + randomUUID().replaceAll('-', ''),
        type,
        livemode: false,
        data: { object },
      });
      const now = Math.floor(Date.now() / 1000),
        sig = createHmac('sha256', secret)
          .update(now + '.' + body)
          .digest('hex');
      const res = await page.request.post(url + '/webhooks/stripe', {
        data: body,
        headers: { 'stripe-signature': 't=' + now + ',v1=' + sig, 'content-type': 'application/json' },
      });
      expect(res.ok()).toBeTruthy();
    }
    expect(
      (
        await page.request.post(url + '/api/register', {
          data: { name: '작업실', email: 'owner@local.test', password: 'fixture 7789666' },
        })
      ).ok(),
    ).toBeTruthy();
    const s = await (await page.request.get(url + '/api/session')).json(),
      org = app.db
        .prepare('SELECT org FROM workspace_org WHERE workspace_id=?')
        .get(s.workspaces[0].id).org;
    const start = Date.now() - 10000,
      end = start + 86400000;
    app.db
      .prepare(
        "UPDATE billing_org SET customer='cus_local',paid_plan='pro',start=?,end=?,subscription='sub_local' WHERE org=?",
      )
      .run(start, end, org);
    // This organization has spent its monthly grant and uses its purchased balance next.
    app.db
      .prepare("INSERT INTO billing_lots VALUES(?,?,5000,0,?,?,'monthly')")
      .run('monthly:' + org + ':' + start, org, end, start);
    app.db
      .prepare(
        "INSERT INTO billing_orders(id,org,request,spec,created,checkout) VALUES('order',?,'req',?,?,'cs_local')",
      )
      .run(
        org,
        JSON.stringify({
          kind: 'credit',
          subscription: 'sub_local',
          quote: { spec: { kind: 'credit', quantity: 100 }, total: 3000 },
        }),
        Date.now(),
      );
    await hook('checkout.session.completed', {
      id: 'cs_local',
      customer: 'cus_local',
      payment_intent: 'pi_local',
      client_reference_id: 'order',
      metadata: { order: 'order' },
      mode: 'payment',
      payment_status: 'paid',
      currency: 'krw',
      amount_total: 3000,
    });
    expect(
      (await page.request.post(url + '/api/write', { data: { action: 'draft', source: '원고' } })).ok(),
    ).toBeTruthy();
    await hook('charge.refunded', charge);
    await page.goto(url + '/#billing');
    await expect(page.getByText('충전 환불', { exact: true })).toBeVisible();
    await expect(
      page.getByText(/회수 대상 100크레딧 · 회수 95 · 사용·예약분 중 미회수 5크레딧/),
    ).toContainText('150');
    await page.getByText('환불 원장', { exact: true }).click();
    await expect(page.getByText(/환불 반영 · 잔액 변동 -95 · 미회수 변동 \+5/)).toBeVisible();
  } finally {
    app.server.closeAllConnections();
    await new Promise((done) => app.server.close(done));
    app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});
