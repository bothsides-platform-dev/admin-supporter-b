import test from 'node:test';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import { billingWebhook } from '../server/billing.js';
import assert from 'node:assert/strict';
import { randomUUID, createHmac } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.js';
import { monthlyCredits, balance, billingOrg, day } from '../server/billing-store.js';
import { validateSchedule } from '../server/social.js';

const currentYear = new Date().getUTCFullYear(),
  key = 'whsec_fixture',
  map = Object.fromEntries(
    ['creator', 'pro', 'team', 'rank', 'creator_year', 'accounts', 'seats', 'spaces', 'pro_credit'].map(
      (k) => [k, 'price_' + k],
    ),
  );
const costs = {
  creator: 39000,
  pro: 99000,
  team: 199000,
  rank: 10000,
  creator_year: 327600,
  accounts: 7000,
  seats: 7000,
  spaces: 7000,
  pro_credit: 30,
};
const signature = (raw, sec = Math.floor(Date.now() / 1000)) =>
  't=' +
  sec +
  ',v1=' +
  createHmac('sha256', key)
    .update(sec + '.' + raw)
    .digest('hex');
async function setup(t, managed = true) {
  const dir = await mkdtemp(join(tmpdir(), 'billing-fixture-'));
  const calls = [],
    sessions = [],
    idem = new Map();
  const f = { ai: '완성된 한국어 원고', subscription: null };
  const env = {
    BILLING_MODE: managed ? 'managed' : 'local',
    BILLING_TRIAL_CREDITS: '24',
    BILLING_PRICES: JSON.stringify(map),
    STRIPE_WEBHOOK_SECRET: key,
    STRIPE_SECRET_KEY: 'sk_test_fixture',
    AFFILIATE_STRIPE_COUPON: 'first20',
    AI_API_KEY: 'local',
    AI_MODEL: 'writer',
    AI_BASE_URL: 'https://writer.example/v1',
  };
  const app = createApp({
    dataDir: dir,
    origin: 'http://127.0.0.1:0',
    env,
    request: async (url, init = {}) => {
      const u = new URL(url),
        fields = Object.fromEntries(init.body instanceof URLSearchParams ? init.body : []),
        idKey = init.headers?.['Idempotency-Key'];
      calls.push([u.pathname, fields]);
      if (idKey && idem.has(idKey)) return Response.json(idem.get(idKey));
      let out;
      if (u.hostname !== 'api.stripe.com') {
        return f.ai
          ? Response.json({ choices: [{ message: { content: f.ai } }] })
          : Response.json({}, { status: 503 });
      }
      if (u.pathname === '/v1/coupons/first20')
        out = { id: 'first20', valid: true, duration: 'once', percent_off: f.couponPercent ?? 20 };
      else if (u.pathname.startsWith('/v1/charges/')) out = f.charge;
      else if (u.pathname === '/v1/refunds') out = { data: f.refunds, has_more: false };
      else if (u.pathname.startsWith('/v1/prices/')) {
        const code = u.pathname.split('/').pop().slice(6);
        out = {
          id: map[code],
          active: true,
          currency: 'krw',
          unit_amount: costs[code],
          billing_scheme: 'per_unit',
          type: code.endsWith('_credit') ? 'one_time' : 'recurring',
          recurring: { interval: code.endsWith('_year') ? 'year' : 'month', interval_count: 1 },
        };
      } else if (u.pathname === '/v1/customers')
        out = { id: 'cus_' + fields['metadata[organization]'].replaceAll('-', '') };
      else if (u.pathname.startsWith('/v1/customers/cus_')) out = { id: u.pathname.split('/').pop() };
      else if (u.pathname === '/v1/checkout/sessions') {
        const id = 'cs_fixture' + sessions.length;
        out = {
          ...fields,
          status: 'open',
          payment_status: 'unpaid',
          metadata: { order: fields['metadata[order]'] },
          id,
          url: 'https://checkout.stripe.com/c/pay/' + id,
        };
        sessions.push(out);
      } else if (u.pathname === '/v1/subscriptions' && !init.body)
        out = { data: f.existing ?? [], has_more: false };
      else if (u.pathname.endsWith('/expire')) {
        out = sessions.find((s) => s.id === u.pathname.split('/').at(-2));
        out.status = 'expired';
      } else if (u.pathname.startsWith('/v1/checkout/sessions/') && !init.body)
        out = sessions.find((s) => s.id === u.pathname.split('/').pop());
      else if (u.pathname === '/v1/subscriptions/sub_fixture' && !init.body) {
        out = structuredClone(f.subscription);
        const wait = f.pauseNext;
        if (wait) {
          f.pauseNext = null;
          wait.enter();
          await wait.until;
        }
      } else if (u.pathname === '/v1/subscriptions/sub_fixture') {
        f.subscription.cancel_at_period_end = fields.cancel_at_period_end === 'true';
        out = f.subscription;
      } else if (u.pathname === '/v1/billing_portal/sessions')
        out = { url: 'https://billing.stripe.com/p/session/test_fixture' };
      else if (u.pathname === '/v1/subscription_schedules') {
        f.subscription.schedule = 'sub_sched_test';
        out = { id: 'sub_sched_test' };
      } else if (u.pathname === '/v1/subscription_schedules/sub_sched_test/release') {
        f.subscription.schedule = null;
        out = {};
      } else if (u.pathname === '/v1/subscription_schedules/sub_sched_test') {
        out = { id: 'sub_sched_test' };
      } else throw Error('unexpected path ' + u.pathname);
      if (idKey) idem.set(idKey, out);
      return Response.json(out);
    },
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  t.after(async () => {
    await new Promise((r) => app.server.close(r));
    app.close();
    await rm(dir, { force: true, recursive: true });
  });
  async function api(path, body, actor = {}, opts = {}) {
    const res = await fetch(origin + path, {
      method: opts.method || (body ? 'POST' : 'GET'),
      headers: {
        ...(body ? { 'content-type': 'application/json' } : {}),
        ...(actor.cookie ? { cookie: actor.cookie } : {}),
        ...(actor.ws ? { 'x-workspace-id': actor.ws } : {}),
        ...opts.headers,
      },
      body: body ? JSON.stringify(body) : undefined,
      redirect: opts.redirect || 'follow',
    });
    const data = res.headers.get('content-type')?.includes('/json')
      ? await res.json()
      : Buffer.from(await res.arrayBuffer());
    return { res, data, status: res.status };
  }
  async function signup(name, referralCookie = '') {
    const s = await api(
      '/api/register',
      {
        name,
        email: name + '@example.test',
        password: 'a long test pass',
      },
      { cookie: referralCookie },
    );
    assert.equal(s.status, 200);
    const cookie = s.res.headers.get('set-cookie').split(';')[0];
    const session = (await api('/api/session', null, { cookie })).data;
    return { cookie, ws: session.workspaces[0].id, id: session.user.id };
  }
  async function event(type, object, id = 'evt_' + randomUUID().replaceAll('-', ''), sig) {
    const raw = JSON.stringify({ id, type, livemode: false, data: { object } });
    return fetch(origin + '/webhooks/stripe', {
      method: 'POST',
      headers: { 'stripe-signature': sig ?? signature(raw) },
      body: raw,
    });
  }
  return { app, db: app.db, dir, api, signup, event, env, f, calls, sessions };
}
test('managed enrollment, one-time trial, workspace isolation, actual capacity enforcement, media preview and AI receipts', async (t) => {
  const { api, signup, db, dir, f, calls } = await setup(t);
  const owner = await signup('owner'),
    other = await signup('guest'),
    third = await signup('other');
  const state = () => api('/api/billing', null, owner);
  assert.equal((await state()).data.mode, 'free');
  assert.equal((await api('/api/workspaces', { name: '다른 공간' }, owner)).status, 402);
  assert.match(validateSchedule(db, { workspaceId: owner.ws, targets: [] }, ''), /Creator/);
  assert.equal((await api('/api/billing/trial', { plan: 'creator' }, owner)).status, 200);
  assert.equal((await api('/api/billing/trial', { plan: 'team' }, owner)).status, 409);
  assert.equal((await api('/api/approvals', null, owner)).status, 402);
  const current = (await state()).data;
  assert.equal(current.limits.seats, 1);
  assert.equal(current.balance.total, 24);
  assert.equal(current.limits.spaces, 1);
  assert.equal((await api('/api/workspaces', { name: '초과' }, owner)).status, 409);
  const invite = await api('/api/invites', { role: 'member' }, owner);
  const token = invite.data.url.split('/').pop();
  assert.equal((await api('/api/invites/accept', { token }, other)).status, 409);
  assert.equal(
    (await api('/api/billing/trial', { plan: 'team' }, { ...third, ws: owner.ws })).status,
    403,
  );
  assert.equal((await api('/api/billing/download', null, owner)).status, 402);
  const media = randomUUID(),
    png = execFileSync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=blue:size=640x320',
      '-frames:v',
      '1',
      '-f',
      'image2pipe',
      '-c:v',
      'png',
      'pipe:1',
    ]);
  db.prepare(
    "INSERT INTO media(id,workspace_id,name,mime,size,created) VALUES(?,?,'blue.png','image/png',?,'now')",
  ).run(media, owner.ws, png.length);
  await writeFile(join(dir, 'media', media), png);
  assert.equal((await api('/api/media/' + media + '/file', null, owner)).status, 402);
  const preview = await api('/api/media/' + media + '/preview', null, owner);
  assert.equal(preview.status, 200);
  assert.equal(preview.res.headers.get('content-type'), 'image/jpeg');
  assert.deepEqual([...preview.data.subarray(0, 2)], [255, 216]);
  assert.equal((await api('/api/media/' + media + '/preview', null, third)).status, 404);
  const w = { action: 'proofread', source: '초안', requestId: 'stable-writing-token' };
  const first = await api('/api/write', w, owner);
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.equal((await api('/api/write', w, owner)).status, 200);
  assert.equal((await api('/api/write', { ...w, source: '새 글' }, owner)).status, 409);
  assert.equal((await state()).data.balance.total, 22);
  f.ai = null;
  assert.ok((await api('/api/write', { action: 'draft', source: '내용' }, owner)).status >= 400);
  assert.equal((await state()).data.balance.total, 22);
  f.ai = '새 소재';
  await api('/api/write', { action: 'ideas', source: '내용' }, owner);
  assert.equal((await state()).data.balance.total, 22);
  assert.ok(calls.length >= 3);
});
test('checkout is owner-only; signed, reordered and replayed receipts; recurring capacity, renewals, topups, scheduled changes and cancellation', async (t) => {
  const { api, signup, db, f, event, sessions, calls } = await setup(t);
  const actor = await signup('payer'),
    member = await signup('reader'),
    outsider = await signup('stranger');
  const get = async () => (await api('/api/billing', null, actor)).data;
  await api('/api/billing/trial', { plan: 'pro' }, actor);
  db.prepare("INSERT INTO members VALUES(?,?,'member')").run(actor.ws, member.id);
  const spec = {
    kind: 'subscription',
    plan: 'pro',
    seats: 2,
    cycle: 'month',
    requestId: 'subscription-order-01',
  };
  assert.equal((await api('/api/billing/checkout', spec, { ...member, ws: actor.ws })).status, 403);
  assert.equal((await api('/api/billing/checkout', spec, { ...outsider, ws: actor.ws })).status, 403);
  const checkout = await api('/api/billing/checkout', spec, actor);
  assert.equal(checkout.status, 200, JSON.stringify(checkout.data));
  assert.match(checkout.data.url, /checkout.stripe.com/);
  assert.equal((await api('/api/billing/checkout', spec, actor)).data.url, checkout.data.url);
  assert.equal(sessions.length, 1);
  assert.equal(
    (await api('/api/billing/checkout', { ...spec, requestId: randomUUID() }, actor)).status,
    409,
  );
  const cs = sessions[0],
    now = Math.floor(Date.now() / 1000),
    inv = {
      id: 'in_paid',
      created: now,
      status: 'paid',
      customer: cs.customer,
      subscription: 'sub_fixture',
      amount_paid: 113000,
      currency: 'krw',
      hosted_invoice_url: 'https://invoice.stripe.com/i/test',
    };
  f.subscription = {
    id: 'sub_fixture',
    status: 'active',
    customer: cs.customer,
    metadata: { order: cs.client_reference_id },
    current_period_start: now - 5,
    current_period_end: now + 30 * 86400,
    latest_invoice: inv,
    items: {
      data: [
        { price: 'price_pro', quantity: 1 },
        { price: 'price_seats', quantity: 2 },
      ],
    },
  };
  inv.lines = {
    has_more: false,
    data: f.subscription.items.data.map((l) => ({
      ...l,
      amount: 1,
      period: { start: f.subscription.current_period_start, end: f.subscription.current_period_end },
    })),
  };
  assert.equal(
    (await event('invoice.paid', inv, undefined, 't=1000000000,v1=' + '00'.repeat(32))).status,
    400,
  );
  assert.equal((await get()).mode, 'trial');
  assert.equal((await event('invoice.paid', inv, 'evt_one')).status, 200);
  assert.equal((await event('invoice.paid', inv, 'evt_one')).status, 200);
  await event('invoice.paid', inv);
  await event('checkout.session.completed', {
    id: cs.id,
    client_reference_id: cs.client_reference_id,
    metadata: { order: cs.client_reference_id },
    customer: cs.customer,
    mode: 'subscription',
    payment_status: 'paid',
    currency: 'krw',
    amount_total: 113000,
  });
  assert.equal((await api('/api/billing/refresh', {}, actor)).status, 200);
  let state = await get();
  assert.equal(state.mode, 'paid');
  assert.equal(state.limits.seats, 5);
  assert.equal(state.balance.monthly, 5000);
  assert.equal(state.invoices.length, 1);
  assert.equal(
    (
      await api(
        '/api/billing/checkout',
        { kind: 'credit', quantity: 10, requestId: 'credit-order-001' },
        actor,
      )
    ).status,
    200,
  );
  const c = sessions[1],
    receipt = {
      id: c.id,
      customer: c.customer,
      payment_intent: 'pi_fixture_topup',
      client_reference_id: c.client_reference_id,
      metadata: { order: c.client_reference_id },
      mode: 'payment',
      currency: 'krw',
      amount_total: 300,
      payment_status: 'unpaid',
    };
  await event('checkout.session.completed', receipt);
  assert.equal((await get()).balance.purchased, 0);
  await event('checkout.session.async_payment_succeeded', { ...receipt, payment_status: 'paid' });
  await event('checkout.session.completed', { ...receipt, payment_status: 'paid' });
  assert.equal((await get()).balance.purchased, 10);
  await api('/api/write', { action: 'translate', source: 'a' }, actor);
  state = await get();
  assert.equal(state.balance.purchased, 10);
  assert.equal(state.balance.monthly, 4998);
  const b = billingOrg({ db, workspaceId: actor.ws });
  db.prepare("UPDATE billing_lots SET remaining=1 WHERE org=? AND kind='monthly'").run(b.org);
  await api('/api/write', { action: 'draft', source: 'b' }, actor);
  assert.equal((await get()).balance.purchased, 6);
  f.subscription.items.data[0].price = 'price_team';
  await event('customer.subscription.updated', f.subscription);
  assert.equal((await get()).plan, 'pro');
  f.subscription.items.data[0].price = 'price_pro';
  assert.equal((await api('/api/billing/portal', { requestId: randomUUID() }, actor)).status, 200);
  const q = await api('/api/billing/quote', { plan: 'creator', cycle: 'month' }, actor);
  assert.equal(q.data.total, 39000);
  assert.equal(
    (
      await api(
        '/api/billing/change',
        { plan: 'creator', cycle: 'month', confirmedWon: 2, requestId: randomUUID() },
        actor,
      )
    ).status,
    409,
  );
  assert.equal(
    (
      await api(
        '/api/billing/change',
        { plan: 'creator', cycle: 'month', confirmedWon: 39000, requestId: randomUUID() },
        actor,
      )
    ).status,
    200,
  );
  assert.equal((await get()).pending.spec.plan, 'creator');
  assert.equal((await get()).plan, 'pro');
  assert.ok(
    calls.find(
      ([u, f]) => u.endsWith('sub_sched_test') && f['phases[1][items][0][price]'] === 'price_creator',
    ),
  );
  await api('/api/billing/discard-change', { requestId: randomUUID() }, actor);
  await api('/api/billing/cancel', { requestId: randomUUID() }, actor);
  assert.ok((await get()).cancelAt);
  await api('/api/billing/resume', { requestId: randomUUID() }, actor);
  assert.equal((await get()).cancelAt, 0);
  assert.throws(
    () => db.prepare('DELETE FROM organizations WHERE id=?').run(b.org),
    /billing_subscription_active/,
  );
  let entered, released;
  const enter = new Promise((r) => (entered = r)),
    until = new Promise((r) => (released = r));
  f.pauseNext = { enter: entered, until };
  const stale = event('customer.subscription.updated', f.subscription);
  await enter;
  f.subscription.status = 'canceled';
  const second = new DatabaseSync(
    join((await import('node:path')).dirname(db.location()), 'workspace.sqlite'),
  );
  try {
    const raw = JSON.stringify({
      id: 'evt_other_process',
      type: 'customer.subscription.deleted',
      livemode: false,
      data: { object: f.subscription },
    });
    const req = Readable.from([Buffer.from(raw)]);
    req.method = 'POST';
    req.headers = { 'stripe-signature': signature(raw) };
    await billingWebhook({
      db: second,
      env: {
        STRIPE_SECRET_KEY: 'sk_test_fixture',
        AFFILIATE_STRIPE_COUPON: 'first20',
        STRIPE_WEBHOOK_SECRET: key,
        BILLING_PRICES: JSON.stringify(map),
      },
      req,
      res: { writeHead() {}, end() {} },
      request: async () => Response.json(f.subscription),
    });
  } finally {
    released();
    second.close();
  }
  assert.equal((await stale).status, 200);
  assert.equal((await get()).mode, 'free');
  assert.equal((await get()).balance.total, 0);
  assert.equal((await api('/api/write', { action: 'draft', source: 'free' }, actor)).status, 402);
  await event('invoice.paid', inv);
  assert.equal((await get()).mode, 'free');
});
test('legacy operation remains available, annual grants reset monthly and retain purchased credit', async (t) => {
  const { api, signup, db } = await setup(t, false),
    actor = await signup('local');
  assert.equal((await api('/api/billing', null, actor)).data.mode, 'local');
  assert.equal((await api('/api/billing/download', null, actor)).status, 200);
  assert.equal((await api('/api/workspaces', { name: '계속 사용' }, actor)).status, 201);
  const start = Date.UTC(currentYear, 0, 31),
    b = {
      ...billingOrg({ db, workspaceId: actor.ws }),
      paid_plan: 'creator',
      cycle: 'year',
      start,
      end: Date.UTC(currentYear + 1, 0, 31),
    };
  monthlyCredits(db, b, start);
  monthlyCredits(db, b, start + 2 * day);
  assert.equal(balance(db, b.org, start).monthly, 1500);
  const march = Date.UTC(currentYear, 2, 1);
  monthlyCredits(db, b, march);
  assert.equal(balance(db, b.org, march).monthly, 1500);
  assert.equal(
    db.prepare("SELECT count(*) n FROM billing_lots WHERE org=? AND kind='monthly'").get(b.org).n,
    2,
  );
});

