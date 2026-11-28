import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { verifyPassword } from './access.js';
import { digest, fail, stringField, transaction } from './common.js';

export function initRemoval(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS personal_keys(key_id TEXT PRIMARY KEY REFERENCES api_keys(id) ON DELETE CASCADE,user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS retired_media(id TEXT PRIMARY KEY);`);
}

function removalPlan(ctx) {
  const { db, user } = ctx;
  const orgs = db
    .prepare(
      `SELECT DISTINCT o.id,o.name,o.owner FROM organizations o LEFT JOIN workspace_org wo ON wo.org=o.id
    WHERE o.owner=? OR EXISTS(SELECT 1 FROM members m WHERE m.workspace_id=wo.workspace_id AND m.user_id=?) ORDER BY o.id`,
    )
    .all(user.id, user.id);
  const plan = orgs.map((org) => {
    const owner = org.owner === user.id;
    const people = owner
      ? db
          .prepare(
            `SELECT u.id,u.name,u.email,max(m.role<>'client') AS eligible FROM workspace_org w JOIN members m ON m.workspace_id=w.workspace_id
      JOIN users u ON u.id=m.user_id WHERE w.org=? AND u.id<>? GROUP BY u.id ORDER BY u.id`,
          )
          .all(org.id, user.id)
      : [];
    const action = owner ? (people.length ? 'transfer' : 'delete') : 'leave';
    const spaces = db
      .prepare(
        `SELECT w.id,w.name,
      (SELECT count(*) FROM posts p WHERE p.workspace_id=w.id AND p.status IN ('scheduled','publishing','pending_approval','pending_review')) AS scheduled,
      (SELECT count(*) FROM social_accounts a WHERE a.workspace_id=w.id) AS accounts,
      (SELECT count(*) FROM media m WHERE m.workspace_id=w.id) AS files
      FROM workspace_org wo JOIN workspaces w ON w.id=wo.workspace_id WHERE wo.org=? AND (?=1 OR
        EXISTS(SELECT 1 FROM members m WHERE m.workspace_id=w.id AND m.user_id=?)) ORDER BY w.id`,
      )
      .all(org.id, +owner, user.id);
    return {
      id: org.id,
      name: org.name,
      action,
      spaces,
      successors: people.filter((p) => p.eligible).map(({ id, name, email }) => ({ id, name, email })),
    };
  });
  const unknownKeys = db
    .prepare(
      `SELECT count(*) AS total FROM api_keys k JOIN members m ON m.workspace_id=k.workspace_id
    WHERE m.user_id=? AND m.role IN ('owner','admin') AND NOT EXISTS(SELECT 1 FROM personal_keys pk WHERE pk.key_id=k.id)`,
    )
    .get(user.id).total;
  return { organizations: plan, unknownKeys, version: digest(JSON.stringify([plan, unknownKeys])) };
}

function clearImports(db, batches) {
  for (const b of batches) {
    const key = digest(JSON.stringify([b.user_id, b.workspace_id, b.provider, b.id])) + '/%';
    db.prepare('DELETE FROM import_exports WHERE id LIKE ?').run(key);
    db.prepare('DELETE FROM import_saved WHERE id LIKE ?').run(key);
    db.prepare(
      'DELETE FROM import_batches WHERE id=? AND user_id=? AND workspace_id=? AND provider=?',
    ).run(b.id, b.user_id, b.workspace_id, b.provider);
  }
}

function eraseSpace(db, id) {
  const busy = db
    .prepare(
      `SELECT 1 FROM posts WHERE workspace_id=$ws AND status='publishing'
    UNION ALL SELECT 1 FROM video_scene_jobs WHERE workspace_id=$ws AND status='running'
    UNION ALL SELECT 1 FROM video_clips WHERE workspace_id=$ws AND status='running'
    UNION ALL SELECT 1 FROM video_analyses WHERE workspace_id=$ws AND status='running'
    UNION ALL SELECT 1 FROM repost_jobs WHERE workspace_id=$ws AND status='sending'
    UNION ALL SELECT 1 FROM engagement_actions j JOIN engagement_events e ON e.id=j.event JOIN social_accounts a ON a.id=e.account
      WHERE a.workspace_id=$ws AND j.state='sending'
    UNION ALL SELECT 1 FROM inbox_replies r JOIN inbox_comments c ON c.id=r.comment_id JOIN social_accounts a ON a.id=c.account_id
      WHERE a.workspace_id=$ws AND r.status='sending' AND r.created>$recent
    UNION ALL SELECT 1 FROM deliveries d JOIN posts p ON p.id=d.post_id
      WHERE p.workspace_id=$ws AND d.status IN ('sending','processing','thread_ready')
    UNION ALL SELECT 1 FROM notice_jobs WHERE ws=$ws AND state='sending' LIMIT 1`,
    )
    .get({ $ws: id, $recent: Date.now() - 120000 });
  if (busy) fail(409, '진행 중인 발행·영상·메시지 처리가 끝나면 탈퇴할 수 있습니다.');
  db.prepare('INSERT OR IGNORE INTO retired_media SELECT id FROM media WHERE workspace_id=?').run(id);
  db.prepare(
    'DELETE FROM team_move_records WHERE archive IN (SELECT id FROM team_move_archives WHERE workspace_id=?)',
  ).run(id);
  clearImports(db, db.prepare('SELECT * FROM import_batches WHERE workspace_id=?').all(id));
  for (const table of ['mcp_codes', 'mcp_grants'])
    db.prepare('DELETE FROM ' + table + ' WHERE workspace=?').run(id);
  for (const table of [
    'notice_jobs',
    'notice_events',
    'notice_shared',
    'notice_filters',
    'notice_members',
  ])
    db.prepare('DELETE FROM ' + table + ' WHERE ws=?').run(id);
  // Workspaces created by earlier versions also contain records without cascading foreign keys.
  for (const table of [
    'stock_uses',
    'stock_assets',
    'video_scene_jobs',
    'video_projects',
    'video_speech_cache',
    'social_accounts',
    'posts',
    'post_requests',
    'bulk_batches',
    'timetables',
    'approval_settings',
    'carousel_creates',
    'media',
    'ideas',
    'brands',
    'feeds',
    'client_links',
    'oauth_requests',
    'import_oauth',
    'api_keys',
    'team_move_archives',
    'team_invites',
    'invites',
    'account_groups',
    'members',
    'workspace_org',
  ])
    db.prepare('DELETE FROM ' + table + ' WHERE workspace_id=?').run(id);
  db.prepare('DELETE FROM workspaces WHERE id=?').run(id);
}

function transferContributions(db, ws, user, successor) {
  db.prepare(
    'UPDATE social_connected_by SET user_id=? WHERE user_id=? AND account IN (SELECT id FROM social_accounts WHERE workspace_id=?)',
  ).run(successor, user, ws);
  db.prepare('UPDATE posts SET author_id=? WHERE workspace_id=? AND author_id=?').run(
    successor,
    ws,
    user,
  );
  const setting = db
    .prepare('SELECT reviewers,approvers FROM approval_settings WHERE workspace_id=?')
    .get(ws);
  if (setting) {
    const replace = (json) =>
      JSON.stringify([...new Set(JSON.parse(json).map((id) => (id === user ? successor : id)))]);
    db.prepare(
      'UPDATE approval_settings SET reviewers=?,approvers=?,version=version+1 WHERE workspace_id=?',
    ).run(replace(setting.reviewers), replace(setting.approvers), ws);
  }
}

export async function runRetiredMedia(ctx) {
  const row = ctx.db.prepare('SELECT id FROM retired_media ORDER BY rowid LIMIT 1').get();
  if (!row) return false;
  if (!/^[\w-]{1,200}$/.test(row.id)) fail(500, '삭제할 미디어 경로를 확인할 수 없습니다.');
  await rm(join(ctx.dataDir, 'media', row.id), { force: true });
  ctx.db.prepare('DELETE FROM retired_media WHERE id=?').run(row.id);
  return true;
}

export async function removalRoute(ctx) {
  if (!['/api/profile/removal', '/api/profile/removal/confirm'].includes(ctx.pathname)) return false;
  const { db, user, body } = ctx;
  if (!user || !ctx.session) fail(401, '본인 계정으로 로그인하세요.');
  if (ctx.method === 'GET' && ctx.pathname.endsWith('/removal')) {
    ctx.send(200, removalPlan(ctx));
    return true;
  }
  if (ctx.method !== 'POST' || !ctx.pathname.endsWith('/confirm')) fail(405, '요청 방식을 확인하세요.');
  stringField(body.reason, '탈퇴 사유', 300);
  stringField(body.feedback, '탈퇴 사유에 대한 답변', 2000);
  if (typeof body.email !== 'string' || body.email.trim().toLowerCase() !== user.email)
    fail(400, '확인할 이메일 주소가 일치하지 않습니다.');
  const auth = db.prepare('SELECT password FROM users WHERE id=?').get(user.id);
  if (auth.password && !(await verifyPassword(body.currentPassword, auth.password)))
    fail(403, '현재 비밀번호를 확인하세요.');
  transaction(db, () => {
    const session = db
      .prepare(
        'SELECT 1 FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.hash=? AND u.id=? AND u.password=? AND s.expires>?',
      )
      .get(ctx.session, user.id, auth.password, Date.now());
    if (
      !session ||
      (!auth.password &&
        !db
          .prepare('SELECT 1 FROM account_reauth WHERE session=? AND expires>?')
          .get(ctx.session, Date.now()))
    )
      fail(403, '본인 계정으로 다시 로그인하세요.');
    if (db.prepare("SELECT 1 FROM notice_jobs WHERE user=? AND state='sending'").get(user.id))
      fail(409, '개인 알림 전송이 끝난 뒤 탈퇴할 수 있습니다.');
    const plan = removalPlan(ctx);
    if (plan.version !== body.version)
      fail(409, '조직이나 콘텐츠가 변경되었습니다. 탈퇴 내용을 다시 확인하세요.');
    for (const org of plan.organizations) {
      if (org.action === 'delete') {
        for (const ws of org.spaces) eraseSpace(db, ws.id);
        db.prepare('DELETE FROM organizations WHERE id=? AND owner=?').run(org.id, user.id);
        continue;
      }
      const next =
        org.action === 'transfer'
          ? body.successors?.[org.id]
          : db.prepare('SELECT owner FROM organizations WHERE id=?').get(org.id).owner;
      if (org.action === 'transfer' && !org.successors.some((p) => p.id === next))
        fail(400, '조직을 넘겨받을 멤버를 선택하세요.');
      for (const ws of org.spaces) {
        const own = db
          .prepare("SELECT 1 FROM members WHERE workspace_id=? AND user_id=? AND role='owner'")
          .get(ws.id, user.id);
        if (org.action === 'transfer' || own)
          db.prepare(
            `INSERT INTO members VALUES(?,?,?) ON CONFLICT(workspace_id,user_id)
          DO UPDATE SET role=CASE WHEN members.role='owner' OR excluded.role='owner' THEN 'owner' ELSE 'admin' END`,
          ).run(ws.id, next, own ? 'owner' : 'admin');
        transferContributions(db, ws.id, user.id, next);
      }
      if (org.action === 'transfer')
        db.prepare('UPDATE organizations SET owner=? WHERE id=?').run(next, org.id);
    }
    // A former member can still be recorded as the original connector or author.
    // The organization keeps its content even when the original contributor has already left.
    db.prepare(
      `UPDATE social_connected_by SET user_id=(SELECT o.owner FROM social_accounts a
      JOIN workspace_org w ON w.workspace_id=a.workspace_id JOIN organizations o ON o.id=w.org WHERE a.id=social_connected_by.account)
      WHERE user_id=?`,
    ).run(user.id);
    db.prepare(
      `UPDATE posts SET author_id=(SELECT o.owner FROM workspace_org w JOIN organizations o ON o.id=w.org
      WHERE w.workspace_id=posts.workspace_id) WHERE author_id=?`,
    ).run(user.id);
    clearImports(db, db.prepare('SELECT * FROM import_batches WHERE user_id=?').all(user.id));
    for (const table of ['import_connections', 'import_oauth', 'members'])
      db.prepare('DELETE FROM ' + table + ' WHERE user_id=?').run(user.id);
    for (const table of ['mcp_grants', 'mcp_codes', 'google_signins', 'notice_jobs'])
      db.prepare('DELETE FROM ' + table + ' WHERE user=?').run(user.id);
    db.prepare('DELETE FROM api_keys WHERE id IN(SELECT key_id FROM personal_keys WHERE user=?)').run(
      user.id,
    );
    db.prepare(
      'DELETE FROM mcp_requests WHERE session IN(SELECT hash FROM sessions WHERE user_id=?)',
    ).run(user.id);
    db.prepare(
      'DELETE FROM oauth_requests WHERE session IN(SELECT hash FROM sessions WHERE user_id=?)',
    ).run(user.id);
    db.prepare(
      "UPDATE notice_shared SET pending='',requester='',proof='',expires=0 WHERE requester=?",
    ).run(user.id);
    db.prepare('DELETE FROM sessions WHERE user_id=?').run(user.id);
    db.prepare('DELETE FROM users WHERE id=?').run(user.id);
  });
  ctx.res.setHeader('Set-Cookie', 'session=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0');
  ctx.send(200, { removed: true });
  return true;
}
