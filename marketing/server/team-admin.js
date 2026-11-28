import { clientRankAccess } from './access.js';
import { randomUUID } from 'node:crypto';
import { publicBase, digest, fail, opaque, requireManager, stringField, transaction } from './common.js';
import { validEmail } from './engagement-mail.js';
import { moveAccount, movePreview } from './team-move.js';

const week = 7 * 86400000;
const roles = ['admin', 'member', 'client'];
const ownerOnly = (ctx) => {
  if (ctx.role !== 'owner') fail(403, '워크스페이스 소유자 권한이 필요합니다.');
};

export function initTeamAdmin(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS organizations(id TEXT PRIMARY KEY,name TEXT NOT NULL,owner TEXT NOT NULL REFERENCES users(id));
    CREATE TABLE IF NOT EXISTS workspace_org(workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id),org TEXT NOT NULL REFERENCES organizations(id));
    CREATE TABLE IF NOT EXISTS team_invites(id TEXT PRIMARY KEY,workspace_id TEXT NOT NULL REFERENCES workspaces(id),hash TEXT UNIQUE NOT NULL,
      email TEXT NOT NULL DEFAULT '',language TEXT NOT NULL DEFAULT 'ko',role TEXT NOT NULL,expires INTEGER NOT NULL,
      state TEXT NOT NULL DEFAULT 'pending',created INTEGER NOT NULL,accepted_by TEXT);
    CREATE TABLE IF NOT EXISTS account_groups(id TEXT PRIMARY KEY,workspace_id TEXT NOT NULL REFERENCES workspaces(id),name TEXT NOT NULL COLLATE NOCASE,
      UNIQUE(workspace_id,name));
    CREATE TABLE IF NOT EXISTS account_group_members(account TEXT PRIMARY KEY REFERENCES social_accounts(id) ON DELETE CASCADE,
      group_id TEXT NOT NULL REFERENCES account_groups(id) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS team_move_archives(id TEXT PRIMARY KEY,workspace_id TEXT NOT NULL REFERENCES workspaces(id),account_name TEXT NOT NULL,created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS team_move_records(archive TEXT NOT NULL REFERENCES team_move_archives(id),kind TEXT NOT NULL,record TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS inbox_boundaries(account TEXT PRIMARY KEY REFERENCES social_accounts(id) ON DELETE CASCADE,since INTEGER NOT NULL);
    -- Legacy workspaces with the same owner belong to the same organization.
    INSERT OR IGNORE INTO organizations SELECT 'org-'||u.id,u.name||'의 조직',u.id FROM users u
      WHERE EXISTS(SELECT 1 FROM members m WHERE m.role='owner' AND m.user_id=u.id AND NOT EXISTS(SELECT 1 FROM workspace_org wo WHERE wo.workspace_id=m.workspace_id))
        AND NOT EXISTS(SELECT 1 FROM organizations o WHERE o.owner=u.id);
    INSERT OR IGNORE INTO workspace_org SELECT m.workspace_id,(SELECT id FROM organizations o WHERE o.owner=m.user_id ORDER BY rowid LIMIT 1)
      FROM members m WHERE m.role='owner' AND EXISTS(SELECT 1 FROM organizations o WHERE o.owner=m.user_id);
    CREATE TRIGGER IF NOT EXISTS org_workspace_created AFTER INSERT ON members
      WHEN NEW.role='owner' AND NOT EXISTS(SELECT 1 FROM workspace_org WHERE workspace_id=NEW.workspace_id)
      BEGIN
        INSERT INTO organizations(id,name,owner) SELECT lower(hex(randomblob(16))),u.name||'의 조직',u.id FROM users u
          WHERE u.id=NEW.user_id AND NOT EXISTS(SELECT 1 FROM organizations WHERE owner=u.id);
        INSERT INTO workspace_org SELECT NEW.workspace_id,id FROM organizations WHERE owner=NEW.user_id ORDER BY rowid LIMIT 1;
      END;
    INSERT OR IGNORE INTO team_invites(id,workspace_id,hash,role,expires,created)
      SELECT lower(hex(randomblob(16))), workspace_id,hash,role,expires,expires-604800000 FROM invites;
    CREATE TRIGGER IF NOT EXISTS team_record_invite AFTER INSERT ON invites
      BEGIN INSERT OR IGNORE INTO team_invites(id,workspace_id,hash,role,expires,created)
      VALUES(lower(hex(randomblob(16))),NEW.workspace_id,NEW.hash,NEW.role,NEW.expires,NEW.expires-604800000); END;
  `);
}

function orgFor(ctx) {
  const org = ctx.db
    .prepare('SELECT o.* FROM organizations o JOIN workspace_org w ON w.org=o.id WHERE w.workspace_id=?')
    .get(ctx.workspaceId);
  if (!org) fail(404, '조직을 찾을 수 없습니다.');
  return org;
}
function orgOwner(ctx) {
  const org = orgFor(ctx);
  if (org.owner !== ctx.user?.id) fail(403, '조직 소유자 권한이 필요합니다.');
  return org;
}

function roster(ctx) {
  const { db, workspaceId, role, user } = ctx,
    org = orgFor(ctx),
    manager = ['owner', 'admin'].includes(role);
  const people =
    role === 'client'
      ? []
      : db
          .prepare(
            'SELECT u.id,u.name,u.email,m.role FROM members m JOIN users u ON u.id=m.user_id WHERE m.workspace_id=? ORDER BY m.rowid',
          )
          .all(workspaceId);
  const areas = db
    .prepare(
      'SELECT w.id,w.name,m.role FROM workspace_org wo JOIN workspaces w ON w.id=wo.workspace_id JOIN members m ON m.workspace_id=w.id AND m.user_id=? WHERE wo.org=? ORDER BY w.rowid',
    )
    .all(user.id, org.id);
  return {
    userId: user.id,
    organization: { name: org.name, owned: org.owner === user.id },
    role,
    areas,
    people: people.map((p) => ({ ...p, organizationOwner: p.id === org.owner, ...(p.role==="client" && {rankAccess:clientRankAccess(db,workspaceId,p.id)}) })),
    invitations: manager
      ? db
          .prepare(
            `SELECT id,email,language,role,expires,CASE WHEN state='pending' AND expires<=? THEN 'expired' ELSE state END AS state
      FROM team_invites WHERE workspace_id=? ORDER BY created DESC,rowid DESC LIMIT 200`,
          )
          .all(Date.now(), workspaceId)
      : [],
    groups: db
      .prepare('SELECT id,name FROM account_groups WHERE workspace_id=? ORDER BY name')
      .all(workspaceId),
    accounts: db
      .prepare(
        'SELECT a.id,a.name,a.channel,g.id AS groupId FROM social_accounts a LEFT JOIN account_group_members m ON m.account=a.id LEFT JOIN account_groups g ON g.id=m.group_id AND g.workspace_id=a.workspace_id WHERE a.workspace_id=? ORDER BY a.rowid',
      )
      .all(workspaceId),
    archives: manager
      ? db
          .prepare(
            'SELECT id,account_name AS accountName,created FROM team_move_archives WHERE workspace_id=? ORDER BY created DESC',
          )
          .all(workspaceId)
      : [],
  };
}

function invitation(ctx, id) {
  const row = ctx.db
    .prepare('SELECT * FROM team_invites WHERE workspace_id=? AND id=?')
    .get(ctx.workspaceId, id);
  if (!row) fail(404, '초대를 찾을 수 없습니다.');
  return row;
}

function issue(ctx, prior) {
  const { db, workspaceId } = ctx,
    body = prior ?? ctx.body;
  const email = String(body.email ?? '')
    .trim()
    .toLowerCase();
  if ((!prior || email) && !validEmail(email)) fail(400, '초대받을 이메일 주소를 확인해 주세요.');
  if (!roles.includes(body.role) || !['ko', 'en'].includes(body.language ?? 'ko'))
    fail(400, '역할과 초대 언어를 확인해 주세요.');
  if (
    db
      .prepare(
        'SELECT 1 FROM members m JOIN users u ON u.id=m.user_id WHERE m.workspace_id=? AND lower(u.email)=?',
      )
      .get(workspaceId, email)
  )
    fail(409, '이미 참여한 팀원입니다.');
  if (prior && !['pending', 'revoked'].includes(prior.state)) fail(409, '수락한 초대입니다.');
  if (prior && prior.state === 'revoked') fail(409, '철회한 초대입니다. 새 초대를 만들어 주세요.');
  if (
    !prior &&
    db
      .prepare(
        "SELECT 1 FROM team_invites WHERE workspace_id=? AND email=? AND state='pending' AND expires>?",
      )
      .get(workspaceId, email, Date.now())
  )
    fail(409, '대기 중인 초대가 있습니다. 초대 목록에서 재발급하세요.');
  const token = opaque(),
    hash = digest(token),
    expires = Date.now() + week;
  if (prior) {
    db.prepare('DELETE FROM invites WHERE hash=?').run(prior.hash);
    db.prepare('UPDATE team_invites SET hash=?,expires=? WHERE id=?').run(hash, expires, prior.id);
  }
  db.prepare('INSERT INTO invites VALUES(?,?,?,?)').run(hash, workspaceId, body.role, expires);
  db.prepare('UPDATE team_invites SET email=?,language=? WHERE hash=?').run(
    email,
    body.language ?? 'ko',
    hash,
  );
  return {
    url: publicBase(ctx) + '/#invite/' + token,
    id: db.prepare('SELECT id FROM team_invites WHERE hash=?').get(hash).id,
    expires,
  };
}

async function deliverInvite(ctx, invite) {
  if (ctx.body.sendEmail !== true) return invite;
  const row = invitation(ctx, invite.id);
  const en = row.language === 'en';
  try {
    const response = await ctx.request('https://api.resend.com/emails', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: {
        Authorization: 'Bearer ' + ctx.env.RESEND_API_KEY,
        'Content-Type': 'application/json',
        'Idempotency-Key': 'team-invite/' + row.hash,
      },
      body: JSON.stringify({
        from: ctx.env.AUTOMATION_EMAIL_FROM,
        to: [row.email],
        subject: en ? 'Workspace invitation' : '워크스페이스 초대',
        text:
          (en ? 'Accept your invitation within seven days.' : '7일 안에 초대를 수락해 주세요.') +
          '\n' +
          invite.url,
      }),
    });
    return { ...invite, mail: response.ok ? 'sent' : 'failed' };
  } catch {
    return { ...invite, mail: 'unknown' };
  }
}

function manageMember(ctx, target, action) {
  const { db, role, body, workspaceId } = ctx;
  requireManager(role);
  const current = db
    .prepare('SELECT role FROM members WHERE workspace_id=? AND user_id=?')
    .get(workspaceId, target);
  if (!current) fail(404, '구성원을 찾을 수 없습니다.');
  if (current.role !== body.expectedRole) fail(409, '역할이 변경되었습니다. 목록을 다시 열어 주세요.');
  if (action === 'owner') {
    ownerOnly(ctx);
    if (current.role === 'client' || current.role === 'owner')
      fail(400, '새 소유자로 멤버 또는 관리자를 선택해 주세요.');
    db.prepare(
      "UPDATE members SET role='admin' WHERE workspace_id=? AND user_id=? AND role='owner'",
    ).run(workspaceId, ctx.user.id);
    db.prepare("UPDATE members SET role='owner' WHERE workspace_id=? AND user_id=?").run(
      workspaceId,
      target,
    );
    return;
  }
  if (
    current.role === 'owner' ||
    target === orgFor(ctx).owner ||
    target === ctx.user.id ||
    (current.role === 'admin' && role !== 'owner')
  )
    fail(403, '이 구성원의 역할을 변경할 수 없습니다.');
  if (action === 'remove') {
    const config = db
      .prepare('SELECT reviewers,approvers FROM approval_settings WHERE workspace_id=? AND mode<>?')
      .get(workspaceId, 'off');
    if (config && [...JSON.parse(config.reviewers), ...JSON.parse(config.approvers)].includes(target))
      fail(409, '승인 설정에서 담당자를 바꾼 뒤 제거해 주세요.');
    db.prepare('DELETE FROM members WHERE workspace_id=? AND user_id=?').run(workspaceId, target);
  } else {
    if (!roles.includes(body.role) || (role !== 'owner' && body.role === 'admin'))
      fail(403, '지정할 수 없는 역할입니다.');
    db.prepare('UPDATE members SET role=? WHERE workspace_id=? AND user_id=?').run(
      body.role,
      workspaceId,
      target,
    );
  }
}

export async function handleTeamAdmin(ctx) {
  const { db, pathname, method, workspaceId, body, send } = ctx;
  if (pathname !== '/api/team-admin' && !pathname.startsWith('/api/team-admin/')) return false;
  if (!ctx.user || ctx.keyId) fail(403, '사용자 로그인이 필요합니다.');
  const path = pathname.slice('/api/team-admin'.length).split('/').filter(Boolean);
  const [section, id, operation] = path;
  if (!path.length && method === 'GET') {
    send(200, {
      ...roster(ctx),
      emailEnabled: !!(ctx.env.RESEND_API_KEY && ctx.env.AUTOMATION_EMAIL_FROM),
    });
    return true;
  }
  requireManager(ctx.role);
  const tx = (fn) => transaction(db, fn);
  if (section === 'invites') {
    orgOwner(ctx);
    if ((!id && method === 'POST') || (operation === 'renew' && method === 'POST')) {
      if (body.sendEmail === true && !(ctx.env.RESEND_API_KEY && ctx.env.AUTOMATION_EMAIL_FROM))
        fail(503, '초대 메일 발신 설정이 필요합니다.');
      const link = tx(() => issue(ctx, id ? invitation(ctx, id) : null));
      send(201, await deliverInvite(ctx, link));
    } else if (id && !operation && method === 'DELETE') {
      tx(() => {
        const row = invitation(ctx, id);
        if (row.state !== 'pending') fail(409, '대기 중인 초대를 선택하세요.');
        db.prepare("UPDATE team_invites SET state='revoked' WHERE id=?").run(id);
        db.prepare('DELETE FROM invites WHERE hash=?').run(row.hash);
      });
      send(200, { ok: true });
    } else fail(405, '요청 방식을 확인하세요.');
  } else if (section==='members' && id && operation==='rank-access' && method==='PATCH') {
    const {access,expected}=body;
    if (!['none','view','manage'].includes(access)) fail(400,'네이버 순위 권한을 선택하세요.');
    tx(()=>{
      if (!db.prepare("SELECT 1 FROM members WHERE workspace_id=? AND user_id=? AND role='client'").get(workspaceId,id))
        fail(404,'이 워크스페이스의 클라이언트를 찾을 수 없습니다.');
      if (expected!==clientRankAccess(db,workspaceId,id)) fail(409,'권한이 변경되었습니다. 목록을 다시 열어 주세요.');
      if (access==='none') db.prepare('DELETE FROM client_rank_access WHERE workspace=? AND user_id=?').run(workspaceId,id);
      else db.prepare('INSERT INTO client_rank_access VALUES(?,?,?) ON CONFLICT(workspace,user_id) DO UPDATE SET access=excluded.access').run(workspaceId,id,access);
    });
    send(200,{access});
  } else if (section === 'members' && id && (method === 'PATCH' || method === 'DELETE')) {
    tx(() =>
      manageMember(ctx, id, method === 'DELETE' ? 'remove' : operation === 'owner' ? 'owner' : 'role'),
    );
    send(200, { ok: true });
  } else if (section === 'organization' && method === 'PATCH') {
    const org = orgOwner(ctx);
    if (id === 'owner') {
      tx(() => {
        const user = db
          .prepare(
            "SELECT u.id FROM members m JOIN users u ON u.id=m.user_id WHERE m.workspace_id=? AND m.user_id=? AND m.role IN ('owner','admin','member')",
          )
          .get(workspaceId, body.userId ?? '');
        if (!user || user.id === ctx.user.id) fail(400, '조직의 새 소유자를 선택해 주세요.');
        const owned = db.prepare('SELECT workspace_id FROM workspace_org WHERE org=?').all(org.id);
        for (const w of owned) {
          db.prepare(
            "INSERT INTO members(workspace_id,user_id,role) VALUES(?,?,'admin') ON CONFLICT(workspace_id,user_id) DO UPDATE SET role=CASE WHEN members.role='owner' THEN 'owner' ELSE 'admin' END",
          ).run(w.workspace_id, user.id);
        }
        db.prepare('UPDATE organizations SET owner=? WHERE id=?').run(user.id, org.id);
      });
    } else if (!id)
      db.prepare('UPDATE organizations SET name=? WHERE id=?').run(
        stringField(body.name, '조직 이름', 80),
        org.id,
      );
    else fail(404, '조직 작업을 찾을 수 없습니다.');
    send(200, { ok: true });
  } else if (section === 'workspaces' && method === 'POST' && !id) {
    const org = orgOwner(ctx),
      ws = randomUUID(),
      name = stringField(body.name, '워크스페이스 이름', 80);
    tx(() => {
      db.prepare('INSERT INTO workspaces VALUES(?,?)').run(ws, name);
      db.prepare('INSERT INTO workspace_org VALUES(?,?)').run(ws, org.id);
      db.prepare("INSERT INTO members VALUES(?,?,'owner')").run(ws, ctx.user.id);
    });
    send(201, { id: ws });
  } else if (section === 'groups' && ['POST', 'PATCH', 'DELETE'].includes(method)) {
    if (
      id &&
      !db.prepare('SELECT 1 FROM account_groups WHERE workspace_id=? AND id=?').get(workspaceId, id)
    )
      fail(404, '그룹을 찾을 수 없습니다.');
    if (method === 'DELETE' && id) db.prepare('DELETE FROM account_groups WHERE id=?').run(id);
    else if ((method === 'POST' && !id) || (method === 'PATCH' && id)) {
      const name = stringField(body.name, '그룹 이름', 80);
      if (
        db
          .prepare('SELECT 1 FROM account_groups WHERE workspace_id=? AND name=? AND id<>?')
          .get(workspaceId, name, id ?? '')
      )
        fail(409, '같은 이름의 그룹이 있습니다.');
      if (id) db.prepare('UPDATE account_groups SET name=? WHERE id=?').run(name, id);
      else {
        const newId = randomUUID();
        db.prepare('INSERT INTO account_groups VALUES(?,?,?)').run(newId, workspaceId, name);
        send(201, { id: newId });
        return true;
      }
    } else fail(405, '요청 방식을 확인하세요.');
    send(200, { ok: true });
  } else if (section === 'accounts' && id && method === 'PATCH' && operation === 'group') {
    if (!db.prepare('SELECT 1 FROM social_accounts WHERE id=? AND workspace_id=?').get(id, workspaceId))
      fail(404, '계정을 찾을 수 없습니다.');
    if (body.groupId === null) db.prepare('DELETE FROM account_group_members WHERE account=?').run(id);
    else if (
      db
        .prepare('SELECT 1 FROM account_groups WHERE id=? AND workspace_id=?')
        .get(body.groupId ?? '', workspaceId)
    )
      db.prepare(
        'INSERT INTO account_group_members VALUES(?,?) ON CONFLICT(account) DO UPDATE SET group_id=excluded.group_id',
      ).run(id, body.groupId);
    else fail(404, '그룹을 찾을 수 없습니다.');
    send(200, { ok: true });
  } else if (
    section === 'accounts' &&
    id &&
    method === 'POST' &&
    ['move', 'preview'].includes(operation)
  ) {
    const org = orgOwner(ctx);
    if (
      !db
        .prepare(
          "SELECT 1 FROM workspace_org w JOIN members m ON m.workspace_id=w.workspace_id WHERE w.org=? AND w.workspace_id=? AND m.user_id=? AND m.role IN ('owner','admin')",
        )
        .get(org.id, body.destination ?? '', ctx.user.id) ||
      body.destination === workspaceId
    )
      fail(403, '같은 조직에서 관리할 수 있는 다른 워크스페이스를 선택해 주세요.');
    send(
      200,
      operation === 'preview'
        ? movePreview(ctx, id, body.destination)
        : moveAccount(ctx, id, body.destination),
    );
  } else if (section === 'archives' && id && method === 'GET') {
    if (
      !db.prepare('SELECT 1 FROM team_move_archives WHERE id=? AND workspace_id=?').get(id, workspaceId)
    )
      fail(404, '이동 기록을 찾을 수 없습니다.');
    const offset = Number(ctx.url.searchParams.get('offset') ?? 0);
    if (!Number.isSafeInteger(offset) || offset < 0) fail(400, '페이지를 확인하세요.');
    send(
      200,
      db
        .prepare(
          'SELECT kind,record FROM team_move_records WHERE archive=? ORDER BY rowid LIMIT 100 OFFSET ?',
        )
        .all(id, offset)
        .map((x) => ({ ...x, record: JSON.parse(x.record) })),
    );
  } else fail(404, '팀 관리 작업을 찾을 수 없습니다.');
  return true;
}