test('a monthly February renewal is granted once until the invoice ends on March 31', async (t) => {
  const { signup, db } = await setup(t, false),
    actor = await signup('monthend');
  const start = Date.UTC(2027, 1, 28),
    end = Date.UTC(2027, 2, 31),
    last = Date.UTC(2027, 2, 30);
  const b = {
    ...billingOrg({ db, workspaceId: actor.ws }),
    paid_plan: 'creator',
    cycle: 'month',
    start,
    end,
  };
  monthlyCredits(db, b, start);
  db.prepare('UPDATE billing_lots SET remaining=80 WHERE org=?').run(b.org);
  monthlyCredits(db, b, last);
  assert.equal(balance(db, b.org, last).monthly, 80);
  monthlyCredits(db, { ...b, paid_plan: 'pro' }, last);
  assert.equal(balance(db, b.org, last).monthly, 3580);
  monthlyCredits(db, { ...b, paid_plan: 'pro' }, last);
  assert.equal(balance(db, b.org, last).monthly, 3580);
});
test('a delayed paid checkout cannot create another subscription even after 24h; only confirmed expired and unpaid sessions unlock', async (t) => {
  const { api, signup, db, f, sessions, calls } = await setup(t),
    actor = await signup('delayed');
  const spec = { kind: 'subscription', plan: 'creator', cycle: 'month', requestId: randomUUID() };
  assert.equal((await api('/api/billing/checkout', spec, actor)).status, 200);
  const b = billingOrg({ db, workspaceId: actor.ws });
  db.prepare('UPDATE billing_orders SET created=created-? WHERE org=?').run(2 * day, b.org);
  f.existing = [{ id: 'sub_prior', status: 'active' }];
  assert.equal(
    (await api('/api/billing/checkout', { ...spec, requestId: randomUUID() }, actor)).status,
    409,
  );
  assert.equal(sessions.length, 1);
  f.existing = [];
  sessions[0].status = 'complete';
  sessions[0].payment_status = 'paid';
  sessions[0].subscription = 'sub_prior';
  assert.equal(
    (await api('/api/billing/checkout', { ...spec, requestId: randomUUID() }, actor)).status,
    409,
  );
  assert.equal(sessions.length, 1);
  sessions[0].status = 'expired';
  sessions[0].payment_status = 'unpaid';
  assert.equal(
    (await api('/api/billing/checkout', { ...spec, requestId: randomUUID() }, actor)).status,
    200,
  );
  assert.equal(sessions.length, 2);
  const latest = sessions.at(-1),
    id = latest.client_reference_id;
  assert.equal((await api('/api/billing/continue-order', { orderId: id }, actor)).data.url, latest.url);
  assert.equal((await api('/api/billing/refresh', { orderId: id }, actor)).status, 409);
  assert.equal((await api('/api/billing/close-order', { orderId: id }, actor)).status, 200);
  assert.equal((await api('/api/billing', null, actor)).data.orders.length, 0);
  assert.equal(
    (
      await api(
        '/api/billing/profile',
        { company: '편집실', number: '1234', representative: '홍길동', email: 'billing@example.test' },
        actor,
      )
    ).status,
    200,
  );
  assert.ok(
    calls.some(
      ([path, values]) => path.includes('/customers/cus_') && values.email === 'billing@example.test',
    ),
  );
  assert.ok(calls.some(([u]) => u === '/v1/subscriptions'));
  assert.ok(calls.some(([u]) => u === '/v1/checkout/sessions/cs_fixture0'));
});
test('X per-part quote, reservation edits, recurring atomicity, failure and cancellation refunds preserve org balances', async (t) => {
  const { api, signup, db, app, calls } = await setup(t),
    actor = await signup('xwriter');
  await api('/api/billing/trial', { plan: 'pro' }, actor);
  db.prepare("INSERT INTO social_accounts VALUES('acct',?,'x','42','테스트','fixture')").run(actor.ws);
  const remaining = async () => (await api('/api/billing', null, actor)).data.balance.total;
  const spec = {
    status: 'scheduled',
    scheduledAt: new Date(Date.now() + day).toISOString(),
    title: '글',
    text: '도메인 example.com',
    targets: [{ channel: 'x', accountId: 'acct' }],
  };
  const quote = await api(
    '/api/billing/x-quote',
    {
      ...spec,
      targets: [{ ...spec.targets[0], options: { replies: [{ text: 'hello@example.com' }] } }],
    },
    actor,
  );
  assert.equal(quote.data.total, 22);
  const repeat = { unit: 'day', interval: 1, count: 2, timeZone: 'Asia/Seoul' };
  assert.equal((await api('/api/posts', { ...spec, repeat }, actor)).status, 402);
  assert.equal(await remaining(), 24);
  assert.equal(db.prepare('SELECT count(*) n FROM posts').get().n, 0);
  const r = await api('/api/posts', { ...spec, text: '링크 없음', repeat }, actor);
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(await remaining(), 20);
  const changed = await api(
    '/api/posts/' + r.data.id,
    { status: 'scheduled', text: 'example.com', version: r.data.version },
    actor,
    { method: 'PATCH' },
  );
  assert.equal(changed.status, 200, JSON.stringify(changed.data));
  assert.equal(await remaining(), 2);
  const cancel = await api(
    '/api/posts/' + r.data.id,
    { status: 'draft', version: changed.data.version, applyToRemaining: true },
    actor,
    { method: 'PATCH' },
  );
  assert.equal(cancel.status, 200);
  assert.equal(await remaining(), 24);
  const payment = await api('/api/posts', { ...spec, publishNow: true }, actor);
  assert.equal(payment.status, 201);
  db.prepare("DELETE FROM social_accounts WHERE id='acct'").run();
  await app.runDue();
  assert.equal(await remaining(), 24);
  assert.ok(!calls.some(([p]) => p.includes('tweets')));
  assert.ok((await api('/api/billing', null, actor)).data.usage.some((x) => x.action === 'X 예약 환급'));
});

