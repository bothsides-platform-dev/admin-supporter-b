import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHmac, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../server/app.js';
import { billingWebhook } from '../server/billing-stripe.js';
import { creditRefunds } from '../server/billing-refunds.js';
import { balance, meterBillingRoute } from '../server/billing-store.js';
import { handlePosts } from '../server/posts.js';

async function setup(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'billing-refund-'));
  const env = {
    BILLING_MODE: 'managed',
    STRIPE_SECRET_KEY: 'sk_test_mock',
    STRIPE_WEBHOOK_SECRET: 'whsec_mock',
  };
  const app = createApp({ dataDir, env }),
    db = app.db;
  t.after(async () => {
    app.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  const now = Math.floor(Date.now() / 1000);
  db.exec(`INSERT INTO users VALUES('user','u@local.test','편집팀','fixture');
    INSERT INTO organizations VALUES('o','편집팀','user'),('other','다른 팀','user');
    INSERT INTO workspaces VALUES('s','첫 작업실');
    INSERT INTO workspace_org VALUES('s','o'); INSERT INTO members VALUES('s','user','owner');
    UPDATE billing_org SET customer='cus_other' WHERE org='other';
    UPDATE billing_org SET customer='cus_one',trial_start=1,trial_plan='pro',trial_end=${Date.now() + 86400000} WHERE org='o'`);
  const session = {
    id: 'cs_one',
    mode: 'payment',
    payment_status: 'paid',
    customer: 'cus_one',
    currency: 'krw',
    amount_total: 3000,
    client_reference_id: 'order',
    metadata: { order: 'order' },
    payment_intent: 'pi_one',
  };
  const quote = {
    kind: 'credit',
    subscription: 'sub_one',
    quote: { spec: { kind: 'credit', quantity: 100 }, total: 3000 },
  };
  db.prepare(
    "INSERT INTO billing_orders(id,org,request,spec,created,checkout) VALUES('order','o','req',?,?,'cs_one')",
  ).run(JSON.stringify(quote), Date.now());
  const provider = {
    charge: {
      id: 'ch_one',
      status: 'succeeded',
      customer: 'cus_one',
      currency: 'krw',
      amount_captured: 3000,
      payment_intent: 'pi_one',
    },
    refunds: [],
    sessions: [session],
    calls: [],
  };
  const refund = (id, amount, status = 'succeeded') => ({
    id: 're_' + id,
    amount,
    status,
    created: now,
    currency: 'krw',
    charge: 'ch_one',
    payment_intent: 'pi_one',
  });
  const read = async (raw, opts) => {
    const u = new URL(raw);
    assert.equal(u.origin, 'https://api.stripe.com');
    assert.equal(opts.method, 'GET');
    provider.calls.push(u.pathname);
    if (u.pathname === '/v1/charges/ch_one') return Response.json(provider.charge);
    if (u.pathname === '/v1/refunds') {
      // Return one object per page so cumulative rounding and pagination are both exercised.
      assert.equal(u.searchParams.get('charge'), 'ch_one');
      const cursor = u.searchParams.get('starting_after'),
        index = cursor ? provider.refunds.findIndex((x) => x.id === cursor) + 1 : 0;
      return Response.json({
        data: provider.refunds.slice(index, index + 1),
        has_more: index + 1 < provider.refunds.length,
      });
    }
    if (u.pathname === '/v1/checkout/sessions') {
      assert.equal(u.searchParams.get('payment_intent'), 'pi_one');
      return Response.json({ data: provider.sessions, has_more: false });
    }
    throw Error('unexpected mock route ' + u.pathname);
  };
  async function event(type, obj, options = {}) {
    const id = options.id ?? 'evt_' + randomUUID().replaceAll('-', ''),
      blob = Buffer.from(JSON.stringify({ id, type, livemode: false, data: { object: obj } }));
    const t = Math.floor(Date.now() / 1000),
      sig = createHmac('sha256', env.STRIPE_WEBHOOK_SECRET)
        .update(t + '.')
        .update(blob)
        .digest('hex');
    const req = Readable.from([blob]);
    req.method = 'POST';
    req.headers = {
      'stripe-signature': options.bad ? 't=' + t + ',v1=' + '0'.repeat(64) : 't=' + t + ',v1=' + sig,
    };
    await billingWebhook({
      db: options.db ?? db,
      req,
      res: { writeHead() {}, end() {} },
      env,
      request: options.read ?? read,
    });
  }
  const post = (m, path = '/api/posts', method = 'POST') => {
    let result;
    handlePosts({
      db,
      workspaceId: 's',
      user: { id: 'user' },
      role: 'owner',
      body: m,
      pathname: path,
      method,
      validateSchedule: () => '',
      send: (status, data) => (result = { status, data }),
    });
    return result;
  };
  const ctx = {
    db,
    workspaceId: 's',
    user: { id: 'user' },
    role: 'owner',
    req: { headers: {} },
    method: 'POST',
    pathname: '/api/write',
    body: { action: 'draft' },
    send() {},
  };
  return {
    db,
    dataDir,
    provider,
    read,
    session,
    refund,
    event,
    ctx,
    post,
    paid: () => event('checkout.session.completed', session),
    refunded: (opts) => event('charge.refunded', provider.charge, opts),
    remaining: () => balance(db, 'o').purchased,
    audit: () => creditRefunds(db, 'o')[0],
  };
}

test('refund-first, paginated partial refunds and a later full refund revoke only whole credits once across two workers', async (t) => {
  const f = await setup(t);
  const other = new DatabaseSync(join(f.dataDir, 'workspace.sqlite'));
  t.after(() => other.close());
  f.provider.refunds = [f.refund('a', 16)];
  await f.refunded();
  assert.equal(f.remaining(), 0);
  await f.paid();
  assert.equal(f.remaining(), 100);
  assert.equal(f.audit().revoked, 0);
  f.provider.refunds.push(f.refund('b', 44), f.refund('c', 30, 'pending'));
  await Promise.all([f.refunded({ id: 'evt_partial' }), f.refunded({ id: 'evt_partial', db: other })]);
  assert.equal(f.remaining(), 98);
  assert.equal(f.audit().refundedWon, 60);
  f.provider.refunds[2].status = 'failed';
  await f.event('refund.failed', f.provider.refunds[2]);
  assert.equal(f.remaining(), 98);
  f.provider.refunds.push(f.refund('d', 2940));
  await f.event('refund.created', f.provider.refunds.at(-1));
  await f.refunded();
  await f.paid();
  assert.equal(f.remaining(), 0);
  assert.equal(f.audit().revoked, 100);
  assert.equal(f.audit().shortfall, 0);
  assert.equal(f.db.prepare('SELECT sum(revoked_delta) n FROM billing_refund_changes').get().n, 100);
  assert.equal(creditRefunds(other, 'other').length, 0);
});

test('refund recovers unspent credit, records shortfall, and consumes returns from failed AI and canceled X reservations', async (t) => {
  const f = await setup(t);
  await f.paid();
  await meterBillingRoute({ ...f.ctx, body: { action: 'proofread' } }, async (c) =>
    c.send(200, { text: 'done' }),
  );
  const reserved = f.post({
    text: '링크 없는 글',
    targets: [{ channel: 'x', accountId: 'acc' }],
    status: 'scheduled',
    scheduledAt: new Date(Date.now() + 1800000).toISOString(),
  });
  assert.equal(reserved.status, 201);
  let entered, finish;
  const started = new Promise((r) => (entered = r)),
    wait = new Promise((r) => (finish = r));
  const work = meterBillingRoute(f.ctx, async () => {
    entered();
    await wait;
    throw Error('writer failed');
  });
  await started;
  assert.equal(f.remaining(), 91);
  f.provider.refunds = [f.refund('all', 3000)];
  await f.refunded();
  assert.equal(f.remaining(), 0);
  assert.equal(f.audit().shortfall, 9);
  finish();
  await assert.rejects(work, /writer failed/);
  assert.equal(f.remaining(), 0);
  assert.equal(f.audit().shortfall, 4);
  const cancel = f.post(
    { status: 'draft', version: reserved.data.version },
    '/api/posts/' + reserved.data.id,
    'PATCH',
  );
  assert.equal(cancel.status, 200);
  assert.equal(f.remaining(), 0);
  assert.equal(f.audit().shortfall, 2);
  await assert.rejects(
    meterBillingRoute(f.ctx, async (c) => c.send(200, {})),
    /부족/,
  );
  f.provider.refunds[0].status = 'failed';
  await f.event('refund.failed', f.provider.refunds[0]);
  assert.equal(f.remaining(), 98);
  assert.equal(f.audit().shortfall, 0);
  assert.equal(f.db.prepare('SELECT sum(shortfall_delta) n FROM billing_refund_changes').get().n, 0);
  f.provider.refunds[0].status = 'succeeded';
  await f.refunded();
  assert.equal(f.remaining(), 98);
});

test('refund signatures, organization, intent, settled amount and currency prevent changes to another purchase', async (t) => {
  const f = await setup(t);
  await f.paid();
  f.provider.refunds = [f.refund('x', 3000)];
  await assert.rejects(f.refunded({ bad: true }), /서명/);
  assert.equal(f.provider.calls.length, 0);
  await assert.rejects(
    f.event('charge.refunded', { ...f.provider.charge, payment_intent: 'pi_other' }),
    /일치/,
  );
  f.provider.charge.customer = 'cus_other';
  await assert.rejects(f.refunded(), /일치/);
  f.provider.charge.customer = 'cus_one';
  f.provider.refunds[0].payment_intent = 'pi_other';
  await assert.rejects(f.refunded(), /일치/);
  f.provider.refunds[0].payment_intent = 'pi_one';
  f.provider.refunds[0].currency = 'usd';
  await assert.rejects(f.refunded(), /일치/);
  f.provider.refunds[0].currency = 'krw';
  f.provider.refunds.push(f.refund('over', 30));
  await assert.rejects(f.refunded(), /일치/);
  assert.equal(f.remaining(), 100);
  assert.equal(f.db.prepare('SELECT count(*) n FROM billing_refunds').get().n, 0);
  const invalid = { ...f.session, payment_intent: 'pi_different' };
  await assert.rejects(f.event('checkout.session.completed', invalid), /일치/);
  assert.equal(f.remaining(), 100);
});

test('legacy paid purchases are recovered by canonical Checkout lookup and a reversed refund preserves subscription expiry', async (t) => {
  const f = await setup(t);
  const expiry = Date.now() - 100;
  f.db
    .prepare("INSERT INTO billing_lots VALUES('purchase:cs_one','o',100,80,?,?,'purchase')")
    .run(expiry, Date.now() - 86400000);
  f.db.exec("UPDATE billing_orders SET state='paid' WHERE id='order'");
  f.provider.refunds = [f.refund('a', 3000)];
  await f.refunded();
  assert.ok(f.provider.calls.includes('/v1/checkout/sessions'));
  assert.equal(f.audit().shortfall, 20);
  assert.equal(f.remaining(), 0);
  f.provider.refunds[0].status = 'failed';
  await f.event('refund.failed', f.provider.refunds[0]);
  assert.equal(f.audit().shortfall, 0);
  assert.equal(f.remaining(), 0);
  const lot = f.db
    .prepare("SELECT remaining,expires FROM billing_lots WHERE id='purchase:cs_one'")
    .get();
  assert.equal(lot.remaining, 80);
  assert.equal(lot.expires, expiry);
});

test('an incomplete provider list retries the same event; the surviving balance can be spent only once', async (t) => {
  const f = await setup(t);
  await f.paid();
  f.provider.refunds = [f.refund('a', 30)];
  f.provider.charge.amount_refunded = 2940;
  await assert.rejects(f.refunded({ id: 'evt_delay' }), /아직 모두/);
  assert.equal(f.remaining(), 100);
  f.provider.refunds.push(f.refund('b', 2910));
  await f.refunded({ id: 'evt_delay' });
  assert.equal(f.remaining(), 2);
  const ctx = { ...f.ctx, body: { action: 'proofread', requestId: 'once' } };
  await meterBillingRoute(ctx, async (c) => c.send(200, { text: '교정' }));
  await meterBillingRoute(ctx, async () => assert.fail('cached work repeated'));
  assert.equal(f.remaining(), 0);
  await assert.rejects(
    meterBillingRoute({ ...ctx, body: { ...ctx.body, requestId: 'twice' } }, async (c) =>
      c.send(200, {}),
    ),
    /부족/,
  );
  assert.equal(f.audit().shortfall, 0);
});
