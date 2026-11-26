import {initPostReviewMail,postMailRecipient,dueReviewMail} from './post-review-mail.js';
import { reviewMailRecipient } from './creative-reviews.js';
import { ECDH, randomUUID } from 'node:crypto';
import { generateRequestDetails } from 'web-push';
import { publicBase, digest, fail, opaque, requireManager, stringField, transaction } from './common.js';
import { seal, unseal } from './social.js';
import { validEmail } from './engagement-mail.js';

const minute = 60000,
  day = 1440 * minute;
const periods = { quarter: 15 * minute, hour: 60 * minute, daily: day };
const emptyPrefs = () => ({
  frequency: 'quarter',
  email: { on: false, comment: true, dm: true, starts: {} },
  push: { on: false, comment: true, dm: true, starts: {} },
});
const stampSQL = "CAST(unixepoch('subsec')*1000 AS INTEGER)";
const mailFrom = (env) => env.NOTIFICATION_EMAIL_FROM || env.AUTOMATION_EMAIL_FROM;
const hasMail = (env) => Boolean(env.RESEND_API_KEY && mailFrom(env));
const hasPush = (env) =>
  Boolean(env.WEB_PUSH_PUBLIC_KEY && env.WEB_PUSH_PRIVATE_KEY && env.WEB_PUSH_SUBJECT);
const admin = (role) => ['owner', 'admin'].includes(role);