test('an expired plan stops an already queued public post and a downgraded Pro-only mail rule cannot send', async (t) => {
  const { api, signup, db, app, calls, env } = await setup(t);
  const actor = await signup('worker');
  env.SOCIAL_INBOX = '1';
  env.RESEND_API_KEY = 'local';
  env.AUTOMATION_EMAIL_FROM = 'test@example.test';
  await api('/api/billing/trial', { plan: 'pro' }, actor);
  db.prepare("INSERT INTO social_accounts VALUES('xqueue',?,'x','81','테스트','fixture')").run(actor.ws);
  db.prepare("INSERT INTO social_accounts VALUES('th',?,'threads','82','테스트','fixture')").run(
    actor.ws,
  );
  db.prepare("INSERT INTO engagement_accounts VALUES('th','threads','82',0,1)").run();
  const mail = { subject: '자료', text: '신청한 자료', link: 'https://example.com/resource' };
  const rule = await api(
    '/api/engagement/rules',
    { name: '신청 자료', account: 'th', post: 'P1', trigger: 'comment', mail, confirmMaterial: true },
    actor,
  );
  assert.equal(rule.status, 201, JSON.stringify(rule.data));
  const now = Date.now();
  db.prepare(
    "INSERT INTO engagement_events VALUES('evt','th','comment','c','p','name','send me','P1',?)",
  ).run(now);
  db.prepare(
    "INSERT INTO engagement_actions(id,event,rule,kind,request_key,payload,expires,state,updated,rule_version) VALUES('task','evt',?,'email','k',?,?,'queued',?,(SELECT revision FROM engagement_rules WHERE id=?))",
  ).run(
    rule.data.id,
    JSON.stringify({ email: 'recipient@example.test', mail }),
    now + day,
    now,
    rule.data.id,
  );
  const post = await api(
    '/api/posts',
    {
      status: 'scheduled',
      publishNow: true,
      targets: [{ channel: 'x', accountId: 'xqueue' }],
      text: '예약',
    },
    actor,
  );
  assert.equal(post.status, 201);
  const b = billingOrg({ db, workspaceId: actor.ws });
  db.prepare("UPDATE billing_org SET trial_plan='creator' WHERE org=?").run(b.org);
  assert.equal(
    (await api('/api/engagement/rules/' + rule.data.id, { enabled: true }, actor, { method: 'PATCH' }))
      .status,
    402,
  );
  await app.runEngagementQueue();
  assert.equal(
    db.prepare("SELECT state FROM engagement_actions WHERE id='task'").get().state,
    'cancelled',
  );
  db.prepare('UPDATE billing_org SET trial_end=? WHERE org=?').run(now - 1, b.org);
  await app.runDue();
  assert.equal(
    db.prepare('SELECT status FROM deliveries WHERE post_id=?').get(post.data.id).status,
    'failed',
  );
  assert.equal(calls.length, 0);
});

