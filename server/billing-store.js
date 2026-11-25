import { initRefunds, restoreCredits } from './billing-refunds.js';
import { randomUUID } from 'node:crypto';
import { fail, digest, transaction } from './common.js';

export const day = 86_400_000;
export const catalog = {
  creator: {
    name: 'Creator',
    won: 39000,
    credits: 1500,
    creditWon: 45,
    accounts: 3,
    seats: 1,
    spaces: 1,
    keywords: 10,
    gb: 30,
    sources: 30,
    calls: 10000,
  },
  pro: {
    name: 'Pro',
    won: 99000,
    credits: 5000,
    creditWon: 30,
    accounts: 10,
    seats: 3,
    spaces: 5,
    keywords: 100,
    gb: 100,
    sources: 100,
    calls: 50000,
  },
  team: {
    name: 'Team',
    won: 199000,
    credits: 12000,
    creditWon: 15,
    accounts: 20,
    seats: 5,
    spaces: 10,
    keywords: 300,
    gb: 300,
    sources: 300,
    calls: 200000,
  },
  rank: {
    name: '네이버 순위 전용',
    won: 10000,
    credits: 0,
    accounts: 0,
    seats: 1,
    spaces: 1,
    keywords: 100,
  },
};
const timeSql = "(unixepoch('subsec')*1000)";
const orgOfNew = '(SELECT org FROM workspace_org WHERE workspace_id=NEW.workspace_id)';
export function initBilling(db, env = {}) {
  db.exec(`CREATE TABLE IF NOT EXISTS billing_org(
    org TEXT PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE, enrolled INTEGER NOT NULL, trial_start INTEGER NOT NULL DEFAULT 0,
    trial_end INTEGER NOT NULL DEFAULT 0, trial_plan TEXT NOT NULL DEFAULT '', customer TEXT UNIQUE, subscription TEXT UNIQUE,
    paid_plan TEXT NOT NULL DEFAULT '', start INTEGER NOT NULL DEFAULT 0, end INTEGER NOT NULL DEFAULT 0, cancel_at INTEGER NOT NULL DEFAULT 0,
    extras TEXT NOT NULL DEFAULT '{}', cycle TEXT NOT NULL DEFAULT 'month', pending TEXT, profile TEXT NOT NULL DEFAULT '{}');
  CREATE TABLE IF NOT EXISTS billing_products(plan TEXT PRIMARY KEY, accounts INTEGER, seats INTEGER, spaces INTEGER, keywords INTEGER);
  CREATE TABLE IF NOT EXISTS billing_orders(id TEXT PRIMARY KEY, org TEXT NOT NULL REFERENCES billing_org(org) ON DELETE CASCADE,
    request TEXT NOT NULL, spec TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'pending', checkout TEXT UNIQUE, url TEXT, created INTEGER NOT NULL, UNIQUE(org,request));
  CREATE TABLE IF NOT EXISTS billing_x_parts(post TEXT REFERENCES posts(id) ON DELETE CASCADE,account TEXT,position INTEGER, cost INTEGER NOT NULL,allocation TEXT NOT NULL,PRIMARY KEY(post,account,position));
  CREATE TABLE IF NOT EXISTS billing_x_history(id INTEGER PRIMARY KEY,org TEXT NOT NULL REFERENCES billing_org(org) ON DELETE CASCADE,ws TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id TEXT REFERENCES users(id) ON DELETE SET NULL,account TEXT,delta INTEGER NOT NULL,created INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS billing_subscription_sync(subscription TEXT PRIMARY KEY,org TEXT NOT NULL REFERENCES billing_org(org) ON DELETE CASCADE,
    generation INTEGER NOT NULL DEFAULT 0, applied INTEGER NOT NULL DEFAULT 0, ended INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS billing_events(id TEXT PRIMARY KEY, received INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS billing_invoices(id TEXT PRIMARY KEY,org TEXT NOT NULL REFERENCES billing_org(org) ON DELETE CASCADE, at INTEGER NOT NULL, amount INTEGER, currency TEXT, url TEXT, pdf TEXT);
  CREATE TABLE IF NOT EXISTS billing_lots(id TEXT PRIMARY KEY,org TEXT NOT NULL REFERENCES billing_org(org) ON DELETE CASCADE,
    amount INTEGER NOT NULL, remaining INTEGER NOT NULL CHECK(remaining>=0),expires INTEGER,created INTEGER NOT NULL,kind TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS billing_lots_org ON billing_lots(org,expires);
  CREATE TABLE IF NOT EXISTS billing_uses(id TEXT PRIMARY KEY,org TEXT NOT NULL REFERENCES billing_org(org) ON DELETE CASCADE,
    ws TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    request TEXT NOT NULL, fingerprint TEXT NOT NULL, action TEXT NOT NULL, cost INTEGER NOT NULL, allocation TEXT NOT NULL,
    state TEXT NOT NULL, result TEXT,created INTEGER NOT NULL, UNIQUE(org,request));
  INSERT OR IGNORE INTO billing_org(org,enrolled) SELECT id,0 FROM organizations;
  DROP TRIGGER IF EXISTS billing_org_created;
  CREATE TRIGGER billing_org_created AFTER INSERT ON organizations BEGIN
    INSERT INTO billing_org(org,enrolled) VALUES(NEW.id,${env.BILLING_MODE === 'managed' ? 1 : 0}); END;
  CREATE TRIGGER IF NOT EXISTS billing_ongoing BEFORE DELETE ON organizations WHEN
    EXISTS(SELECT 1 FROM billing_org WHERE org=OLD.id AND subscription IS NOT NULL)
    OR EXISTS(SELECT 1 FROM billing_orders WHERE org=OLD.id AND state='pending' AND json_extract(spec,'$.kind') IN ('subscription','credit'))
    BEGIN SELECT RAISE(ABORT,'billing_subscription_active'); END;
  CREATE VIEW IF NOT EXISTS billing_caps AS SELECT b.org,
    p.accounts+COALESCE(json_extract(b.extras,'$.accounts'),0) accounts,
    p.seats+COALESCE(json_extract(b.extras,'$.seats'),0) seats,
    p.spaces+COALESCE(json_extract(b.extras,'$.spaces'),0) spaces,
    CASE WHEN p.plan='rank' THEN max(p.keywords,100*COALESCE(json_extract(b.extras,'$.blocks'),1)) ELSE p.keywords END keywords
    FROM billing_org b JOIN billing_products p ON p.plan=CASE
      WHEN b.start<=${timeSql} AND b.end>${timeSql} THEN b.paid_plan WHEN b.trial_end>${timeSql} THEN b.trial_plan END;`);
  initRefunds(db);
  const put = db.prepare('INSERT OR REPLACE INTO billing_products VALUES(?,?,?,?,?)');
  for (const [key, value] of Object.entries(catalog))
    put.run(key, value.accounts, value.seats, value.spaces, value.keywords);
  const checks = [
    ['spaces', 'workspace_org', 'NEW.org', 'SELECT count(*) FROM workspace_org WHERE org=NEW.org', ''],
    [
      'seats',
      'members',
      orgOfNew,
      `SELECT count(DISTINCT m.user_id) FROM members m JOIN workspace_org w ON w.workspace_id=m.workspace_id WHERE w.org=${orgOfNew}`,
      `AND NOT EXISTS(SELECT 1 FROM members m JOIN workspace_org w ON w.workspace_id=m.workspace_id WHERE w.org=${orgOfNew} AND m.user_id=NEW.user_id AND m.workspace_id<>NEW.workspace_id)`,
    ],
    [
      'accounts',
      'social_accounts',
      orgOfNew,
      `SELECT count(*) FROM social_accounts s JOIN workspace_org w ON w.workspace_id=s.workspace_id WHERE w.org=${orgOfNew}`,
      '',
    ],
    [
      'keywords',
      'rank_targets',
      orgOfNew,
      `SELECT count(*) FROM rank_targets r JOIN workspace_org w ON w.workspace_id=r.workspace_id WHERE w.org=${orgOfNew}`,
      '',
    ],
  ];
  for (const [name, table, org, count, guard] of checks) {
    db.exec(`CREATE TRIGGER IF NOT EXISTS billing_${name}_insert AFTER INSERT ON ${table}
      WHEN (${count}) > (SELECT ${name} FROM billing_caps WHERE org=${org}) ${guard}
      BEGIN SELECT RAISE(ABORT,'billing_capacity:${name}'); END;`);
    const noPlan = `EXISTS(SELECT 1 FROM billing_org WHERE org=${org} AND enrolled=1 AND end<=${timeSql} AND trial_end<=${timeSql})`;
    const growing =
      name === 'spaces'
        ? `(${count})>1`
        : name === 'seats'
          ? `NEW.user_id<>(SELECT owner FROM organizations WHERE id=${org})`
          : '1';
    db.exec(`CREATE TRIGGER IF NOT EXISTS billing_${name}_requires_plan AFTER INSERT ON ${table}
      WHEN ${noPlan} AND ${growing} ${guard} BEGIN SELECT RAISE(ABORT,'billing_plan_required'); END;`);
    if (name === 'accounts')
      db.exec(`CREATE TRIGGER IF NOT EXISTS billing_accounts_move_requires_plan AFTER UPDATE OF workspace_id ON social_accounts
      WHEN ${org}<>(SELECT org FROM workspace_org WHERE workspace_id=OLD.workspace_id) AND ${noPlan}
      BEGIN SELECT RAISE(ABORT,'billing_plan_required'); END;
      CREATE TRIGGER IF NOT EXISTS billing_accounts_move AFTER UPDATE OF workspace_id ON social_accounts
      WHEN ${org}<>(SELECT org FROM workspace_org WHERE workspace_id=OLD.workspace_id) AND (${count})>(SELECT accounts FROM billing_caps WHERE org=${org})
      BEGIN SELECT RAISE(ABORT,'billing_capacity:accounts'); END;`);
  }
}
export function billingOrg(ctx) {
  return ctx.db
    .prepare(
      'SELECT b.*,o.owner,o.name FROM billing_org b JOIN organizations o ON o.id=b.org JOIN workspace_org w ON w.org=b.org WHERE w.workspace_id=?',
    )
    .get(ctx.workspaceId);
}
export function billingAllows(db, workspaceId, feature) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='billing_org'").get()) return true;
  const b = billingOrg({ db, workspaceId });
  if (!b?.enrolled) return true;
  const { plan } = active(b);
  return (feature === 'pro' ? ['pro', 'team'] : ['creator', 'pro', 'team']).includes(plan);
}
export function active(b, now = Date.now()) {
  if (b.end > now && b.start <= now && b.paid_plan)
    return { mode: 'paid', plan: b.paid_plan, until: b.end };
  if (b.trial_end > now) return { mode: 'trial', plan: b.trial_plan, until: b.trial_end };
  return { mode: b.enrolled ? 'free' : 'local', plan: null, until: 0 };
}
export function addLot(db, org, id, amount, expires, kind) {
  if (amount > 0)
    db.prepare('INSERT OR IGNORE INTO billing_lots VALUES(?,?,?,?,?,?,?)').run(
      id,
      org,
      amount,
      amount,
      expires,
      Date.now(),
      kind,
    );
}
// Clamp each month to its last UTC day, always anchored to the original billing date.
export function monthBoundary(start, offset) {
  const a = new Date(start),
    b = new Date(start);
  b.setUTCDate(1);
  b.setUTCMonth(b.getUTCMonth() + offset + 1);
  b.setUTCDate(0);
  b.setUTCDate(Math.min(a.getUTCDate(), b.getUTCDate()));
  return b.getTime();
}
export function billingPeriod(b, now = Date.now()) {
  if (b.cycle !== 'year') return { start: b.start, end: b.end };
  let i = 0;
  while (i < 11 && monthBoundary(b.start, i + 1) <= now) i++;
  return { start: monthBoundary(b.start, i), end: Math.min(b.end, monthBoundary(b.start, i + 1)) };
}
export function monthlyCredits(db, b, now = Date.now()) {
  if (active(b, now).mode !== 'paid') return;
  const { start: period, end } = billingPeriod(b, now),
    amount = catalog[b.paid_plan].credits;
  const id = 'monthly:' + b.org + ':' + period;
  db.prepare(
    "UPDATE billing_lots SET expires=min(expires,?) WHERE org=? AND kind='monthly' AND id<>? AND expires>? AND created<=?",
  ).run(period, b.org, id, period, now);
  // An approved higher plan increases this month's allowance once; prior consumption stays deducted.
  addLot(db, b.org, id, amount, end, 'monthly');
  db.prepare(
    'UPDATE billing_lots SET remaining=remaining+(?-amount),amount=?,expires=? WHERE id=? AND amount<? AND expires>?',
  ).run(amount, amount, end, id, amount, now);
}
export function balance(db, org, now = Date.now()) {
  const q = db
    .prepare(
      'SELECT COALESCE(sum(CASE WHEN expires IS NULL THEN remaining ELSE 0 END),0) purchased,COALESCE(sum(CASE WHEN expires IS NOT NULL THEN remaining ELSE 0 END),0) monthly FROM billing_lots WHERE org=? AND (expires IS NULL OR expires>?)',
    )
    .get(org, now);
  return { ...q, total: q.purchased + q.monthly };
}
export function debitLots(db, org, cost, now = Date.now()) {
  if (balance(db, org, now).total < cost)
    fail(402, `크레딧이 부족합니다. 이 작업에는 ${cost}크레딧이 필요합니다.`);
  const allocation = [];
  let need = cost;
  for (const lot of db
    .prepare(
      'SELECT id,remaining FROM billing_lots WHERE org=? AND remaining>0 AND (expires IS NULL OR expires>?) ORDER BY expires IS NULL,expires,created,id',
    )
    .all(org, now)) {
    const amount = Math.min(need, lot.remaining);
    allocation.push([lot.id, amount]);
    db.prepare('UPDATE billing_lots SET remaining=remaining-? WHERE id=?').run(amount, lot.id);
    need -= amount;
    if (!need) break;
  }
  return allocation;
}
const rates = {
  '/api/carousels/generate': ['카드뉴스 기획', 20],
  '/api/carousels/export-copy': ['중국 채널용 원고', 5],
  '/api/analytics/report': ['AI 성과 보고서', 10],
  '/api/personas/analyze': ['페르소나 분석', 5],
  '/api/personas/remix': ['베스트 콘텐츠 리믹스', 10],
  '/api/carousels/slide-image': ['카드뉴스 이미지 생성', 5],
  '/api/carousels/extract-template': ['카드뉴스 템플릿 추출', 5],
  // Posteady charges each step 10 and charges topic search only when it finds candidates to choose from.
  '/api/videos/scenes/topics': ['릴스·쇼츠 주제 찾기', 10],
  '/api/videos/scenes/plan': ['릴스·쇼츠 대본 생성', 10],
};
function rate(ctx) {
  if (ctx.method !== 'POST' || (ctx.pathname === '/api/carousels/generate' && ctx.body.mode === 'text'))
    return;
  if (ctx.pathname === '/api/write')
    return {
      draft: ['텍스트 초안', 5],
      rewrite: ['자연스럽게 다시 쓰기', 5],
      proofread: ['맞춤법 교정', 2],
      translate: ['번역', 2],
    }[ctx.body.action];
  return rates[ctx.pathname];
}
function release(db, row) {
  for (const [id, amt] of JSON.parse(row.allocation)) restoreCredits(db, id, amt);
  db.prepare('DELETE FROM billing_uses WHERE id=?').run(row.id);
}
export async function meterBillingRoute(ctx, dispatch) {
  const quote = rate(ctx);
  if (!Array.isArray(quote)) return dispatch(ctx);
  const b = billingOrg(ctx);
  if (!b || !b.enrolled) return dispatch(ctx);
  const cachedCarousel = ['/api/carousels/slide-image', '/api/carousels/extract-template'].includes(
    ctx.pathname,
  );
  if (
    cachedCarousel &&
    typeof ctx.body.requestId === 'string' &&
    ctx.db
      .prepare('SELECT result FROM carousel_ai_requests WHERE workspace_id=? AND request_id=?')
      .get(ctx.workspaceId, ctx.body.requestId)?.result
  )
    return dispatch(ctx);
  const key = ctx.req?.headers?.['idempotency-key'] ?? ctx.body.requestId ?? randomUUID();
  if (typeof key !== 'string' || !/^[\w-]{1,128}$/.test(key)) fail(400, '요청 식별자를 확인하세요.');
  const request = digest(JSON.stringify([ctx.workspaceId, ctx.user?.id || ctx.keyId, key])),
    fp = digest(JSON.stringify([ctx.pathname, ctx.body]));
  const id = randomUUID(),
    now = Date.now(),
    [action, cost] = quote;
  const cached = transaction(ctx.db, () => {
    const db = ctx.db,
      b = billingOrg(ctx);
    // A stopped process cannot commit an old result after its reservation is released.
    for (const row of db
      .prepare("SELECT * FROM billing_uses WHERE org=? AND state='pending' AND created<?")
      .all(b.org, now - 15 * 60000))
      release(db, row);
    const prev = db.prepare('SELECT * FROM billing_uses WHERE org=? AND request=?').get(b.org, request);
    if (prev) {
      if (prev.fingerprint !== fp || prev.state !== 'done')
        fail(409, '같은 요청이 처리 중이거나 내용이 달라졌습니다.');
      return JSON.parse(prev.result);
    }
    if (!['creator', 'pro', 'team'].includes(active(b).plan))
      fail(402, 'AI 콘텐츠는 Creator 이상에서 이용할 수 있습니다.');
    monthlyCredits(db, b, now);
    const allocation = debitLots(db, b.org, cost, now);
    db.prepare("INSERT INTO billing_uses VALUES(?,?,?,?,?,?,?,?,?,'pending',NULL,?)").run(
      id,
      b.org,
      ctx.workspaceId,
      ctx.user?.id ?? null,
      request,
      fp,
      action,
      cost,
      JSON.stringify(allocation),
      now,
    );
  });
  if (cached) return ctx.send(cached.status, cached.data);
  let response;
  try {
    await dispatch({
      ...ctx,
      send(status, data) {
        response = { status, data };
      },
    });
    if (!response) fail(500, '작업 결과를 확인할 수 없습니다.');
    transaction(ctx.db, () => {
      const row = ctx.db.prepare("SELECT * FROM billing_uses WHERE id=? AND state='pending'").get(id);
      if (!row) fail(409, '요청 유효 시간이 지났습니다. 다시 시도하세요.');
      // A handler can report a result that is free, such as a topic search with one candidate.
      if (response.status >= 400 || response.data?.charged === false) release(ctx.db, row);
      else
        ctx.db
          .prepare("UPDATE billing_uses SET state='done',result=? WHERE id=?")
          .run(JSON.stringify(response), id);
    });
  } catch (error) {
    transaction(ctx.db, () => {
      const row = ctx.db.prepare("SELECT * FROM billing_uses WHERE id=? AND state='pending'").get(id);
      if (row) release(ctx.db, row);
    });
    throw error;
  }
  ctx.send(response.status, response.data);
}
export function enforceBillingAccess(ctx) {
  const b = billingOrg(ctx);
  if (!b?.enrolled) return;
  const { mode, plan } = active(b);
  if (
    ctx.pathname.startsWith('/api/approvals') &&
    !billingAllows(ctx.db, ctx.workspaceId, 'pro') &&
    !(ctx.method === 'PATCH' && ctx.pathname === '/api/approvals/settings' && ctx.body.mode === 'off')
  )
    fail(402, '검토와 승인은 Pro 이상에서 이용할 수 있습니다.');
  const trialRestricted = mode === 'trial' || (mode === 'free' && !!b.trial_start);
  if (
    trialRestricted &&
    ((ctx.method === 'GET' &&
      /^(?:\/api\/media\/[\w-]+\/file|\/api\/videos\/exports\/[\w-]+\/subtitles)$/.test(ctx.pathname)) ||
      (ctx.method === 'POST' &&
        /^(?:\/api\/videos\/exports\/[\w-]+|\/api\/carousels\/export-copy)$/.test(ctx.pathname)))
  )
    fail(402, '원본·완성 파일 다운로드는 유료 구독에서 이용할 수 있습니다.');
  if (
    plan === 'rank' &&
    /^\/api\/(?:analytics|write|carousels|videos|competitors|inbox|engagement)(?:\/|$)/.test(
      ctx.pathname,
    )
  )
    fail(402, '네이버 순위 전용 플랜입니다.');
}
