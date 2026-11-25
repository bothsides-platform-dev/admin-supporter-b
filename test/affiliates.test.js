import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createApp } from '../server/app.js';
import { addWorkspace } from '../server/access.js';
import { seal } from '../server/social.js';
import {
  affiliateInvoice,
  affiliateSubscription,
  bindReferral,
  commissionState,
  firstReferral,
  lastClosed,
  recordSettlement,
} from '../server/affiliate-ledger.js';

const jan = Date.parse('2024-01-31T23:59:00+09:00'),
  mar = Date.parse('2024-03-15T03:00:00+09:00');
const map = {
  team: 'price_team',
  team_year: 'price_team_year',
  seats: 'price_seats',
  captures: 'price_captures',
};
function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'affiliate-ledger-')),
    app = createApp({ dataDir: dir, env: {} }),
    db = app.db;
  t.after(() => {
    app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const key = readFileSync(join(dir, 'credential.key'));
  const user = (id) => {
    db.prepare("INSERT INTO users VALUES(?,?,?,'')").run(id, id + '@example.test', id);
    const ws = addWorkspace(db, '워크스페이스', id);
    const org = db.prepare('SELECT org FROM workspace_org WHERE workspace_id=?').get(ws).org;
    const customer = 'cus_' + id;
    db.prepare('UPDATE billing_org SET customer=? WHERE org=?').run(customer, org);
    return { org, customer, ws };
  };
  const sponsor = user('partner');
  db.prepare('INSERT INTO affiliate_partners VALUES(?,?,?,?,?,?)').run(
    'partner',
    'partner',
    'Media99',
    'terms',
    jan - 86400000,
    seal({ name: '제휴팀' }, key),
  );
  const register = (id, self = false) => {
    const b = self ? sponsor : user(id);
    bindReferral(db, b.org, 'partner', 'signup', null, 'direct', jan - 10000);
    return b;
  };
  function sale(b, id, amount, cycle = 'month', at = jan, lines, card) {
    const sub = { id: 'sub_' + id },
      v = {
        id: 'in_' + id,
        status: 'paid',
        customer: b.customer,
        subscription: sub.id,
        created: Math.floor(at / 1000),
        amount_paid: amount,
        currency: 'krw',
        payment_intent: 'pi_' + id,
        charge: card
          ? { id: 'ch_' + id, payment_method_details: { card: { fingerprint: card } } }
          : 'ch_' + id,
        lines: {
          data: lines || [{ price: cycle === 'year' ? 'price_team_year' : 'price_team', amount }],
          has_more: false,
        },
      };
    affiliateInvoice(db, b, v, sub, cycle, map, key);
    return sub;
  }
  const cli = (...args) =>
    JSON.parse(
      execFileSync(process.execPath, ['server/affiliate-settlements.js', ...args], {
        env: { ...process.env, DATA_DIR: dir },
        encoding: 'utf8',
      }),
    );
  return { db, sponsor, register, user, sale, cli };
}
test('Korean month-end accrual, carry forward, local proof recording, refund offsets and cancellation of annual installments', (t) => {
  const { db, register, sale, cli } = setup(t),
    first = register('first'),
    second = register('second');
  const annual = sale(first, 'annual', 2400000, 'year');
  assert.equal(lastClosed(Date.parse('2024-01-31T15:00:00Z')), '2024-01');
  assert.equal(commissionState(db, 'partner', '2024-01', mar).eligible, false);
  sale(second, 'monthly', 199000);
  let state = commissionState(db, 'partner', '2024-01', mar);
  assert.equal(state.closed, 119700);
  assert.equal(state.customers, 2);
  assert.equal(state.eligible, true);
  assert.equal(state.accrued, 179700);
  const proof = {
    code: 'Media99',
    amount: 119700,
    period: '2024-01',
    reference: 'wise-receipt-demo',
    reviewed: true,
  };
  assert.throws(() => recordSettlement(db, { ...proof, reviewed: false }, mar));
  assert.throws(() => recordSettlement(db, { ...proof, amount: 110000 }, mar));
  const review = cli('review', 'Media99');
  assert.equal(review.recipient.name, '제휴팀');
  assert.equal(review.customers.length, 2);
  const paid = cli('record', 'Media99', '2024-01', '119700', proof.reference, '--reviewed');
  assert.deepEqual(recordSettlement(db, proof, mar), paid);
  assert.throws(() => recordSettlement(db, { ...proof, period: '2024-02' }, mar));
  assert.equal(commissionState(db, 'partner', '2024-02', mar).closed, 60000);
  db.prepare(
    "INSERT INTO affiliate_refunds VALUES('re_partial',?,'pi_monthly','ch_monthly',99500,'succeeded',?)",
  ).run(second.org, mar);
  assert.equal(commissionState(db, 'partner', '2024-02', mar).closed, 30150);
  affiliateSubscription(
    db,
    first,
    { ...annual, status: 'active', cancel_at_period_end: true, canceled_at: mar / 1000 },
    mar,
  );
  const may = Date.parse('2024-05-16T00:00:00Z');
  assert.equal(commissionState(db, 'partner', '2024-04', may).accrued, 149850);
  affiliateSubscription(
    db,
    first,
    {
      ...annual,
      status: 'canceled',
      ended_at: may / 1000,
      cancellation_details: { reason: 'cancellation_requested' },
    },
    may,
  );
  sale(first, 'subsequent', 399000, 'month', may + 86400000);
  assert.equal(
    commissionState(db, 'partner', '2024-06', Date.UTC(2024, 7)).history.find(
      (x) => x.paidWon === 399000,
    ).status,
    'excluded',
  );
  assert.equal(cli('preview', 'Media99', '2024-02').closed, 30150);
});
test('only paid subscription and seat lines count; organization and shared payment methods earn no commission', (t) => {
  const { db, sponsor, user, register, sale } = setup(t),
    self = register('own', true),
    other = register('other'),
    late = user('late');
  assert.equal(firstReferral(db, { ...self, paid_plan: '' }, 'Media99'), 'Media99');
  assert.throws(() => firstReferral(db, { ...self, paid_plan: 'team' }, 'Media99'));
  assert.equal(firstReferral(db, late, 'media99'), 'Media99');
  const items = [
    { price: 'price_team', amount: 100000, discount_amounts: [{ amount: 20000 }] },
    { price: 'price_seats', amount: 10000, discount_amounts: [{ amount: 2000 }] },
    { price: 'price_captures', amount: 40000, discount_amounts: [{ amount: 8000 }] },
  ];
  sale(other, 'mixed', 120000, 'month', jan, items);
  sale(other, 'samecard', 100000, 'month', jan, null, 'matching_demo_fingerprint');
  sale(sponsor, 'own', 100000, 'month', jan, null, 'matching_demo_fingerprint');
  const state = commissionState(db, 'partner', '2024-01', mar);
  assert.equal(state.accrued, 26400);
  assert.equal(state.customers, 1);
  assert.equal(state.history.filter((i) => i.status === 'excluded').length, 2);
  assert.doesNotMatch(
    JSON.stringify(db.prepare('SELECT * FROM affiliate_payment_methods').all()),
    /matching_demo_fingerprint/,
  );
  db.prepare(
    "INSERT INTO affiliate_refunds VALUES('re_half',?,'pi_mixed','ch_mixed',60000,'succeeded',?)",
  ).run(other.org, mar);
  assert.equal(commissionState(db, 'partner', '2024-02', mar).accrued, 13200);
});
test('a failed payment interruption can resume earnings for a replacement subscription', (t) => {
  const { db, register, sale } = setup(t),
    buyer = register('buyer'),
    old = sale(buyer, 'original', 100000, 'year');
  affiliateSubscription(
    db,
    buyer,
    {
      ...old,
      status: 'canceled',
      ended_at: mar / 1000,
      cancellation_details: { reason: 'payment_failed' },
    },
    mar,
  );
  sale(buyer, 'recovery', 100000, 'month', mar + 86400000);
  const next = commissionState(db, 'partner', '2024-03', Date.UTC(2024, 4));
  assert.equal(next.history.find((x) => x.months === 1).earned, 30000);
  assert.equal(next.history.find((x) => x.months === 12).installments, 2);
});
