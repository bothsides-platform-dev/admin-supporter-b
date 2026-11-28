import { creditRefunds } from './billing-refunds.js';
import { openUpgrade } from './billing-upgrades.js';
import { resourceUsage } from './billing-usage.js';
import { xQuote } from './billing-x.js';
import { billingPreview } from './billing-preview.js';
import { fail, transaction, stringField } from './common.js';
import {
  active,
  addLot,
  balance,
  billingOrg,
  billingPeriod,
  catalog,
  day,
  monthBoundary,
  monthlyCredits,
} from './billing-store.js';
import {
  checkout,
  existingCheckout,
  refreshBilling,
  manage,
  prices,
  quoteChange,
  syncCustomerProfile,
} from './billing-stripe.js';
export { initBilling, enforceBillingAccess, meterBillingRoute } from './billing-store.js';
export { billingWebhook } from './billing-stripe.js';

function trialAmount(env) {
  if (!env.BILLING_TRIAL_CREDITS) return 0;
  if (!/^\d{1,7}$/.test(env.BILLING_TRIAL_CREDITS)) fail(503, '체험 크레딧 설정을 확인하세요.');
  return Number(env.BILLING_TRIAL_CREDITS);
}
function current(ctx, b) {
  monthlyCredits(ctx.db, b);
  const owner = b.owner === ctx.user.id,
    db = ctx.db,
    org = b.org;
  const counts = db
    .prepare(
      `SELECT (SELECT count(DISTINCT user_id) FROM members m JOIN workspace_org w ON w.workspace_id=m.workspace_id WHERE w.org=$org) seats,
    (SELECT count(*) FROM social_accounts a JOIN workspace_org w ON w.workspace_id=a.workspace_id WHERE w.org=$org) accounts,
    (SELECT count(*) FROM workspace_org WHERE org=$org) spaces,
    (SELECT count(*) FROM rank_targets r JOIN workspace_org w ON w.workspace_id=r.workspace_id WHERE w.org=$org) keywords`,
    )
    .get({ $org: org });
  const mine = !owner || ctx.url?.searchParams.get('scope') === 'mine';
  const source = `(SELECT action,cost,created,user_id,ws,org,NULL AS account FROM billing_uses WHERE state='done'
      UNION ALL SELECT CASE WHEN delta<0 THEN 'X 예약 환급' ELSE 'X 발행 예약' END,delta,created,user_id,ws,org,account FROM billing_x_history) u
     LEFT JOIN users ON users.id=u.user_id LEFT JOIN workspaces w ON w.id=u.ws LEFT JOIN social_accounts sa ON sa.id=u.account AND sa.workspace_id=u.ws
     WHERE u.org=? ${mine ? 'AND u.user_id=?' : ''}`;
  const args = mine ? [org, ctx.user.id] : [org];
  const usage = db
    .prepare(
      `SELECT u.action,u.cost,u.created,users.name AS person,w.name AS workspace,sa.name AS account FROM ${source} ORDER BY u.created DESC LIMIT 100`,
    )
    .all(...args);
  const referralCode =
    owner && !b.paid_plan
      ? db
          .prepare(
            'SELECT p.code FROM affiliate_customers c JOIN affiliate_partners p ON p.id=c.partner WHERE c.org=? AND p.user IS NOT NULL',
          )
          .get(org)?.code
      : null;
  const now = Date.now(),
    when = new Date(now);
  let since = Date.UTC(when.getUTCFullYear(), when.getUTCMonth(), 1),
    until = monthBoundary(since, 1);
  if (active(b).mode === 'paid') {
    ({ start: since, end: until } = billingPeriod(b, now));
  } else if (active(b).mode === 'trial') {
    since = b.trial_start;
    until = b.trial_end;
  }
  const groups = {};
  for (const [key, col] of [
    ['action', 'u.action'],
    ['person', "coalesce(users.name,'API')"],
    ['account', "coalesce(sa.name,'계정 미지정')"],
  ]) {
    groups[key] = db
      .prepare(
        `SELECT ${col} AS name,sum(u.cost) cost FROM ${source} AND u.created>=? GROUP BY ${col} ORDER BY cost DESC,name LIMIT 25`,
      )
      .all(...args, since);
  }
  const spent = db
    .prepare(`SELECT coalesce(sum(u.cost),0) AS n FROM ${source} AND u.created>=?`)
    .get(...args, since).n;
  const elapsed = Math.max(1, Math.ceil((now - since) / day)),
    perDay = Math.round((spent / elapsed) * 10) / 10;
  const stats = {
    since,
    until,
    spent,
    perDay,
    estimated: Math.round((spent / elapsed) * Math.ceil((until - since) / day)),
    groups,
  };
  const grants = owner
    ? db
        .prepare(
          'SELECT amount,remaining,expires,kind,created FROM billing_lots WHERE org=? ORDER BY created DESC LIMIT 50',
        )
        .all(org)
    : [];
  const status = active(b);
  const connected = !!(ctx.env.STRIPE_SECRET_KEY && ctx.env.STRIPE_WEBHOOK_SECRET);
  const orders = owner
    ? db
        .prepare(
          "SELECT id,json_extract(spec,'$.kind') kind,created FROM billing_orders WHERE org=? AND state='pending' AND json_extract(spec,'$.kind') IN ('subscription','credit') ORDER BY created DESC LIMIT 100",
        )
        .all(org)
    : [];
  return {
    mine,
    stats,
    resourceUsage: resourceUsage(ctx, b),
    owner,
    organization: b.name,
    ...status,
    cycle: b.cycle,
    cancelAt: b.cancel_at,
    pending: b.pending ? JSON.parse(b.pending) : null,
    counts,
    limits:
      db.prepare('SELECT seats,accounts,spaces,keywords FROM billing_caps WHERE org=?').get(org) ?? null,
    catalog,
    refunds: owner ? creditRefunds(db, org) : [],
    balance: balance(db, org),
    usage,
    grants,
    extras: JSON.parse(b.extras),
    usedTrial: !!b.trial_start,
    referralCode,
    hadSubscription: !!b.paid_plan,
    trialCredits: trialAmount(ctx.env),
    connected,
    available: connected ? Object.keys(prices(ctx.env)) : [],
    hasSubscription: !!b.subscription,
    hasCustomer: !!b.customer,
    orders,
    openUpgrade: owner ? openUpgrade(db, org) : null,
    profile: owner ? JSON.parse(b.profile) : null,
    invoices: owner
      ? db
          .prepare(
            'SELECT at,amount,currency,url,pdf FROM billing_invoices WHERE org=? ORDER BY at DESC LIMIT 100',
          )
          .all(org)
      : [],
  };
}
export async function handleBilling(ctx) {
  const renderedPreview = /^\/api\/videos\/preview\/([\w-]+)$/.exec(ctx.pathname);
  if (renderedPreview && ctx.method === 'GET') {
    const billing = billingOrg(ctx);
    const { mode } = active(billing);
    if (mode === 'trial' || (mode === 'free' && billing.trial_start)) {
      const id = renderedPreview[1];
      const rendered = ctx.db
        .prepare(
          `SELECT 1 FROM video_clips WHERE workspace_id=? AND result_id=?
        UNION ALL SELECT 1 FROM video_scene_jobs WHERE workspace_id=? AND result_id=?
        UNION ALL SELECT 1 FROM carousel_video_results c JOIN media m ON m.id=c.media_id
          WHERE m.workspace_id=? AND m.id=? LIMIT 1`,
        )
        .get(ctx.workspaceId, id, ctx.workspaceId, id, ctx.workspaceId, id);
      if (rendered) {
        await billingPreview(ctx, id);
        return true;
      }
    }
  }
  const preview = /^\/api\/media\/([\w-]+)\/preview$/.exec(ctx.pathname);
  if (preview) {
    await billingPreview(ctx, preview[1]);
    return true;
  }
  const m = /^\/api\/billing(?:\/([a-z-]+))?$/.exec(ctx.pathname);
  if (!m) return false;
  const b = billingOrg(ctx);
  if (!b) fail(404, '결제 조직을 찾을 수 없습니다.');
  if (m[1] === 'download' && ctx.method === 'GET') {
    const s = active(b);
    if (s.mode === 'trial' || (s.mode === 'free' && b.trial_start))
      fail(402, '파일 다운로드는 유료 구독에서 이용할 수 있습니다.');
    ctx.send(200, { allowed: true });
    return true;
  }
  if (!ctx.user || !ctx.session || ctx.role === 'client') fail(403, '조직 멤버로 로그인하세요.');
  const op = m[1];
  if (op === 'x-quote' && ctx.method === 'POST') {
    ctx.send(200, xQuote(ctx, b));
    return true;
  }
  if (!op && ctx.method === 'GET') {
    ctx.send(200, current(ctx, b));
    return true;
  }
  if (ctx.user.id !== b.owner) fail(403, '결제와 구독 변경은 조직 소유자만 할 수 있습니다.');
  if (ctx.method !== 'POST') fail(405, '요청 방식을 확인하세요.');
  let result = { ok: true };
  if (op === 'trial') {
    if (!Object.hasOwn(catalog, ctx.body.plan)) fail(400, '체험 플랜을 선택하세요.');
    transaction(ctx.db, () => {
      const now = Date.now();
      if (
        !ctx.db
          .prepare(
            "UPDATE billing_org SET enrolled=1,trial_plan=?,trial_start=?,trial_end=? WHERE org=? AND trial_start=0 AND paid_plan='' AND subscription IS NULL",
          )
          .run(ctx.body.plan, now, now + 7 * day, b.org).changes
      )
        fail(409, '이미 이용한 체험이거나 구독 중인 조직입니다.');
      if (ctx.body.plan !== 'rank')
        addLot(ctx.db, b.org, 'trial:' + b.org, trialAmount(ctx.env), now + 7 * day, 'trial');
    });
  } else if (op === 'profile') {
    const profile = {};
    for (const field of ['company', 'number', 'representative', 'email', 'address'])
      profile[field] = stringField(ctx.body[field] ?? '', field, field === 'address' ? 300 : 160, false);
    if (profile.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(profile.email))
      fail(400, '청구 이메일 주소를 확인하세요.');
    await syncCustomerProfile(ctx, b, profile);
    if (
      !ctx.db
        .prepare(
          'UPDATE billing_org SET profile=? WHERE org=? AND profile=? AND EXISTS(SELECT 1 FROM organizations WHERE id=? AND owner=?)',
        )
        .run(JSON.stringify(profile), b.org, b.profile, b.org, ctx.user.id).changes
    )
      fail(409, '청구 정보나 조직 소유자가 변경되었습니다. 다시 확인하세요.');
  } else if (op === 'checkout') result = await checkout(ctx, b);
  else if (op === 'continue-order' || op === 'close-order')
    result = await existingCheckout(ctx, b, op === 'continue-order' ? 'continue' : 'close');
  else if (op === 'refresh') result = await refreshBilling(ctx, b);
  else if (op === 'quote') result = await quoteChange(ctx, b);
  else if (['portal', 'cancel', 'resume', 'change', 'discard-change'].includes(op))
    result = await manage(ctx, b, op);
  else fail(404, '결제 작업을 찾을 수 없습니다.');
  ctx.send(200, result);
  return true;
}
