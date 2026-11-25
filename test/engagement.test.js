import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.js';
import { seal } from '../server/social.js';

async function setup(t, remote) {
  const dataDir = await mkdtemp(join(tmpdir(), 'onair-messages-'));
  const env = {
    SOCIAL_MESSAGING: '1',
    SOCIAL_INBOX: '1',
    RESEND_API_KEY: 'fake-mail-key',
    AUTOMATION_EMAIL_FROM: 'test@mail.example.test',
    META_WEBHOOK_VERIFY_TOKEN: 'verification-fixture',
    INSTAGRAM_CLIENT_SECRET: 'ig-fixture',
    FACEBOOK_CLIENT_SECRET: 'fb-fixture',
  };
  const calls = [];
  let failNext = false,
    following = false;
  const app = createApp({
    dataDir,
    env,
    origin: 'http://127.0.0.1:0',
    request: async (url, init) => {
      if (remote && new URL(url).hostname !== 'graph.facebook.com') return remote(new URL(url), init);
      const path = new URL(url).pathname;
      assert.equal(new URL(url).hostname, 'graph.facebook.com');
      const auth = init.headers.Authorization;
      if (new URL(url).searchParams.get('fields') === 'is_user_follow_business')
        return Response.json({ is_user_follow_business: following });
      if (path.endsWith('/me')) {
        assert.match(auth, /page-token/);
        return Response.json({ id: 'page-ig' });
      }
      if (path.endsWith('/subscribed_apps')) {
        assert.equal(
          init.body.get('subscribed_fields'),
          'messages,feed,messaging_postbacks,message_reads',
        );
        return Response.json({ success: true });
      }
      const body = JSON.parse(init.body);
      calls.push({ path, auth, body });
      if (failNext) {
        failNext = false;
        throw new TypeError('connection closed');
      }
      if (path.endsWith('/messages'))
        return Response.json({ message_id: 'sent-' + calls.length, recipient_id: 'visitor' });
      if (body.hide || body.is_hidden) return Response.json({ success: true });
      return Response.json({ id: 'comment-reply' });
    },
  });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const url = 'http://127.0.0.1:' + app.server.address().port;
  t.after(async () => {
    app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    app.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  const key = await readFile(join(dataDir, 'credential.key'));
  async function user(label) {
    const r = await fetch(url + '/api/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: label,
        email: label + '@example.test',
        password: 'messaging-fixture-1234',
      }),
    });
    assert.equal(r.status, 200);
    const cookie = r.headers.get('set-cookie').split(';')[0];
    const s = await (await fetch(url + '/api/session', { headers: { cookie } })).json();
    const ws = s.workspaces[0].id;
    const api = (path = '', method = 'GET', body) =>
      fetch(url + '/api/engagement' + path, {
        method,
        headers: { cookie, 'Content-Type': 'application/json', 'X-Workspace-Id': ws },
        body: body ? JSON.stringify(body) : undefined,
      });
    function add(channel, remote = 'business') {
      const id = label + '-' + channel;
      app.db.prepare('INSERT INTO social_accounts VALUES(?,?,?,?,?,?)').run(
        id,
        ws,
        channel,
        remote,
        label,
        seal(
          {
            access: channel === 'facebook' ? 'fb-page-token' : 'ig-user-token',
            page: 'ig-page-token',
          },
          key,
        ),
      );
      return id;
    }
    return { ws, api, add, cookie };
  }
  async function hook(payload, channel = 'instagram', bad = false) {
    const raw = JSON.stringify(payload),
      sig = createHmac('sha256', env[channel.toUpperCase() + '_CLIENT_SECRET'])
        .update(bad ? raw + ' ' : raw)
        .digest('hex');
    return fetch(url + '/webhooks/meta/' + channel, {
      method: 'POST',
      headers: { 'X-Hub-Signature-256': 'sha256=' + sig },
      body: raw,
    });
  }
  const dm = (mid, text, stamp = Date.now(), extra = {}) => ({
    object: 'instagram',
    entry: [
      {
        id: 'business',
        messaging: [
          {
            sender: { id: 'visitor' },
            recipient: { id: 'business' },
            timestamp: stamp,
            message: { mid, text, ...extra },
          },
        ],
      },
    ],
  });
  const instagramComment = (id, text, post = 'abc') => ({
    object: 'instagram',
    entry: [
      {
        id: 'business',
        time: Math.floor(Date.now() / 1000),
        changes: [
          {
            field: 'comments',
            value: {
              comment_id: id,
              text,
              media: { id: post },
              from: { id: 'visitor', username: 'customer' },
            },
          },
        ],
      },
    ],
  });
  const drain = async () => {
    for (let i = 0; i < 20; i++) if (!(await app.runEngagementQueue())) return;
    assert.fail('queue did not empty');
  };
  return {
    app,
    url,
    calls,
    user,
    hook,
    dm,
    instagramComment,
    drain,
    setFollow: () => (following = true),
    fail: () => (failNext = true),
  };
}

