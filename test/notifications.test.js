import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createECDH, randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { generateVAPIDKeys } from 'web-push';
import { initAccess } from '../server/access.js';
import { initPosts } from '../server/posts.js';
import { initSocial } from '../server/social.js';
import { initInbox } from '../server/inbox.js';
import { initEngagement } from '../server/engagement-store.js';
import {
  initNotifications,
  handleNotifications,
  notificationLink,
  runNotificationQueue,
} from '../server/notifications.js';

const ece = createRequire(import.meta.resolve('web-push'))('http_ece');
const config = (over = {}) => ({
  frequency: 'quarter',
  email: { on: true, comment: true, dm: true },
  push: { on: true, comment: true, dm: true },
  workspace: { on: true, all: false, accounts: ['a1'] },
  ...over,
});
async function fixture(t) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  initAccess(db);
  initPosts(db);
  initSocial(db);
  initInbox(db);
  initEngagement(db);
  db.exec(`INSERT INTO users VALUES ('owner','owner@example.test','O','x'),('member','member@example.test','M','x'),('other','other@example.test','X','x'),('client','client@example.test','C','x');
    INSERT INTO workspaces VALUES ('a','편집팀 A'),('b','편집팀 B');
    INSERT INTO members VALUES('a','owner','owner'),('a','member','member'),('b','other','owner'),('a','client','client');
    INSERT INTO social_accounts VALUES('a1','a','instagram','I1','인스타',''),('a2','a','facebook','F1','페이스북',''),('b1','b','youtube','Y1','외부 계정','');
    INSERT INTO posts(id,workspace_id,title,text,targets,status,created_at,updated_at,author_id) VALUES('post','a','예약 원고','원고','[]','scheduled','now','now','member');`);
  const vapid = generateVAPIDKeys(),
    device = createECDH('prime256v1'),
    pub = device.generateKeys(),
    auth = randomBytes(16);
  const sub = {
    endpoint: 'https://fcm.googleapis.com/fcm/send/local-fixture',
    keys: { p256dh: pub.toString('base64url'), auth: auth.toString('base64url') },
  };
  const calls = { mail: [], push: [], keys: [], mailStatus: 200, pushStatus: 201 },
    key = randomBytes(32);
  let ctx;
  const server = createServer(async (req, res) => {
    if (req.url.startsWith('/notifications/action')) {
      try {
        notificationLink({ ...ctx, req, res });
      } catch (err) {
        res.writeHead(err.status || 500).end(err.message);
      }
      return;
    }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const bytes = Buffer.concat(chunks);
    if (req.url === '/mail') {
      calls.mail.push(JSON.parse(bytes));
      calls.keys.push(req.headers['idempotency-key']);
      res.writeHead(calls.mailStatus).end('{"id":"local-mail"}');
    } else {
      assert.match(req.headers.authorization, /^vapid /);
      assert.equal(req.headers['content-encoding'], 'aes128gcm');
      calls.push.push(
        JSON.parse(
          ece.decrypt(bytes, { version: 'aes128gcm', privateKey: device, authSecret: auth }).toString(),
        ),
      );
      res.writeHead(calls.pushStatus).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const env = {
    RESEND_API_KEY: 'fixture',
    NOTIFICATION_EMAIL_FROM: 'notice@example.test',
    WEB_PUSH_PUBLIC_KEY: vapid.publicKey,
    WEB_PUSH_PRIVATE_KEY: vapid.privateKey,
    WEB_PUSH_SUBJECT: 'mailto:test@example.test',
  };
  const comment = (id, stamp, account = 'a1', own = 0) =>
    db
      .prepare(
        "INSERT INTO inbox_comments(id,account_id,remote,post,parent,author,body,created,own,can_reply) VALUES(?,?,?,'p','','author','private comment',?,?,1)",
      )
      .run(randomUUID(), account, id, stamp, own);
  const event = (id, stamp, kind = 'dm', account = 'a1') =>
    db
      .prepare(
        "INSERT INTO engagement_events(id,account,kind,remote,person,label,body,post,stamp) VALUES(?,?,?,?,'person','label','private content','',?)",
      )
      .run(randomUUID(), account, kind, id, stamp);
  comment('before-install', Date.now() - 100);
  initNotifications(db, env);
  ctx = {
    db,
    env,
    key,
    origin,
    request: async (url, options) =>
      fetch(origin + (url.toString().includes('resend.com') ? '/mail' : '/push'), options),
  };
  t.after(async () => {
    await new Promise((done) => server.close(done));
    db.close();
  });
  function route(tail = '', method = 'GET', body = {}, user = 'owner', ws = 'a') {
    const u = db.prepare('SELECT id,email,name FROM users WHERE id=?').get(user);
    let result;
    assert.ok(
      handleNotifications({
        ...ctx,
        workspaceId: ws,
        user: u,
        session: 'cookie-fixture',
        pathname: '/api/notifications' + tail,
        method,
        body,
        send: (status, data) => {
          result = { status, data };
        },
      }),
    );
    return result;
  }
  async function flush(at) {
    for (let i = 0; i < 50; i++) {
      if (!(await runNotificationQueue(ctx, at))) return;
    }
    assert.fail('queue did not finish');
  }
  return { ctx, db, sub, route, comment, event, calls, flush, origin };
}
test('new comments and DMs batch by workspace and account, deduplicate webhook and poll, and use encrypted Web Push', async (t) => {
  const f = await fixture(t);
  f.route('', 'PUT', config());
  const d = f.route('/devices', 'POST', { label: '내 기기', subscription: f.sub }).data;
  assert.equal(f.route('/devices', 'POST', { label: '같은 기기', subscription: f.sub }).data.id, d.id);
  assert.throws(
    () => f.route('/devices', 'POST', { label: '다른 사용자', subscription: f.sub }, 'member'),
    { status: 409 },
  );
  assert.throws(
    () =>
      f.route('/devices', 'POST', {
        label: '기기',
        subscription: { ...f.sub, endpoint: 'https://other.example/endpoint' },
      }),
    { status: 400 },
  );
  assert.throws(
    () => f.route('', 'PUT', config({ workspace: { on: true, all: false, accounts: ['b1'] } })),
    { status: 403 },
  );
  const at = Date.now() + 20;
  f.comment('recent', at);
  f.event('recent', at, 'comment');
  f.event('dm-1', at);
  f.comment('own', at, 'a1', 1);
  f.comment('other-account', at, 'a2');
  f.comment('other-ws', at, 'b1');
  f.comment('old', at - 100000);
  await f.flush(at);
  assert.equal(f.calls.mail.length, 0);
  assert.equal(f.calls.push.length, 0);
  const jobs = f.db.prepare('SELECT * FROM notice_jobs ORDER BY due').all();
  assert.equal(jobs.length, 2);
  await Promise.all([f.flush(jobs.at(-1).due), f.flush(jobs.at(-1).due)]);
  assert.equal(f.calls.mail.length, 1);
  assert.equal(f.calls.push.length, 1);
  assert.match(f.calls.mail[0].text, /새 댓글 1개 · 새 DM 1개/);
  assert.equal(f.calls.push[0].body, '새 댓글 1개 · 새 DM 1개');
  assert.deepEqual(f.calls.mail[0].to, ['owner@example.test']);
  assert.equal(f.calls.push[0].workspace, 'a');
  const link = f.calls.mail[0].text.match(/https?:\/\/[^\s]+\/notifications\/action\?token=[\w-]+/)[0];
  assert.equal((await fetch(link)).status, 200);
  assert.equal(f.route().data.preferences.email.on, true);
  assert.equal((await fetch(link, { method: 'POST', headers: { origin: f.origin } })).status, 200);
  assert.equal(f.route().data.preferences.email.on, false);
  assert.equal((await fetch(link)).status, 410);
});
test('verified shared address replaces personal email, publish failures reach the author and managers, and retries preserve idempotency', async (t) => {
  const f = await fixture(t);
  const fail = (time) =>
    f.db
      .prepare(
        "INSERT INTO deliveries VALUES('post','a1','failed',NULL,'문제',?) ON CONFLICT(post_id,account_id) DO UPDATE SET status='failed',updated=excluded.updated",
      )
      .run(time);
  let now = Date.now() + 10;
  fail(now);
  await f.flush(now);
  assert.deepEqual(f.calls.mail.map((m) => m.to[0]).sort(), [
    'member@example.test',
    'owner@example.test',
  ]);
  f.db.prepare('UPDATE deliveries SET updated=?').run(now + 1);
  await f.flush(now + 1);
  assert.equal(f.calls.mail.length, 2);
  assert.throws(() => f.route('/shared', 'PUT', { email: 'team@example.test' }, 'member'), {
    status: 403,
  });
  f.route('/shared', 'PUT', { email: 'team@example.test' });
  now = Date.now() + 20;
  await f.flush(now);
  const link = f.calls.mail.at(-1).text.split('\n').at(-1);
  assert.equal((await fetch(link)).status, 200);
  assert.equal(f.route().data.shared.active, '');
  assert.equal(
    (await fetch(link, { method: 'POST', headers: { origin: 'https://other.example' } })).status,
    403,
  );
  assert.equal((await fetch(link, { method: 'POST', headers: { origin: f.origin } })).status, 200);
  assert.equal(f.route().data.shared.active, 'team@example.test');
  f.db.exec("UPDATE deliveries SET status='sending'");
  now = Date.now() + 30;
  fail(now);
  f.calls.mailStatus = 503;
  await f.flush(now);
  const key = f.calls.keys.at(-1);
  const first = f.calls.mail.at(-1);
  assert.deepEqual(first.to, ['team@example.test']);
  f.calls.mailStatus = 200;
  await f.flush(now + 120000);
  assert.equal(f.calls.keys.at(-1), key);
  assert.deepEqual(f.calls.mail.at(-1), first);
  assert.equal(f.calls.mail.filter((m) => m.subject.includes('예약 게시 실패')).length, 4);
});
test('a revoked device, disabled account or removed member cannot receive an already queued digest', async (t) => {
  const f = await fixture(t);
  f.route('', 'PUT', config());
  const device = f.route('/devices', 'POST', { label: '휴대폰', subscription: f.sub }).data;
  f.route('', 'PUT', config({ push: { on: false, comment: true, dm: true } }), 'member');
  f.route('', 'PUT', config({ push: { on: false, comment: true, dm: true } }), 'client');
  const at = Date.now() + 10;
  f.event('dm', at);
  await f.flush(at);
  assert.equal(f.db.prepare("SELECT count(*) n FROM notice_jobs WHERE user='client'").get().n, 0);
  f.route('/devices/' + device.id, 'DELETE');
  f.route('', 'PUT', config({ workspace: { on: true, all: false, accounts: [] } }));
  f.db.exec("DELETE FROM members WHERE workspace_id='a' AND user_id='member'");
  await f.flush(at + 3600000);
  assert.deepEqual(f.calls.mail, []);
  assert.deepEqual(f.calls.push, []);
  const last = f.db.prepare("SELECT COUNT(*) n FROM notice_jobs WHERE state='cancelled'").get().n;
  assert.equal(last, 3);
});
test('moving an account neither forwards a queued digest nor sends reimported history to its new workspace', async (t) => {
  const f = await fixture(t);
  f.route('', 'PUT', config());
  f.route('', 'PUT', config({ workspace: { on: true, all: true, accounts: [] } }), 'other', 'b');
  const first = Date.now() + 10;
  f.comment('queued', first);
  await f.flush(first);
  f.db.prepare("UPDATE social_accounts SET workspace_id='b' WHERE id='a1'").run();
  const boundary = f.db.prepare("SELECT since FROM notice_accounts WHERE account='a1'").get().since;
  f.event('backfilled', boundary - 1000, 'comment');
  f.event('post-move', Math.max(first, boundary) + 10, 'comment');
  await f.flush(Math.max(first, boundary) + 50);
  await f.flush(first + 3600000);
  assert.equal(f.calls.mail.length, 1);
  assert.deepEqual(f.calls.mail[0].to, ['other@example.test']);
  assert.match(f.calls.mail[0].text, /새 댓글 1개/);
});

test('definitive refresh revocation emails the connector and managers once; transient errors and a restored connection do not notify',async(t)=>{
  const f=await fixture(t);
  const {seal,accessToken}=await import('../server/social.js');
  const {markDisconnected}=await import('../server/connection-health.js');
  const encoded=seal({access:'old',refresh:'refresh',expires:Date.now()-10000},f.ctx.key);
  f.db.prepare("UPDATE social_accounts SET credentials=?,channel='x' WHERE id='a1'").run(encoded);
  f.db.exec("INSERT INTO social_connected_by VALUES('a1','member')");
  const a=f.db.prepare("SELECT * FROM social_accounts WHERE id='a1'").get();
  let status=503,err='server_error';
  const c={...f.ctx,request:async()=>Response.json({error:err},{status})};
  await assert.rejects(()=>accessToken(c,a));
  assert.equal(f.db.prepare('SELECT count(*) n FROM connection_problems').get().n,0);
  status=400;err='invalid_grant';
  await assert.rejects(()=>accessToken(c,a));await assert.rejects(()=>accessToken(c,a));
  await f.flush(Date.now()+50);
  assert.deepEqual(f.calls.mail.map(m=>m.to[0]).sort(),['member@example.test','owner@example.test']);
  assert.ok(f.calls.mail.every(m=>m.subject.includes('재연결') && m.text.includes('#accounts')));
  const fresh=seal({access:'new',refresh:'new'},f.ctx.key);
  f.db.prepare("UPDATE social_accounts SET credentials=? WHERE id='a1'").run(fresh);
  markDisconnected(f.ctx,a,encoded);
  assert.equal(f.db.prepare('SELECT count(*) n FROM connection_problems').get().n,0);
  markDisconnected(f.ctx,a,fresh);
  f.db.prepare("UPDATE social_accounts SET credentials=? WHERE id='a1'").run(encoded);
  await f.flush(Date.now()+50);
  assert.equal(f.calls.mail.length,2);
});

test('post reviewers receive assigned requests, due reminders and version-specific decisions; a shared mailbox receives one digest',async(t)=>{
  const f=await fixture(t);
  const {syncPostApprovals,handleApprovals}=await import('../server/approvals.js');
  f.db.exec(`INSERT INTO approval_settings VALUES('a','two','["owner"]','["client"]',1)`);
  const target=[{channel:'instagram',accountId:'a1',text:'게시물'}],base=Date.now(),hour=3600000;
  f.db.prepare("UPDATE posts SET targets=?,scheduled_at=? WHERE id='post'").run(JSON.stringify(target),new Date(base+30*hour).toISOString());
  syncPostApprovals({...f.ctx,workspaceId:'a',user:{id:'member'}},'post');
  await f.flush(base+1000);await f.flush(base+16*60000);
  assert.deepEqual(f.calls.mail.map(m=>m.to[0]),['owner@example.test']);
  await f.flush(base+7*hour);await f.flush(base+7*hour+16*60000);
  assert.match(f.calls.mail.at(-1).text,/24시간 이내.*예약 원고/);
  const decision=(actor,action,note='')=>{
    const row=f.db.prepare("SELECT id,version FROM approval_items WHERE post_id='post'").get();
    handleApprovals({...f.ctx,workspaceId:'a',role:actor==='client'?'client':'owner',user:{id:actor},method:'POST',pathname:'/api/approvals/'+row.id+'/decision',body:{action,note,version:row.version},send:()=>{}});
  };
  decision('owner','approve');await f.flush(base+8*hour);await f.flush(base+8*hour+16*60000);
  assert.equal(f.calls.mail.at(-1).to[0],'client@example.test');
  decision('client','comment','표지 확인');
  f.db.prepare("INSERT INTO notice_shared(ws,active,since) VALUES('a','group@example.test',0)").run();
  await f.flush(base+9*hour);await f.flush(base+9*hour+16*60000);
  assert.equal(f.calls.mail.at(-1).to[0],'group@example.test');assert.match(f.calls.mail.at(-1).text,/새 의견/);
  await f.flush(base+29.1*hour);await f.flush(base+29.5*hour);
  assert.equal(f.calls.mail.filter(m=>m.text.includes('예약 1시간 이내')).length,1);
  decision('client','approve');
  await f.flush(base+29.6*hour);await f.flush(base+29.9*hour);
  assert.match(f.calls.mail.at(-1).text,/승인 완료/);
  assert.ok(f.calls.mail.every(m=>m.text.includes('#approvals')));
});

test('an organization owner outside the workspace receives publish failures until ownership moves', async (t) => {
  const f = await fixture(t);
  f.db.exec(`CREATE TABLE organizations(id TEXT PRIMARY KEY,name TEXT NOT NULL,owner TEXT NOT NULL REFERENCES users(id));
    CREATE TABLE workspace_org(workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id),org TEXT NOT NULL REFERENCES organizations(id));
    INSERT INTO users VALUES('boss','boss@example.test','B','x');
    INSERT INTO organizations VALUES('o1','조직','boss');
    INSERT INTO workspace_org VALUES('a','o1'),('b','o1');`);
  const fail = (time) =>
    f.db
      .prepare(
        "INSERT INTO deliveries VALUES('post','a1','failed',NULL,'문제',?) ON CONFLICT(post_id,account_id) DO UPDATE SET status='failed',updated=excluded.updated",
      )
      .run(time);
  let now = Date.now() + 10;
  fail(now);
  await f.flush(now);
  // The owner of workspace b belongs to the same organization but has no role in workspace a.
  assert.deepEqual(f.calls.mail.map((m) => m.to[0]).sort(), [
    'boss@example.test',
    'member@example.test',
    'owner@example.test',
  ]);
  f.db.exec("UPDATE organizations SET owner='other'");
  f.db.exec("UPDATE deliveries SET status='sending'");
  now = Date.now() + 20;
  fail(now);
  await f.flush(now);
  assert.deepEqual(f.calls.mail.slice(3).map((m) => m.to[0]).sort(), [
    'member@example.test',
    'other@example.test',
    'owner@example.test',
  ]);
});
