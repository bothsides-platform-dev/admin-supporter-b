import { active, billingOrg, catalog, billingPeriod } from './billing-store.js';
import { fail } from './common.js';

export function initBillingUsage(db) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS billing_resource_plans(plan TEXT PRIMARY KEY, bytes INTEGER NOT NULL, sources INTEGER)',
  );
  if (
    !db
      .prepare('PRAGMA table_info(billing_resource_plans)')
      .all()
      .some((c) => c.name === 'sources')
  )
    db.exec('ALTER TABLE billing_resource_plans ADD COLUMN sources INTEGER');
  db.exec(`
    CREATE TABLE IF NOT EXISTS billing_api_usage(org TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      period INTEGER NOT NULL, calls INTEGER NOT NULL CHECK(calls >= 0), PRIMARY KEY(org,period));
    CREATE VIEW IF NOT EXISTS billing_content_caps AS SELECT b.org,p.bytes,p.sources
      FROM billing_org b JOIN billing_resource_plans p ON p.plan = CASE
        WHEN b.start<=unixepoch('subsec')*1000 AND b.end>unixepoch('subsec')*1000 THEN b.paid_plan
        WHEN b.trial_end>unixepoch('subsec')*1000 THEN b.trial_plan END
      WHERE b.enrolled=1;
    CREATE INDEX IF NOT EXISTS media_workspace_size ON media(workspace_id,size);
    CREATE TRIGGER IF NOT EXISTS billing_media_capacity AFTER INSERT ON media
      WHEN EXISTS(SELECT 1 FROM workspace_org w JOIN billing_content_caps c ON c.org=w.org
        WHERE w.workspace_id=NEW.workspace_id AND
          (SELECT sum(m.size) FROM workspace_org a JOIN media m ON m.workspace_id=a.workspace_id
            WHERE a.org=w.org)>c.bytes)
      BEGIN SELECT RAISE(ABORT,'billing_capacity:storage'); END;
    CREATE TRIGGER IF NOT EXISTS billing_feed_capacity AFTER INSERT ON feeds
      WHEN EXISTS(SELECT 1 FROM workspace_org w JOIN billing_content_caps c ON c.org=w.org
        WHERE w.workspace_id=NEW.workspace_id AND
          (SELECT count(*) FROM workspace_org a JOIN feeds f ON f.workspace_id=a.workspace_id
            WHERE a.org=w.org)>c.sources)
      BEGIN SELECT RAISE(ABORT,'billing_capacity:sources'); END;`);
  const put = db.prepare(
    'INSERT OR REPLACE INTO billing_resource_plans(plan,bytes,sources) VALUES(?,?,?)',
  );
  for (const [plan, item] of Object.entries(catalog))
    if (item.gb) put.run(plan, item.gb * 1e9, item.sources);
}
function usageWindow(b, now) {
  const status = active(b, now);
  if (status.mode === 'trial') return { start: b.trial_start, end: b.trial_end, plan: status.plan };
  if (status.mode !== 'paid') return { start: 0, end: 0, plan: null };
  return { ...billingPeriod(b, now), plan: status.plan };
}
export function resourceUsage(ctx, b = billingOrg(ctx)) {
  const period = usageWindow(b, Date.now());
  const p = catalog[period.plan];
  const row = ctx.db
    .prepare(
      `SELECT coalesce(sum(m.size),0) bytes FROM media m JOIN workspace_org w
    ON w.workspace_id=m.workspace_id WHERE w.org=?`,
    )
    .get(b.org);
  const calls =
    ctx.db
      .prepare('SELECT calls FROM billing_api_usage WHERE org=? AND period=?')
      .get(b.org, period.start)?.calls || 0;
  return {
    sources: ctx.db
      .prepare(
        'SELECT count(*) n FROM feeds f JOIN workspace_org w ON w.workspace_id=f.workspace_id WHERE w.org=?',
      )
      .get(b.org).n,
    sourceLimit: p?.sources ?? null,
    bytes: row.bytes,
    byteLimit: p?.gb ? p.gb * 1e9 : null,
    calls,
    callLimit: p?.calls ?? null,
    until: period.end,
  };
}
export function countExternalRequest(ctx) {
  if (!ctx.keyId && !ctx.mcp) return;
  const b = billingOrg(ctx);
  if (!b?.enrolled) return;
  const period = usageWindow(b, Date.now());
  const limit = catalog[period.plan]?.calls;
  if (!limit) fail(402, '외부 API와 MCP 사용에는 Creator 이상의 활성 플랜이나 체험이 필요합니다.');
  const result = ctx.db
    .prepare(
      `INSERT INTO billing_api_usage VALUES(?,?,1) ON CONFLICT(org,period)
    DO UPDATE SET calls=calls+1 WHERE calls<?`,
    )
    .run(b.org, period.start, limit);
  if (!result.changes) fail(429, '조직의 이번 기간 API·MCP 호출 한도에 도달했습니다.');
}