test('signed Instagram comment sends a single private prompt and public reply, then captures requested email and delivers a link', async (t) => {
  const { user, hook, dm, instagramComment, drain, calls, url } = await setup(t);
  const u = await user('inbox-owner'),
    a = u.add('instagram');
  const b = await user('second'),
    bId = b.add('instagram');
  assert.equal((await u.api('/accounts/' + a, 'POST', { enabled: true })).status, 200);
  assert.equal((await b.api('/accounts/' + bId, 'POST', { enabled: true })).status, 409);
  const rule = await u.api('/rules', 'POST', {
    account: a,
    name: '자료 요청',
    trigger: 'comment',
    keywords: ['GUIDE'],
    post: 'abc',
    publicReply: 'DM을 확인하세요',
    message: '자료입니다',
    link: 'https://example.test/guide',
    buttonTitle: '자료 보기',
    collectEmail: true,
    emailPrompt: '자료를 받으려면 이메일 주소를 답장해 주세요.',
  });
  assert.equal(rule.status, 201);
  const { id } = await rule.json();
  const base = url + '/webhooks/meta/instagram?hub.mode=subscribe&hub.challenge=123&hub.verify_token=';
  assert.equal((await fetch(base + 'invalid')).status, 403);
  assert.equal(await (await fetch(base + 'verification-fixture')).text(), '123');
  const evt = instagramComment('cid', 'guide');
  assert.equal((await hook(evt, 'instagram', true)).status, 403);
  await hook(instagramComment('different-post', 'guide', 'different'));
  await drain();
  assert.equal(calls.length, 0);
  assert.equal((await hook(evt)).status, 200);
  assert.equal((await hook(evt)).status, 200);
  await drain();
  assert.equal(calls.length, 2);
  assert.deepEqual(
    calls.map((c) => c.path),
    ['/v26.0/cid/replies', '/v26.0/business/messages'],
  );
  assert.deepEqual(calls[1].body, {
    recipient: { comment_id: 'cid' },
    message: { text: '자료를 받으려면 이메일 주소를 답장해 주세요.' },
  });
  assert.match(calls[1].auth, /ig-page-token/);
  await hook(dm('email', 'customer@example.test'));
  await drain();
  assert.deepEqual(calls[2].body.message.attachment.payload.buttons, [
    { type: 'web_url', url: 'https://example.test/guide', title: '자료 보기' },
  ]);
  assert.deepEqual(calls[2].body.recipient, { id: 'visitor' });
  await hook(dm('email2', 'another@example.test'));
  await drain();
  assert.equal(calls.length, 3);
  const view = await (await u.api()).json();
  assert.equal(view.conversations.length, 1);
  assert.equal(view.rules[0].leads, 1);
  assert.equal(view.rules[0].sent, 3);
  assert.match(await (await u.api('/leads.csv')).text(), /customer@example.test/);
  assert.doesNotMatch(await (await b.api('/leads.csv')).text(), /customer@example.test/);
  assert.equal((await b.api('/rules/' + id, 'PATCH', { enabled: false })).status, 404);
  assert.equal((await b.api('/conversation?account=' + a + '&person=visitor')).status, 404);
  assert.equal((await b.api('/accounts/' + a, 'POST', { enabled: false })).status, 404);
});