export function initNotifications(db, env) {
  db.exec(`CREATE TABLE IF NOT EXISTS notice_prefs(user TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,config TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS notice_filters(user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,ws TEXT NOT NULL,config TEXT NOT NULL,PRIMARY KEY(user,ws));
    CREATE TABLE IF NOT EXISTS notice_members(user TEXT NOT NULL,ws TEXT NOT NULL,since INTEGER NOT NULL,PRIMARY KEY(user,ws));
    INSERT OR IGNORE INTO notice_members SELECT user_id,workspace_id,${stampSQL} FROM members;
    CREATE TRIGGER IF NOT EXISTS notice_member_new AFTER INSERT ON members BEGIN
      INSERT OR IGNORE INTO notice_members VALUES(NEW.user_id,NEW.workspace_id,${stampSQL}); END;
    CREATE TRIGGER IF NOT EXISTS notice_member_removed AFTER DELETE ON members BEGIN
      DELETE FROM notice_members WHERE user=OLD.user_id AND ws=OLD.workspace_id;
      DELETE FROM notice_filters WHERE user=OLD.user_id AND ws=OLD.workspace_id; END;
    CREATE TABLE IF NOT EXISTS notice_accounts(account TEXT PRIMARY KEY,ws TEXT NOT NULL,since INTEGER NOT NULL);
    INSERT OR IGNORE INTO notice_accounts SELECT id,workspace_id,${stampSQL} FROM social_accounts WHERE workspace_id IS NOT NULL;
    CREATE TRIGGER IF NOT EXISTS notice_account_new AFTER INSERT ON social_accounts WHEN NEW.workspace_id IS NOT NULL BEGIN
      INSERT OR REPLACE INTO notice_accounts VALUES(NEW.id,NEW.workspace_id,${stampSQL}); END;
    CREATE TRIGGER IF NOT EXISTS notice_account_moved AFTER UPDATE OF workspace_id ON social_accounts WHEN NEW.workspace_id IS NOT OLD.workspace_id BEGIN
      DELETE FROM notice_accounts WHERE account=NEW.id;
      INSERT INTO notice_accounts SELECT NEW.id,NEW.workspace_id,${stampSQL} WHERE NEW.workspace_id IS NOT NULL; END;
    CREATE TRIGGER IF NOT EXISTS notice_account_removed AFTER DELETE ON social_accounts BEGIN
      DELETE FROM notice_accounts WHERE account=OLD.id; END;
    CREATE TABLE IF NOT EXISTS notice_devices(id TEXT PRIMARY KEY,user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      hash TEXT NOT NULL UNIQUE,subscription TEXT NOT NULL,label TEXT NOT NULL,created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS notice_shared(ws TEXT PRIMARY KEY,active TEXT NOT NULL DEFAULT '',since INTEGER NOT NULL DEFAULT 0,
      pending TEXT NOT NULL DEFAULT '',proof TEXT NOT NULL DEFAULT '',requester TEXT NOT NULL DEFAULT '',expires INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS notice_links(hash TEXT PRIMARY KEY,user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS notice_events(id INTEGER PRIMARY KEY AUTOINCREMENT,ws TEXT NOT NULL,account TEXT NOT NULL,kind TEXT NOT NULL,
      ref TEXT NOT NULL,stamp INTEGER NOT NULL,post TEXT NOT NULL,expanded INTEGER NOT NULL DEFAULT 0,UNIQUE(ws,account,kind,ref));
    CREATE INDEX IF NOT EXISTS notice_events_new ON notice_events(expanded,id);
    SAVEPOINT notice_inbox_schema;
    DROP TRIGGER IF EXISTS notice_inbox_event;
    CREATE TRIGGER notice_inbox_event AFTER INSERT ON inbox_comments WHEN NEW.own=0 AND NEW.kind='comment' BEGIN
      INSERT OR IGNORE INTO notice_events(ws,account,kind,ref,stamp,post)
      SELECT workspace_id,id,'comment',NEW.remote,NEW.created,'' FROM social_accounts WHERE id=NEW.account_id; END;
    RELEASE notice_inbox_schema;
    CREATE TRIGGER IF NOT EXISTS notice_engagement_event AFTER INSERT ON engagement_events
      WHEN NEW.kind IN ('comment','dm') AND NEW.remote NOT LIKE 'postback:%' BEGIN
      INSERT OR IGNORE INTO notice_events(ws,account,kind,ref,stamp,post)
      SELECT workspace_id,id,NEW.kind,NEW.remote,NEW.stamp,'' FROM social_accounts WHERE id=NEW.account; END;
    CREATE TRIGGER IF NOT EXISTS notice_delivery_fail_new AFTER INSERT ON deliveries WHEN NEW.status='failed' BEGIN
      INSERT OR IGNORE INTO notice_events(ws,account,kind,ref,stamp,post)
      SELECT workspace_id,NEW.account_id,'fail',NEW.post_id||':'||NEW.updated,NEW.updated,NEW.post_id FROM posts WHERE id=NEW.post_id; END;
    CREATE TRIGGER IF NOT EXISTS notice_delivery_fail AFTER UPDATE OF status ON deliveries WHEN NEW.status='failed' AND OLD.status<>'failed' BEGIN
      INSERT OR IGNORE INTO notice_events(ws,account,kind,ref,stamp,post)
      SELECT workspace_id,NEW.account_id,'fail',NEW.post_id||':'||NEW.updated,NEW.updated,NEW.post_id FROM posts WHERE id=NEW.post_id; END;
    CREATE TABLE IF NOT EXISTS notice_jobs(id TEXT PRIMARY KEY,ws TEXT NOT NULL,user TEXT NOT NULL,dest TEXT NOT NULL,medium TEXT NOT NULL,
      kind TEXT NOT NULL,slot INTEGER NOT NULL,due INTEGER NOT NULL,state TEXT NOT NULL DEFAULT 'pending',attempt INTEGER NOT NULL DEFAULT 0,
      updated INTEGER NOT NULL,payload TEXT,detail TEXT,first_attempt INTEGER NOT NULL DEFAULT 0,UNIQUE(ws,user,dest,medium,kind,slot));
    CREATE INDEX IF NOT EXISTS notice_jobs_due ON notice_jobs(state,due);
    CREATE TABLE IF NOT EXISTS notice_items(job TEXT NOT NULL REFERENCES notice_jobs(id) ON DELETE CASCADE,event INTEGER NOT NULL REFERENCES notice_events(id) ON DELETE CASCADE,PRIMARY KEY(job,event));
    CREATE TABLE IF NOT EXISTS notice_providers(name TEXT PRIMARY KEY,since INTEGER NOT NULL);`);
  initPostReviewMail(db);
  db.exec(`CREATE TRIGGER IF NOT EXISTS notice_reconnect AFTER INSERT ON connection_problems BEGIN
    INSERT OR IGNORE INTO notice_events(ws,account,kind,ref,stamp,post)
      VALUES(NEW.workspace,NEW.account,'reconnect',NEW.incident,NEW.detected,''); END;`);
  if (env) syncProviders(db, env, Date.now());
}
function prefs(db, user) {
  const r = db.prepare('SELECT config FROM notice_prefs WHERE user=?').get(user);
  return r ? JSON.parse(r.config) : emptyPrefs();
}
function filter(db, user, ws) {
  const r = db.prepare('SELECT config FROM notice_filters WHERE user=? AND ws=?').get(user, ws);
  return r ? JSON.parse(r.config) : { on: true, all: true, since: 0, defaultSince: 0, accounts: {} };
}
function accountSince(f, id) {
  return Object.hasOwn(f.accounts, id) ? f.accounts[id] : f.all ? f.defaultSince : null;
}
function configFor(db, ctx, now) {
  const { body, user, workspaceId } = ctx,
    previous = prefs(db, user.id),
    next = { frequency: body.frequency,approvalMail:body.approvalMail??previous.approvalMail??true };
  if(typeof next.approvalMail!=='boolean')fail(400,'검토·승인 메일 설정을 확인하세요.');
  if (!Object.hasOwn(periods, next.frequency)) fail(400, '요약 주기를 선택해 주세요.');
  for (const medium of ['email', 'push']) {
    const value = body[medium];
    if (!value || ['on', 'comment', 'dm'].some((k) => typeof value[k] !== 'boolean'))
      fail(400, '알림 방법과 종류를 선택해 주세요.');
    next[medium] = { on: value.on, comment: value.comment, dm: value.dm, starts: {} };
    for (const kind of ['comment', 'dm'])
      if (value.on && value[kind])
        next[medium].starts[kind] =
          previous[medium].on && previous[medium][kind] ? previous[medium].starts[kind] : now;
  }
  const w = body.workspace;
  if (
    !w ||
    typeof w.on !== 'boolean' ||
    typeof w.all !== 'boolean' ||
    !Array.isArray(w.accounts) ||
    w.accounts.length > 500 ||
    w.accounts.some((a) => typeof a !== 'string')
  )
    fail(400, '워크스페이스 수신 범위를 확인해 주세요.');
  const old = filter(db, user.id, workspaceId);
  const ids = db
    .prepare('SELECT id FROM social_accounts WHERE workspace_id=?')
    .all(workspaceId)
    .map((a) => a.id);
  if (w.accounts.some((id) => !ids.includes(id)))
    fail(403, '이 워크스페이스의 계정만 선택할 수 있습니다.');
  const f = {
    on: w.on,
    all: w.all,
    since: w.on && old.on ? old.since : now,
    defaultSince: w.all && old.all ? old.defaultSince : now,
    accounts: {},
  };
  for (const id of w.all ? ids : w.accounts) f.accounts[id] = accountSince(old, id) ?? now;
  db.prepare('INSERT OR REPLACE INTO notice_prefs VALUES(?,?)').run(user.id, JSON.stringify(next));
  db.prepare('INSERT OR REPLACE INTO notice_filters VALUES(?,?,?)').run(
    user.id,
    workspaceId,
    JSON.stringify(f),
  );
}
function subscription(value) {
  let url;
  try {
    url = new URL(value.endpoint);
  } catch {}
  // Only accept standard browser push services. Subscription URLs are caller supplied.
  const hosts =
    /^(?:fcm\.googleapis\.com|android\.googleapis\.com|(?:[a-z0-9-]+\.)*push\.services\.mozilla\.com|(?:[a-z0-9-]+\.)*push\.apple\.com|(?:[a-z0-9-]+\.)*notify\.windows\.com)$/i;
  if (
    !url ||
    url.protocol !== 'https:' ||
    url.port ||
    url.username ||
    url.password ||
    url.hash ||
    !hosts.test(url.hostname) ||
    url.href.length > 3000
  )
    fail(400, '브라우저가 발급한 푸시 주소를 확인해 주세요.');
  const keys = {};
  for (const [k, n] of [
    ['auth', 16],
    ['p256dh', 65],
  ]) {
    const v = value.keys?.[k];
    if (
      typeof v !== 'string' ||
      v.length > 100 ||
      !/^[-_a-zA-Z0-9]+={0,2}$/.test(v) ||
      Buffer.from(v, 'base64url').length !== n
    )
      fail(400, '푸시 등록 키를 확인해 주세요.');
    keys[k] = v;
  }
  try {
    ECDH.convertKey(Buffer.from(keys.p256dh, 'base64url'), 'prime256v1');
  } catch {
    fail(400, '기기 공개 키를 확인해 주세요.');
  }
  return { endpoint: url.href, keys };
}
function data(ctx) {
  const { db, workspaceId, user, role, env } = ctx,
    p = prefs(db, user.id),
    f = filter(db, user.id, workspaceId);
  const s =
    admin(role) &&
    db.prepare('SELECT active,pending,expires FROM notice_shared WHERE ws=?').get(workspaceId);
  return {
    email: user.email,
    preferences: p,
    workspace: { on: f.on, all: f.all, accounts: Object.keys(f.accounts) },
    accounts: db
      .prepare('SELECT id,name,channel FROM social_accounts WHERE workspace_id=? ORDER BY name')
      .all(workspaceId),
    devices: db
      .prepare('SELECT id,label,created,hash FROM notice_devices WHERE user=? ORDER BY created DESC')
      .all(user.id),
    manager: admin(role),
    shared: s ? { active: s.active, pending: s.expires > Date.now() ? s.pending : '' } : null,
    mailConfigured: hasMail(env),
    publicKey: hasPush(env) ? env.WEB_PUSH_PUBLIC_KEY : '',
  };
}

