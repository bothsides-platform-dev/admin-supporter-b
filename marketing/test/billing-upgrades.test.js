import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { upgradeFixture } from '../e2e/fixtures/billing-upgrades.js';

test('two independently approved quotes preserve only the change authorized against the original plan', async (t) => {
  const f = await upgradeFixture();
  t.after(f.close);
  const fast = (await f.quote({ plan: 'pro', cycle: 'month' })).data;
  const slow = (await f.quote({ plan: 'team', cycle: 'month' })).data;
  const waiting = Promise.withResolvers(),
    resume = Promise.withResolvers();
  f.state.adjustPreview = async () => {
    f.state.adjustPreview = null;
    waiting.resolve();
    await resume.promise;
  };
  const delayed = f.confirm(slow);
  await waiting.promise;
  try {
    assert.equal((await f.confirm(fast)).data.state, 'paid');
  } finally {
    resume.resolve();
  }
  assert.equal((await delayed).status, 409);
  assert.equal(f.state.charges, 1);
  assert.equal((await f.bill()).plan, 'pro');
});

test('a renewal included in a preview is separated only when the entire invoice is accounted for', async (t) => {
  const f = await upgradeFixture();
  t.after(f.close);
  const form = { plan: 'pro', cycle: 'month' };
  let tax = 0;
  f.state.adjustPreview = (inv) => {
    const start = f.state.sub.current_period_end;
    inv.lines.data.push({
      price: 'price_pro',
      quantity: 1,
      amount: 99000,
      subscription: f.state.sub.id,
      proration: false,
      period: { start, end: start + 30 * 86400 },
    });
    inv.amount_due += 99000 + tax;
    inv.total_tax_amounts = [{ amount: tax }];
  };
  const q = (await f.quote(form)).data;
  assert.equal(q.due, 30000);
  tax = 19;
  assert.equal((await f.confirm(q)).status, 409);
  assert.equal(f.state.charges, 0);
  tax = 0;
  assert.equal((await f.confirm(q)).data.state, 'paid');
  assert.equal(f.state.charges, 1);
});

test('an expired or superseded quote cannot start a charge', async (t) => {
  const f = await upgradeFixture('pro');
  t.after(f.close);
  const q = (await f.quote({ plan: 'pro', cycle: 'month', seats: 1 })).data;
  f.app.db
    .prepare("UPDATE billing_orders SET spec=json_set(spec,'$.expires',0) WHERE id=?")
    .run(q.quoteId);
  assert.equal((await f.confirm(q)).status, 409);
  assert.equal(f.state.charges, 0);
  const later = (await f.quote({ plan: 'team', cycle: 'month' })).data;
  f.state.sub.schedule = 'sub_sched_new';
  assert.equal((await f.confirm(later)).status, 409);
  assert.equal(f.state.charges, 0);
});