test('DM keyword, echo filtering, manual request replay and stale events respect response windows', async (t) => {
  const { app, user, hook, dm, drain, calls, fail } = await setup(t);
  const u = await user('messages'),
    a = u.add('instagram');
  await u.api('/accounts/' + a, 'POST', { enabled: true });
  const rule = await (
    await u.api('/rules', 'POST', {
      account: a,
      trigger: 'dm',
      name: '예약 답장',
      keywords: ['시간'],
      message: '10시입니다.',
    })
  ).json();
  await hook(dm('m1', '시간'));
  await hook(dm('m1', '시간'));
  await hook(dm('fake-echo', '시간', Date.now(), { is_echo: true }));
  await drain();
  assert.equal(calls.length, 1);
  let thread = await (await u.api('/conversation?account=' + a + '&person=visitor')).json();
  assert.equal(thread.history.length, 2);
  assert.equal(thread.canReply, true);
  const path = '/reply/' + thread.latest.id,
    body = { text: '직접 확인했습니다.', requestId: 'retry' };
  assert.equal((await u.api(path, 'POST', body)).status, 202);
  assert.equal((await u.api(path, 'POST', body)).status, 200);
  fail();
  await drain();
  await drain();
  assert.equal((await u.api(path, 'POST', { ...body, requestId: 'retry2' })).status, 409);
  assert.equal((await u.api(path, 'POST', { ...body, text: '다른 요청' })).status, 409);
  assert.equal(calls.length, 2);
  await hook(dm('m2', '시간'));
  await u.api('/rules/' + rule.id, 'PATCH', { enabled: false });
  await drain();
  assert.equal(calls.length, 2);
  app.db.prepare('UPDATE engagement_events SET stamp=stamp-86400001 WHERE account=?').run(a);
  thread = await (await u.api('/conversation?account=' + a + '&person=visitor')).json();
  assert.equal(thread.canReply, false);
  assert.equal(
    (await u.api('/reply/' + thread.latest.id, 'POST', { text: '답장', requestId: 'late' })).status,
    409,
  );
  await u.api('/accounts/' + a, 'POST', { enabled: false });
  await hook(dm('m3', '시간'));
  assert.equal(
    app.db.prepare("SELECT count(*) n FROM engagement_events WHERE account=? AND kind='dm'").get(a).n,
    2,
  );
});

test('Facebook feed filters edits, scopes moderation to matched spam and supports direct messages', async (t) => {
  const { user, hook, drain, calls } = await setup(t);
  const u = await user('moderator'),
    a = u.add('facebook', 'page');
  await u.api('/accounts/' + a, 'POST', { enabled: true });
  assert.equal(
    (
      await u.api('/rules', 'POST', {
        account: a,
        name: '광고 숨김',
        trigger: 'comment',
        keywords: ['스팸'],
        hide: true,
      })
    ).status,
    201,
  );
  assert.equal(
    (
      await u.api('/rules', 'POST', {
        account: a,
        name: '시간',
        trigger: 'dm',
        keywords: ['영업'],
        message: '오전 9시입니다.',
      })
    ).status,
    201,
  );
  const v = {
    item: 'comment',
    verb: 'add',
    post_id: 'post',
    comment_id: 'spam',
    from: { id: 'visitor' },
    message: '스팸 광고',
    created_time: Math.floor(Date.now() / 1000),
  };
  const evt = {
    object: 'page',
    entry: [
      {
        id: 'page',
        time: v.created_time,
        changes: [
          { field: 'feed', value: { ...v, verb: 'edit', comment_id: 'edited' } },
          { field: 'feed', value: v },
        ],
        messaging: [
          {
            sender: { id: 'visitor' },
            recipient: { id: 'page' },
            timestamp: Date.now(),
            message: { mid: 'a', text: '영업 시간' },
          },
        ],
      },
    ],
  };
  assert.equal((await hook(evt, 'facebook')).status, 200);
  await drain();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.find((c) => c.path.endsWith('/spam')).body, { is_hidden: true });
  assert.deepEqual(calls.find((c) => c.path.endsWith('/messages')).body, {
    recipient: { id: 'visitor' },
    message: { text: '오전 9시입니다.' },
  });
  assert.equal((await hook(evt, 'instagram')).status, 400);
});