function syncProviders(db, env, now) {
  const starts = {};
  for (const [name, ready] of [
    ['email', hasMail(env)],
    ['push', hasPush(env)],
  ]) {
    const row = db.prepare('SELECT since FROM notice_providers WHERE name=?').get(name);
    const since = ready ? row?.since || now : 0;
    starts[name] = since;
    if (row?.since !== since)
      db.prepare('INSERT OR REPLACE INTO notice_providers VALUES(?,?)').run(name, since);
  }
  return starts;
}
function sharedMail(ctx) {
  const { db, user, workspaceId, body, env } = ctx;
  requireManager(ctx.role);
  const email = stringField(body.email ?? '', '공용 메일', 254, false).toLowerCase(),
    now = Date.now();
  if (email && !validEmail(email)) fail(400, '공용 이메일 주소를 확인해 주세요.');
  if (email && !hasMail(env)) fail(503, '메일 발신 서비스를 설정하세요.');
  const ws =
    body.allManaged === true
      ? db
          .prepare(
            "SELECT workspace_id AS id FROM members WHERE user_id=? AND role IN ('owner','admin')",
          )
          .all(user.id)
          .map((s) => s.id)
      : [workspaceId];
  if (!email) {
    for (const id of ws) db.prepare('DELETE FROM notice_shared WHERE ws=?').run(id);
    return;
  }
  const requested = db
    .prepare("SELECT count(*) n FROM notice_jobs WHERE user=? AND kind='verify' AND updated>?")
    .get(user.id, now - 3600000);
  if (requested.n >= 8) fail(429, '잠시 후 공용 주소를 다시 확인해 주세요.');
  const token = opaque(),
    proof = digest(token);
  let changed = false;
  for (const id of ws) {
    const prior = db.prepare('SELECT * FROM notice_shared WHERE ws=?').get(id);
    if (prior?.active === email) {
      db.prepare("UPDATE notice_shared SET pending='',proof='' WHERE ws=?").run(id);
      continue;
    }
    if (prior?.pending === email && prior.expires > now + 23 * 3600000) continue;
    db.prepare(
      `INSERT INTO notice_shared(ws,pending,proof,requester,expires) VALUES(?,?,?,?,?) ON CONFLICT(ws) DO UPDATE SET
      pending=excluded.pending,proof=excluded.proof,requester=excluded.requester,expires=excluded.expires`,
    ).run(id, email, proof, user.id, now + day);
    changed = true;
  }
  if (changed) {
    const payload = {
      proof,
      from: mailFrom(env),
      to: [email],
      subject: '워크스페이스 공용 알림 주소 확인',
      text:
        '이 주소로 워크스페이스 알림을 받으려면 아래에서 확인해 주세요.\n' +
        publicBase(ctx) +
        '/notifications/action?token=' +
        token,
    };
    db.prepare(
      `INSERT INTO notice_jobs(id,ws,user,dest,medium,kind,slot,due,updated,payload) VALUES(?,?,?,?,'email','verify',?,?,?,?)`,
    ).run(randomUUID(), workspaceId, user.id, email, now, now, now, seal(payload, ctx.key));
  }
}
export function handleNotifications(ctx) {
  const { pathname, method, db, body, workspaceId, user, send } = ctx,
    prefix = '/api/notifications';
  if (pathname !== prefix && !pathname.startsWith(prefix + '/')) return false;
  if (!user || !ctx.session) fail(401, '알림 설정에는 사용자 로그인이 필요합니다.');
  syncProviders(db, ctx.env, Date.now());
  const membership = db
    .prepare('SELECT role FROM members WHERE user_id=? AND workspace_id=?')
    .get(user.id, workspaceId);
  if (!membership) fail(403, '이 워크스페이스에 접근할 수 없습니다.');
  ctx = { ...ctx, role: membership.role };
  if (pathname === prefix && method === 'GET') {
    send(200, data(ctx));
    return true;
  }
  if (pathname === prefix && method === 'PUT') {
    transaction(db, () => configFor(db, ctx, Date.now()));
    send(200, data(ctx));
    return true;
  }
  if (pathname === prefix + '/shared' && method === 'PUT') {
    transaction(db, () => sharedMail(ctx));
    send(200, data(ctx));
    return true;
  }
  if (pathname === prefix + '/devices' && method === 'POST') {
    if (!hasPush(ctx.env)) fail(503, '서버 푸시 키가 필요합니다.');
    const sub = subscription(body.subscription ?? {}),
      hash = digest(sub.endpoint),
      label = stringField(body.label, '기기 이름', 80);
    const id = transaction(db, () => {
      const row = db.prepare('SELECT id,user FROM notice_devices WHERE hash=?').get(hash);
      if (row && row.user !== user.id)
        fail(409, '다른 계정에 연결된 브라우저입니다. 이 브라우저의 이전 구독을 해제해 주세요.');
      if (!row && db.prepare('SELECT count(*) n FROM notice_devices WHERE user=?').get(user.id).n >= 16)
        fail(400, '기기는 최대 16대까지 등록할 수 있습니다.');
      const id = row?.id || randomUUID();
      db.prepare(
        `INSERT INTO notice_devices VALUES(?,?,?,?,?,?) ON CONFLICT(hash) DO UPDATE SET
        subscription=excluded.subscription,label=excluded.label`,
      ).run(id, user.id, hash, seal(sub, ctx.key), label, Date.now());
      return id;
    });
    send(201, { id });
    return true;
  }
  const device = /^\/api\/notifications\/devices\/([\w-]+)$/.exec(pathname);
  if (device && method === 'DELETE') {
    if (!db.prepare('DELETE FROM notice_devices WHERE id=? AND user=?').run(device[1], user.id).changes)
      fail(404, '등록 기기를 찾을 수 없습니다.');
    send(200, { ok: true });
    return true;
  }
  return false;
}

