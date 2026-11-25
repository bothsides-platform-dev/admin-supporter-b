import { fail, transaction } from './common.js';

const idOf = (object) => (typeof object === 'string' ? object : object?.id);
const isId = (value, prefix) =>
  typeof value === 'string' && value.startsWith(prefix + '_') && /^[A-Za-z0-9_]{3,255}$/.test(value);
const requireMatch = (ok) => {
  if (!ok) fail(409, '충전 결제와 환불 영수증이 일치하지 않습니다.');
};
const refundTypes = new Set([
  'charge.refunded',
  'charge.refund.updated',
  'refund.created',
  'refund.updated',
  'refund.failed',
]);
const terminal = new Set(['failed', 'canceled']);

export function initRefunds(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS billing_topups(
    intent TEXT PRIMARY KEY, org TEXT NOT NULL REFERENCES billing_org(org) ON DELETE CASCADE, customer TEXT NOT NULL,
    order_id TEXT NOT NULL UNIQUE REFERENCES billing_orders(id) ON DELETE CASCADE, lot TEXT NOT NULL UNIQUE REFERENCES billing_lots(id) ON DELETE CASCADE,
    paid_won INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0, shortfall INTEGER NOT NULL DEFAULT 0,
    CHECK(shortfall>=0 AND shortfall<=revoked));
    CREATE TABLE IF NOT EXISTS billing_refunds(
      id TEXT PRIMARY KEY, org TEXT NOT NULL REFERENCES billing_org(org) ON DELETE CASCADE, customer TEXT NOT NULL,
      intent TEXT NOT NULL, charge TEXT NOT NULL, charged_won INTEGER NOT NULL, amount INTEGER NOT NULL, state TEXT NOT NULL, at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS billing_refund_intent ON billing_refunds(intent);
    CREATE TABLE IF NOT EXISTS billing_refund_changes(
      id INTEGER PRIMARY KEY, lot TEXT NOT NULL REFERENCES billing_lots(id) ON DELETE CASCADE, at INTEGER NOT NULL,
      reason TEXT NOT NULL, revoked_delta INTEGER NOT NULL, shortfall_delta INTEGER NOT NULL, balance_delta INTEGER NOT NULL);
  `);
}

function audit(db, lot, reason, revoked, shortfall, balance) {
  db.prepare(
    'INSERT INTO billing_refund_changes(lot,at,reason,revoked_delta,shortfall_delta,balance_delta) VALUES(?,?,?,?,?,?)',
  ).run(lot, Date.now(), reason, revoked, shortfall, balance);
}

function reconcile(db, intent) {
  const topup = db
    .prepare(
      'SELECT t.*,l.amount,l.remaining FROM billing_topups t JOIN billing_lots l ON l.id=t.lot WHERE t.intent=?',
    )
    .get(intent);
  if (!topup) return;
  const refunds = db.prepare('SELECT * FROM billing_refunds WHERE intent=?').all(intent);
  let total = 0;
  for (const r of refunds) {
    requireMatch(
      r.org === topup.org && r.customer === topup.customer && r.charged_won === topup.paid_won,
    );
    if (r.state === 'succeeded') total += r.amount;
  }
  requireMatch(total <= topup.paid_won);
  // Rounding once on the cumulative amount avoids multiplying rounding errors across partial refunds.
  const revoked = Number((BigInt(total) * BigInt(topup.amount)) / BigInt(topup.paid_won));
  const diff = revoked - topup.revoked;
  if (!diff) return;
  // On reversal, clear previously unrecovered credit before returning anything to the spendable balance.
  const remainingDelta =
    diff > 0 ? -Math.min(diff, topup.remaining) : Math.max(0, -diff - topup.shortfall);
  const lossDelta = diff + remainingDelta;
  db.prepare('UPDATE billing_lots SET remaining=remaining+? WHERE id=?').run(remainingDelta, topup.lot);
  db.prepare('UPDATE billing_topups SET revoked=?,shortfall=shortfall+? WHERE intent=?').run(
    revoked,
    lossDelta,
    intent,
  );
  audit(db, topup.lot, diff > 0 ? 'refund' : 'refund_reversal', diff, lossDelta, remainingDelta);
}

// Called inside the same transaction as returning AI or X reservations.
export function restoreCredits(db, lot, amount) {
  const t = db.prepare('SELECT intent,shortfall FROM billing_topups WHERE lot=?').get(lot);
  const absorb = Math.min(t?.shortfall ?? 0, amount);
  if (absorb) {
    db.prepare('UPDATE billing_topups SET shortfall=shortfall-? WHERE intent=?').run(absorb, t.intent);
    audit(db, lot, 'reservation_return', 0, -absorb, amount - absorb);
  }
  if (amount > absorb)
    db.prepare('UPDATE billing_lots SET remaining=remaining+? WHERE id=?').run(amount - absorb, lot);
}

// The caller has verified the Checkout signature/quote and inserted or found the original purchase lot.
export function recordTopup(db, b, order, session) {
  const intent = idOf(session.payment_intent),
    lot = 'purchase:' + order.checkout;
  requireMatch(
    isId(intent, 'pi') &&
      b.org === order.org &&
      idOf(session.customer) === b.customer &&
      session.id === order.checkout &&
      session.mode === 'payment' &&
      session.payment_status === 'paid' &&
      session.currency === 'krw' &&
      session.client_reference_id === order.id &&
      session.metadata?.order === order.id,
  );
  const quote = JSON.parse(order.spec).quote,
    row = db.prepare('SELECT org,kind,amount FROM billing_lots WHERE id=?').get(lot);
  requireMatch(
    row?.org === b.org &&
      row.kind === 'purchase' &&
      row.amount === quote?.spec.quantity &&
      quote.spec.kind === 'credit' &&
      Number.isSafeInteger(quote.total) &&
      quote.total > 0 &&
      session.amount_total === quote.total,
  );
  db.prepare(
    'INSERT OR IGNORE INTO billing_topups(intent,org,customer,order_id,lot,paid_won) VALUES(?,?,?,?,?,?)',
  ).run(intent, b.org, b.customer, order.id, lot, quote.total);
  const binding = db
    .prepare('SELECT org,customer,order_id,lot,paid_won FROM billing_topups WHERE intent=?')
    .get(intent);
  requireMatch(
    binding?.org === b.org &&
      binding.customer === b.customer &&
      binding.order_id === order.id &&
      binding.lot === lot &&
      binding.paid_won === quote.total,
  );
  reconcile(db, intent);
}

async function allObjects(api, path, query) {
  const items = [],
    seen = new Set();
  let cursor = '';
  do {
    const params = new URLSearchParams({
      ...query,
      limit: '100',
      ...(cursor ? { starting_after: cursor } : {}),
    });
    const page = await api(path + '?' + params);
    if (!Array.isArray(page.data) || typeof page.has_more !== 'boolean')
      fail(502, 'Stripe 환불 영수증 목록을 확인할 수 없습니다.');
    for (const item of page.data) {
      if (!item?.id || seen.has(item.id)) fail(502, 'Stripe 영수증 목록의 순서를 확인할 수 없습니다.');
      seen.add(item.id);
      items.push(item);
    }
    if (!page.has_more) break;
    if (!page.data.length) fail(502, 'Stripe 영수증 목록을 끝까지 읽지 못했습니다.');
    cursor = page.data.at(-1).id;
  } while (true);
  return items;
}

async function legacyPurchase(db, b, intent, paid, api) {
  const unmapped = db
    .prepare(
      `SELECT 1 FROM billing_orders o JOIN billing_lots l ON l.id='purchase:'||o.checkout
    WHERE o.org=? AND l.org=o.org AND o.state='paid' AND json_extract(o.spec,'$.quote.total')=?
      AND NOT EXISTS(SELECT 1 FROM billing_topups t WHERE t.order_id=o.id) LIMIT 1`,
    )
    .get(b.org, paid);
  if (!unmapped) return;
  const sessions = await allObjects(api, 'checkout/sessions', { payment_intent: intent });
  for (const s of sessions) {
    if (idOf(s.payment_intent) !== intent || idOf(s.customer) !== b.customer || s.mode !== 'payment')
      continue;
    const order = db
      .prepare("SELECT * FROM billing_orders WHERE org=? AND checkout=? AND state='paid'")
      .get(b.org, s.id);
    if (order && JSON.parse(order.spec).kind === 'credit') return { order, session: s };
  }
}

export async function reconcileRefundEvent(ctx, event, api) {
  if (!refundTypes.has(event.type)) return false;
  const { db } = ctx,
    object = event.data.object;
  const chargeId = event.type === 'charge.refunded' ? object.id : idOf(object.charge);
  if (!isId(chargeId, 'ch') && !isId(chargeId, 'py')) return true;
  const charge = await api('charges/' + chargeId);
  requireMatch(
    charge.id === chargeId &&
      (!object.customer || idOf(object.customer) === idOf(charge.customer)) &&
      (!object.payment_intent || idOf(object.payment_intent) === idOf(charge.payment_intent)),
  );
  const intent = idOf(charge.payment_intent),
    customer = idOf(charge.customer);
  if (!isId(intent, 'pi') || !customer || charge.currency !== 'krw') return true;
  const current = db.prepare('SELECT org,customer FROM billing_org WHERE customer=?').get(customer);
  const archived =
    !current &&
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='affiliate_sales'").get() &&
    db
      .prepare(
        `SELECT c.org,c.customer,s.captured FROM affiliate_customers c JOIN affiliate_sales s ON s.org=c.org WHERE c.customer=? AND (s.intent=? OR s.charge=?)`,
      )
      .get(customer, intent, chargeId);
  const b = current || archived;
  if (!b) return true;
  const paid = charge.amount_captured ?? charge.amount;
  requireMatch(charge.status === 'succeeded' && Number.isSafeInteger(paid) && paid > 0);
  const rows = await allObjects(api, 'refunds', { charge: chargeId });
  if (event.type !== 'charge.refunded' && !rows.some((r) => r.id === object.id))
    fail(503, '환불 영수증이 아직 조회되지 않습니다.');
  if (event.type === 'charge.refunded' && !rows.length)
    fail(503, '환불 영수증이 아직 조회되지 않습니다.');
  for (const r of rows)
    requireMatch(
      (isId(r.id, 're') || isId(r.id, 'pyr')) &&
        idOf(r.charge) === chargeId &&
        idOf(r.payment_intent) === intent &&
        r.currency === 'krw' &&
        Number.isSafeInteger(r.amount) &&
        r.amount > 0 &&
        r.amount <= paid &&
        Number.isSafeInteger(r.created) &&
        r.created > 0 &&
        ['pending', 'requires_action', 'succeeded', 'failed', 'canceled'].includes(r.status),
    );
  // Do not acknowledge a charge notification while Stripe's list still omits a newer refund.
  const listed = new Set(rows.map((r) => r.id));
  const listedWon = rows.reduce((sum, r) => sum + r.amount, 0);
  if (
    (charge.amount_refunded ?? 0) > listedWon ||
    (event.type === 'charge.refunded' && object.refunds?.data?.some((r) => !listed.has(r.id)))
  )
    fail(503, '환불 영수증이 아직 모두 조회되지 않습니다.');
  if (archived) {
    requireMatch(
      paid === archived.captured &&
        rows.filter((r) => r.status === 'succeeded').reduce((a, r) => a + r.amount, 0) <= paid,
    );
    transaction(db, () => {
      if (db.prepare('SELECT 1 FROM billing_events WHERE id=?').get(event.id)) return;
      const insert =
        db.prepare(`INSERT INTO affiliate_refunds VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state
        WHERE affiliate_refunds.org=excluded.org AND affiliate_refunds.intent=excluded.intent AND affiliate_refunds.amount=excluded.amount AND affiliate_refunds.state NOT IN ('failed','canceled')
        AND (affiliate_refunds.state<>'succeeded' OR excluded.state IN ('failed','canceled'))`);
      for (const r of rows)
        insert.run(r.id, b.org, intent, chargeId, r.amount, r.status, r.created * 1000);
      db.prepare('INSERT INTO billing_events VALUES(?,?)').run(event.id, Date.now());
    });
    return true;
  }
  const legacy = db.prepare('SELECT 1 FROM billing_topups WHERE intent=?').get(intent)
    ? null
    : await legacyPurchase(db, b, intent, paid, api);
  transaction(db, () => {
    if (db.prepare('SELECT 1 FROM billing_events WHERE id=?').get(event.id)) return;
    if (!db.prepare('SELECT 1 FROM billing_org WHERE org=? AND customer=?').get(b.org, customer))
      fail(503, '삭제된 조직의 환불 원장을 다시 확인합니다.');
    const known = db
      .prepare('SELECT org,customer,charge,charged_won FROM billing_refunds WHERE intent=? LIMIT 1')
      .get(intent);
    if (known)
      requireMatch(
        known.org === b.org &&
          known.customer === customer &&
          known.charge === chargeId &&
          known.charged_won === paid,
      );
    for (const r of rows) {
      const prior = db.prepare('SELECT * FROM billing_refunds WHERE id=?').get(r.id);
      if (prior) {
        requireMatch(
          prior.org === b.org &&
            prior.customer === customer &&
            prior.charge === chargeId &&
            prior.intent === intent &&
            prior.amount === r.amount,
        );
        // A slow read on another process cannot revive a failed refund or downgrade a confirmed refund to pending.
        if (terminal.has(prior.state) || (prior.state === 'succeeded' && !terminal.has(r.status)))
          continue;
        db.prepare('UPDATE billing_refunds SET state=? WHERE id=?').run(r.status, r.id);
      } else
        db.prepare('INSERT INTO billing_refunds VALUES(?,?,?,?,?,?,?,?,?)').run(
          r.id,
          b.org,
          customer,
          intent,
          chargeId,
          paid,
          r.amount,
          r.status,
          r.created * 1000,
        );
    }
    const total = db
      .prepare(
        "SELECT COALESCE(sum(amount),0) won FROM billing_refunds WHERE intent=? AND state='succeeded'",
      )
      .get(intent).won;
    requireMatch(total <= paid);
    if (legacy) recordTopup(db, b, legacy.order, legacy.session);
    else reconcile(db, intent);
    db.prepare('INSERT INTO billing_events VALUES(?,?)').run(event.id, Date.now());
  });
  return true;
}

export function creditRefunds(db, org) {
  const rows = db
    .prepare(
      `SELECT t.lot,max(r.at) at,sum(CASE WHEN r.state='succeeded' THEN r.amount ELSE 0 END) refundedWon,
    t.revoked,t.shortfall,(t.shortfall*t.paid_won/l.amount) shortfallWon
    FROM billing_topups t JOIN billing_refunds r ON r.intent=t.intent AND r.org=t.org JOIN billing_lots l ON l.id=t.lot
    WHERE t.org=? GROUP BY t.intent ORDER BY at DESC LIMIT 100`,
    )
    .all(org);
  const events =
    db.prepare(`SELECT at,reason,revoked_delta revoked,shortfall_delta shortfall,balance_delta balance
    FROM billing_refund_changes WHERE lot=? ORDER BY id DESC LIMIT 30`);
  return rows.map(({ lot, ...summary }) => ({ ...summary, changes: events.all(lot) }));
}