test('polled Threads material requests send the selected workspace PDF once and YouTube replies once per viewer and video', async (t) => {
  const outbound = [],
    stamp = () => new Date().toISOString();
  const { app, user, url, drain } = await setup(t, (remote, init) => {
    if (remote.hostname === 'api.resend.com') {
      outbound.push({ email: JSON.parse(init.body), headers: init.headers });
      return Response.json({ id: 'mail-id' });
    }
    if (remote.hostname === 'graph.threads.com')
      return Response.json({
        data: ['t1', 't2', 't3'].map((id, i) => ({
          id,
          username: 'reader',
          text: i < 2 ? '자료 user@example.test' : 'bad@example.test extra@example.test',
          timestamp: stamp(),
          replied_to: { id: 'offer' },
        })),
      });
    assert.equal(remote.hostname, 'www.googleapis.com');
    if (init.method === 'POST') {
      outbound.push({ yt: JSON.parse(init.body) });
      return Response.json({ id: 'answer' });
    }
    return Response.json({
      items: ['yt-1', 'yt-2'].map((id) => ({
        snippet: {
          canReply: true,
          topLevelComment: {
            id,
            snippet: {
              textDisplay: '링크 주세요',
              publishedAt: stamp(),
              authorDisplayName: '시청자',
              authorChannelId: { value: 'viewer' },
            },
          },
          totalReplyCount: 0,
        },
      })),
    });
  });
  const u = await user('auto-team'),
    outside = await user('foreign-team');
  const yt = u.add('youtube', 'our-yt'),
    th = u.add('threads', 'our-th');
  app.db.prepare('INSERT INTO inbox_settings VALUES(?,1)').run(u.ws);
  for (const [account, post] of [
    [yt, 'video'],
    [th, 'offer'],
  ]) {
    assert.equal((await u.api('/accounts/' + account, 'POST', { enabled: true })).status, 200);
    app.db
      .prepare('INSERT INTO inbox_sync(account_id,post,title) VALUES(?,?,?)')
      .run(account, post, post);
  }
  const pdf = Buffer.from('%PDF-1.7\n1 0 obj <</Type /Catalog>> endobj\n%%EOF');
  async function upload(who) {
    const res = await fetch(url + '/api/media', {
      method: 'POST',
      headers: {
        cookie: who.cookie,
        'X-Workspace-Id': who.ws,
        'Content-Type': 'application/pdf',
        'X-File-Name': 'guide.pdf',
      },
      body: pdf,
    });
    assert.ok(res.ok);
    return (await res.json()).id;
  }
  const foreign = await upload(outside),
    file = await upload(u);
  const rule = {
    account: th,
    name: '자료 메일',
    trigger: 'comment',
    post: 'offer',
    keywords: [],
    confirmMaterial: true,
    mail: {
      document: foreign,
      subject: '신청한 자료',
      text: '가이드입니다.',
      replyTo: 'editor@example.test',
    },
  };
  assert.equal((await u.api('/rules', 'POST', rule)).status, 400);
  rule.mail.document = file;
  assert.equal((await u.api('/rules', 'POST', { ...rule, confirmMaterial: false })).status, 400);
  assert.equal((await u.api('/rules', 'POST', rule)).status, 201);
  assert.equal(
    (
      await u.api('/rules', 'POST', {
        account: yt,
        name: '안내',
        trigger: 'comment',
        post: 'video',
        keywords: ['링크'],
        publicReply: '설명란을 확인하세요.',
      })
    ).status,
    201,
  );
  for (let i = 0; i < 2; i++) assert.equal(await app.runInboxQueue(), true);
  await drain();
  assert.equal(outbound.length, 2);
  const mail = outbound.find((x) => x.email);
  assert.deepEqual(mail.email.to, ['user@example.test']);
  assert.equal(mail.email.reply_to, 'editor@example.test');
  assert.deepEqual(Buffer.from(mail.email.attachments[0].content, 'base64'), pdf);
  assert.match(mail.headers['Idempotency-Key'], /^resource\//);
  assert.deepEqual(outbound.find((x) => x.yt).yt.snippet, {
    parentId: 'yt-1',
    textOriginal: '설명란을 확인하세요.',
  });
  const view = await (await u.api()).json();
  assert.deepEqual(
    view.rules.map((r) => r.sent),
    [1, 1],
  );
  assert.equal(app.db.prepare("SELECT count(*) n FROM inbox_replies WHERE status='sent'").get().n, 1);
});

test('Instagram opening and follow buttons require a matching inbound conversation, preserve a gated link, and record its click and read', async (t) => {
  const { user, hook, instagramComment, drain, calls, url, setFollow } = await setup(t);
  const u = await user('gates'),
    a = u.add('instagram');
  await u.api('/accounts/' + a, 'POST', { enabled: true });
  const r = await u.api('/rules', 'POST', {
    account: a,
    name: '팔로워 자료',
    trigger: 'comment',
    keywords: ['요청'],
    message: '예약 페이지입니다.',
    openingText: '자료를 받으시겠어요?',
    followPrompt: '팔로우 후 아래 버튼을 눌러 주세요.',
    link: 'https://example.test/schedule',
    buttonTitle: '예약',
    trackLink: true,
  });
  assert.equal(r.status, 201);
  const rule = await r.json();
  await hook(instagramComment('first', '요청'));
  await drain();
  const postback = async (n, who = 'visitor') => {
    const msg = {
      sender: { id: who },
      recipient: { id: 'business' },
      timestamp: Date.now(),
      postback: { mid: 'b-' + n, title: '계속', payload: 'engage:' + rule.id },
    };
    return hook({ object: 'instagram', entry: [{ id: 'business', messaging: [msg] }] });
  };
  assert.equal(calls[0].body.message.attachment.payload.buttons[0].type, 'postback');
  await postback(0, 'different-person');
  await drain();
  assert.equal(calls.length, 1);
  await postback(1);
  await drain();
  assert.match(calls[1].body.message.attachment.payload.text, /팔로우/);
  await postback(2);
  await drain();
  assert.match(calls[2].body.message.attachment.payload.text, /팔로우/);
  setFollow();
  await postback(3);
  await drain();
  const tracked = calls[3].body.message.attachment.payload.buttons[0].url;
  assert.ok(tracked.startsWith(url + '/r/message/'));
  const result = await fetch(tracked, { redirect: 'manual' });
  assert.equal(result.status, 302);
  assert.equal(result.headers.get('location'), 'https://example.test/schedule');
  await fetch(tracked, { redirect: 'manual' });
  await hook({
    object: 'instagram',
    entry: [
      {
        id: 'business',
        messaging: [
          {
            recipient: { id: 'business' },
            sender: { id: 'visitor' },
            read: { mid: 'sent-4' },
            timestamp: Date.now(),
          },
        ],
      },
    ],
  });
  const view = await (await u.api()).json();
  assert.equal(view.rules[0].clicked, 1);
  assert.equal(view.rules[0].seen, 1);
});