export function notificationLink(ctx) {
  const { db, origin, req, res } = ctx,
    url = ctx.url || new URL(req.url, origin);
  if (url.pathname !== '/notifications/action') return false;
  const token = url.searchParams.get('token');
  if (!token || !/^[\w-]{43}$/.test(token)) fail(404, '메일 링크를 확인해 주세요.');
  const proof = digest(token),
    now = Date.now();
  const shared = db
    .prepare(
      "SELECT 1 FROM notice_shared s JOIN members m ON m.workspace_id=s.ws AND m.user_id=s.requester AND m.role IN ('owner','admin') WHERE s.proof=? AND s.expires>?",
    )
    .get(proof, now);
  const unsub = db.prepare('SELECT user FROM notice_links WHERE hash=? AND expires>?').get(proof, now);
  if (!shared && !unsub) fail(410, '이미 사용했거나 만료된 메일 링크입니다.');
  let message = shared ? '공용 메일로 알림 받기' : '개인 이메일 요약 수신 거부';
  let form = '<form method="post"><button>' + message + '</button></form>';
  if (req.method === 'POST') {
    if (req.headers.origin !== origin) fail(403, '확인 페이지에서 버튼을 눌러 주세요.');
    transaction(db, () => {
      if (shared)
        db.prepare(
          `UPDATE notice_shared SET active=pending,since=?,pending='',proof='',expires=0 WHERE proof=? AND expires>?
        AND EXISTS(SELECT 1 FROM members m WHERE m.workspace_id=notice_shared.ws AND m.user_id=notice_shared.requester AND m.role IN ('owner','admin'))`,
        ).run(now, proof, now);
      else {
        const p = prefs(db, unsub.user);
        p.approvalMail=false;
        p.email.on = false;
        p.email.starts = {};
        db.prepare('INSERT OR REPLACE INTO notice_prefs VALUES(?,?)').run(unsub.user, JSON.stringify(p));
        db.prepare('DELETE FROM notice_links WHERE user=?').run(unsub.user);
      }
    });
    message = shared ? '공용 메일 주소를 확인했습니다.' : '개인 이메일 요약을 껐습니다.';
    form = '';
  } else if (req.method !== 'GET') fail(405, '요청 방식을 확인하세요.');
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy':
      "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  });
  res.end(
    '<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>알림 설정</title><main><h1>' +
      message +
      '</h1>' +
      form +
      '<p><a href="' + (ctx.basePath || '') + '/">워크스페이스 열기</a></p></main></html>',
  );
  return true;
}

