import { createHmac } from 'node:crypto';
import { fail, transaction } from './common.js';

export const adminPath = '/marketing';
const workspace = 'support-b-marketing';
const authCookie = /^(?:(?:__Secure-)?admin-authjs\.session-token(?:\.\d+)?|(?:__Host-)?admin-mfa)=/;

function signIn(path = '/login') {
  throw Object.assign(new Error('서포트비 관리자 콘솔에 로그인해 주세요.'), { status: 401, signIn: path });
}

export async function adminIdentity(ctx, verifyAdmin, req) {
  const cookie = (req.headers.cookie || '').split(';').map(c => c.trim()).filter(c => authCookie.test(c)).join('; ');
  if (!cookie) signIn();
  let actor;
  try {
    const response = await verifyAdmin(cookie);
    if (!response.ok) await response.body?.cancel();
    if (response.status >= 300 && response.status < 400) {
      const target = new URL(response.headers.get('location') || '/', ctx.origin);
      if (target.pathname === '/login/2fa') signIn('/login/2fa');
      if (target.pathname === '/login' && !target.searchParams.has('error')) signIn();
      fail(403, '마케팅툴을 사용할 수 있는 관리자 계정이 필요합니다.');
    }
    if (response.status === 401) signIn();
    if (response.status === 403) fail(403, '마케팅툴 접근 권한이 필요합니다.');
    if (!response.ok) throw new Error();
    actor = await response.json();
    if (!/^[a-f0-9-]{36}$/.test(actor.id) || typeof actor.email !== 'string' ||
        !actor.email || actor.email.length > 254 || !/^[a-f0-9]{64}$/.test(actor.binding)) throw new Error();
  } catch (error) {
    if (error.status === 401 || error.status === 403) throw error;
    fail(503, '관리자 콘솔에서 로그인 상태를 확인할 수 없습니다. 잠시 후 다시 시도하세요.');
  }

  const id = 'admin-' + actor.id;
  const session = createHmac('sha256', ctx.key).update(id + ':' + actor.binding).digest('hex');
  const { db } = ctx;
  const current = db.prepare(`SELECT u.id,u.email,u.name FROM users u JOIN sessions s ON s.user_id=u.id
    WHERE s.hash=? AND u.id=? AND s.expires>?`).get(session, id, Date.now());
  if (current) return { user: current, session };

  return transaction(db, () => {
    let user = db.prepare('SELECT id,email,name FROM users WHERE id=?').get(id);
    if (!user) {
      if (db.prepare('SELECT 1 FROM users WHERE email=?').get(actor.email))
        fail(409, '같은 이메일의 마케팅 계정이 있습니다. 관리자용 데이터 디렉터리를 확인하세요.');
      user = { id, email: actor.email, name: actor.email.split('@')[0] };
      db.prepare("INSERT INTO users(id,email,name,password) VALUES(?,?,?,'')").run(id, user.email, user.name);
      const created = db.prepare('INSERT OR IGNORE INTO workspaces VALUES(?,?)').run(workspace, '서포트비 마케팅');
      db.prepare('INSERT INTO members VALUES(?,?,?)').run(workspace, id, created.changes ? 'owner' : 'admin');
    }
    // OAuth callbacks check this login binding along with the user's workspace membership.
    db.prepare('DELETE FROM sessions WHERE expires<=?').run(Date.now());
    db.prepare('INSERT OR REPLACE INTO sessions VALUES(?,?,?)').run(session, id, Date.now() + 12 * 3600_000);
    return { user, session };
  });
}