test('only the organization owner can accept the provider’s pinned quote, with an unchanged amount and item plan', async (t) => {
  const f = await upgradeFixture('pro');
  t.after(f.close);
  const member = await f.user('member');
  f.app.db.prepare("INSERT INTO members VALUES(?,?,'member')").run(f.actor.ws, member.id);
  const form = { plan: 'team', cycle: 'month', seats: 1 };
  assert.equal((await f.quote(form, { ...member, ws: f.actor.ws })).status, 403);
  const q = (await f.quote(form)).data;
  assert.equal(q.timing, 'now');
  assert.equal(q.total, 206000);
  assert.equal(q.due, 53500);
  assert.equal(q.nextAt, f.state.sub.current_period_end * 1000);
  assert.equal(f.state.charges, 0);
  assert.equal((await f.bill()).plan, 'pro');
  assert.equal((await f.confirm(q, { ...member, ws: f.actor.ws })).status, 403);
  assert.equal((await f.confirm({ ...q, due: 1 })).status, 409);
  assert.equal(
    (
      await f.api(
        '/api/billing/change',
        { ...form, confirmedWon: q.total, requestId: randomUUID() },
        f.actor,
      )
    ).status,
    409,
  );
  f.state.changeAmount = 4;
  assert.equal((await f.confirm(q)).status, 409);
  assert.equal(f.state.charges, 0);
  f.state.changeAmount = 0;
  const r = await f.confirm(q);
  assert.equal(r.status, 200, JSON.stringify(r));
  assert.equal(r.data.state, 'paid');
  const b = await f.bill();
  assert.equal(b.plan, 'team');
  assert.equal(b.limits.seats, 6);
  assert.equal(b.openUpgrade, null);
  assert.equal((await f.confirm(q)).data.state, 'paid');
  assert.equal(f.state.charges, 1);
  await f.event('evt_repeat');
  await f.event('evt_repeat');
  assert.equal((await f.bill()).invoices.length, 1);
});
test('an open invoice preserves paid entitlements and the previously scheduled downgrade, with only one charge', async (t) => {
  const f = await upgradeFixture('pro');
  t.after(f.close);
  f.state.response = 'open';
  const pending = {
    spec: { plan: 'creator', cycle: 'month' },
    at: f.state.sub.current_period_end * 1000,
    total: 39000,
  };
  f.state.sub.schedule = 'sub_sched_downgrade';
  f.app.db.prepare('UPDATE billing_org SET pending=? WHERE org=?').run(JSON.stringify(pending), f.org);
  const q = (await f.quote({ plan: 'pro', cycle: 'month', seats: 2 })).data;
  assert.equal(q.due, 7000);
  const [a, b] = await Promise.all([f.confirm(q), f.confirm(q)]);
  assert.ok([a, b].some((r) => r.status === 200));
  assert.equal(f.state.charges, 1);
  const before = await f.bill();
  assert.equal(before.openUpgrade.state, 'awaiting');
  assert.equal(before.openUpgrade.paymentUrl, 'https://invoice.stripe.com/i/fixture');
  assert.equal(before.limits.seats, 3);
  assert.deepEqual(before.pending, pending);
  await f.confirm(q);
  assert.equal(f.state.charges, 1);
  assert.equal((await f.quote({ plan: 'team', cycle: 'month' })).status, 409);
  f.state.pay();
  await f.event('evt_paid');
  const paid = await f.bill();
  assert.equal(paid.limits.seats, 5);
  assert.deepEqual(paid.pending, pending);
  assert.equal(f.state.sub.schedule, 'sub_sched_downgrade');
  assert.ok(!f.state.calls.some((c) => c.p.startsWith('subscription_schedules')));
});
test('lost final response recovers the exact paid receipt without issuing a second purchase', async (t) => {
  const f = await upgradeFixture();
  t.after(f.close);
  f.state.response = 'lost';
  const q = (await f.quote({ plan: 'team', cycle: 'month' })).data;
  assert.equal((await f.confirm(q)).status, 503);
  assert.equal(f.state.charges, 1);
  let b = await f.bill();
  assert.equal(b.plan, 'creator');
  assert.equal(b.openUpgrade.quoteId, q.quoteId);
  const r = await f.confirm(q);
  assert.equal(r.data.state, 'paid');
  assert.equal(f.state.charges, 1);
  assert.equal((await f.bill()).plan, 'team');
});
test('different invoice amounts, periods, target items and customer cannot unlock a mismatched receipt', async (t) => {
  const f = await upgradeFixture();
  t.after(f.close);
  f.state.response = 'open';
  const q = (await f.quote({ plan: 'pro', cycle: 'month' })).data;
  await f.confirm(q);
  f.state.pay();
  const snapshot = structuredClone(f.state.sub);
  for (const change of [
    (s) => {
      s.latest_invoice.amount_paid = 1;
    },
    (s) => {
      s.latest_invoice.customer = 'cus_else';
    },
    (s) => {
      s.latest_invoice.amount_remaining = 25;
    },
    (s) => {
      s.latest_invoice.lines.data[0].period.start++;
    },
    (s) => {
      s.items.data[0].price = 'price_team';
    },
    (s) => {
      s.latest_invoice.paid_out_of_band = true;
    },
  ]) {
    f.state.sub = structuredClone(snapshot);
    change(f.state.sub);
    await f.event();
    assert.equal((await f.bill()).plan, 'creator');
  }
  assert.equal((await f.confirm(q)).data.needsReview, true);
  assert.equal(f.state.charges, 1);
  f.state.sub = snapshot;
  await f.event();
  assert.equal((await f.bill()).plan, 'pro');
});
test('a confirmed decline and an expired open payment allow a fresh quote without promoting the account', async (t) => {
  const f = await upgradeFixture();
  t.after(f.close);
  f.state.response = 'decline';
  const q = (await f.quote({ plan: 'pro', cycle: 'month' })).data;
  assert.equal((await f.confirm(q)).status, 502);
  assert.equal((await f.bill()).openUpgrade, null);
  f.state.response = 'open';
  const q2 = (await f.quote({ plan: 'pro', cycle: 'month' })).data;
  await f.confirm(q2);
  f.state.sub.latest_invoice.status = 'void';
  f.state.sub.pending_update = null;
  assert.equal((await f.confirm(q2)).data.state, 'closed');
  assert.equal((await f.bill()).plan, 'creator');
  assert.equal(f.state.charges, 1);
  f.state.response = 'paid';
  const fresh = await f.quote({ plan: 'pro', cycle: 'month' });
  assert.equal(fresh.status, 200);
  assert.equal((await f.confirm(fresh.data)).data.state, 'paid');
  assert.equal(f.state.charges, 2);
  assert.equal((await f.bill()).plan, 'pro');
});
test('provider confirms a longer billing cycle; a cheaper plan stays scheduled at renewal', async (t) => {
  const f = await upgradeFixture('pro');
  t.after(f.close);
  const down = await f.quote({ plan: 'creator', cycle: 'month' });
  assert.equal(down.data.timing, 'renewal');
  const q = (await f.quote({ plan: 'pro', cycle: 'year' })).data;
  assert.equal(q.timing, 'now');
  assert.ok(q.nextAt > q.previousEnd);
  assert.equal(q.due, 831600 - 49500);
  assert.equal((await f.confirm(q)).data.state, 'paid');
  assert.equal((await f.bill()).cycle, 'year');
});
test('a higher plan with a shorter cycle can shorten the original renewal date after receipt verification', async (t) => {
  const f = await upgradeFixture('pro', 'year');
  t.after(f.close);
  const q = (await f.quote({ plan: 'team', cycle: 'month' })).data;
  // A provider may return a customer balance credit for unused annual time; no negative charge is authorized.
  assert.equal(q.due, 0);
  assert.ok(q.nextAt < q.previousEnd);
  assert.equal((await f.confirm(q)).data.state, 'paid');
});


test('a mobile rank capture add-on is applied once after the paid proration, then may be removed at renewal',async(t)=>{
  const f=await upgradeFixture('pro');
  t.after(f.close);
  f.state.response='open';
  const quote=await f.quote({plan:'pro',cycle:'month',captures:1});
  assert.equal(quote.status,200);
  const q=quote.data;
  assert.equal(q.due,6000);
  assert.equal(q.target.captures,1);
  assert.equal((await f.confirm(q)).status,200);
  assert.ok(!(await f.bill()).extras.captures);
  f.state.pay();
  await f.event('evt_capture_paid');
  await f.event('evt_capture_paid');
  assert.equal((await f.bill()).extras.captures,1);
  assert.equal(f.state.charges,1);
  const remove=await f.quote({plan:'pro',cycle:'month',captures:0});
  assert.equal(remove.status,200);
  assert.notEqual(remove.data.timing,'now');
});