function memberFor(db, ws, user) {
  return db
    .prepare(
      `SELECT u.email,m.role,b.since FROM users u JOIN members m ON m.user_id=u.id
    JOIN notice_members b ON b.ws=m.workspace_id AND b.user=u.id WHERE m.workspace_id=? AND u.id=?`,
    )
    .get(ws, user);
}
function workspaceOrgOwner(db,ws){
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='workspace_org'").get())return null;
  return db.prepare('SELECT u.id,u.email FROM workspace_org w JOIN organizations o ON o.id=w.org JOIN users u ON u.id=o.owner WHERE w.workspace_id=?').get(ws);
}
function operationalRecipient(db, event, user, role) {
  if (admin(role)) return true;
  if(event.kind==='reconnect' && db.prepare('SELECT 1 FROM social_connected_by WHERE account=? AND user_id=?').get(event.account,user)) return true;
  if (
    db
      .prepare('SELECT 1 FROM posts WHERE id=? AND workspace_id=? AND author_id=?')
      .get(event.post, event.ws, user)
  )
    return true;
  return workspaceOrgOwner(db,event.ws)?.id===user;
}
const approvalKind=kind=>kind==='creative'||kind==='post_review';
const operationalKind=kind=>kind==='fail'||kind==='reconnect';
function eligible(db, e, job, starts, now) {
  if (!starts[job.medium] || e.stamp < starts[job.medium]) return false;
  const shared = db.prepare("SELECT active,since FROM notice_shared WHERE ws=? AND active<>''").get(e.ws);
  if (e.kind==='reconnect' && !db.prepare('SELECT 1 FROM connection_problems WHERE account=? AND workspace=? AND incident=?').get(e.account,e.ws,e.ref)) return false;
  if(approvalKind(e.kind)){
    if(job.medium!=='email') return false;
    const matches=(u,role)=>prefs(db,u).approvalMail!==false && (e.kind==='creative'?reviewMailRecipient(db,e,u,role):postMailRecipient(db,e,u,now));
    if(shared){
      if (job.user || job.dest!==shared.active || e.stamp<shared.since) return false;
      return db.prepare('SELECT m.user_id AS id,m.role FROM members m JOIN notice_members n ON n.user=m.user_id AND n.ws=m.workspace_id WHERE m.workspace_id=? AND n.since<=?')
        .all(e.ws,e.stamp).some(u=>matches(u.id,u.role));
    }
    if(!job.user)return false;
    const m=memberFor(db,e.ws,job.user);
    return !!m && e.stamp>=m.since && job.dest===m.email && matches(job.user,m.role);
  }
  // Also re-check channel, role and membership just before sending a batched notification.
  if (
    e.kind !== 'fail' &&
    !db
      .prepare(
        'SELECT 1 FROM social_accounts a JOIN notice_accounts n ON a.id=n.account AND a.workspace_id=n.ws WHERE a.id=? AND a.workspace_id=? AND n.since<=?',
      )
      .get(e.account, e.ws, e.stamp)
  )
    return false;
  if (job.medium === 'email' && shared)
    return !job.user && job.dest === shared.active && e.stamp >= shared.since;
  if (!job.user) return false;
  const m = memberFor(db, e.ws, job.user);
  if (!m && operationalKind(e.kind) && job.medium==='email') {
    const owner=workspaceOrgOwner(db,e.ws);
    return owner?.id===job.user && owner.email===job.dest;
  }
  if (!m || e.stamp < m.since || (job.medium === 'email' && job.dest !== m.email)) return false;
  if (operationalKind(e.kind)) return job.medium === 'email' && operationalRecipient(db, e, job.user, m.role);
  if (e.kind === 'dm' && m.role === 'client') return false;
  const p = prefs(db, job.user)[job.medium],
    f = filter(db, job.user, e.ws),
    from = accountSince(f, e.account);
  if (
    !p.on ||
    !p[e.kind] ||
    p.starts[e.kind] == null ||
    e.stamp < p.starts[e.kind] ||
    !f.on ||
    e.stamp < f.since ||
    from === null ||
    e.stamp < from
  )
    return false;
  if (job.medium === 'push') {
    const device = db
      .prepare('SELECT created FROM notice_devices WHERE user=? AND id=?')
      .get(job.user, job.dest);
    if (!device || e.stamp < device.created) return false;
  }
  return true;
}
function collect(ctx, now, starts) {
  const { db } = ctx,
    events = db.prepare('SELECT * FROM notice_events WHERE expanded=0 ORDER BY id LIMIT 80').all();
  for (const e of events) {
    const add = (user, dest, medium, period) => {
      const job = { user, dest, medium };
      if (e.stamp > now + minute || !eligible(db, e, job, starts,now)) return;
      const immediate = operationalKind(e.kind),
        slot = immediate ? e.id : (Math.floor(now / period) + 1) * period;
      const due = immediate ? now : slot,
        kind = immediate ? e.kind==='fail'?'failure':'reconnect' : approvalKind(e.kind)?'creative':'digest';
      db.prepare(
        `INSERT OR IGNORE INTO notice_jobs(id,ws,user,dest,medium,kind,slot,due,updated) VALUES(?,?,?,?,?,?,?,?,?)`,
      ).run(randomUUID(), e.ws, user, dest, medium, kind, slot, due, now);
      const j = db
        .prepare(
          'SELECT id FROM notice_jobs WHERE ws=? AND user=? AND dest=? AND medium=? AND kind=? AND slot=?',
        )
        .get(e.ws, user, dest, medium, kind, slot);
      db.prepare('INSERT OR IGNORE INTO notice_items VALUES(?,?)').run(j.id, e.id);
    };
    const shared = db.prepare("SELECT active FROM notice_shared WHERE ws=? AND active<>''").get(e.ws);
    if (shared) add('', shared.active, 'email', periods.quarter);
    const people = db
      .prepare(
        'SELECT u.id,u.email FROM members m JOIN users u ON u.id=m.user_id WHERE m.workspace_id=?',
      )
      .all(e.ws);
    if (!shared && operationalKind(e.kind)) {
      const owner=workspaceOrgOwner(db,e.ws);
      if(owner && !people.some(u=>u.id===owner.id)) people.push(owner);
    }
    for (const u of people) {
      if(approvalKind(e.kind)){if(!shared)add(u.id,u.email,'email',periods.quarter);continue;}
      if (!shared) add(u.id, u.email, 'email', periods[prefs(db, u.id).frequency]);
      if (!operationalKind(e.kind) && starts.push)
        for (const d of db.prepare('SELECT id FROM notice_devices WHERE user=?').all(u.id))
          add(u.id, d.id, 'push', minute);
    }
    db.prepare('UPDATE notice_events SET expanded=1 WHERE id=?').run(e.id);
  }
  return events.length;
}

