import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHmac, randomUUID } from 'node:crypto';
import { createApp } from '../../server/app.js';
import { billingOrg } from '../../server/billing-store.js';

const cost = {
  creator: 39000,
  pro: 99000,
  team: 199000,
  pro_year: 831600,
  creator_year: 327600,
  team_year: 1671600,
  seats: 7000,
  seats_year: 58800,
  accounts: 7000,
  spaces: 7000,
  captures: 12000,
};
const ids = Object.fromEntries(Object.keys(cost).map((k) => [k, 'price_' + k]));
export async function upgradeFixture(initial = 'creator', cycle = 'month') {
  const start = Math.floor(Date.now() / 1000) - 86400 * 10,
    end = start + (cycle === 'month' ? 30 : 365) * 86400;
  const state = { response: 'paid', calls: [], charges: 0, cache: new Map(), changeAmount: 0 };
  const primary = 'price_' + initial + (cycle === 'year' ? '_year' : '');
  const customer = 'cus_test',
    sub = 'sub_test';
  state.sub = {
    id: sub,
    customer,
    status: 'active',
    collection_method: 'charge_automatically',
    current_period_start: start,
    current_period_end: end,
    latest_invoice: { id: 'in_baseline', status: 'paid', customer, subscription: sub },
    items: { has_more: false, data: [{ id: 'si_base', price: primary, quantity: 1 }] },
    schedule: null,
    pending_update: null,
  };
  const timePrice = (code) => cost[code.replace(/^price_/, '')];
  function compute(fields, prefix, at) {
    const old = state.sub.items.data,
      changed = structuredClone(old),
      involved = [];
    for (
      let i = 0;
      fields[prefix + '[' + i + '][price]'] || fields[prefix + '[' + i + '][deleted]'];
      i++
    ) {
      const key = prefix + '[' + i + ']',
        price = fields[key + '[price]'],
        qty = Number(fields[key + '[quantity]']),
        id = fields[key + '[id]'];
      const prev = id && changed.find((item) => item.id === id);
      if (prev) {
        involved.push({ ...prev, positive: false });
        prev.price = price;
        prev.quantity = qty;
      } else changed.push({ id: 'si_extra' + i, price, quantity: qty });
      involved.push({ price, quantity: qty, positive: true });
    }
    const base = changed.find((i) => i.id === 'si_base');
    const switched = base.price.endsWith('_year') !== state.sub.items.data[0].price.endsWith('_year');
    const next = switched ? at + (base.price.endsWith('_year') ? 365 : 30) * 86400 : end;
    const lines = involved.map((l) => {
      const full = switched && l.positive,
        amount = (l.positive ? 1 : -1) * Math.round(timePrice(l.price) * l.quantity * (full ? 1 : 0.5));
      return {
        price: l.price,
        quantity: l.quantity,
        amount,
        subscription: sub,
        proration: !full,
        period: { start: at, end: full ? next : end },
      };
    });
    if (state.changeAmount) lines.at(-1).amount += state.changeAmount;
    return {
      changed,
      next,
      switched,
      lines,
      total: Math.max(
        0,
        lines.reduce((n, l) => n + l.amount, 0),
      ),
    };
  }
  function pay() {
    const inv = state.sub.latest_invoice,
      x = state.out;
    state.sub.items = { has_more: false, data: structuredClone(x.changed) };
    if (x.switched) state.sub.current_period_start = x.at;
    state.sub.current_period_end = x.next;
    state.sub.pending_update = null;
    inv.status = 'paid';
    inv.amount_paid = inv.amount_due;
    inv.amount_remaining = 0;
    return inv;
  }
  state.pay = pay;
  const dir = await mkdtemp(join(tmpdir(), 'upgrade-fixture-'));
  const env = {
    BILLING_MODE: 'managed',
    BILLING_PRICES: JSON.stringify(ids),
    STRIPE_WEBHOOK_SECRET: 'whsec_fixture',
    STRIPE_SECRET_KEY: 'sk_test_fixture',
  };
  const app = createApp({
    origin: 'http://127.0.0.1:0',
    dataDir: dir,
    env,
    request: async (raw, options = {}) => {
      const u = new URL(raw),
        p = u.pathname.replace('/v1/', ''),
        f = Object.fromEntries(options.body || []),
        key = options.headers?.['Idempotency-Key'];
      assert.equal(u.origin, 'https://api.stripe.com');
      assert.equal(options.headers['Stripe-Version'], '2024-06-20');
      assert.equal(options.headers.Authorization, 'Bearer sk_test_fixture');
      state.calls.push({ p, f, key, method: options.method });
      if (key && state.cache.has(key)) return Response.json(state.cache.get(key));
      let out;
      if (p.startsWith('prices/')) {
        const price = p.slice(7),
          code = price.slice(6);
        out = {
          id: price,
          active: true,
          currency: 'krw',
          unit_amount: cost[code],
          billing_scheme: 'per_unit',
          type: 'recurring',
          recurring: { interval: code.endsWith('_year') ? 'year' : 'month', interval_count: 1 },
        };
      } else if (p === 'invoices/create_preview') {
        const at = Number(f['subscription_details[proration_date]']);
        assert.equal(f.customer, customer);
        assert.equal(f.subscription, sub);
        assert.equal(f['subscription_details[proration_behavior]'], 'always_invoice');
        const x = compute(f, 'subscription_details[items]', at);
        out = {
          id: 'upcoming_in_preview',
          customer,
          subscription: sub,
          currency: 'krw',
          amount_due: x.total,
          lines: { data: x.lines, has_more: false },
        };
        if (state.adjustPreview) await state.adjustPreview(out);
      } else if (p === 'subscriptions/' + sub && !options.body) out = state.sub;
      else if (p === 'subscriptions/' + sub && options.body) {
        assert.equal(f.proration_behavior, 'always_invoice');
        assert.equal(f.payment_behavior, 'pending_if_incomplete');
        assert.ok(key?.startsWith('org-upgrade-'));
        if (state.response === 'decline')
          return Response.json({ error: { type: 'invalid_request_error' } }, { status: 400 });
        const at = Number(f.proration_date),
          x = compute(f, 'items', at);
        state.out = { ...x, at };
        state.charges++;
        state.sub.latest_invoice = {
          id: 'in_upgrade' + state.charges,
          status: 'open',
          created: at,
          customer,
          subscription: sub,
          currency: 'krw',
          billing_reason: 'subscription_update',
          amount_due: x.total,
          amount_paid: 0,
          amount_remaining: x.total,
          hosted_invoice_url: 'https://invoice.stripe.com/i/fixture',
          lines: { data: x.lines, has_more: false },
        };
        state.sub.pending_update = { expires_at: at + 72000 };
        if (['paid', 'lost'].includes(state.response)) pay();
        out = state.sub;
        state.cache.set(key, structuredClone(out));
        if (state.response === 'lost') throw Error('response lost after successful payment');
      } else if (p.startsWith('invoices/') && p.slice(9) === state.sub.latest_invoice.id)
        out = state.sub.latest_invoice;
      else throw new Error('Unexpected provider API ' + p);
      return Response.json(out);
    },
  });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  async function api(path, body, actor = {}) {
    const res = await fetch(origin + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        ...(body && { 'Content-Type': 'application/json' }),
        ...(actor.cookie && { Cookie: actor.cookie }),
        ...(actor.ws && { 'X-Workspace-Id': actor.ws }),
      },
      ...(body && { body: JSON.stringify(body) }),
    });
    return { status: res.status, data: await res.json() };
  }
  async function user(name) {
    const resp = await fetch(origin + '/api/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, email: name + '@example.test', password: 'billing-test-password' }),
    });
    const cookie = resp.headers.get('set-cookie').split(';')[0];
    const sess = (await api('/api/session', null, { cookie })).data;
    return { cookie, ws: sess.workspaces[0].id, id: sess.user.id };
  }
  const actor = await user('owner'),
    org = billingOrg({ db: app.db, workspaceId: actor.ws }).org;
  app.db
    .prepare(
      'UPDATE billing_org SET enrolled=1,customer=?,subscription=?,paid_plan=?,start=?,end=?,cycle=? WHERE org=?',
    )
    .run(customer, sub, initial, start * 1000, end * 1000, cycle, org);
  const event = async (id = 'evt_' + randomUUID().replaceAll('-', '')) => {
    const raw = JSON.stringify({
        id,
        livemode: false,
        type: 'invoice.paid',
        data: { object: state.sub.latest_invoice },
      }),
      now = Math.floor(Date.now() / 1000),
      sig = createHmac('sha256', env.STRIPE_WEBHOOK_SECRET)
        .update(now + '.' + raw)
        .digest('hex');
    return fetch(origin + '/webhooks/stripe', {
      method: 'POST',
      headers: { 'stripe-signature': 't=' + now + ',v1=' + sig },
      body: raw,
    });
  };
  return {
    state,
    app,
    org,
    actor,
    origin,
    api,
    user,
    event,
    quote: (spec, who = actor) => api('/api/billing/quote', spec, who),
    confirm: (q, who = actor) =>
      api('/api/billing/change', { quoteId: q.quoteId, requestId: q.quoteId, confirmedWon: q.due }, who),
    bill: async () => (await api('/api/billing', null, actor)).data,
    close: async () => {
      app.server.closeAllConnections();
      await new Promise((r) => app.server.close(r));
      app.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}
