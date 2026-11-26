import { randomUUID } from 'node:crypto';
import { fail, transaction } from './common.js';
import { catalog } from './billing-store.js';

const second = () => Math.floor(Date.now() / 1000);
const entity = (value) => (typeof value === 'string' ? value : value?.id);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const money = (value) => Number.isSafeInteger(value) && value >= 0;
const extras = ['seats', 'spaces', 'accounts', 'blocks','captures'];
const freeze = 600;
const invoiceId = (id) => /^in_[A-Za-z0-9_]+$/.test(id || '');
const itemsKey = (items) =>
  (items ?? []).map((l) => [entity(l.price), l.quantity]).sort((a, b) => a[0].localeCompare(b[0]));
const selected = "json_extract(spec,'$.kind')='upgrade'";
const koreaDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Seoul',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const date = (sec) => koreaDay.format(sec * 1000);

function owner(ctx, b) {
  if (
    !ctx.user ||
    !ctx.session ||
    ctx.role === 'client' ||
    !ctx.db
      .prepare(
        'SELECT 1 FROM organizations o JOIN workspace_org w ON w.org=o.id WHERE o.id=? AND o.owner=? AND w.workspace_id=?',
      )
      .get(b.org, ctx.user.id, ctx.workspaceId)
  )
    fail(403, '조직 소유자만 구독 변경을 승인할 수 있습니다.');
}
function currentItems(b, map) {
  const extra = JSON.parse(b.extras),
    suffix = b.cycle === 'year' ? '_year' : '';
  return [
    { price: map[b.paid_plan + suffix], quantity: b.paid_plan === 'rank' ? (extra.blocks ?? 1) : 1 },
    ...extras
      .filter((k) => k !== 'blocks' && extra[k] > 0)
      .map((k) => ({ price: map[k + suffix], quantity: extra[k] })),
  ];
}
export function immediateChange(b, spec) {
  const before = JSON.parse(b.extras),
    delta = catalog[spec.plan].won - catalog[b.paid_plan].won;
  if (delta < 0) return false;
  if (!delta && spec.cycle !== b.cycle && spec.cycle === 'month') return false;
  const increase = extras.some((k) => spec[k] > (before[k] ?? (k === 'blocks' ? 1 : 0)));
  if (!delta && spec.cycle === b.cycle && !increase) return false;
  if (
    extras.some(
      (k) =>
        (k !== 'blocks' || spec.plan === 'rank') && (spec[k] ?? 0) < (before[k] ?? (k === 'blocks' ? 1 : 0)),
    )
  )
    fail(409, '즉시 적용할 상향 변경과 갱신일에 줄일 좌석을 각각 신청해 주세요.');
  return true;
}

function edits(sub, lines, map) {
  const bucket = (price) => {
    const code = Object.keys(map)
      .find((k) => map[k] === entity(price))
      ?.replace(/_year$/, '');
    return Object.hasOwn(catalog, code) ? 'plan' : code;
  };
  const old = new Map(sub.items.data.map((l) => [bucket(l.price), l]));
  const result = [];
  for (const l of lines) {
    const previous = old.get(bucket(l.price));
    if (previous && !/^si_[A-Za-z0-9_]+$/.test(previous.id))
      fail(502, '결제 제공자의 구독 항목 번호를 확인할 수 없습니다.');
    if (!previous || entity(previous.price) !== l.price || previous.quantity !== l.quantity)
      result.push({ ...(previous && { id: previous.id }), price: l.price, quantity: l.quantity });
    old.delete(bucket(l.price));
  }
  for (const l of old.values()) result.push({ id: l.id, deleted: 'true' });
  return result;
}
function payload(rows, prefix) {
  const body = {};
  rows.forEach((item, index) => {
    for (const [k, v] of Object.entries(item)) body[prefix + '[' + index + '][' + k + ']'] = v;
  });
  return body;
}
function previewParams(s) {
  return {
    customer: s.customer,
    subscription: s.sub,
    'subscription_details[proration_date]': s.at,
    'subscription_details[proration_behavior]': 'always_invoice',
    ...payload(s.changes, 'subscription_details[items]'),
  };
}
function receiptLine(l) {
  const price = entity(l.price);
  if (
    !price ||
    !Number.isSafeInteger(l.amount) ||
    !Number.isSafeInteger(l.quantity) ||
    !Number.isSafeInteger(l.period?.start) ||
    !Number.isSafeInteger(l.period?.end)
  )
    return null;
  return {
    price,
    quantity: l.quantity,
    amount: l.amount,
    start: l.period.start,
    end: l.period.end,
    proration: l.proration === true,
  };
}
const sortLines = (lines) =>
  [...lines].sort((a, b) =>
    JSON.stringify([a.price, a.amount, a.quantity, a.proration]).localeCompare(
      JSON.stringify([b.price, b.amount, b.quantity, b.proration]),
    ),
  );
