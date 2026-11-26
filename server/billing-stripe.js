import { affiliateInvoice, affiliateSubscription, firstReferral } from './affiliate-ledger.js';
import { reconcileRefundEvent, recordTopup } from './billing-refunds.js';
import { randomUUID, createHmac, timingSafeEqual } from 'node:crypto';
import { publicBase, digest, fail, transaction } from './common.js';
import { catalog, active, addLot, monthlyCredits } from './billing-store.js';
import {
  confirmUpgrade,
  immediateChange,
  openUpgrade,
  paidUpgradeItems,
  previewUpgrade,
} from './billing-upgrades.js';

const recurring = ['creator', 'pro', 'team', 'rank', 'seats', 'accounts', 'spaces', 'captures'];
const isProduct = (id) => /^[A-Za-z]+_[A-Za-z0-9_]+$/.test(id || '');
const entity = (v) => (typeof v === 'string' ? v : v?.id);
export function prices(env) {
  let map;
  try {
    map = JSON.parse(env.BILLING_PRICES || '{}');
  } catch {
    fail(503, '결제 상품 가격 설정을 확인하세요.');
  }
  if (!map || typeof map !== 'object' || Array.isArray(map))
    fail(503, '결제 상품 가격 설정을 확인하세요.');
  const allowed = new Set([
    ...recurring,
    ...recurring.map((k) => k + '_year'),
    'creator_credit',
    'pro_credit',
    'team_credit',
  ]);
  if (
    Object.entries(map).some(
      ([k, v]) => !allowed.has(k) || typeof v !== 'string' || !/^price_[A-Za-z0-9_]+$/.test(v),
    ) ||
    new Set(Object.values(map)).size !== Object.keys(map).length
  )
    fail(503, '상품마다 서로 다른 Stripe Price ID를 지정하세요.');
  return map;
}
function configured(ctx) {
  if (!ctx.env.STRIPE_SECRET_KEY || !ctx.env.STRIPE_WEBHOOK_SECRET)
    fail(503, '결제 제공자 연결 설정이 필요합니다.');
}
async function stripe(ctx, path, fields, key) {
  configured(ctx);
  const opts = {
    method: fields ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + ctx.env.STRIPE_SECRET_KEY, 'Stripe-Version': '2024-06-20' },
    redirect: 'error',
    signal: AbortSignal.timeout(18000),
  };
  if (fields) {
    opts.body = new URLSearchParams(fields);
    if (key) opts.headers['Idempotency-Key'] = key;
  }
  let res;
  try {
    res = await ctx.request('https://api.stripe.com/v1/' + path, opts);
  } catch {
    fail(503, '결제 서비스 응답을 확인하지 못했습니다. 같은 요청을 다시 시도하세요.');
  }
  if (!res.ok)
    throw Object.assign(
      new Error('결제 제공자가 요청을 처리하지 못했습니다. 설정과 결제 상태를 확인하세요.'),
      {
        status: res.status === 429 || res.status >= 500 ? 503 : 502,
        declined: res.status >= 400 && res.status < 500 && ![408, 409, 429].includes(res.status),
      },
    );
  return res.json();
}
function int(n, min, max, label) {
  if (!Number.isSafeInteger(n) || n < min || n > max) fail(400, label + ' 수량을 확인하세요.');
  return n;
}
export function specFor(body, b) {
  if (body.kind === 'credit') {
    if (active(b).mode !== 'paid' || !catalog[b.paid_plan]?.creditWon)
      fail(409, '유료 콘텐츠 플랜 구독 중에 크레딧을 충전할 수 있습니다.');
    return { kind: 'credit', plan: b.paid_plan, quantity: int(body.quantity, 1, 999999, '충전 크레딧') };
  }
  if (
    body.kind !== 'subscription' ||
    !Object.hasOwn(catalog, body.plan) ||
    !['month', 'year'].includes(body.cycle || 'month')
  )
    fail(400, '구독할 상품과 결제 주기를 선택하세요.');
  const extra = {};
  for (const k of ['seats', 'accounts', 'spaces']) extra[k] = int(body[k] ?? 0, 0, 9999, '추가 자리');
  if ((body.plan === 'creator' && extra.seats) || (body.plan === 'rank' && extra.accounts))
    fail(400, '이 플랜에서는 선택한 자리를 추가할 수 없습니다.');
  const captures=int(body.captures ?? 0,0,1,'전체 키워드 캡처');
  if (captures) extra.captures=captures;
  extra.blocks = body.plan === 'rank' ? int(body.blocks ?? 1, 1, 100, '순위 키워드 묶음') : 1;
  return { kind: 'subscription', plan: body.plan, cycle: body.cycle || 'month', ...extra };
}
function orderLines(spec, map) {
  const suf = spec.cycle === 'year' ? '_year' : '';
  const pairs =
    spec.kind === 'credit'
      ? [[spec.plan + '_credit', spec.quantity]]
      : [
          [spec.plan + suf, spec.blocks],
          ...['seats', 'accounts', 'spaces', 'captures'].filter((k) => spec[k] > 0).map((k) => [k + suf, spec[k]]),
        ];
  return pairs.map(([code, quantity]) => {
    if (!map[code]) fail(503, '선택한 상품 또는 결제 주기의 가격이 연결되지 않았습니다.');
    return { code, price: map[code], quantity };
  });
}
async function quote(ctx, spec, referral = false) {
  const lines = orderLines(spec, prices(ctx.env)),
    rows = await Promise.all(lines.map((l) => stripe(ctx, 'prices/' + l.price)));
  let total = 0;
  rows.forEach((p, i) => {
    const l = lines[i],
      expected = spec.kind === 'credit' ? catalog[spec.plan].creditWon : (catalog[l.code]?.won ?? 7000);
    if (
      !p.active ||
      p.currency !== 'krw' ||
      !Number.isSafeInteger(p.unit_amount) ||
      p.unit_amount <= 0 ||
      p.billing_scheme !== 'per_unit' ||
      p.transform_quantity ||
      (spec.kind === 'credit'
        ? p.type !== 'one_time'
        : p.type !== 'recurring' ||
          p.recurring?.interval !== spec.cycle ||
          p.recurring?.interval_count !== 1 ||
          p.recurring?.usage_type === 'metered') ||
      (spec.cycle !== 'year' && l.code !== 'captures' && p.unit_amount !== expected)
    )
      fail(503, '연결된 가격의 원화 금액이나 정기 결제 주기를 확인하세요.');
    total += p.unit_amount * l.quantity;
  });
  if (referral) {
    const id = ctx.env.AFFILIATE_STRIPE_COUPON;
    if (!id || !/^[a-zA-Z0-9_-]{1,128}$/.test(id))
      fail(503, '첫 결제 추천 할인 쿠폰을 결제 제공자에 연결해야 합니다.');
    const c = await stripe(ctx, 'coupons/' + id);
    if (
      c.id !== id ||
      c.valid !== true ||
      c.duration !== 'once' ||
      c.percent_off !== 20 ||
      c.amount_off ||
      c.applies_to?.products?.length
    )
      fail(503, '모든 구독 상품에 적용되는 1회 20% 할인 쿠폰이 필요합니다.');
    return {
      spec,
      lines,
      currency: 'krw',
      subtotal: total,
      total: total - Math.round(total / 5),
      coupon: id,
    };
  }
  return { spec, lines, total, currency: 'krw' };
}
function safeUrl(value, hosts) {
  try {
    const u = new URL(value);
    if (u.protocol === 'https:' && !u.username && !u.password && hosts.includes(u.hostname))
      return u.href;
  } catch {}
  return null;
}
function stripeUrl(value, host) {
  const url = safeUrl(value, [host]);
  if (!url) fail(502, '결제 페이지 주소를 확인할 수 없습니다.');
  return url;
}
export async function syncCustomerProfile(ctx, b, profile) {
  if (!b.customer) return;
  const fields = {
    name: profile.company || '',
    email: profile.email || '',
    'address[line1]': profile.address || '',
    'metadata[registration_number]': profile.number || '',
    'metadata[representative]': profile.representative || '',
  };
  const fieldsForInvoice = [
    ['사업자등록번호', profile.number],
    ['대표자', profile.representative],
  ].filter(([, v]) => v);
  if (fieldsForInvoice.length)
    fieldsForInvoice.forEach(([name, value], i) => {
      fields['invoice_settings[custom_fields][' + i + '][name]'] = name;
      fields['invoice_settings[custom_fields][' + i + '][value]'] = value.slice(0, 140);
    });
  else fields['invoice_settings[custom_fields]'] = '';
  await stripe(
    ctx,
    'customers/' + b.customer,
    fields,
    'org-profile-' + b.org + '-' + digest(JSON.stringify([b.profile, profile])),
  );
}
async function customer(ctx, b) {
  if (b.customer) return b.customer;
  const data = await stripe(
    ctx,
    'customers',
    { 'metadata[organization]': b.org },
    'org-customer-' + b.org,
  );
  if (!/^cus_[A-Za-z0-9_]+$/.test(data.id)) fail(502, '결제 고객을 확인하지 못했습니다.');
  ctx.db
    .prepare('UPDATE billing_org SET customer=? WHERE org=? AND customer IS NULL')
    .run(data.id, b.org);
  const saved = ctx.db.prepare('SELECT * FROM billing_org WHERE org=?').get(b.org);
  if (Object.values(JSON.parse(saved.profile)).some(Boolean))
    await syncCustomerProfile(ctx, saved, JSON.parse(saved.profile));
  return saved.customer;
}
function who(ctx, b) {
  if (!ctx.db.prepare('SELECT 1 FROM organizations WHERE id=? AND owner=?').get(b.org, ctx.user.id))
    fail(403, '조직 소유자 권한이 필요합니다.');
}
function requestKey(body) {
  if (typeof body.requestId !== 'string' || !/^[\w-]{12,128}$/.test(body.requestId))
    fail(400, '결제 요청 식별자를 확인하세요.');
  return body.requestId;
}
async function listCustomer(ctx, resource, cus, extra = {}) {
  const q = new URLSearchParams({ customer: cus, limit: '100', ...extra }),
    items = [];
  for (let page = 0; page < 10; page++) {
    const list = await stripe(ctx, resource + '?' + q);
    if (!Array.isArray(list.data) || typeof list.has_more !== 'boolean')
      fail(502, '결제 이력을 확인할 수 없습니다.');
    items.push(...list.data);
    if (!list.has_more) return items;
    const cursor = list.data.at(-1)?.id;
    if (!isProduct(cursor)) break;
    q.set('starting_after', cursor);
  }
  fail(503, '전체 결제 이력을 확인한 뒤 다시 시도하세요.');
}
// A missed webhook can be recovered from the organization's own provider objects.
// Clients supply only the local order id. They cannot submit a receipt or payment status.
export async function refreshBilling(ctx, b) {
  configured(ctx);
  const notify = (type, object) => apply(ctx, { id: 'sync_' + randomUUID(), type, data: { object } });
  if (!ctx.body.orderId) {
    if (!b.subscription) fail(404, '확인할 구독이 없습니다.');
    await notify('customer.subscription.updated', { id: b.subscription, customer: b.customer });
    return { ok: true };
  }
  const order = ctx.db
    .prepare('SELECT * FROM billing_orders WHERE org=? AND id=?')
    .get(b.org, ctx.body.orderId);
  if (!order || !b.customer) fail(404, '결제 주문을 찾을 수 없습니다.');
  const session = order.checkout
    ? await stripe(ctx, 'checkout/sessions/' + order.checkout)
    : (await listCustomer(ctx, 'checkout/sessions', b.customer)).find(
        (s) => s.client_reference_id === order.id && s.metadata?.order === order.id,
      );
  if (
    !session ||
    entity(session.customer) !== b.customer ||
    session.client_reference_id !== order.id ||
    session.metadata?.order !== order.id
  )
    fail(409, '결제 제공자에서 이 주문을 확인할 수 없습니다.');
  who(ctx, b);
  if (!order.checkout)
    ctx.db
      .prepare('UPDATE billing_orders SET checkout=? WHERE id=? AND checkout IS NULL')
      .run(session.id, order.id);
  if (session.status === 'expired') await notify('checkout.session.expired', session);
  else if (session.status === 'complete' && session.payment_status === 'paid') {
    await notify('checkout.session.completed', session);
    if (session.mode === 'subscription' && entity(session.subscription))
      await notify('customer.subscription.updated', {
        id: entity(session.subscription),
        customer: b.customer,
      });
  } else fail(409, '아직 결제가 완료되지 않았습니다.');
  return { ok: true };
}
export async function existingCheckout(ctx, b, action) {
  const id = ctx.body.orderId;
  if (typeof id !== 'string' || id.length > 128) fail(400, '주문을 확인하세요.');
  const old = ctx.db
    .prepare("SELECT * FROM billing_orders WHERE id=? AND org=? AND state='pending'")
    .get(id, b.org);
  if (!old) fail(404, '진행 중인 주문을 찾을 수 없습니다.');
  const saved = JSON.parse(old.spec),
    input = JSON.parse(saved.input);
  if (action === 'continue') return checkout({ ...ctx, body: { ...input, requestId: old.request } }, b);
  let session = null;
  if (old.checkout) session = await stripe(ctx, 'checkout/sessions/' + old.checkout);
  else if (b.customer) {
    session = (await listCustomer(ctx, 'checkout/sessions', b.customer)).find(
      (s) => s.client_reference_id === old.id,
    );
    // A concurrent creation might not yet be discoverable in the provider's list.
    if (!session && Date.now() - old.created < 86400000) fail(409, '결제 창을 복구한 뒤 닫아 주세요.');
  } else if (Date.now() - old.created < 86400000)
    fail(409, '결제 준비 중입니다. 진행 중인 주문을 다시 열어 주세요.');
  if (session) {
    if (entity(session.customer) !== b.customer || session.client_reference_id !== old.id)
      fail(409, '주문의 결제 고객을 확인하세요.');
    if (session.status === 'open')
      session = await stripe(ctx, 'checkout/sessions/' + session.id + '/expire', {}, 'expire-' + old.id);
    if (session.status !== 'expired' || session.payment_status !== 'unpaid')
      fail(409, '이미 결제가 접수되었습니다. 결제 결과를 기다려 주세요.');
  }
  ctx.db.prepare("UPDATE billing_orders SET state='closed' WHERE id=? AND state='pending'").run(old.id);
  return { ok: true };
}
async function reconcileOpenCheckout(ctx, b) {
  const old = ctx.db
    .prepare(
      "SELECT * FROM billing_orders WHERE org=? AND state='pending' AND json_extract(spec,'$.kind')='subscription' ORDER BY created LIMIT 1",
    )
    .get(b.org);
  if (old && Date.now() - old.created < 86400000) return;
  if (!old && (!b.customer || b.subscription)) return;
  const nowCustomer = ctx.db
    .prepare('SELECT customer FROM billing_org WHERE org=?')
    .get(b.org)?.customer;
  if (nowCustomer) {
    const sub = await listCustomer(ctx, 'subscriptions', nowCustomer, { status: 'all' });
    if (sub.some((s) => !['canceled', 'incomplete_expired'].includes(s.status)))
      fail(409, '결제 제공자의 기존 구독을 동기화하고 있습니다.');
    if (!old) return;
    const sessions = old.checkout
      ? [await stripe(ctx, 'checkout/sessions/' + old.checkout)]
      : (await listCustomer(ctx, 'checkout/sessions', nowCustomer)).filter(
          (s) => s.client_reference_id === old.id,
        );
    if (
      sessions.some(
        (s) =>
          entity(s.customer) !== nowCustomer ||
          s.client_reference_id !== old.id ||
          !(
            (s.status === 'expired' && s.payment_status === 'unpaid') ||
            (s.status === 'complete' &&
              sub.some(
                (v) =>
                  v.id === entity(s.subscription) &&
                  ['canceled', 'incomplete_expired'].includes(v.status),
              ))
          ),
      )
    )
      fail(409, '이전 결제가 종료되었는지 확인 중입니다.');
  }
  if (old)
    ctx.db
      .prepare("UPDATE billing_orders SET state='closed' WHERE id=? AND state='pending'")
      .run(old.id);
}
export async function checkout(ctx, b) {
  const { db, body } = ctx;
  configured(ctx);
  const request = requestKey(body),
    spec = specFor(body, b),
    encoded = JSON.stringify(spec);
  const org = b.org;
  if (spec.kind === 'subscription') await reconcileOpenCheckout(ctx, b);
  // Replays return the exact hosted checkout. One open subscription checkout per organization.
  let order = transaction(db, () => {
    const previous = db
      .prepare('SELECT * FROM billing_orders WHERE org=? AND request=?')
      .get(org, request);
    if (previous) {
      if (
        body.referralCode &&
        JSON.parse(previous.spec).referral?.toLowerCase() !== String(body.referralCode).toLowerCase()
      )
        fail(409, '같은 결제 요청의 추천 코드가 변경되었습니다.');
      if (JSON.parse(previous.spec).input !== encoded)
        fail(409, '같은 결제 요청의 상품이 변경되었습니다.');
      return previous;
    }
    if (
      spec.kind === 'subscription' &&
      (db.prepare('SELECT subscription FROM billing_org WHERE org=?').get(org).subscription ||
        db
          .prepare(
            "SELECT 1 FROM billing_orders WHERE org=? AND state='pending' AND json_extract(spec,'$.kind')='subscription'",
          )
          .get(org))
    )
      fail(409, '이미 진행 중인 구독이 있습니다. 구독 관리 또는 기존 결제 창을 이용하세요.');
    const referral = spec.kind === 'subscription' ? firstReferral(db, b, body.referralCode) : null;
    const id = randomUUID();
    db.prepare('INSERT INTO billing_orders(id,org,request,spec,created) VALUES(?,?,?,?,?)').run(
      id,
      org,
      request,
      JSON.stringify({ kind: spec.kind, input: encoded, referral }),
      Date.now(),
    );
    return db.prepare('SELECT * FROM billing_orders WHERE id=?').get(id);
  });
  if (order.state !== 'pending' || Date.now() - order.created >= 86400000)
    fail(409, '종료된 결제 요청입니다. 새 요청을 만들어 주세요.');
  if (order.url) return { url: order.url };
  let q;
  try {
    q = await quote(ctx, spec, JSON.parse(order.spec).referral);
  } catch (e) {
    db.prepare(
      "DELETE FROM billing_orders WHERE id=? AND checkout IS NULL AND json_type(spec,'$.quote') IS NULL",
    ).run(order.id);
    throw e;
  }
  const customerId = await customer(ctx, b);
  who(ctx, b);
  const stored = db.prepare('SELECT spec FROM billing_orders WHERE id=?').get(order.id);
  if (!stored) fail(409, '결제 요청이 변경되었습니다. 다시 시도하세요.');
  const saved = JSON.parse(stored.spec);
  if (saved.quote) q = saved.quote;
  else
    db.prepare('UPDATE billing_orders SET spec=? WHERE id=?').run(
      JSON.stringify({ ...saved, quote: q, subscription: b.subscription }),
      order.id,
    );
  const fields = {
    mode: spec.kind === 'credit' ? 'payment' : 'subscription',
    customer: customerId,
    ...(q.coupon ? { 'discounts[0][coupon]': q.coupon } : {}),
    client_reference_id: order.id,
    success_url: publicBase(ctx) + '/#billing',
    cancel_url: publicBase(ctx) + '/#billing',
    'metadata[order]': order.id,
    ...(spec.kind === 'subscription'
      ? { 'subscription_data[metadata][order]': order.id }
      : { 'invoice_creation[enabled]': 'true' }),
  };
  q.lines.forEach((l, i) => {
    fields['line_items[' + i + '][price]'] = l.price;
    fields['line_items[' + i + '][quantity]'] = l.quantity;
  });
  if (
    Date.now() - order.created > 23 * 3600000 ||
    !db.prepare("SELECT 1 FROM billing_orders WHERE id=? AND state='pending'").get(order.id)
  )
    fail(409, '이 결제 요청의 생성 시간이 지났습니다.');
  const session = await stripe(ctx, 'checkout/sessions', fields, 'org-checkout-' + order.id);
  if (!/^cs_[A-Za-z0-9_]+$/.test(session.id)) fail(502, '결제 세션을 확인할 수 없습니다.');
  const url = stripeUrl(session.url, 'checkout.stripe.com');
  db.prepare('UPDATE billing_orders SET checkout=?,url=? WHERE id=?').run(session.id, url, order.id);
  who(ctx, b);
  return { url };
}
function upgradeApi(ctx) {
  return {
    stripe,
    subscription,
    map: prices(ctx.env),
    sync: (ctx, sub) =>
      apply(ctx, {
        id: 'local-upgrade-' + randomUUID(),
        type: 'customer.subscription.updated',
        data: { object: sub },
      }),
  };
}
export async function quoteChange(ctx, b) {
  const q = await quote(ctx, specFor({ ...ctx.body, kind: 'subscription' }, b));
  if (!b.subscription || !catalog[b.paid_plan]) fail(409, '현재 유료 구독을 확인하세요.');
  if (immediateChange(b, q.spec))
    return previewUpgrade(ctx, b, await subscription(ctx, b.subscription), q, upgradeApi(ctx));
  return { ...q, timing: 'renewal', nextAt: b.end };
}
async function subscription(ctx, id) {
  if (!/^sub_[A-Za-z0-9_]+$/.test(id || '')) fail(409, '구독 정보를 확인할 수 없습니다.');
  return stripe(ctx, 'subscriptions/' + id + '?expand%5B%5D=latest_invoice.charge');
}
export async function manage(ctx, b, op) {
  configured(ctx);
  if (!b.customer) fail(409, '연결된 결제 고객이 없습니다.');
  const key = requestKey(ctx.body);
  if (op === 'portal') {
    const r = await stripe(
      ctx,
      'billing_portal/sessions',
      {
        customer: b.customer,
        return_url: publicBase(ctx) + '/#billing',
        ...(ctx.env.STRIPE_PORTAL_CONFIGURATION
          ? { configuration: ctx.env.STRIPE_PORTAL_CONFIGURATION }
          : {}),
      },
      'org-portal-' + b.org + '-' + key,
    );
    who(ctx, b);
    return { url: stripeUrl(r.url, 'billing.stripe.com') };
  }
  if (op === 'change' && ctx.body.quoteId) return confirmUpgrade(ctx, b, upgradeApi(ctx));
  if (openUpgrade(ctx.db, b.org)) fail(409, '진행 중인 상향 결제의 결과를 먼저 확인하세요.');
  const sub = await subscription(ctx, b.subscription);
  if (entity(sub.customer) !== b.customer || !['active', 'past_due'].includes(sub.status))
    fail(409, '현재 관리할 수 있는 구독이 없습니다.');
  who(ctx, b);
  if (['cancel', 'resume'].includes(op)) {
    if (sub.schedule) fail(409, '예약한 변경을 먼저 해제하세요.');
    const s = await stripe(
      ctx,
      'subscriptions/' + sub.id,
      { cancel_at_period_end: String(op === 'cancel') },
      'org-status-' + b.org + '-' + key,
    );
    affiliateSubscription(ctx.db, b, { ...sub, ...s });
    ctx.db
      .prepare('UPDATE billing_org SET cancel_at=? WHERE org=? AND subscription=?')
      .run(s.cancel_at_period_end ? s.current_period_end * 1000 : 0, b.org, sub.id);
    return { ok: true };
  }
  const sid = entity(sub.schedule);
  if (op === 'discard-change') {
    if (!sid || !isProduct(sid)) fail(409, '해제할 변경이 없습니다.');
    await stripe(
      ctx,
      'subscription_schedules/' + sid + '/release',
      {},
      'org-release-' + b.org + '-' + key,
    );
    ctx.db.prepare('UPDATE billing_org SET pending=NULL WHERE org=?').run(b.org);
    return { ok: true };
  }
  if (op !== 'change') fail(404, '결제 작업을 찾을 수 없습니다.');
  if (sub.cancel_at_period_end) fail(409, '구독 취소 예약을 먼저 철회하세요.');
  const q = await quote(ctx, specFor({ ...ctx.body, kind: 'subscription' }, b));
  if (immediateChange(b, q.spec)) fail(409, '즉시 청구 견적을 먼저 확인하고 승인하세요.');
  if (q.total !== ctx.body.confirmedWon)
    fail(409, '결제 금액이 변경되었습니다. 확인 후 다시 요청하세요.');
  who(ctx, b);
  const schedule = sid
    ? { id: sid }
    : await stripe(
        ctx,
        'subscription_schedules',
        { from_subscription: sub.id },
        'org-schedule-' + sub.id + '-' + key,
      );
  if (!isProduct(schedule.id)) fail(502, '구독 변경 예약을 확인할 수 없습니다.');
  const f = {
    end_behavior: 'release',
    proration_behavior: 'none',
    'phases[0][start_date]': sub.current_period_start,
    'phases[0][end_date]': sub.current_period_end,
    'phases[1][iterations]': 1,
    'phases[1][proration_behavior]': 'none',
  };
  sub.items.data.forEach((l, i) => {
    f['phases[0][items][' + i + '][price]'] = entity(l.price);
    f['phases[0][items][' + i + '][quantity]'] = l.quantity;
  });
  q.lines.forEach((l, i) => {
    f['phases[1][items][' + i + '][price]'] = l.price;
    f['phases[1][items][' + i + '][quantity]'] = l.quantity;
  });
  await stripe(ctx, 'subscription_schedules/' + schedule.id, f, 'org-change-' + b.org + '-' + key);
  ctx.db
    .prepare('UPDATE billing_org SET pending=? WHERE org=? AND subscription=?')
    .run(
      JSON.stringify({ spec: q.spec, total: q.total, at: sub.current_period_end * 1000 }),
      b.org,
      sub.id,
    );
  return { ok: true };
}
function verify(raw, header, secret) {
  const fields = String(header || '').split(','),
    t = fields.find((v) => v.startsWith('t='))?.slice(2);
  if (!/^\d{10}$/.test(t || '') || Math.abs(Date.now() / 1000 - Number(t)) > 300)
    fail(400, '웹훅 서명 시간이 올바르지 않습니다.');
  const expected = createHmac('sha256', secret)
    .update(t + '.')
    .update(raw)
    .digest();
  if (
    !fields.some(
      (v) => /^v1=[a-f\d]{64}$/i.test(v) && timingSafeEqual(Buffer.from(v.slice(3), 'hex'), expected),
    )
  )
    fail(400, '웹훅 서명을 확인할 수 없습니다.');
}
function invoiceRecord(db, b, v) {
  if (!isProduct(v?.id) || v.status !== 'paid' || entity(v.customer) !== b.customer) return;
  db.prepare('INSERT OR IGNORE INTO billing_invoices VALUES(?,?,?,?,?,?,?)').run(
    v.id,
    b.org,
    (v.created || 0) * 1000,
    v.amount_paid || 0,
    String(v.currency || '').toUpperCase(),
    safeUrl(v.hosted_invoice_url, ['invoice.stripe.com', 'pay.stripe.com']),
    safeUrl(v.invoice_pdf, ['invoice.stripe.com', 'pay.stripe.com']),
  );
}
function decodeItems(map, items) {
  if (!Array.isArray(items) || items.length < 1 || items.length > 5)
    fail(503, '결제 구독 상품을 확인하세요.');
  let plan, cycle;
  const extra = { accounts: 0, spaces: 0, seats: 0, blocks: 1 },
    seen = new Set();
  for (const item of items) {
    const key = Object.keys(map).find((k) => map[k] === entity(item.price)),
      interval = key?.endsWith('_year') ? 'year' : 'month',
      code = key?.replace(/_year$/, '');
    if (
      !recurring.includes(code) ||
      seen.has(code) ||
      (cycle && interval !== cycle) ||
      !Number.isSafeInteger(item.quantity) ||
      item.quantity < 1
    )
      fail(503, '결제 상품 매핑을 확인하세요.');
    cycle = interval;
    seen.add(code);
    if (Object.hasOwn(catalog, code)) {
      if (plan || (code !== 'rank' && item.quantity !== 1)) fail(503, '기본 플랜 수량을 확인하세요.');
      plan = code;
      extra.blocks = item.quantity;
    } else {
      if (code==='captures' && item.quantity!==1) fail(503,'순위 캡처 상품 수량을 확인하세요.');
      extra[code] = item.quantity;
    }
  }
  if (!plan) fail(503, '기본 플랜 가격을 확인하세요.');
  return { plan, cycle, extra };
}
function lineSignature(items) {
  return JSON.stringify(
    items.map((i) => [entity(i.price), i.quantity]).sort((a, b) => String(a[0]).localeCompare(b[0])),
  );
}
function paidItems(invoice, sub) {
  // Payment of another plan or a prior period cannot authorize the current subscription snapshot.
  const rows = invoice?.lines?.data;
  if (!Array.isArray(rows) || invoice.lines.has_more) return null;
  const paid = rows.filter(
    (l) =>
      !l.proration &&
      l.period?.start === sub.current_period_start &&
      l.period?.end === sub.current_period_end &&
      (!l.subscription || entity(l.subscription) === sub.id) &&
      l.amount >= 0,
  );
  if (!paid.length || lineSignature(paid) !== lineSignature(sub.items?.data || [])) return null;
  return paid;
}
async function apply(ctx, e) {
  const db = ctx.db,
    v = e.data.object;
  const eventDone = () =>
    db.prepare('INSERT OR IGNORE INTO billing_events VALUES(?,?)').run(e.id, Date.now());
  if (db.prepare('SELECT 1 FROM billing_events WHERE id=?').get(e.id)) return;
  if (await reconcileRefundEvent(ctx, e, (path) => stripe(ctx, path))) return;
  if (!entity(v.customer)) return;
  const b = db.prepare('SELECT * FROM billing_org WHERE customer=?').get(entity(v.customer));
  if (!b) return;
  if (e.type.startsWith('checkout.session.')) {
    const order = db
      .prepare('SELECT * FROM billing_orders WHERE id=? AND org=?')
      .get(v.client_reference_id || '', b.org);
    if (!order || v.metadata?.order !== order.id) return;
    if (!order.checkout) fail(503, '결제 세션 저장 후 다시 시도하세요.');
    if (order.checkout !== v.id) fail(409, '결제 주문이 일치하지 않습니다.');
    const saved = JSON.parse(order.spec),
      q = saved.quote;
    transaction(db, () => {
      if (e.type === 'checkout.session.expired' || e.type === 'checkout.session.async_payment_failed')
        db.prepare("UPDATE billing_orders SET state='closed' WHERE id=? AND state='pending'").run(
          order.id,
        );
      else if (
        ['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(e.type) &&
        v.payment_status === 'paid'
      ) {
        if (!q || v.currency !== 'krw' || q.total !== v.amount_total)
          fail(409, '결제 금액을 확인할 수 없습니다.');
        if (q.spec.kind === 'credit' && v.mode === 'payment') {
          const ended = db
            .prepare('SELECT ended FROM billing_subscription_sync WHERE subscription=? AND org=?')
            .get(saved.subscription, b.org)?.ended;
          addLot(db, b.org, 'purchase:' + v.id, q.spec.quantity, ended || null, 'purchase');
          recordTopup(db, b, order, v);
          db.prepare("UPDATE billing_orders SET state='paid' WHERE id=?").run(order.id);
        }
        // Subscriptions and their entitlements are reconciled from the provider's paid invoice below.
      }
      eventDone();
    });
    return;
  }
  if (
    ![
      'invoice.paid',
      'customer.subscription.updated',
      'customer.subscription.created',
      'customer.subscription.deleted',
    ].includes(e.type)
  )
    return;
  const subId =
    e.type === 'invoice.paid'
      ? entity(v.subscription) || entity(v.parent?.subscription_details?.subscription)
      : v.id;
  if (!subId) {
    transaction(db, () => {
      invoiceRecord(db, b, v);
      eventDone();
    });
    return;
  }
  // A late signed invoice for an already known subscription may no longer be latest_invoice.
  if (
    e.type === 'invoice.paid' &&
    (b.subscription === subId ||
      db
        .prepare(
          'SELECT 1 FROM billing_subscription_sync WHERE org=? AND subscription=? AND (applied>0 OR ended>0)',
        )
        .get(b.org, subId))
  ) {
    const m = prices(ctx.env);
    const base = (v.lines?.data || [])
      .map((l) => Object.keys(m).find((k) => m[k] === entity(l.price)))
      .find((k) => k && Object.hasOwn(catalog, k.replace(/_year$/, '')));
    if (base)
      affiliateInvoice(db, b, v, { id: subId }, base.endsWith('_year') ? 'year' : 'month', m, ctx.key);
  }
  if (b.subscription && b.subscription !== subId) return;
  const fence = db
    .prepare(
      `INSERT INTO billing_subscription_sync(subscription,org,generation) VALUES(?,?,1)
    ON CONFLICT(subscription) DO UPDATE SET generation=generation+1 WHERE org=excluded.org AND ended=0 RETURNING generation`,
    )
    .get(subId, b.org);
  if (!fence) return;
  const sub = await subscription(ctx, subId);
  if (sub.id !== subId || entity(sub.customer) !== b.customer) return;
  const order = db
    .prepare('SELECT * FROM billing_orders WHERE org=? AND id=?')
    .get(b.org, sub.metadata?.order || '');
  if (
    !b.subscription &&
    (!order || order.state !== 'pending' || JSON.parse(order.spec).kind !== 'subscription')
  )
    return;
  const invoice = sub.latest_invoice;
  let decoded, upgrade;
  if (
    sub.status === 'active' &&
    invoice?.status === 'paid' &&
    entity(invoice.customer) === b.customer &&
    entity(invoice.subscription) === subId
  ) {
    const prorated =
      invoice.billing_reason === 'subscription_update' || invoice.lines?.data?.some((l) => l.proration);
    upgrade = prorated ? paidUpgradeItems(ctx, sub, invoice, b) : null;
    const paid = prorated ? upgrade?.items : paidItems(invoice, sub);
    if (paid) {
      const authorized = b.subscription ? null : JSON.parse(order.spec).quote;
      if (
        !b.subscription &&
        (!authorized ||
          invoice.currency !== authorized.currency ||
          (invoice.total ?? invoice.amount_paid) !== authorized.total ||
          lineSignature(authorized.lines) !== lineSignature(paid))
      )
        fail(409, '청구서와 조직이 선택한 최초 구독 주문이 일치하지 않습니다.');
      decoded = decodeItems(prices(ctx.env), paid);
    }
  }
  transaction(db, () => {
    const current = db.prepare('SELECT * FROM billing_org WHERE org=?').get(b.org);
    if (!current || (current.subscription && current.subscription !== subId)) return;
    const ending = ['canceled', 'incomplete_expired'].includes(sub.status);
    const endedAt = ending
      ? sub.ended_at > 0
        ? Math.min(Date.now(), sub.ended_at * 1000)
        : Date.now()
      : 0;
    const updated = db
      .prepare(
        'UPDATE billing_subscription_sync SET applied=max(applied,?),ended=? WHERE org=? AND subscription=? AND ended=0 AND (applied<? OR ?=1)',
      )
      .run(fence.generation, endedAt, b.org, subId, fence.generation, +ending);
    if (!updated.changes) return;
    if (e.type === 'invoice.paid') invoiceRecord(db, b, v);
    affiliateSubscription(db, b, sub);
    if (ending) {
      if (current.subscription === subId)
        db.prepare(
          'UPDATE billing_lots SET expires=CASE WHEN expires IS NULL THEN ? ELSE min(expires,?) END WHERE org=?',
        ).run(endedAt, endedAt, b.org);
      db.prepare(
        "UPDATE billing_org SET subscription=NULL,end=min(end,?),cancel_at=0,pending=NULL,extras='{}' WHERE org=? AND subscription=?",
      ).run(Date.now(), b.org, subId);
      if (order) db.prepare("UPDATE billing_orders SET state='closed' WHERE id=?").run(order.id);
    } else if (decoded) {
      const start = sub.current_period_start * 1000,
        end = sub.current_period_end * 1000;
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= end)
        fail(502, '구독 기간을 확인할 수 없습니다.');
      if (start >= current.start && (end >= current.end || upgrade)) {
        if (
          upgrade &&
          !db
            .prepare(
              "UPDATE billing_orders SET state='paid',checkout=?,url=NULL WHERE id=? AND org=? AND state IN ('submitting','awaiting')",
            )
            .run(invoice.id, upgrade.row.id, b.org).changes
        )
          return;
        db.prepare(
          "UPDATE billing_org SET enrolled=1,subscription=?,paid_plan=?,start=?,end=?,cycle=?,extras=?,cancel_at=?,trial_end=min(trial_end,?),pending=CASE WHEN json_extract(pending,'$.at')<=? THEN NULL ELSE pending END WHERE org=?",
        ).run(
          subId,
          decoded.plan,
          start,
          end,
          decoded.cycle,
          JSON.stringify(decoded.extra),
          sub.cancel_at_period_end ? end : 0,
          Date.now(),
          start,
          b.org,
        );
        db.prepare("UPDATE billing_lots SET expires=min(expires,?) WHERE org=? AND kind='trial'").run(
          Date.now(),
          b.org,
        );
        if (order) db.prepare("UPDATE billing_orders SET state='paid' WHERE id=?").run(order.id);
        const current = db.prepare('SELECT * FROM billing_org WHERE org=?').get(b.org);
        monthlyCredits(db, current);
      }
      affiliateInvoice(db, b, invoice, sub, decoded.cycle, prices(ctx.env), ctx.key);
      invoiceRecord(db, b, invoice);
    }
    eventDone();
  });
}
// Serialize notifications for the same server so a slower provider read cannot overwrite a newer one.
const deliveries = new WeakMap();
export async function billingWebhook(ctx) {
  if (ctx.req.method !== 'POST') fail(405, 'POST 요청이 필요합니다.');
  configured(ctx);
  const chunks = [];
  let size = 0;
  for await (const c of ctx.req) {
    size += c.length;
    if (size > 500000) fail(413, '웹훅 본문이 너무 큽니다.');
    chunks.push(c);
  }
  const raw = Buffer.concat(chunks);
  verify(raw, ctx.req.headers['stripe-signature'], ctx.env.STRIPE_WEBHOOK_SECRET);
  let event;
  try {
    event = JSON.parse(raw);
  } catch {
    fail(400, '웹훅 JSON을 확인하세요.');
  }
  if (
    !/^evt_[A-Za-z0-9_]+$/.test(event?.id || '') ||
    typeof event.type !== 'string' ||
    !event.data?.object
  )
    fail(400, '이벤트 형식을 확인하세요.');
  if (
    typeof event.livemode !== 'boolean' ||
    event.livemode !== ctx.env.STRIPE_SECRET_KEY.startsWith('sk_live_')
  )
    fail(400, '결제 환경이 일치하지 않습니다.');
  const previous = deliveries.get(ctx.db) || Promise.resolve(),
    next = previous.catch(() => {}).then(() => apply(ctx, event));
  deliveries.set(ctx.db, next);
  try {
    await next;
  } finally {
    if (deliveries.get(ctx.db) === next) deliveries.delete(ctx.db);
  }
  ctx.res.writeHead(200, { 'Content-Type': 'application/json' });
  ctx.res.end('{"received":true}');
}
