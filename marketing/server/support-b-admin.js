import { createHmac } from 'node:crypto';
import { fail, transaction } from './common.js';

export const adminPath = '/marketing';
const workspace = 'support-b-marketing';
const authCookie = /^(?:(?:__Secure-)?admin-authjs\.session-token(?:\.\d+)?|(?:__Host-)?admin-mfa)=/;

function signIn(path = '/login') {
  throw Object.assign(new Error('서포트비 관리자 콘솔에 로그인해 주세요.'), { status: 401, signIn: path });
}

// Only the console's own login cookies are forwarded to it.
const adminCookie = req => (req.headers.cookie || '').split(';').map(c => c.trim()).filter(c => authCookie.test(c)).join('; ');

export async function adminIdentity(ctx, verifyAdmin, req) {
  const cookie = adminCookie(req);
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

const text = (value, max) => typeof value === 'string' && value.length <= max ? value : '';

// The console sidebar as data: the workspace draws the same menu around its own pages.
export async function adminShell(load, req) {
  try {
    const response = await load(adminCookie(req));
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error();
    }
    const shell = await response.json();
    // A menu entry only ever leads to a page of this console.
    const links = items => items.slice(0, 40).filter(item => /^\/(?!\/)/.test(text(item.href, 200)) && text(item.label, 40));
    return {
      role: text(shell.role, 40),
      account: text(shell.account, 254),
      groups: shell.groups.slice(0, 12).map(group => ({
        // The key the collapsed-group cookie remembers; a group without one stays open.
        ...(/^[a-z]{1,20}$/.test(text(group.id, 20)) && { id: group.id, collapsedByDefault: group.collapsedByDefault === true }),
        label: text(group.label, 40),
        items: links(group.items)
          .map(item => ({ href: item.href, label: item.label, count: Number.isInteger(item.count) && item.count > 0 ? item.count : 0 })),
      })),
      accountItems: links(Array.isArray(shell.accountItems) ? shell.accountItems : []).map(item => ({ href: item.href, label: item.label })),
    };
  } catch {
    fail(503, '관리자 메뉴를 불러오지 못했습니다.');
  }
}

export function adminDocument(html) {
  return html
    .replace('<html lang="ko">', '<html lang="ko" data-console>')
    .replace('<title>온에어 스튜디오</title>', '<title>마케팅툴 · 서포트비 어드민</title>')
    .replace('<meta name="theme-color" content="#173f35" />\n', '')
    .replace('</head>', `  <link rel="stylesheet" href="./admin-tokens.css" />
    <link rel="stylesheet" href="./admin-shell.css" />
    <script src="./admin-theme.js"></script>
  </head>`);
}