function structured(ctx, j, now, starts) {
  const { db, env, key } = ctx;
  if (j.kind === 'verify') {
    const data = unseal(j.payload, key);
    if (
      !db
        .prepare('SELECT 1 FROM notice_shared WHERE pending=? AND requester=? AND proof=? AND expires>?')
        .get(j.dest, j.user, data.proof, now)
    )
      return null;
    const { proof, ...body } = data;
    return { body };
  }
  const events = db
    .prepare(
      'SELECT e.* FROM notice_items i JOIN notice_events e ON e.id=i.event WHERE i.job=? ORDER BY e.id',
    )
    .all(j.id)
    .filter((e) => eligible(db, e, j, starts,now));
  if (!events.length) return null;
  const ids = events.map((e) => e.id).join(',');
  if (j.payload) {
    const saved = unseal(j.payload, key);
    return saved.ids === ids ? saved : null;
  }
  const by = { comment: 0, dm: 0, fail: 0,creative:0,post_review:0,reconnect:0 };
  for (const e of events) by[e.kind]++;
  const workspace = db.prepare('SELECT name FROM workspaces WHERE id=?').get(j.ws)?.name;
  if (!workspace) return null;
  const title = by.reconnect?'소셜 계정 재연결 필요':by.creative||by.post_review?'콘텐츠 검토·승인':by.fail ? '예약 게시 실패' : '새 댓글·DM 요약',
    view = by.reconnect?'accounts':by.creative||by.post_review?'approvals':by.fail ? 'posts' : by.dm && !by.comment ? 'engagement' : 'inbox';
  const url = publicBase(ctx) + '/?notificationWorkspace=' + encodeURIComponent(j.ws) + '#' + view;
  const text = [
    by.reconnect && '계정을 다시 연결해야 합니다. '+(db.prepare('SELECT name FROM social_accounts WHERE id=? AND workspace_id=?').get(events[0].account,j.ws)?.name??''),
    ...events.filter(e=>e.kind==='post_review').map(e=>{
      const r=db.prepare('SELECT n.reason,p.title FROM post_review_notices n JOIN approval_items a ON a.id=n.item JOIN posts p ON p.id=a.post_id WHERE n.ref=?').get(e.ref);
      return ({approved:'승인 완료',requested:'검토·승인 요청',reviewed:'최종 승인 요청',changes:'수정 요청',comment:'새 의견',deadline1:'예약 1시간 이내',deadline24:'예약 24시간 이내'}[r?.reason]??'검토·승인')+' · '+(r?.title??'');
    }),
    by.creative && '카드뉴스·영상 검토 요청 또는 결정 '+by.creative+'건',
    by.comment && '새 댓글 ' + by.comment + '개',
    by.dm && '새 DM ' + by.dm + '개',
    by.fail && '예약한 게시물의 발행에 실패했습니다.',
  ]
    .filter(Boolean)
    .join(' · ');
  let body;
  if (j.medium === 'push')
    body = { title: workspace, body: text, workspace: j.ws, user: j.user, view, tag: j.id };
  else {
    const post =
      by.fail &&
      db.prepare('SELECT title FROM posts WHERE id=? AND workspace_id=?').get(events[0].post, j.ws)
        ?.title;
    let content = [workspace, text, post && '게시물 ' + post, url].filter(Boolean).join('\n');
    if (j.user && !by.fail && !by.reconnect && !by.post_review && !by.creative) {
      const token = opaque();
      db.prepare('INSERT INTO notice_links VALUES(?,?,?)').run(digest(token), j.user, now + 90 * day);
      content += '\n\n개인 이메일 요약 수신 거부\n' + publicBase(ctx) + '/notifications/action?token=' + token;
    }
    body = { from: mailFrom(env), to: [j.dest], subject: '[' + workspace + '] ' + title, text: content };
  }
  const saved = { body, ids };
  db.prepare('UPDATE notice_jobs SET payload=? WHERE id=?').run(seal(saved, key), j.id);
  return saved;
}
export async function runNotificationQueue(ctx, now = Date.now()) {
  const { db, env, key } = ctx;
  const claim = transaction(db, () => {
    const starts = syncProviders(db, env, now);
    db.prepare(
      "UPDATE notice_jobs SET state='unknown',detail='서버 중단 후 푸시 수신 여부를 확인할 수 없습니다.' WHERE state='sending' AND medium='push' AND updated<?",
    ).run(now - 2 * minute);
    db.prepare(
      "UPDATE notice_jobs SET state=CASE WHEN first_attempt>? AND attempt<4 THEN 'pending' ELSE 'unknown' END WHERE state='sending' AND medium='email' AND updated<?",
    ).run(now - 23 * 3600000, now - 2 * minute);
    if (starts.email) dueReviewMail(db,now);
    const expanded = collect(ctx, now, starts);
    const job = db
      .prepare("SELECT * FROM notice_jobs WHERE state='pending' AND due<=? ORDER BY due,updated LIMIT 1")
      .get(now);
    if (!job) return { expanded };
    const payload = starts[job.medium] && structured(ctx, job, now, starts);
    if (!payload) {
      db.prepare("UPDATE notice_jobs SET state='cancelled',updated=? WHERE id=?").run(now, job.id);
      return { expanded: 1 };
    }
    db.prepare(
      "UPDATE notice_jobs SET state='sending',attempt=attempt+1,updated=?,first_attempt=CASE WHEN first_attempt=0 THEN ? ELSE first_attempt END WHERE id=?",
    ).run(now, now, job.id);
    return { job, body: payload.body };
  });
  if (!claim.job) return Boolean(claim.expanded);
  const { job, body } = claim;
  let state = 'sent',
    detail = '',
    retry = 0;
  try {
    let url, options;
    if (job.medium === 'email') {
      url = 'https://api.resend.com/emails';
      options = {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + env.RESEND_API_KEY,
          'Content-Type': 'application/json',
          'Idempotency-Key': 'notice/' + job.id,
        },
        body: JSON.stringify(body),
      };
    } else {
      const device = db
        .prepare('SELECT subscription FROM notice_devices WHERE user=? AND id=?')
        .get(job.user, job.dest);
      if (!device) fail(410, '삭제한 기기입니다.');
      const req = generateRequestDetails(unseal(device.subscription, key), JSON.stringify(body), {
        TTL: 3600,
        urgency: 'normal',
        topic: digest(job.id).slice(0, 30),
        vapidDetails: {
          publicKey: env.WEB_PUSH_PUBLIC_KEY,
          privateKey: env.WEB_PUSH_PRIVATE_KEY,
          subject: env.WEB_PUSH_SUBJECT,
        },
      });
      url = req.endpoint;
      options = { method: req.method, headers: req.headers, body: req.body };
    }
    const response = await ctx.request(url, {
      ...options,
      redirect: 'error',
      signal: AbortSignal.timeout(20000),
    });
    if (response.ok && job.medium === 'email') {
      const receipt = await response.json().catch(() => null);
      if (typeof receipt?.id !== 'string' || !receipt.id) {
        state = 'pending';
        retry = 60;
        detail = '메일 접수 번호를 확인하지 못했습니다.';
      }
    } else if (!response.ok) {
      const status = response.status;
      if (job.medium === 'push' && [404, 410].includes(status)) {
        db.prepare('DELETE FROM notice_devices WHERE id=? AND user=?').run(job.dest, job.user);
        state = 'expired';
      } else if (status === 429 || (status >= 500 && job.medium === 'email')) {
        retry = Math.min(
          3600,
          Math.max(30, Number(response.headers.get('retry-after')) || 60 * (job.attempt + 1)),
        );
        state = 'pending';
      } else state = status >= 500 ? 'unknown' : 'failed';
      detail = '알림 서비스 HTTP ' + status;
    }
    await response.body?.cancel().catch(() => {});
  } catch (error) {
    state = job.medium === 'email' ? 'pending' : 'unknown';
    retry = 60;
    detail = '알림 서비스의 응답을 확인하지 못했습니다.';
  }
  if (
    state === 'pending' &&
    (job.attempt >= 3 || (job.first_attempt && now - job.first_attempt >= 23 * 3600000))
  )
    state = 'unknown';
  db.prepare(
    "UPDATE notice_jobs SET state=?,detail=?,due=?,updated=? WHERE id=? AND state='sending' AND attempt=?",
  ).run(state, detail, now + retry * 1000, now, job.id, job.attempt + 1);
  return true;
}
