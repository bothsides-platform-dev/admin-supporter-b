import {postReviewMail} from './post-review-mail.js';
import {
  initCreativeReviews,
  decideCreative,
  creativeList,
  clientViews,
  setClientViews,
} from './creative-reviews.js';
import { disclosedTarget } from '../public/coupang.js';
import { billingAllows } from './billing-store.js';
import { createHash, randomUUID } from 'node:crypto';
import { fail, requireManager, transaction } from './common.js';

export const waitingStates = [
  'pending_review',
  'pending_approval',
  'changes_requested',
  'awaiting_time',
];
const pendingSQL = "'pending_review','pending_approval','changes_requested','awaiting_time'";

export function initApprovals(db) {
  initCreativeReviews(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS approval_settings (
      workspace_id TEXT PRIMARY KEY, mode TEXT NOT NULL, reviewers TEXT NOT NULL,
      approvers TEXT NOT NULL,version INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS approval_items (
      id TEXT PRIMARY KEY, post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
      destination TEXT NOT NULL, fingerprint TEXT NOT NULL, stage TEXT NOT NULL, version INTEGER NOT NULL,
      snapshot TEXT NOT NULL, previous TEXT, author TEXT, UNIQUE(post_id,destination));
    CREATE TABLE IF NOT EXISTS approval_events (
      id INTEGER PRIMARY KEY,post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
      destination TEXT NOT NULL, action TEXT NOT NULL, actor TEXT, note TEXT NOT NULL, created TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS approval_events_post ON approval_events(post_id);
  `);
}

function settings(db, w) {
  const row = db.prepare('SELECT * FROM approval_settings WHERE workspace_id=?').get(w);
  return row
    ? {
        mode: row.mode,
        reviewers: JSON.parse(row.reviewers),
        approvers: JSON.parse(row.approvers),
        version: row.version,
      }
    : { mode: 'off', reviewers: [], approvers: [], version: 0 };
}

function event(db, item, action, actor, note = '') {
  const result=db.prepare(
    'INSERT INTO approval_events(post_id,destination,action,actor,note,created) VALUES(?,?,?,?,?,?)',
  ).run(item.post_id, item.destination, action, actor ?? null, note, new Date().toISOString());
  postReviewMail(db,item,action,result.lastInsertRowid,actor);
}

function firstStage(config, author) {
  if (config.mode === 'two' && !config.reviewers.includes(author)) return 'review';
  return config.approvers.includes(author) ? 'approved' : 'approval';
}

function updateQueue(db, postId, allowImmediate = true) {
  const items = db.prepare('SELECT stage FROM approval_items WHERE post_id=?').all(postId);
  if (!items.length) return;
  const stages = items.map((i) => i.stage);
  const post = db.prepare('SELECT status,scheduled_at FROM posts WHERE id=?').get(postId);
  let status = 'scheduled';
  if (stages.includes('changes')) status = 'changes_requested';
  else if (stages.includes('review')) status = 'pending_review';
  else if (stages.includes('approval')) status = 'pending_approval';
  else if (!allowImmediate && Date.parse(post.scheduled_at) <= Date.now()) status = 'awaiting_time';
  if (status !== post.status)
    db.prepare('UPDATE posts SET status=?,updated_at=?,version=version+1 WHERE id=?').run(
      status,
      new Date().toISOString(),
      postId,
    );
}

// Called inside the same transaction as scheduling and every relevant post edit.
export function syncPostApprovals(ctx, postId, { reset = false } = {}) {
  const { db, workspaceId } = ctx;
  const config = settings(db, workspaceId);
  const post = db.prepare('SELECT * FROM posts WHERE id=? AND workspace_id=?').get(postId, workspaceId);
  if (!post) return;
  if (config.mode !== 'off' && post.status !== 'draft' && !billingAllows(db, workspaceId, 'pro'))
    fail(402, '기존 승인 설정을 해제하거나 Pro 이상으로 변경하세요.');
  if (config.mode === 'off' || post.status === 'draft') {
    db.prepare('DELETE FROM approval_items WHERE post_id=?').run(postId);
    return;
  }
  if (post.status !== 'scheduled' && !waitingStates.includes(post.status)) return;
  const previous = db.prepare('SELECT * FROM approval_items WHERE post_id=?').all(postId);
  const present = new Set();
  for (const rawTarget of JSON.parse(post.targets)) {
    const target = disclosedTarget(rawTarget, post.text, post.coupang_disclosure);
    const destination = JSON.stringify([target.channel, target.accountId]);
    present.add(destination);
    const snapshot = JSON.stringify({
      title: post.title,
      channel: target.channel,
      accountId: target.accountId,
      text: target.text ?? post.text,
      media: target.media ?? [],
      options: target.options ?? {},
    });
    const fingerprint = createHash('sha256').update(snapshot).digest('hex');
    const old = previous.find((item) => item.destination === destination);
    if (!reset && old?.fingerprint === fingerprint && old.stage !== 'changes') continue;
    const author = reset ? (old?.author ?? null) : (ctx.user?.id ?? null);
    const stage = firstStage(config, author);
    db.prepare(
      `INSERT INTO approval_items(id,post_id,destination,fingerprint,stage,version,snapshot,previous,author)
      VALUES(?,?,?,?,?,1,?,?,?) ON CONFLICT(post_id,destination) DO UPDATE SET fingerprint=excluded.fingerprint,
      stage=excluded.stage,version=approval_items.version+1,snapshot=excluded.snapshot,previous=excluded.previous,author=excluded.author`,
    ).run(
      old?.id ?? randomUUID(),
      postId,
      destination,
      fingerprint,
      stage,
      snapshot,
      old?.snapshot ?? null,
      author,
    );
    event(
      db,
      { post_id: postId, destination },
      stage === 'approved' ? 'author_approved' : 'requested',
      author,
    );
  }
  for (const old of previous)
    if (!present.has(old.destination)) db.prepare('DELETE FROM approval_items WHERE id=?').run(old.id);
  updateQueue(db, postId, Date.parse(post.scheduled_at) >= Date.now() || ctx.body?.publishNow === true);
}

function assigned(config, item, userId) {
  if (item.stage === 'review') return config.reviewers.includes(userId);
  return item.stage === 'approval' && config.approvers.includes(userId);
}

function updateSettings(ctx) {
  const { db, workspaceId, body } = ctx;
  requireManager(ctx.role);
  const prior = settings(db, workspaceId);
  if (body.version !== prior.version) fail(409, '설정이 변경됐습니다. 다시 열어 주세요.');
  if (!['off', 'one', 'two'].includes(body.mode)) fail(400, '승인 단계를 확인해 주세요.');
  const list = (value, needed) => {
    if (!Array.isArray(value) || value.length > 250 || value.some((id) => typeof id !== 'string'))
      fail(400, '담당자를 확인해 주세요.');
    const ids = [...new Set(value)];
    if (needed && !ids.length) fail(400, '각 단계의 담당자를 한 명 이상 지정해 주세요.');
    for (const id of ids)
      if (!db.prepare('SELECT 1 FROM members WHERE workspace_id=? AND user_id=?').get(workspaceId, id))
        fail(400, '워크스페이스 구성원을 지정해 주세요.');
    return ids;
  };
  const reviewers = list(body.reviewers ?? [], body.mode === 'two');
  const approvers = list(body.approvers ?? [], body.mode !== 'off');
  db.prepare(
    `INSERT INTO approval_settings VALUES(?,?,?,?,?) ON CONFLICT(workspace_id) DO UPDATE SET
    mode=excluded.mode,reviewers=excluded.reviewers,approvers=excluded.approvers,version=excluded.version`,
  ).run(workspaceId, body.mode, JSON.stringify(reviewers), JSON.stringify(approvers), prior.version + 1);
  setClientViews(ctx, body.clientViews);
  const rows = db
    .prepare(
      `SELECT id FROM posts WHERE workspace_id=? AND (status IN (${pendingSQL}) OR (? AND status='scheduled'))`,
    )
    .all(workspaceId, body.applyExisting === true && body.mode !== 'off' ? 1 : 0);
  for (const post of rows) {
    if (body.mode === 'off')
      db.prepare(
        "UPDATE posts SET status='draft',scheduled_at=NULL,series_id=NULL,series_index=NULL,version=version+1,updated_at=? WHERE id=?",
      ).run(new Date().toISOString(), post.id);
    syncPostApprovals(ctx, post.id, { reset: true });
  }
  return settings(db, workspaceId);
}

function decide(ctx, itemId, body) {
  const { db, workspaceId, user } = ctx;
  const item = db
    .prepare(
      `SELECT a.*,p.series_id,p.scheduled_at,p.status FROM approval_items a JOIN posts p ON p.id=a.post_id
    WHERE a.id=? AND p.workspace_id=?`,
    )
    .get(itemId, workspaceId);
  if (!item) {
    if (decideCreative(ctx, itemId, body)) return [itemId];
    fail(404, '검토 요청을 찾을 수 없습니다.');
  }
  if (item.version !== body.version || !waitingStates.includes(item.status))
    fail(409, '검토할 판이 변경됐습니다. 목록을 다시 열어 주세요.');
  const config = settings(db, workspaceId);
  if (!assigned(config, item, user.id)) fail(403, '현재 단계의 지정 담당자만 결정할 수 있습니다.');
  if (!['approve', 'changes','comment'].includes(body.action)) fail(400, '처리 방식을 확인해 주세요.');
  if (body.note !== undefined && (typeof body.note !== 'string' || body.note.length > 3000))
    fail(400, '의견은 3,000자 이내로 작성해 주세요.');
  const note = (body.note ?? '').trim();
  if (body.action==='comment') {
    if (!note || body.publishNow) fail(400,'게시물 검토 의견을 입력하세요.');
    event(db,item,'comment',user.id,note);
    return [item.id];
  }
  if (body.action === 'changes' && !note) fail(400, '수정할 내용을 입력해 주세요.');
  if (body.publishNow === true && (ctx.role === 'client' || body.action !== 'approve'))
    fail(403, '지금 발행할 권한이 없습니다.');
  const related = item.series_id
    ? db
        .prepare(
          `SELECT a.* FROM approval_items a JOIN posts p ON p.id=a.post_id WHERE p.workspace_id=? AND p.series_id=?
        AND p.status IN (${pendingSQL}) AND a.destination=? AND a.fingerprint=? AND a.stage=?`,
        )
        .all(workspaceId, item.series_id, item.destination, item.fingerprint, item.stage)
    : [item];
  for (const match of related) {
    const stage =
      body.action === 'changes'
        ? 'changes'
        : match.stage === 'review' && !config.approvers.includes(match.author)
          ? 'approval'
          : 'approved';
    db.prepare('UPDATE approval_items SET stage=?,version=version+1 WHERE id=?').run(stage, match.id);
    event(
      db,
      match,
      body.action === 'changes' ? 'changes' : match.stage === 'review' ? 'reviewed' : 'approved',
      user.id,
      note,
    );
    updateQueue(db, match.post_id, body.publishNow === true && match.post_id === item.post_id);
  }
  return related.map((match) => match.id);
}

function batchDecide(ctx) {
  const { db, body, workspaceId, user } = ctx;
  const entries = body.entries;
  if (!Array.isArray(entries) || !entries.length || entries.length > 50)
    fail(400, '한 번에 1~50건을 선택해 주세요.');
  const config = settings(db, workspaceId);
  const seen = new Set();
  for (const entry of entries) {
    if (typeof entry?.id !== 'string' || seen.has(entry.id)) fail(400, '선택한 요청을 확인해 주세요.');
    seen.add(entry.id);
    const item = db
      .prepare(
        `SELECT a.* FROM approval_items a JOIN posts p ON p.id=a.post_id WHERE a.id=? AND p.workspace_id=?`,
      )
      .get(entry.id, workspaceId);
    if (!item) continue;
    if (item.version !== entry.version) fail(409, '검토할 판이 변경됐습니다.');
    if (!assigned(config, item, user.id)) fail(403, '현재 단계의 지정 담당자만 결정할 수 있습니다.');
  }
  const processed = new Set();
  for (const entry of entries) {
    if (processed.has(entry.id)) continue;
    const related = decide(ctx, entry.id, {
      action: body.action,
      note: body.note,
      version: entry.version,
    });
    for (const id of related) processed.add(id);
  }
}

export function handleApprovals(ctx) {
  const { pathname, method, db, workspaceId, user, body, send } = ctx;
  if (!pathname.startsWith('/api/approvals')) return false;
  if (!user || ctx.keyId) fail(403, '로그인한 워크스페이스 구성원만 검토할 수 있습니다.');
  if (pathname === '/api/approvals' && method === 'GET') {
    const config = settings(db, workspaceId);
    const items = db
      .prepare(
        `SELECT a.*,p.status,p.scheduled_at AS scheduledAt FROM approval_items a JOIN posts p ON p.id=a.post_id
      WHERE p.workspace_id=? ORDER BY p.scheduled_at,a.rowid`,
      )
      .all(workspaceId)
      .map((item) => ({
        id: item.id,
        postId: item.post_id,
        stage: item.stage,
        version: item.version,
        scheduledAt: item.scheduledAt,
        status: item.status,
        current: JSON.parse(item.snapshot),
        previous: item.previous ? JSON.parse(item.previous) : null,
        mine: assigned(config, item, user.id),
        events: db
          .prepare(
            `SELECT e.action,e.note,e.created,u.name FROM approval_events e LEFT JOIN users u ON e.actor=u.id
          WHERE e.post_id=? AND e.destination=? ORDER BY e.id DESC`,
          )
          .all(item.post_id, item.destination),
      }));
    send(200, {
      settings: {
        ...config,
        clientViews: ['owner', 'admin'].includes(ctx.role) ? clientViews(db, workspaceId) : [],
      },
      items: [...items, ...creativeList(ctx, config)],
    });
  } else if (pathname === '/api/approvals/settings' && method === 'PATCH') {
    send(
      200,
      transaction(db, () => updateSettings(ctx)),
    );
  } else if (pathname === '/api/approvals/batch/decision' && method === 'POST') {
    transaction(db, () => batchDecide(ctx));
    send(200, { ok: true });
  } else {
    const match = /^\/api\/approvals\/([^/]+)\/decision$/.exec(pathname);
    if (!match || method !== 'POST') return false;
    transaction(db, () => decide(ctx, match[1], body));
    send(200, { ok: true });
  }
  return true;
}
