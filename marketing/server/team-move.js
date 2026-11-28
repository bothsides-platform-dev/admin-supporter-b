import { randomUUID } from 'node:crypto';
import { linkSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { digest, fail, transaction } from './common.js';
import { syncPostApprovals, waitingStates } from './approvals.js';

function inspect(ctx, id, destination) {
  const { db, workspaceId } = ctx;
  const account = db
    .prepare('SELECT id,name,channel,external_id FROM social_accounts WHERE id=? AND workspace_id=?')
    .get(id, workspaceId);
  if (!account) fail(404, '이동할 계정을 찾을 수 없습니다.');
  if (
    db
      .prepare('SELECT 1 FROM social_accounts WHERE workspace_id=? AND channel=? AND external_id=?')
      .get(destination, account.channel, account.external_id)
  )
    fail(409, '받는 워크스페이스에 같은 계정이 이미 연결되었습니다.');
  const posts = db
    .prepare(
      "SELECT * FROM posts p WHERE workspace_id=? AND EXISTS(SELECT 1 FROM json_each(p.targets) t WHERE json_extract(t.value,'$.accountId')=?) ORDER BY rowid",
    )
    .all(workspaceId, id);
  const personas = db
    .prepare('SELECT id,version FROM personas WHERE account_id=? AND workspace_id=? ORDER BY rowid')
    .all(id, workspaceId);
  const counts = {},
    assets = new Set();
  let shared = 0;
  for (const post of posts) {
    counts[post.status] = (counts[post.status] ?? 0) + 1;
    const targets = JSON.parse(post.targets);
    if (targets.length > 1) shared++;
    const target = targets.find((x) => x.accountId === id);
    for (const item of [
      ...(target.media ?? []),
      ...(target.options?.replies ?? []).flatMap((r) => r.media ?? []),
    ])
      if (item.mediaId) assets.add(item.mediaId);
  }
  const workspacePolicy =
    db.prepare('SELECT version FROM approval_settings WHERE workspace_id=?').get(destination)?.version ??
    0;
  const revision = digest(
    JSON.stringify([
      workspaceId,
      id,
      destination,
      workspacePolicy,
      posts.map((p) => [p.id, p.version, p.status]),
      personas,
    ]),
  );
  return {
    posts,
    account,
    preview: {
      name: account.name,
      counts,
      shared,
      files: assets.size,
      personas: personas.length,
      revision,
    },
  };
}
export const movePreview = (ctx, id, destination) => inspect(ctx, id, destination).preview;

function holdActiveWork(db, id, posts) {
  const now = Date.now();
  const busy =
    posts.some((p) => p.status === 'publishing') ||
    db.prepare("SELECT 1 FROM repost_jobs WHERE account=? AND status='sending'").get(id) ||
    db
      .prepare(
        "SELECT 1 FROM deliveries WHERE account_id=? AND status IN ('sending','processing','thread_ready')",
      )
      .get(id) ||
    db.prepare('SELECT 1 FROM social_refresh_locks WHERE account_id=? AND until>?').get(id, now) ||
    db.prepare('SELECT 1 FROM analytics_sync WHERE account_id=? AND lease>?').get(id, now) ||
    db.prepare('SELECT 1 FROM inbox_sync WHERE account_id=? AND lease>?').get(id, now) ||
    db
      .prepare(
        "SELECT 1 FROM inbox_replies r JOIN inbox_comments c ON c.id=r.comment_id WHERE c.account_id=? AND r.status='sending'",
      )
      .get(id) ||
    db
      .prepare(
        "SELECT 1 FROM engagement_actions a JOIN engagement_events e ON e.id=a.event WHERE e.account=? AND a.state='sending'",
      )
      .get(id);
  if (busy)
    fail(409, '이 계정에서 발행·댓글·메시지 또는 동기화를 처리 중입니다. 작업이 끝난 뒤 이동하세요.');
}

// Store the old team's inbox and automations separately. A new owner must enable collection again.
function archiveConversation(ctx, account) {
  const { db, workspaceId } = ctx,
    id = account.id,
    archive = randomUUID();
  db.prepare('INSERT INTO team_move_archives VALUES(?,?,?,?)').run(
    archive,
    workspaceId,
    account.name,
    Date.now(),
  );
  const tables = [
    ['comments', 'SELECT * FROM inbox_comments WHERE account_id=?'],
    [
      'replies',
      'SELECT r.* FROM inbox_replies r JOIN inbox_comments c ON c.id=r.comment_id WHERE c.account_id=?',
    ],
    ['messages', 'SELECT * FROM engagement_events WHERE account=?'],
    [
      'actions',
      'SELECT a.* FROM engagement_actions a JOIN engagement_events e ON e.id=a.event WHERE e.account=?',
    ],
    ['rules', 'SELECT * FROM engagement_rules WHERE account=?'],
    [
      'leads',
      'SELECT l.* FROM engagement_leads l JOIN engagement_rules r ON l.rule=r.id WHERE r.account=?',
    ],
  ];
  const append = db.prepare('INSERT INTO team_move_records VALUES(?,?,?)');
  for (const [kind, sql] of tables)
    for (const row of db.prepare(sql).iterate(id)) append.run(archive, kind, JSON.stringify(row));
  for (const table of ['inbox_comments', 'inbox_sync'])
    db.prepare('DELETE FROM ' + table + ' WHERE account_id=?').run(id);
  for (const table of ['engagement_events', 'engagement_rules', 'engagement_accounts'])
    db.prepare('DELETE FROM ' + table + ' WHERE account=?').run(id);
  db.prepare('INSERT OR REPLACE INTO inbox_boundaries VALUES(?,?)').run(id, Date.now());
  return archive;
}

function copyMedia(ctx, target, destination, copied, created) {
  for (const medium of [
    ...(target.media ?? []),
    ...(target.options?.replies ?? []).flatMap((r) => r.media ?? []),
  ]) {
    const oldId = medium.mediaId;
    if (!oldId) continue;
    if (!copied.has(oldId)) {
      const original = ctx.db
        .prepare('SELECT * FROM media WHERE workspace_id=? AND id=?')
        .get(ctx.workspaceId, oldId);
      if (!original) fail(409, '게시물에 삭제된 첨부가 있습니다. 첨부를 교체한 뒤 이동하세요.');
      const id = randomUUID(),
        file = join(ctx.dataDir, 'media', id);
      try {
        linkSync(join(ctx.dataDir, 'media', oldId), file);
      } catch {
        fail(409, '게시물 첨부 파일을 복사할 수 없습니다. 라이브러리 파일을 확인해 주세요.');
      }
      created.push(file);
      ctx.db
        .prepare(
          'INSERT INTO media(id,workspace_id,name,mime,size,folder,tags,created) VALUES(?,?,?,?,?,?,?,?)',
        )
        .run(
          id,
          destination,
          original.name,
          original.mime,
          original.size,
          '',
          '',
          new Date().toISOString(),
        );
      copied.set(oldId, id);
    }
    medium.mediaId = copied.get(oldId);
  }
}

function carryReceipt(db, oldId, newId, accountId) {
  db.prepare(
    'INSERT INTO deliveries(post_id,account_id,status,external_id,message,updated) SELECT ?,account_id,status,external_id,message,updated FROM deliveries WHERE post_id=? AND account_id=?',
  ).run(newId, oldId, accountId);
  db.prepare(
    'INSERT INTO thread_parts(post_id,account_id,position,state,external_id,owner) SELECT ?,account_id,position,state,external_id,owner FROM thread_parts WHERE post_id=? AND account_id=?',
  ).run(newId, oldId, accountId);
  db.prepare('DELETE FROM deliveries WHERE post_id=? AND account_id=?').run(oldId, accountId);
}
function terminalState(db, postId, fallback) {
  if (!['failed', 'published'].includes(fallback)) return fallback;
  const receipts = db.prepare('SELECT status FROM deliveries WHERE post_id=?').all(postId);
  return receipts.length
    ? receipts.every((r) => r.status === 'sent')
      ? 'published'
      : 'failed'
    : fallback;
}

export function moveAccount(ctx, accountId, destination) {
  const { db } = ctx,
    created = [];
  try {
    return transaction(db, () => {
      const { posts, account, preview } = inspect(ctx, accountId, destination);
      if (ctx.body.revision !== preview.revision)
        fail(409, '이동할 내용이 변경되었습니다. 미리보기를 다시 확인하세요.');
      holdActiveWork(db, accountId, posts);
      const archive = archiveConversation(ctx, account),
        copied = new Map();
      const now = new Date().toISOString();
      const policy =
        db.prepare('SELECT mode FROM approval_settings WHERE workspace_id=?').get(destination)?.mode ??
        'off';
      for (const post of posts) {
        const targets = JSON.parse(post.targets),
          target = targets.find((t) => t.accountId === accountId),
          remaining = targets.filter((t) => t !== target);
        copyMedia(ctx, target, destination, copied, created);
        const key = JSON.stringify([target.channel, accountId]);
        const history = db
          .prepare(
            'SELECT destination,action,note,created,actor FROM approval_events WHERE post_id=? AND (destination=? OR ?=0)',
          )
          .all(post.id, key, remaining.length);
        for (const event of history)
          db.prepare("INSERT INTO team_move_records VALUES(?,'approval',?)").run(
            archive,
            JSON.stringify({ post: post.title, ...event }),
          );
        db.prepare('DELETE FROM approval_items WHERE post_id=? AND (destination=? OR ?=0)').run(
          post.id,
          key,
          remaining.length,
        );
        db.prepare('DELETE FROM approval_events WHERE post_id=? AND (destination=? OR ?=0)').run(
          post.id,
          key,
          remaining.length,
        );
        // Preserve only the selected channel's copy and attachments in the receiving workspace.
        const movedId = remaining.length ? randomUUID() : post.id;
        const status = waitingStates.includes(post.status)
          ? policy === 'off'
            ? 'draft'
            : 'scheduled'
          : post.status;
        const due = status === 'draft' ? null : post.scheduled_at;
        if (remaining.length) {
          db.prepare('UPDATE posts SET targets=?,updated_at=?,version=version+1 WHERE id=?').run(
            JSON.stringify(remaining),
            now,
            post.id,
          );
          db.prepare(
            'INSERT INTO posts(id,workspace_id,title,text,targets,status,scheduled_at,created_at,updated_at,version,series_id,series_index,author_id,coupang_disclosure) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
          ).run(
            movedId,
            destination,
            post.title,
            target.text ?? post.text,
            JSON.stringify([target]),
            status,
            due,
            post.created_at,
            now,
            1,
            status === 'draft' ? null : post.series_id,
            status === 'draft' ? null : post.series_index,
            post.author_id,
            post.coupang_disclosure,
          );
          carryReceipt(db, post.id, movedId, accountId);
          db.prepare('UPDATE posts SET status=? WHERE id=?').run(
            terminalState(db, post.id, post.status),
            post.id,
          );
          syncPostApprovals(ctx, post.id);
        } else {
          db.prepare(
            'UPDATE posts SET workspace_id=?,text=?,targets=?,status=?,scheduled_at=?,updated_at=?,version=version+1,series_id=?,series_index=? WHERE id=?',
          ).run(
            destination,
            target.text ?? post.text,
            JSON.stringify([target]),
            status,
            due,
            now,
            status === 'draft' ? null : post.series_id,
            status === 'draft' ? null : post.series_index,
            post.id,
          );
        }
        db.prepare('UPDATE posts SET status=? WHERE id=?').run(
          terminalState(db, movedId, status),
          movedId,
        );
        syncPostApprovals({ ...ctx, workspaceId: destination, user: null, body: {} }, movedId, {
          reset: true,
        });
      }
      db.prepare('UPDATE social_accounts SET workspace_id=? WHERE id=? AND workspace_id=?').run(
        destination,
        accountId,
        ctx.workspaceId,
      );
      db.prepare(
        'UPDATE personas SET workspace_id=?,version=version+1 WHERE account_id=? AND workspace_id=?',
      ).run(destination, accountId, ctx.workspaceId);
      db.prepare('DELETE FROM account_group_members WHERE account=?').run(accountId);
      db.prepare('DELETE FROM social_connected_by WHERE account=?').run(accountId);
      db.prepare(
        "UPDATE repost_jobs SET status='cancelled',updated=?,detail='계정 워크스페이스 이동' WHERE account=? AND workspace_id=? AND status='queued'",
      ).run(Date.now(), accountId, ctx.workspaceId);
      db.prepare('UPDATE timetables SET workspace_id=? WHERE account_id=? AND workspace_id=?').run(
        destination,
        accountId,
        ctx.workspaceId,
      );
      return { ...preview, archive };
    });
  } catch (e) {
    for (const path of created) unlinkSync(path);
    throw e;
  }
}