function extractPreview(invoice, sub, spec, at) {
  if (
    entity(invoice.customer) !== entity(sub.customer) ||
    entity(invoice.subscription) !== sub.id ||
    invoice.currency !== 'krw' ||
    !Array.isArray(invoice.lines?.data) ||
    invoice.lines.has_more !== false ||
    !money(invoice.amount_due)
  )
    fail(502, 'Stripe 견적의 조직·통화·청구 항목을 확인할 수 없습니다.');
  const amounts = [],
    renewals = [];
  for (const item of invoice.lines.data) {
    const row = receiptLine(item);
    if (!row || (item.subscription && entity(item.subscription) !== sub.id))
      fail(409, '구독 이외의 별도 청구 항목을 먼저 정산하세요.');
    if (
      (row.proration && row.start === at) ||
      (!row.proration &&
        Math.abs(row.start - at) <= freeze &&
        date(row.start) === date(at) &&
        spec.cycleChanged)
    )
      amounts.push(row);
    else if (!row.proration && row.start === sub.current_period_end && !spec.cycleChanged)
      renewals.push(row);
    else
      fail(409, '이 결제에는 별도 청구 항목이 있습니다. 기존 청구를 정산한 후 다시 견적을 확인하세요.');
  }
  if (
    !amounts.length ||
    !amounts.some((l) => l.amount >= 0 && spec.lines.some((r) => r.price === l.price))
  )
    fail(409, '상향 항목의 일할 금액을 확인할 수 없습니다.');
  const next = spec.cycleChanged
    ? amounts.find((l) => !l.proration && l.amount >= 0)?.end
    : sub.current_period_end;
  if (!Number.isSafeInteger(next) || next <= at) fail(502, '다음 결제일을 확인할 수 없습니다.');
  let due = invoice.amount_due;
  if (renewals.length) {
    // Stripe can include the next full renewal in a preview. Split it only if every won is explained.
    const sum = (rows) => rows.reduce((n, l) => n + l.amount, 0);
    if (
      invoice.amount_due !== sum(amounts) + sum(renewals) ||
      invoice.starting_balance ||
      invoice.ending_balance ||
      invoice.total_discount_amounts?.some((d) => d.amount) ||
      invoice.total_tax_amounts?.some((t) => t.amount)
    )
      fail(409, '세금·할인·고객 잔액이 포함된 일할 결제 금액을 별도로 확인할 수 없습니다.');
    due = sum(amounts);
  }
  if (!money(due)) fail(409, '현재 기간의 상향 결제 금액을 확인할 수 없습니다.');
  return { due, next, proof: sortLines(amounts) };
}
function view(row) {
  const s = JSON.parse(row.spec);
  return {
    timing: 'now',
    quoteId: row.id,
    total: s.total,
    due: s.due,
    nextAt: s.next * 1000,
    validUntil: s.expires * 1000,
    effectiveAt: s.at * 1000,
    previousEnd: s.end * 1000,
    plan: s.target.plan,
    cycle: s.target.cycle,
    target: s.target,
    state: row.state,
    needsReview: s.review === 1 && !['paid', 'closed'].includes(row.state),
    ...(row.url && { paymentUrl: row.url }),
  };
}
function openRow(db, org) {
  return db
    .prepare(
      'SELECT * FROM billing_orders WHERE org=? AND ' +
        selected +
        " AND state IN ('submitting','awaiting') ORDER BY created DESC LIMIT 1",
    )
    .get(org);
}
export function openUpgrade(db, org) {
  const row = openRow(db, org);
  return row ? view(row) : null;
}
function liveBase(ctx, b, sub, map) {
  const previous = sub.latest_invoice;
  const settled =
    previous?.status === 'paid' ||
    (['void', 'uncollectible'].includes(previous?.status) &&
      ctx.db
        .prepare(
          "SELECT 1 FROM billing_orders WHERE org=? AND checkout=? AND state='closed' AND " +
            selected +
            " AND json_extract(spec,'$.sub')=?",
        )
        .get(b.org, previous.id, sub.id));
  if (
    sub.id !== b.subscription ||
    entity(sub.customer) !== b.customer ||
    sub.status !== 'active' ||
    sub.cancel_at_period_end ||
    sub.pending_update ||
    sub.collection_method !== 'charge_automatically' ||
    !settled ||
    !invoiceId(previous?.id) ||
    entity(previous.customer) !== b.customer ||
    entity(previous.subscription) !== sub.id ||
    sub.current_period_end * 1000 !== b.end ||
    sub.current_period_start * 1000 !== b.start ||
    sub.items?.has_more ||
    !Array.isArray(sub.items?.data) ||
    !same(itemsKey(sub.items.data), itemsKey(currentItems(b, map)))
  )
    fail(409, '현재 구독의 결제·변경 상태를 확인한 뒤 다시 견적을 받아 주세요.');
}
export async function previewUpgrade(ctx, b, sub, q, api) {
  owner(ctx, b);
  liveBase(ctx, b, sub, api.map);
  if (openRow(ctx.db, b.org)) fail(409, '앞선 상향 변경의 결제 결과를 먼저 확인하세요.');
  const cycleChanged = q.spec.cycle !== b.cycle;
  if (cycleChanged && (b.pending || sub.schedule))
    fail(
      409,
      '결제일을 바꾸면 기존 하향 예약일과 충돌합니다. 기존 예약을 유지하거나 해제한 후 결제 주기를 변경하세요.',
    );
  const at = second(),
    changes = edits(sub, q.lines, api.map);
  const params = previewParams({ customer: b.customer, sub: sub.id, at, changes });
  const result = await api.stripe(ctx, 'invoices/create_preview', params);
  const amounts = extractPreview(result, sub, { cycleChanged, lines: q.lines }, at);
  owner(ctx, b);
  const id = randomUUID();
  const s = {
    kind: 'upgrade',
    customer: b.customer,
    sub: sub.id,
    owner: ctx.user.id,
    baseline: sub.latest_invoice.id,
    old: itemsKey(sub.items.data),
    schedule: entity(sub.schedule) ?? null,
    pending: b.pending,
    start: sub.current_period_start,
    end: sub.current_period_end,
    cycleChanged,
    target: q.spec,
    items: itemsKey(q.lines),
    changes,
    total: q.total,
    at,
    expires: Math.min(at + freeze, sub.current_period_end),
    ...amounts,
  };
  if (s.expires <= at) fail(409, '결제 기간이 바뀌었습니다. 견적을 다시 확인하세요.');
  ctx.db
    .prepare("INSERT INTO billing_orders(id,org,request,spec,state,created) VALUES(?,?,?,?,'quoted',?)")
    .run(id, b.org, 'upgrade:' + id, JSON.stringify(s), Date.now());
  return view({ id, spec: JSON.stringify(s), state: 'quoted' });
}
function matches(s, sub, invoice) {
  if (
    !invoiceId(invoice?.id) ||
    invoice.id === s.baseline ||
    entity(invoice.customer) !== s.customer ||
    entity(invoice.subscription) !== s.sub ||
    sub.id !== s.sub ||
    entity(sub.customer) !== s.customer ||
    invoice.billing_reason !== 'subscription_update' ||
    invoice.currency !== 'krw' ||
    invoice.amount_due !== s.due ||
    !Array.isArray(invoice.lines?.data) ||
    invoice.lines.has_more !== false ||
    invoice.lines.data.some((l) => l.subscription && entity(l.subscription) !== s.sub)
  )
    return false;
  const actual = invoice.lines.data.map(receiptLine);
  if (actual.some((l) => !l) || actual.length !== s.proof.length) return false;
  return equalProof(s, sortLines(actual));
}
function equalProof(s, actual) {
  return (
    actual.length === s.proof.length &&
    actual.every((l, i) => {
      const p = s.proof[i];
      if (
        p.price !== l.price ||
        p.quantity !== l.quantity ||
        p.amount !== l.amount ||
        p.proration !== l.proration
      )
        return false;
      if (l.proration || !s.cycleChanged) return p.start === l.start && p.end === l.end;
      return (
        Math.abs(p.start - l.start) <= freeze &&
        Math.abs(p.end - l.end) <= freeze &&
        date(p.start) === date(l.start) &&
        date(p.end) === date(l.end)
      );
    })
  );
}
export function paidUpgradeItems(ctx, sub, invoice, current) {
  const row = openRow(ctx.db, current.org);
  if (!row || (row.checkout && row.checkout !== invoice?.id)) return null;
  const s = JSON.parse(row.spec);
  if (
    sub.status !== 'active' ||
    sub.pending_update ||
    current.subscription !== s.sub ||
    current.customer !== s.customer ||
    current.start !== s.start * 1000 ||
    current.end !== s.end * 1000 ||
    !matches(s, sub, invoice) ||
    invoice.status !== 'paid' ||
    invoice.paid_out_of_band === true ||
    invoice.amount_paid !== s.due ||
    invoice.amount_remaining !== 0 ||
    !Array.isArray(sub.items?.data) ||
    sub.items.has_more ||
    !same(itemsKey(sub.items.data), s.items)
  )
    return null;
  if (
    s.cycleChanged
      ? Math.abs(sub.current_period_end - s.next) > freeze ||
        Math.abs(sub.current_period_start - s.at) > freeze ||
        date(sub.current_period_end) !== date(s.next)
      : sub.current_period_start !== s.start || sub.current_period_end !== s.end
  )
    return null;
  return { row, items: sub.items.data };
}
function close(ctx, row) {
  ctx.db
    .prepare(
      "UPDATE billing_orders SET state='closed',url=NULL WHERE id=? AND state IN ('submitting','awaiting')",
    )
    .run(row.id);
}
function review(ctx, row) {
  ctx.db
    .prepare(
      "UPDATE billing_orders SET spec=json_set(spec,'$.review',1) WHERE id=? AND state IN ('submitting','awaiting')",
    )
    .run(row.id);
}
function record(ctx, row, sub, s) {
  const inv = sub.latest_invoice;
  if (!matches(s, sub, inv) || (row.checkout && row.checkout !== inv.id)) {
    if (
      invoiceId(inv?.id) &&
      inv.id !== s.baseline &&
      entity(inv.customer) === s.customer &&
      entity(inv.subscription) === s.sub
    )
      review(ctx, row);
    return false;
  }
  if (['void', 'uncollectible'].includes(inv.status)) {
    ctx.db
      .prepare('UPDATE billing_orders SET checkout=? WHERE id=? AND checkout IS NULL')
      .run(inv.id, row.id);
    close(ctx, row);
    return true;
  }
  const u = URL.parse(inv.hosted_invoice_url);
  const url =
    u?.protocol === 'https:' &&
    u.hostname === 'invoice.stripe.com' &&
    !u.port &&
    !u.username &&
    !u.password
      ? u.href
      : null;
  ctx.db
    .prepare(
      "UPDATE billing_orders SET state='awaiting',checkout=?,url=? WHERE id=? AND state IN ('submitting','awaiting')",
    )
    .run(inv.id, inv.status === 'open' ? url : null, row.id);
  return true;
}
export async function confirmUpgrade(ctx, b, api) {
  owner(ctx, b);
  const get = () =>
    ctx.db
      .prepare('SELECT * FROM billing_orders WHERE id=? AND org=? AND ' + selected)
      .get(String(ctx.body.quoteId || ''), b.org);
  let row = get();
  if (!row) fail(404, '이 조직의 상향 견적을 찾을 수 없습니다.');
  const s = JSON.parse(row.spec);
  if (ctx.body.confirmedWon !== s.due || (row.state === 'quoted' && s.owner !== ctx.user.id))
    fail(409, '소유자가 현재 견적의 즉시 청구 금액을 확인해야 합니다.');
  if (['paid', 'closed'].includes(row.state)) return view(row);
  if (b.customer !== s.customer || b.subscription !== s.sub)
    fail(409, '구독이 변경되었습니다. 새 견적이 필요합니다.');
  let sub = await api.subscription(ctx, s.sub);
  if (row.state === 'quoted') {
    owner(ctx, b);
    liveBase(ctx, b, sub, api.map);
    if (
      second() >= s.expires ||
      (entity(sub.schedule) ?? null) !== s.schedule ||
      b.pending !== s.pending ||
      sub.latest_invoice.id !== s.baseline ||
      !same(itemsKey(sub.items.data), s.old)
    )
      fail(409, '견적이 만료되었거나 구독이 바뀌었습니다. 다시 확인하세요.');
    const again = await api.stripe(ctx, 'invoices/create_preview', previewParams(s));
    const verified = extractPreview(
      again,
      sub,
      { cycleChanged: s.cycleChanged, lines: s.items.map(([price]) => ({ price })) },
      s.at,
    );
    if (
      verified.due !== s.due ||
      (s.cycleChanged
        ? Math.abs(verified.next - s.next) > freeze || date(verified.next) !== date(s.next)
        : verified.next !== s.next) ||
      !equalProof(s, verified.proof)
    )
      fail(409, 'Stripe 견적 금액이나 결제 기간이 달라졌습니다. 새 견적을 확인하세요.');
    owner(ctx, b);
    transaction(ctx.db, () => {
      const fresh = ctx.db.prepare('SELECT * FROM billing_org WHERE org=?').get(b.org);
      if (second() >= s.expires) fail(409, '견적이 만료되었습니다. 상향할 금액을 다시 확인하세요.');
      if (
        fresh.subscription !== s.sub ||
        fresh.customer !== s.customer ||
        fresh.pending !== s.pending ||
        fresh.start !== s.start * 1000 ||
        fresh.end !== s.end * 1000 ||
        !same(itemsKey(currentItems(fresh, api.map)), s.old)
      )
        fail(409, '구독 상태가 바뀌었습니다.');
      const other = openRow(ctx.db, b.org);
      if (other && other.id !== row.id) fail(409, '이 조직의 다른 결제 요청을 처리하고 있습니다.');
      ctx.db
        .prepare("UPDATE billing_orders SET state='submitting' WHERE id=? AND state='quoted'")
        .run(row.id);
    });
  }
  row = get();
  if (
    !record(ctx, row, sub, s) &&
    row.state === 'submitting' &&
    second() < s.expires &&
    sub.latest_invoice?.id === s.baseline &&
    !sub.pending_update
  ) {
    owner(ctx, b);
    liveBase(ctx, b, sub, api.map);
    const fields = {
      ...payload(s.changes, 'items'),
      payment_behavior: 'pending_if_incomplete',
      proration_behavior: 'always_invoice',
      proration_date: s.at,
      'expand[]': 'latest_invoice',
    };
    try {
      sub = await api.stripe(ctx, 'subscriptions/' + s.sub, fields, 'org-upgrade-' + row.id);
    } catch (error) {
      if (error.declined) {
        const fresh = await api.subscription(ctx, s.sub);
        if (
          !record(ctx, row, fresh, s) &&
          fresh.latest_invoice?.id === s.baseline &&
          !fresh.pending_update
        )
          close(ctx, row);
      }
      throw error;
    }
    if (sub?.id !== s.sub || entity(sub.customer) !== s.customer)
      fail(502, '결제 제공자가 반환한 구독이 일치하지 않습니다.');
    record(ctx, row, sub, s);
  } else if (
    row.state === 'submitting' &&
    second() >= s.expires &&
    !sub.pending_update &&
    sub.latest_invoice?.id === s.baseline &&
    second() > s.at + 86400
  ) {
    // A full day with the same provider-side invoice and original items rules out a still payable pending update.
    if (same(itemsKey(sub.items?.data), s.old)) close(ctx, row);
  }
  row = get();
  if (row.state === 'awaiting') {
    const current = await api.subscription(ctx, s.sub);
    if (current.latest_invoice?.id === row.checkout && current.latest_invoice.status === 'paid') {
      await api.sync(ctx, current);
      if (get().state === 'awaiting') review(ctx, row);
    } else if (row.checkout) {
      const invoice = await api.stripe(ctx, 'invoices/' + row.checkout);
      if (matches(s, current, invoice) && ['void', 'uncollectible'].includes(invoice.status))
        close(ctx, row);
    }
  }
  return view(get());
}