test('affiliate links, a verified first checkout discount, confirmed invoice and refund produce anonymous commission history', async (t) => {
  const { db, api, signup, event, f, sessions } = await setup(t);
  const sponsor = await signup('sponsor');
  const about = await api('/api/affiliate', null, sponsor);
  assert.equal(about.data.eligible, true);
  assert.equal(
    (
      await api(
        '/api/affiliate/join',
        { code: 'Media24', accepted: true, terms: about.data.terms },
        sponsor,
      )
    ).status,
    200,
  );
  assert.equal((await api('/api/affiliate/channels', { label: '블로그' }, sponsor)).status, 200);
  const dashboard = async () => (await api('/api/affiliate', null, sponsor)).data.dashboard;
  const d = await dashboard(),
    channel = d.channels[0].id;
  const visit = await api(
    '/r/affiliate/media24?channel=' + channel + '&plan=rank',
    null,
    {},
    { redirect: 'manual', headers: { referer: 'https://blog.example.org/posts/private?id=123' } },
  );
  assert.equal(visit.status, 302);
  assert.equal(visit.res.headers.get('location'), '/?plan=rank#billing');
  const cookie = visit.res.headers.get('set-cookie').split(';')[0],
    customer = await signup('referredcustomer', cookie);
  assert.equal((await api('/api/billing', null, customer)).data.referralCode, 'Media24');
  assert.equal((await api('/api/billing/trial', { plan: 'pro' }, customer)).status, 200);
  const spec = { kind: 'subscription', plan: 'pro', seats: 2, requestId: randomUUID() };
  f.couponPercent = 15;
  assert.equal((await api('/api/billing/checkout', spec, customer)).status, 503);
  f.couponPercent = 20;
  assert.equal((await api('/api/billing/checkout', spec, customer)).status, 200);
  const cs = sessions[0],
    now = Math.floor(Date.now() / 1000),
    period = { start: now - 4, end: now + 86400 * 30 };
  assert.equal(cs['discounts[0][coupon]'], 'first20');
  const data = [
    { price: 'price_pro', quantity: 1, amount: 99000, period },
    { price: 'price_seats', quantity: 2, amount: 14000, period },
  ];
  const invoice = {
    id: 'in_affiliate',
    customer: cs.customer,
    subscription: 'sub_fixture',
    amount_paid: 90400,
    currency: 'krw',
    created: now,
    status: 'paid',
    payment_intent: 'pi_affiliate',
    charge: 'ch_affiliate',
    lines: { data, has_more: false },
  };
  f.subscription = {
    id: 'sub_fixture',
    customer: cs.customer,
    metadata: { order: cs.client_reference_id },
    status: 'active',
    current_period_start: period.start,
    current_period_end: period.end,
    items: { data },
    latest_invoice: invoice,
  };
  assert.equal(
    (await event('invoice.paid', invoice, undefined, 't=1,v1=' + '00'.repeat(32))).status,
    400,
  );
  f.charge = {
    id: 'ch_affiliate',
    customer: cs.customer,
    payment_intent: 'pi_affiliate',
    status: 'succeeded',
    currency: 'krw',
    amount_captured: 90400,
    amount_refunded: 20000,
  };
  f.refunds = [
    {
      id: 're_affiliate',
      charge: 'ch_affiliate',
      payment_intent: 'pi_affiliate',
      currency: 'krw',
      amount: 20000,
      status: 'succeeded',
      created: now,
    },
  ];
  assert.equal((await event('charge.refunded', f.charge)).status, 200);
  assert.equal((await event('invoice.paid', invoice)).status, 200);
  assert.equal((await event('invoice.paid', invoice)).status, 200);
  assert.equal((await event('charge.refunded', f.charge)).status, 200);
  const after = await dashboard();
  assert.deepEqual(
    [after.visits, after.signups, after.trials, after.paying, after.active],
    [1, 1, 1, 1, 1],
  );
  assert.equal(after.sources[0].source, 'blog.example.org');
  assert.equal(after.sources[0].channel, '블로그');
  assert.equal(after.ledger.accrued, 21120);
  assert.equal(after.ledger.history.length, 1);
  assert.doesNotMatch(
    JSON.stringify(after),
    /referredcustomer|in_affiliate|pi_affiliate|ch_affiliate|private/,
  );
  const manual = await signup('manualbuyer');
  const entered = { ...spec, referralCode: 'media24', requestId: randomUUID() };
  assert.equal(
    (await api('/api/billing/checkout', { ...entered, referralCode: 'missingCODE' }, manual)).status,
    400,
  );
  assert.equal((await api('/api/billing/checkout', entered, manual)).status, 200);
  assert.equal(sessions[1]['discounts[0][coupon]'], 'first20');
  assert.equal(
    (await api('/api/billing/checkout', { ...entered, referralCode: 'different' }, manual)).status,
    409,
  );
  assert.equal((await dashboard()).referred, 2);
  assert.equal((await api('/api/affiliate/settle', { amount: 9999999 }, sponsor)).status, 404);
  db.prepare("UPDATE members SET role='client' WHERE user_id=?").run(sponsor.id);
  assert.deepEqual((await api('/api/affiliate', null, sponsor)).data, {
    eligible: false,
    terms: about.data.terms,
    dashboard: null,
  });
  assert.equal((await api('/api/affiliate/recipient', { name: 'new' }, sponsor)).status, 403);
  f.refunds[0].amount = 90400;
  f.refunds[0].id = 're_full';
  f.charge.amount_refunded = 90400;
  // Deleting a retired customer's organization cannot prevent a later canonical refund adjustment.
  db.prepare('DELETE FROM billing_org WHERE customer=?').run(cs.customer);
  f.refunds[0].amount = 70400;
  f.refunds.push({ ...f.refunds[0], id: 're_affiliate', amount: 20000 });
  assert.equal((await event('charge.refunded', f.charge)).status, 200);
  assert.equal(
    db.prepare("SELECT sum(amount) n FROM affiliate_refunds WHERE state='succeeded'").get().n,
    90400,
  );
});
