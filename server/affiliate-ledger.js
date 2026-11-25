import { createHmac, randomUUID } from 'node:crypto';
import { digest, fail, transaction } from './common.js';

const day = 86400000;
const kst = 9 * 3600000;
export const referralDays = 60;
export const minimumPayout = 100000;

export function initAffiliates(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS affiliate_partners(id TEXT PRIMARY KEY,user TEXT UNIQUE REFERENCES users(id) ON DELETE SET NULL,
      code TEXT NOT NULL UNIQUE COLLATE NOCASE,consent TEXT NOT NULL,joined INTEGER NOT NULL,payee TEXT);
    CREATE TABLE IF NOT EXISTS affiliate_channels(id TEXT PRIMARY KEY,partner TEXT NOT NULL REFERENCES affiliate_partners(id),label TEXT NOT NULL COLLATE NOCASE, UNIQUE(partner,label));
    CREATE TABLE IF NOT EXISTS affiliate_visits(token TEXT PRIMARY KEY,partner TEXT NOT NULL,channel TEXT,source TEXT NOT NULL,at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS affiliate_visits_partner ON affiliate_visits(partner,at);
    CREATE TABLE IF NOT EXISTS affiliate_customers(org TEXT PRIMARY KEY,partner TEXT NOT NULL REFERENCES affiliate_partners(id),channel TEXT,at INTEGER NOT NULL,
      method TEXT NOT NULL,source TEXT NOT NULL,payer TEXT NOT NULL,customer TEXT,self INTEGER NOT NULL DEFAULT 0,trial INTEGER NOT NULL DEFAULT 0,ended INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS affiliate_customers_partner ON affiliate_customers(partner);
    CREATE TABLE IF NOT EXISTS affiliate_pauses(subscription TEXT NOT NULL,start INTEGER NOT NULL,end INTEGER,PRIMARY KEY(subscription,start));
    CREATE UNIQUE INDEX IF NOT EXISTS affiliate_open_pause ON affiliate_pauses(subscription) WHERE end IS NULL;
    CREATE TABLE IF NOT EXISTS affiliate_payment_methods(org TEXT NOT NULL, fingerprint TEXT NOT NULL, PRIMARY KEY(org,fingerprint));
    CREATE TABLE IF NOT EXISTS affiliate_sales(invoice TEXT PRIMARY KEY,org TEXT NOT NULL REFERENCES affiliate_customers(org),subscription TEXT NOT NULL,
      intent TEXT,charge TEXT,fingerprint TEXT,amount INTEGER NOT NULL,captured INTEGER NOT NULL,months INTEGER NOT NULL,at INTEGER NOT NULL,excluded INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS affiliate_sales_org ON affiliate_sales(org);
    CREATE TABLE IF NOT EXISTS affiliate_refunds(id TEXT PRIMARY KEY,org TEXT NOT NULL,intent TEXT NOT NULL,charge TEXT NOT NULL,amount INTEGER NOT NULL,state TEXT NOT NULL,at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS affiliate_refunds_charge ON affiliate_refunds(org,charge,intent);
    CREATE TABLE IF NOT EXISTS affiliate_payouts(id TEXT PRIMARY KEY,partner TEXT NOT NULL REFERENCES affiliate_partners(id),period TEXT NOT NULL,
      reference TEXT UNIQUE NOT NULL,amount INTEGER NOT NULL,at INTEGER NOT NULL,UNIQUE(partner,period));
    CREATE TABLE IF NOT EXISTS affiliate_payout_lines(payout TEXT REFERENCES affiliate_payouts(id),invoice TEXT REFERENCES affiliate_sales(invoice),amount INTEGER NOT NULL,
      PRIMARY KEY(payout,invoice));
    CREATE TRIGGER IF NOT EXISTS affiliate_erase_recipient AFTER UPDATE OF user ON affiliate_partners WHEN NEW.user IS NULL
      BEGIN UPDATE affiliate_partners SET payee=NULL WHERE id=NEW.id; END;
    CREATE TRIGGER IF NOT EXISTS affiliate_trial AFTER UPDATE OF trial_start ON billing_org WHEN NEW.trial_start>0
      BEGIN UPDATE affiliate_customers SET trial=NEW.trial_start WHERE org=NEW.org; END;
    CREATE TRIGGER IF NOT EXISTS affiliate_archive_org BEFORE DELETE ON billing_org BEGIN
      DELETE FROM affiliate_payment_methods WHERE org=OLD.org;
      UPDATE affiliate_customers SET ended=CASE WHEN ended=0 THEN unixepoch('subsec')*1000 ELSE ended END WHERE org=OLD.org;
    END;
    CREATE TRIGGER IF NOT EXISTS affiliate_refund_receipt AFTER INSERT ON billing_refunds
      WHEN EXISTS(SELECT 1 FROM affiliate_customers WHERE org=NEW.org)
      BEGIN INSERT OR IGNORE INTO affiliate_refunds VALUES(NEW.id,NEW.org,NEW.intent,NEW.charge,NEW.amount,NEW.state,NEW.at); END;
    CREATE TRIGGER IF NOT EXISTS affiliate_refund_change AFTER UPDATE OF state ON billing_refunds
      BEGIN UPDATE affiliate_refunds SET state=NEW.state WHERE id=NEW.id; END;`);
}

export function selfReferral(db, org, partner) {
  return !!db
    .prepare(
      `SELECT 1 FROM affiliate_partners a JOIN members m ON a.user=m.user_id
    JOIN workspace_org w ON w.workspace_id=m.workspace_id WHERE a.id=? AND w.org=?`,
    )
    .get(partner, org);
}
export function bindReferral(db, org, partner, method, channel, source, now = Date.now()) {
  const prior = db.prepare('SELECT partner FROM affiliate_customers WHERE org=?').get(org);
  if (prior && prior.partner !== partner) fail(409, '이미 가입할 때 다른 추천 코드가 등록되었습니다.');
  if (!prior)
    db.prepare(
      `INSERT INTO affiliate_customers(org,partner,channel,at,method,source,payer,self,trial)
    SELECT org,?,?,?,?,?,?,?,trial_start FROM billing_org WHERE org=?`,
    ).run(
      partner,
      channel,
      now,
      method,
      source,
      digest(db.prepare('SELECT owner FROM organizations WHERE id=?').get(org).owner),
      +selfReferral(db, org, partner),
      org,
    );
}
export function firstReferral(db, b, code) {
  if (code && (typeof code !== 'string' || !/^[A-Za-z0-9]{4,20}$/.test(code)))
    fail(400, '추천 코드를 확인하세요.');
  const previous =
    b.paid_plan ||
    db.prepare('SELECT 1 FROM billing_invoices WHERE org=? AND amount>0 LIMIT 1').get(b.org);
  if (previous && code) fail(409, '추천 코드는 첫 유료 결제에만 사용할 수 있습니다.');
  if (previous) return null;
  if (code) {
    const partner = db
      .prepare('SELECT id FROM affiliate_partners WHERE code=? AND user IS NOT NULL')
      .get(code);
    if (!partner) fail(400, '사용할 수 없는 추천 코드입니다.');
    bindReferral(db, b.org, partner.id, 'checkout', null, '직접 입력');
  }
  return (
    db
      .prepare(
        'SELECT p.code FROM affiliate_customers c JOIN affiliate_partners p ON p.id=c.partner WHERE c.org=? AND p.user IS NOT NULL',
      )
      .get(b.org)?.code || null
  );
}
const entity = (v) => (typeof v === 'string' ? v : v?.id);
function cardMatch(db, partner, fingerprint) {
  if (!fingerprint) return false;
  return !!db
    .prepare(
      'SELECT 1 FROM affiliate_partners p JOIN members m ON m.user_id=p.user JOIN workspace_org w ON w.workspace_id=m.workspace_id JOIN affiliate_payment_methods f ON f.org=w.org AND f.fingerprint=? WHERE p.id=? LIMIT 1',
    )
    .get(fingerprint, partner);
}
// Match configured subscription and seat prices. A mixed invoice can also include unrelated add-ons.
function commissionable(invoice, map) {
  const lines = invoice.lines?.data;
  if (!lines?.length || invoice.lines.has_more) return 0;
  const values = lines.map((l) => {
    const code = Object.keys(map).find((k) => map[k] === entity(l.price));
    const eligible = ['creator', 'pro', 'team', 'rank', 'seats'].includes(code?.replace(/_year$/, ''));
    const net = Number.isSafeInteger(l.amount)
      ? l.amount - (l.discount_amounts || []).reduce((v, d) => v + d.amount, 0)
      : null;
    return { eligible, net };
  });
  if (values.every((v) => v.eligible)) return invoice.amount_paid;
  if (values.some((v) => v.net === null)) return 0;
  const total = values.reduce((s, v) => s + v.net, 0),
    eligible = values.reduce((s, v) => s + (v.eligible ? v.net : 0), 0);
  if (total <= 0 || eligible <= 0) return 0;
  return Math.min(
    invoice.amount_paid,
    Number((BigInt(invoice.amount_paid) * BigInt(eligible)) / BigInt(total)),
  );
}
export function affiliateInvoice(db, b, v, sub, cycle, map, key) {
  const raw = v.charge?.payment_method_details?.card?.fingerprint;
  const fingerprint =
    typeof raw === 'string' && raw.length <= 255 && key
      ? createHmac('sha256', key)
          .update('affiliate card fingerprint/' + raw)
          .digest('hex')
      : null;
  if (
    entity(v?.subscription) !== sub.id ||
    entity(v.customer) !== b.customer ||
    v.status !== 'paid' ||
    v.paid_out_of_band === true ||
    v.currency !== 'krw' ||
    !Number.isSafeInteger(v.amount_paid) ||
    v.amount_paid <= 0
  )
    return;
  const cust = db.prepare('SELECT * FROM affiliate_customers WHERE org=?').get(b.org);
  if (
    fingerprint &&
    (cust ||
      db
        .prepare(
          'SELECT 1 FROM affiliate_partners p JOIN members m ON m.user_id=p.user JOIN workspace_org w ON w.workspace_id=m.workspace_id WHERE w.org=? LIMIT 1',
        )
        .get(b.org))
  ) {
    db.prepare('INSERT OR IGNORE INTO affiliate_payment_methods VALUES(?,?)').run(b.org, fingerprint);
    db.prepare(
      `UPDATE affiliate_sales SET excluded=1 WHERE fingerprint=? AND org IN (SELECT c.org FROM affiliate_customers c
        JOIN affiliate_partners p ON p.id=c.partner JOIN members m ON m.user_id=p.user JOIN workspace_org w ON w.workspace_id=m.workspace_id WHERE w.org=?)`,
    ).run(fingerprint, b.org);
  }
  if (!cust) return;
  db.prepare('UPDATE affiliate_customers SET customer=? WHERE org=? AND customer IS NULL').run(
    b.customer,
    b.org,
  );
  const at = (v.status_transitions?.paid_at || v.created) * 1000;
  if (!Number.isSafeInteger(at) || at < Math.floor(cust.at / 1000) * 1000) return;
  const intent = entity(v.payment_intent),
    charge = entity(v.charge);
  // A paid invoice can be settled outside the app. Only payments with a provider charge receipt earn commission.
  if (!intent && !charge) return;
  const amount = commissionable(v, map);
  if (!amount) return;
  const excluded =
    cust.self ||
    selfReferral(db, b.org, cust.partner) ||
    cardMatch(db, cust.partner, fingerprint) ||
    (cust.ended && at >= cust.ended);
  db.prepare(
    `INSERT INTO affiliate_sales(invoice,org,subscription,intent,charge,fingerprint,amount,captured,months,at,excluded) VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(invoice) DO UPDATE SET fingerprint=coalesce(affiliate_sales.fingerprint,excluded.fingerprint),excluded=max(affiliate_sales.excluded,excluded.excluded) WHERE affiliate_sales.org=excluded.org AND affiliate_sales.subscription=excluded.subscription`,
  ).run(
    v.id,
    b.org,
    sub.id,
    intent || null,
    charge || null,
    fingerprint,
    amount,
    v.amount_paid,
    cycle === 'year' ? 12 : 1,
    at,
    +!!excluded,
  );
}
export function affiliateSubscription(db, b, sub, now = Date.now()) {
  if (!db.prepare('SELECT 1 FROM affiliate_customers WHERE org=?').get(b.org)) return;
  const ended = sub.status === 'canceled';
  if (ended || sub.cancel_at_period_end) {
    const at = Math.min(
      now,
      (sub.canceled_at || (ended && sub.ended_at) || Math.floor(now / 1000)) * 1000,
    );
    db.prepare('INSERT OR IGNORE INTO affiliate_pauses VALUES(?,?,NULL)').run(sub.id, at);
    if (ended && sub.cancellation_details?.reason !== 'payment_failed')
      db.prepare('UPDATE affiliate_customers SET ended=? WHERE org=? AND ended=0').run(
        (sub.ended_at || Math.floor(now / 1000)) * 1000,
        b.org,
      );
  } else if (sub.status === 'active')
    db.prepare('UPDATE affiliate_pauses SET end=max(start,?) WHERE subscription=? AND end IS NULL').run(
      now,
      sub.id,
    );
}

// Anchor on the original Korean calendar day, including Jan 31 → Feb 28 → Mar 31.
function due(at, months) {
  const d = new Date(at + kst),
    dayOfMonth = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const end = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(dayOfMonth, end));
  return +d - kst;
}
function periodEnd(period, now) {
  if (!/^\d{4}-(0[1-9]|1[012])$/.test(period)) fail(400, '정산 월은 YYYY-MM 형식으로 입력하세요.');
  const [y, m] = period.split('-').map(Number),
    end = Date.UTC(y, m, 1) - kst;
  if (end > now) fail(409, '한국 시간으로 마감된 달만 정산할 수 있습니다.');
  return end;
}
export function lastClosed(now = Date.now()) {
  const d = new Date(now + kst);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 0)).toISOString().slice(0, 7);
}
function saleRows(db, partner) {
  return db
    .prepare(
      `SELECT s.*,c.ended,c.payer,(s.excluded OR c.self OR EXISTS(SELECT 1 FROM affiliate_partners p JOIN members m ON m.user_id=p.user
    JOIN workspace_org w ON w.workspace_id=m.workspace_id JOIN affiliate_payment_methods f ON f.org=w.org AND f.fingerprint=s.fingerprint
    WHERE p.id=c.partner)) AS ineligible,COALESCE((SELECT sum(r.amount) FROM affiliate_refunds r WHERE r.org=s.org AND r.state='succeeded'
    AND (r.intent=s.intent OR r.charge=s.charge)),0) AS refunded,
    COALESCE((SELECT sum(pl.amount) FROM affiliate_payout_lines pl WHERE pl.invoice=s.invoice),0) AS sent
    FROM affiliate_sales s JOIN affiliate_customers c ON c.org=s.org WHERE c.partner=? ORDER BY s.at DESC,s.invoice`,
    )
    .all(partner);
}
function earnings(s, cutoff, pauses) {
  const net = (BigInt(s.amount) * BigInt(Math.max(0, s.captured - s.refunded))) / BigInt(s.captured);
  const amount = Number((net * 3n) / 10n);
  let earned = 0,
    installments = 0;
  for (let i = 0; i < s.months; i++) {
    const at = due(s.at, i);
    if (at >= cutoff) break;
    if (
      s.ineligible ||
      (s.ended && (at > s.ended || (i > 0 && at === s.ended))) ||
      pauses.some((p) => (at > p.start || (i > 0 && at === p.start)) && (!p.end || at < p.end))
    )
      continue;
    earned += Math.floor((amount * (i + 1)) / s.months) - Math.floor((amount * i) / s.months);
    installments++;
  }
  return { earned, installments };
}
export function commissionState(db, partner, period = lastClosed(), now = Date.now()) {
  const cutoff = periodEnd(period, now),
    rows = saleRows(db, partner),
    customers = new Set(),
    paying = new Set(),
    lines = [],
    history = [];
  let accrued = 0,
    settled = 0,
    closed = 0;
  const pauses = new Map();
  for (const pause of db
    .prepare(
      'SELECT p.* FROM affiliate_pauses p WHERE EXISTS(SELECT 1 FROM affiliate_sales s JOIN affiliate_customers c ON c.org=s.org WHERE c.partner=? AND s.subscription=p.subscription)',
    )
    .all(partner)) {
    const intervals = pauses.get(pause.subscription) || [];
    intervals.push(pause);
    pauses.set(pause.subscription, intervals);
  }
  for (const row of rows) {
    const intervals = pauses.get(row.subscription) || [],
      today = earnings(row, now + 1, intervals);
    const balance = earnings(row, cutoff, intervals).earned - row.sent;
    if (balance) lines.push({ invoice: row.invoice, amount: balance });
    if (!row.ineligible && row.captured > row.refunded && row.at <= now) {
      paying.add(row.payer);
      if (row.at < cutoff) customers.add(row.payer);
    }
    accrued += today.earned;
    settled += row.sent;
    closed += balance;
    history.push({
      at: row.at,
      paidWon: row.captured,
      eligibleWon: row.amount,
      refundedWon: row.refunded,
      earned: today.earned,
      settled: row.sent,
      months: row.months,
      installments: today.installments,
      status: row.ineligible
        ? 'excluded'
        : row.refunded >= row.captured
          ? 'refunded'
          : row.sent > today.earned
            ? 'adjustment'
            : row.sent > 0 && row.sent === today.earned
              ? 'paid'
              : 'accruing',
    });
  }
  const hasPayee = !!db
    .prepare('SELECT payee FROM affiliate_partners WHERE id=? AND user IS NOT NULL')
    .get(partner)?.payee;
  return {
    period,
    paying: paying.size,
    customers: customers.size,
    accrued,
    settled,
    closed,
    eligible: hasPayee && customers.size >= 2 && closed >= minimumPayout,
    hasPayee,
    lines,
    history,
    dueBy: cutoff + 14 * day,
  };
}
export function recordSettlement(db, { code, period, reference, amount, reviewed }, now = Date.now()) {
  if (
    reviewed !== true ||
    typeof reference !== 'string' ||
    !/^[\w.-]{4,120}$/.test(reference) ||
    !Number.isSafeInteger(amount) ||
    amount < minimumPayout
  )
    fail(400, 'Wise 지급 증빙과 원화 금액, 수취인·자가추천 검토가 필요합니다.');
  return transaction(db, () => {
    const p = db
      .prepare('SELECT id FROM affiliate_partners WHERE code=? AND user IS NOT NULL')
      .get(code);
    if (!p) fail(404, '제휴 회원을 찾을 수 없습니다.');
    const prev = db.prepare('SELECT * FROM affiliate_payouts WHERE reference=?').get(reference);
    if (prev) {
      if (prev.partner !== p.id || prev.period !== period || prev.amount !== amount)
        fail(409, '다른 지급 내역에 사용된 증빙입니다.');
      return { id: prev.id, amount };
    }
    if (
      db
        .prepare('SELECT 1 FROM affiliate_payouts WHERE partner=? AND period>=? LIMIT 1')
        .get(p.id, period)
    )
      fail(409, '이미 이 기간 이후의 지급 기록이 있습니다.');
    const snapshot = commissionState(db, p.id, period, now);
    if (!snapshot.eligible || snapshot.closed !== amount)
      fail(409, '정산 자격·대상 금액이 변경되었습니다. 증빙을 다시 확인하세요.');
    const id = randomUUID();
    db.prepare('INSERT INTO affiliate_payouts VALUES(?,?,?,?,?,?)').run(
      id,
      p.id,
      period,
      reference,
      amount,
      now,
    );
    const line = db.prepare('INSERT INTO affiliate_payout_lines VALUES(?,?,?)');
    for (const l of snapshot.lines) line.run(id, l.invoice, l.amount);
    return { id, amount };
  });
}
