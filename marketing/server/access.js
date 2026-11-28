import { recordReferralSignup } from './affiliates.js';
import { randomUUID, randomBytes, timingSafeEqual, scrypt } from 'node:crypto';
import { promisify } from 'node:util';
import { publicBase, opaque, digest, fail, requireManager, stringField, transaction } from './common.js';

const derive = promisify(scrypt);
const day = 86_400_000;

export function initAccess(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, password TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS workspaces (id TEXT PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS members (
      workspace_id TEXT REFERENCES workspaces(id), user_id TEXT REFERENCES users(id), role TEXT NOT NULL,
      PRIMARY KEY(workspace_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS client_rank_access (
      workspace TEXT NOT NULL,user_id TEXT NOT NULL,access TEXT NOT NULL CHECK(access IN ('view','manage')),
      PRIMARY KEY(workspace,user_id),FOREIGN KEY(workspace,user_id) REFERENCES members(workspace_id,user_id) ON DELETE CASCADE
    );
    CREATE TRIGGER IF NOT EXISTS client_rank_role_change AFTER UPDATE OF role ON members WHEN NEW.role<>OLD.role
      BEGIN DELETE FROM client_rank_access WHERE workspace=NEW.workspace_id AND user_id=NEW.user_id; END;
    CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id), expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS invites (
      hash TEXT PRIMARY KEY, workspace_id TEXT REFERENCES workspaces(id), role TEXT NOT NULL, expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS api_keys (
      id TEXT PRIMARY KEY, workspace_id TEXT REFERENCES workspaces(id), name TEXT NOT NULL, hash TEXT NOT NULL UNIQUE
    );
  `);
}

export function identify(ctx) {
  const header = ctx.req.headers.authorization;
  if (header) {
    if (!header.startsWith('Bearer ')) fail(401, 'API 키를 확인해 주세요.');
    const key = ctx.db
      .prepare('SELECT id, workspace_id FROM api_keys WHERE hash=?')
      .get(digest(header.slice(7)));
    if (!key) fail(401, 'API 키를 확인해 주세요.');
    return { keyId: key.id, workspaceId: key.workspace_id, role: 'member' };
  }
  const token = ctx.req.headers.cookie?.match(/(?:^|;\s*)session=([\w-]+)(?:;|$)/)?.[1];
  if (!token) return {};
  const user = ctx.db
    .prepare(
      `SELECT u.id, u.email, u.name FROM sessions s JOIN users u ON u.id=s.user_id
    WHERE s.hash=? AND s.expires>?`,
    )
    .get(digest(token), Date.now());
  return user ? { user, session: digest(token) } : {};
}

export function setSession({ res, db, origin }, userId) {
  const token = opaque();
  db.prepare('DELETE FROM sessions WHERE expires<=?').run(Date.now());
  db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(digest(token), userId, Date.now() + 30 * day);
  res.setHeader(
    'Set-Cookie',
    `session=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=2592000${origin.startsWith('https:') ? '; Secure' : ''}`,
  );
  return digest(token);
}

export function addWorkspace(db, name, userId) {
  const id = randomUUID();
  db.prepare('INSERT INTO workspaces VALUES(?,?)').run(id, name);
  db.prepare("INSERT INTO members VALUES(?,?,'owner')").run(id, userId);
  return id;
}

export async function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 10 || password.length > 512)
    fail(400, '비밀번호는 10~512자로 입력해 주세요.');
  const salt = randomBytes(16).toString('hex');
  const bytes = await derive(password, salt, 64);
  return salt + '.' + bytes.toString('hex');
}
export async function verifyPassword(password, encoded) {
  if (typeof password !== 'string' || !password.length || password.length > 512) return false;
  const valid = typeof encoded === 'string' && /^[a-f0-9]{32}\.[a-f0-9]{128}$/.test(encoded);
  const [salt, expected] = (valid ? encoded : 'unregistered.' + '0'.repeat(128)).split('.');
  const bytes = await derive(password, salt, 64);
  return timingSafeEqual(bytes, Buffer.from(expected, 'hex')) && valid;
}

export async function authRoute(ctx) {
  const { pathname, method, db, body, user, send, session, res } = ctx;
  if (pathname === '/api/session' && method === 'GET') {
    const workspaces = user
      ? db
          .prepare(
            `SELECT w.id,w.name,m.role FROM members m JOIN workspaces w ON w.id=m.workspace_id
      WHERE m.user_id=? ORDER BY w.rowid`,
          )
          .all(user.id)
      : [];
    send(200, {
      user: user || null,
      workspaces:workspaces.map(w=>w.role==='client'?{...w,rankAccess:clientRankAccess(db,w.id,user.id)}:w),
      ...(ctx.basePath && { adminConsole: true }),
      googleLogin: !ctx.basePath && !!(ctx.env.GOOGLE_LOGIN_CLIENT_ID && ctx.env.GOOGLE_LOGIN_CLIENT_SECRET),
    });
  } else if (pathname === '/api/logout' && method === 'POST') {
    if (session) db.prepare('DELETE FROM sessions WHERE hash=?').run(session);
    res.setHeader('Set-Cookie', 'session=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0');
    send(200, { ok: true });
  } else if (['/api/register', '/api/login'].includes(pathname) && method === 'POST') {
    const email = stringField(body.email, '이메일', 254).toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail(400, '이메일 주소를 확인해 주세요.');
    if (typeof body.password !== 'string' || body.password.length > 512 || !body.password)
      fail(400, '비밀번호를 확인해 주세요.');
    if (pathname === '/api/register') {
      const name = stringField(body.name, '이름', 80);
      const passwordHash = await hashPassword(body.password);
      const userId = randomUUID();
      transaction(db, () => {
        if (db.prepare('SELECT 1 FROM users WHERE email=?').get(email))
          fail(409, '이미 등록된 이메일입니다.');
        db.prepare('INSERT INTO users VALUES(?,?,?,?)').run(userId, email, name, passwordHash);
        recordReferralSignup(ctx, addWorkspace(db, name + '의 워크스페이스', userId));
        setSession(ctx, userId);
      });
    } else {
      const account = db.prepare('SELECT id,password FROM users WHERE email=?').get(email);
      if (!(await verifyPassword(body.password, account?.password)))
        fail(401, '이메일 또는 비밀번호를 확인해 주세요.');
      setSession(ctx, account.id);
    }
    send(200, { ok: true });
  } else if (pathname === '/api/workspaces' && method === 'POST') {
    if (!user) fail(401, '로그인이 필요합니다.');
    const name = stringField(body.name, '워크스페이스 이름', 80);
    const chosen = ctx.req.headers['x-workspace-id'];
    const org = chosen
      ? db
          .prepare(
            'SELECT o.id FROM organizations o JOIN workspace_org w ON w.org=o.id WHERE w.workspace_id=? AND o.owner=?',
          )
          .get(chosen, user.id)
      : db.prepare('SELECT id FROM organizations WHERE owner=? ORDER BY rowid LIMIT 1').get(user.id);
    if (!org) fail(403, '워크스페이스를 만들려면 조직 소유자 권한이 필요합니다.');
    const id = transaction(db, () => {
      const id = randomUUID();
      db.prepare('INSERT INTO workspaces VALUES(?,?)').run(id, name);
      db.prepare('INSERT INTO workspace_org VALUES(?,?)').run(id, org.id);
      db.prepare("INSERT INTO members VALUES(?,?,'owner')").run(id, user.id);
      return id;
    });
    send(201, { id });
  } else if (pathname === '/api/invites/accept' && method === 'POST') {
    if (!user) fail(401, '로그인이 필요합니다.');
    const hash = digest(stringField(body.token, '초대 코드', 128));
    const id = transaction(db, () => {
      const invitation = db
        .prepare('SELECT * FROM invites WHERE hash=? AND expires>?')
        .get(hash, Date.now());
      if (!invitation) fail(404, '만료되었거나 사용한 초대 링크입니다.');
      const scope = db.prepare('SELECT email,state FROM team_invites WHERE hash=?').get(hash);
      if (
        scope &&
        (scope.state !== 'pending' ||
          (scope.email && scope.email.toLowerCase() !== user.email.toLowerCase()))
      )
        fail(403, '초대를 받은 이메일로 로그인해 주세요.');
      if (
        db
          .prepare('SELECT 1 FROM members WHERE workspace_id=? AND user_id=?')
          .get(invitation.workspace_id, user.id)
      )
        fail(409, '이미 이 워크스페이스에 참여했습니다.');
      db.prepare('INSERT INTO members VALUES(?,?,?)').run(
        invitation.workspace_id,
        user.id,
        invitation.role,
      );
      db.prepare("UPDATE team_invites SET state='accepted',accepted_by=? WHERE hash=?").run(
        user.id,
        hash,
      );
      db.prepare('DELETE FROM invites WHERE hash=?').run(hash);
      return invitation.workspace_id;
    });
    send(200, { id });
  } else return false;
  return true;
}

export function clientRankAccess(db,workspace,user) {
  return db.prepare('SELECT access FROM client_rank_access WHERE workspace=? AND user_id=?').get(workspace,user)?.access ?? 'none';
}

export function selectWorkspace(ctx) {
  if (ctx.keyId) return;
  if (!ctx.user) fail(401, '로그인이 필요합니다.');
  const id =
    ctx.req.headers['x-workspace-id'] || (ctx.method === 'GET' && ctx.url.searchParams.get('workspace'));
  const member = id
    ? ctx.db.prepare('SELECT * FROM members WHERE user_id=? AND workspace_id=?').get(ctx.user.id, id)
    : ctx.db.prepare('SELECT * FROM members WHERE user_id=? ORDER BY rowid LIMIT 1').get(ctx.user.id);
  if (!member) fail(403, '이 워크스페이스에 접근할 수 없습니다.');
  ctx.role = member.role;
  ctx.workspaceId = member.workspace_id;
}

export function teamRoute(ctx) {
  const { pathname, method, workspaceId, db, role, body, send } = ctx;
  if (
    !['/api/team', '/api/invites', '/api/keys'].some(
      (p) => pathname === p || pathname.startsWith(p + '/'),
    )
  )
    return false;
  if (!ctx.user) fail(403, '사용자 로그인이 필요합니다.');
  if (pathname === '/api/team' && method === 'GET') {
    if (role === 'client') fail(403, '사용자 목록은 팀원에게만 표시됩니다.');
    send(
      200,
      db
        .prepare(
          'SELECT u.id,u.name,u.email,m.role FROM members m JOIN users u ON u.id=m.user_id WHERE m.workspace_id=? ORDER BY m.rowid',
        )
        .all(workspaceId),
    );
    return true;
  }
  requireManager(role);
  if (pathname === '/api/invites' && method === 'POST') {
    if (
      !db
        .prepare(
          'SELECT 1 FROM organizations o JOIN workspace_org w ON w.org=o.id WHERE w.workspace_id=? AND o.owner=?',
        )
        .get(workspaceId, ctx.user.id)
    )
      fail(403, '초대는 조직 소유자가 만들 수 있습니다.');
    const allowed = role === 'owner' ? ['admin', 'member', 'client'] : ['member', 'client'];
    if (!allowed.includes(body.role)) fail(400, '초대할 역할을 확인해 주세요.');
    const token = opaque();
    db.prepare('INSERT INTO invites VALUES(?,?,?,?)').run(
      digest(token),
      workspaceId,
      body.role,
      Date.now() + 7 * day,
    );
    send(201, { url: publicBase(ctx) + '/#invite/' + token });
  } else if (pathname === '/api/keys' && method === 'POST') {
    const name = stringField(body.name, 'API 키 이름', 80);
    const token = 'mw_' + opaque();
    const id = randomUUID();
    transaction(db, () => {
      db.prepare('INSERT INTO api_keys VALUES(?,?,?,?)').run(id, workspaceId, name, digest(token));
      db.prepare('INSERT INTO personal_keys VALUES(?,?)').run(id, ctx.user.id);
    });
    send(201, { token, id });
  } else if (pathname === '/api/keys' && method === 'GET') {
    send(
      200,
      db.prepare('SELECT id,name FROM api_keys WHERE workspace_id=? ORDER BY rowid').all(workspaceId),
    );
  } else if (pathname.startsWith('/api/keys/') && method === 'DELETE') {
    const result = db
      .prepare('DELETE FROM api_keys WHERE workspace_id=? AND id=?')
      .run(workspaceId, pathname.slice(10));
    if (!result.changes) fail(404, 'API 키를 찾을 수 없습니다.');
    send(200, { ok: true });
  } else return false;
  return true;
}
