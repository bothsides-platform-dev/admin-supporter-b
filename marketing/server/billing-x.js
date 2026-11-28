import { restoreCredits } from './billing-refunds.js';
import twitter from 'twitter-text';
import { fail } from './common.js';
import { billingOrg, debitLots, monthlyCredits } from './billing-store.js';
import { recurringDates } from '../public/post-recurrence.js';

function costs(targets, text) {
  const out = [];
  if (!Array.isArray(targets) || targets.length > 100) fail(400, '발행 채널을 확인하세요.');
  for (const t of targets) {
    if (t?.channel !== 'x') continue;
    if (!Array.isArray(t.options?.replies ?? []) || (t.options?.replies?.length ?? 0) >= 25)
      fail(400, '연속 글을 확인하세요.');
    const parts = [t.text ?? text, ...(t.options?.replies ?? []).map((r) => r.text)];
    parts.forEach((value, position) => {
      if (typeof value !== 'string' || value.length > 100000) fail(400, '원고를 확인하세요.');
      out.push({
        account: t.accountId,
        position,
        cost: twitter.extractUrlsWithIndices(value).length ? 20 : 2,
      });
    });
  }
  return out;
}
function adjust(db, b, post, previous, part) {
  const diff = part.cost - (previous?.cost ?? 0);
  if (!diff) return;
  const splits = JSON.parse(previous?.allocation || '[]');
  if (diff > 0) splits.push(...debitLots(db, b.org, diff));
  else {
    let left = -diff;
    while (left > 0) {
      const split = splits.at(-1),
        give = Math.min(left, split[1]);
      restoreCredits(db, split[0], give);
      split[1] -= give;
      left -= give;
      if (!split[1]) splits.pop();
    }
  }
  if (part.cost)
    db.prepare(
      'INSERT INTO billing_x_parts VALUES(?,?,?,?,?) ON CONFLICT(post,account,position) DO UPDATE SET cost=excluded.cost,allocation=excluded.allocation',
    ).run(post.id, part.account, part.position, part.cost, JSON.stringify(splits));
  else
    db.prepare('DELETE FROM billing_x_parts WHERE post=? AND account=? AND position=?').run(
      post.id,
      part.account,
      part.position,
    );
  db.prepare(
    'INSERT INTO billing_x_history(org,ws,user_id,account,delta,created) VALUES(?,?,?,?,?,?)',
  ).run(b.org, post.workspace_id, post.author_id, part.account, diff, Date.now());
}
function read(ctx, id) {
  if (!ctx.db.prepare("SELECT 1 FROM sqlite_master WHERE name='billing_x_parts'").get()) return {};
  const post = ctx.db.prepare('SELECT * FROM posts WHERE id=?').get(id);
  if (!post) return {};
  const b = billingOrg({ ...ctx, workspaceId: post.workspace_id });
  return { b, post };
}
// The caller owns the post transaction including all occurrences of a recurring reservation.
export function syncXReservation(ctx, id) {
  const { b, post } = read(ctx, id);
  if (!b?.enrolled) return;
  const target =
    post.status === 'draft' || post.status === 'template'
      ? []
      : costs(JSON.parse(post.targets), post.text);
  const old = ctx.db.prepare('SELECT * FROM billing_x_parts WHERE post=?').all(id);
  if (!old.length && !target.length) return;
  monthlyCredits(ctx.db, b);
  const identify = (p) => JSON.stringify([p.account, p.position]);
  const parts = new Map(target.map((p) => [identify(p), p])),
    originals = new Map(old.map((p) => [identify(p), p]));
  const changes = [...new Set([...originals.keys(), ...parts.keys()])]
    .map((key) => {
      const previous = originals.get(key),
        part = parts.get(key) ?? { ...previous, cost: 0 };
      return { previous, part, diff: part.cost - (previous?.cost || 0) };
    })
    .sort((a, b) => a.diff - b.diff);
  for (const { previous, part } of changes) adjust(ctx.db, b, post, previous, part);
}
// An unknown public delivery remains charged until the platform outcome is known.
// Confirmed failures and never-submitted trailing thread parts return their own allocation.
export function refundFailedX(ctx, id) {
  const { b, post } = read(ctx, id);
  if (!b?.enrolled) return;
  const parts = ctx.db
    .prepare(
      `SELECT x.* FROM billing_x_parts x JOIN deliveries d ON d.post_id=x.post AND d.account_id=x.account
    LEFT JOIN thread_parts t ON t.post_id=x.post AND t.account_id=x.account AND t.position=x.position
    WHERE x.post=? AND d.status IN ('failed','unknown') AND (t.state IN ('pending','failed') OR (t.state IS NULL AND d.status='failed'))`,
    )
    .all(id);
  for (const p of parts) adjust(ctx.db, b, post, p, { ...p, cost: 0 });
}
export function xQuote(ctx, b) {
  if (!b.enrolled) return { enabled: false };
  const cost = costs(ctx.body.targets, ctx.body.text ?? '').reduce((n, p) => n + p.cost, 0);
  let copies = 1,
    previous = 0;
  if (ctx.body.repeat)
    try {
      copies = recurringDates(ctx.body.scheduledAt, ctx.body.repeat).length;
    } catch {
      fail(400, '반복 일정과 기간을 확인하세요.');
    }
  if (ctx.body.postId) {
    const original = ctx.db
      .prepare('SELECT * FROM posts WHERE id=? AND workspace_id=?')
      .get(ctx.body.postId, ctx.workspaceId);
    if (!original) fail(404, '게시물을 찾을 수 없습니다.');
    const ids =
      ctx.body.applyToRemaining && original.series_id
        ? ctx.db
            .prepare(
              "SELECT id FROM posts WHERE workspace_id=? AND series_id=? AND series_index>=? AND status IN ('scheduled','pending_review','pending_approval','changes_requested','awaiting_time')",
            )
            .all(ctx.workspaceId, original.series_id, original.series_index)
        : [{ id: original.id }];
    if (ids.length > 1) copies = ids.length;
    for (const row of ids)
      previous += ctx.db
        .prepare('SELECT COALESCE(sum(cost),0) cost FROM billing_x_parts WHERE post=?')
        .get(row.id).cost;
  }
  return { enabled: true, total: cost * copies, change: cost * copies - previous };
}
