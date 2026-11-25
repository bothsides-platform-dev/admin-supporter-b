import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { hasCoupangLink, standardDisclosure, disclosedTarget } from '../public/coupang.js';
import { targetIssue } from '../public/post-channels.js';
import { initAccess } from '../server/access.js';
import { initPosts, handlePosts } from '../server/posts.js';
import { handleApprovals } from '../server/approvals.js';
import { initLibrary } from '../server/library.js';
import { initSocial, runDue, seal } from '../server/social.js';

const link = 'https://link.coupang.com/a/cMp5aT';
test('offline link detection distinguishes affiliate hosts and real lptag parameters from retail URLs, lookalikes and redirects', () => {
  for (const value of [
    link,
    'coupa.ng/b123',
    '(HTTPS://LINK.COUPANG.COM/a/A1).',
    'http://link.coupang.com/re/AFF123?sig=1',
    'https://www.coupang.com/vp/products/1?itemId=3&lptag=AF1',
    'm.coupang.com/products/2?lptag=AF2',
    '링크: ' + link,
  ])
    assert.equal(hasCoupangLink(value), true, value);
  for (const value of [
    '쿠팡 파트너스',
    'https://www.coupang.com/vp/products/1',
    'https://www.coupang.com/vp/products/1?lptag=',
    'https://www.coupang.com/vp/products/1#lptag=AF',
    'https://example.net/item?lptag=AF',
    'https://example.org/u/' + link,
    'example.org/?next=' + link,
    'https://link.coupang.com.fake.example/a/id',
    'https://evilcoupa.ng/a',
    'user@coupa.ng/code',
    'https://link.coupang.com:997/a/id',
    'https://example.net@link.coupang.com/a/id',
    'ftp://link.coupang.com/a/id',
    'https://coupa.ng/',
    'https://link.coupang.com/about',
  ])
    assert.equal(hasCoupangLink(value), false, value);
});

test('disclosures preserve handwritten leading notices, move a footer once and affect only the linked variants and reply positions', () => {
  const source = '추천 ' + link;
  assert.equal(
    disclosedTarget({ channel: 'facebook' }, standardDisclosure + '\n' + source, 'short').text,
    standardDisclosure + '\n' + source,
  );
  assert.equal(
    disclosedTarget({ channel: 'facebook' }, '[광고] 추천 ' + link, 'standard').text,
    '[광고] 추천 ' + link,
  );
  assert.equal(
    disclosedTarget({ channel: 'facebook' }, source + '\n\n[광고]', 'standard').text,
    '[광고] ' + source,
  );
  assert.equal(
    disclosedTarget({ channel: 'facebook' }, source + '\n' + standardDisclosure, 'standard').text,
    standardDisclosure + '\n\n' + source,
  );
  assert.equal(
    disclosedTarget({ channel: 'facebook' }, '오늘 추천 [광고] ' + link, 'short').text,
    '[광고] 오늘 추천 ' + link,
  );
  const target = {
    channel: 'threads',
    options: { topicTag: '캠핑', replies: [{ text: '다른 글' }, { text: source }] },
  };
  const tagged = disclosedTarget(target, '첫 글', 'topic');
  assert.equal(tagged.options.topicTag, '광고');
  assert.equal(tagged.text, '첫 글');
  assert.deepEqual(
    tagged.options.replies.map((r) => r.text),
    ['다른 글', '[광고] ' + source],
  );
  assert.equal(target.options.topicTag, '캠핑');
  assert.equal(target.options.replies[1].text, source);
  assert.deepEqual(disclosedTarget(tagged, '첫 글', 'topic'), tagged);
  assert.equal(disclosedTarget({ ...target, channel: 'x' }, '첫 글', 'topic').text, '[광고] 첫 글');
  const organic = { channel: 'linkedin', text: '다른 계정 원고' };
  assert.equal(disclosedTarget(organic, source, 'standard'), organic);
  assert.equal(
    targetIssue({ channel: 'x' }, 'a'.repeat(248) + ' ' + link, 'standard').includes('한도'),
    true,
  );
  assert.match(
    targetIssue(
      { channel: 'instagram', media: [{ type: 'image' }], options: { postType: 'story' } },
      source,
      'short',
    ),
    /스토리/,
  );
});

test('brand defaults freeze at save, approvals carry the exact published copy, revisions require reapproval, and legacy queue text is preserved', async (t) => {
  const db = new DatabaseSync(':memory:'),
    key = randomBytes(32);
  t.after(() => db.close());
  initAccess(db);
  initPosts(db);
  initLibrary(db);
  initSocial(db);
  db.exec(
    "INSERT INTO workspaces VALUES('ws','한 팀'); INSERT INTO users VALUES('author','a@app.test','저자','x'),('review','r@app.test','승인','x'); INSERT INTO members VALUES('ws','author','owner'),('ws','review','member'); INSERT INTO brands(workspace_id,coupang_disclosure) VALUES('ws','topic')",
  );
  const account = db.prepare('INSERT INTO social_accounts VALUES(?,?,?,?,?,?)');
  account.run('th', 'ws', 'threads', 'remote1', '팀', seal({ access: 'th-fixture' }, key));
  account.run('x', 'ws', 'x', 'remote2', '엑스', seal({ access: 'x-fixture' }, key));
  const write = (path, body, method = 'POST', actor = 'author') => {
    let res;
    const route = path.startsWith('/api/approvals') ? handleApprovals : handlePosts;
    route({
      db,
      workspaceId: 'ws',
      user: { id: actor },
      role: actor === 'author' ? 'owner' : 'member',
      pathname: path,
      body,
      method,
      validateSchedule: () => null,
      send: (status, data) => (res = { status, data }),
    });
    return res;
  };
  write('/api/approvals/settings', { mode: 'one', approvers: ['review'], version: 0 }, 'PATCH');
  const specs = [
    {
      channel: 'threads',
      accountId: 'th',
      options: { topicTag: '캠핑', replies: [{ text: '링크 ' + link }, { text: '마지막' }] },
    },
    { channel: 'x', accountId: 'x', text: '일반 상품 https://www.coupang.com/vp/products/72' },
  ];
  const p = write('/api/posts', {
    text: '첫 글',
    targets: specs,
    status: 'scheduled',
    publishNow: true,
  }).data;
  assert.equal(p.coupangDisclosure, 'topic');
  assert.equal(p.status, 'pending_approval');
  assert.deepEqual(p.targets, specs);
  db.exec("UPDATE brands SET coupang_disclosure='short'");
  const items = () =>
    write('/api/approvals', {}, 'GET', 'review').data.items.filter((i) => i.postId === p.id);
  const th = items().find((i) => i.current.channel === 'threads'),
    x = items().find((i) => i.current.channel === 'x');
  assert.equal(th.current.text, '첫 글');
  assert.equal(th.current.options.topicTag, '광고');
  assert.equal(th.current.options.replies[0].text, '[광고] 링크 ' + link);
  assert.equal(x.current.text, specs[1].text);
  const decide = (i) =>
    write(
      '/api/approvals/' + i.id + '/decision',
      { action: 'approve', version: i.version, publishNow: true },
      'POST',
      'review',
    );
  decide(th);
  decide(x);
  let record = write('/api/posts/' + p.id, {}, 'GET').data;
  const changed = write(
    '/api/posts/' + p.id,
    {
      version: record.version,
      targets: specs,
      coupangDisclosure: 'standard',
      publishNow: true,
      status: 'scheduled',
    },
    'PATCH',
  );
  assert.equal(changed.data.status, 'pending_approval');
  assert.equal(items().find((i) => i.current.channel === 'x').stage, 'approved');
  const modified = items().find((i) => i.current.channel === 'threads');
  assert.equal(modified.previous.options.topicTag, '광고');
  assert.equal(modified.current.options.topicTag, '캠핑');
  assert.equal(modified.current.text, standardDisclosure + '\n\n첫 글');
  assert.equal(modified.current.options.replies[0].text, standardDisclosure + '\n\n링크 ' + link);
  decide(modified);
  const sent = [];
  const ctx = {
    db,
    key,
    env: {},
    request: async (raw, options) => {
      const u = new URL(raw);
      if (u.host === 'api.x.com') {
        sent.push(JSON.parse(options.body));
        return Response.json({ data: { id: '901' } });
      }
      assert.equal(u.host, 'graph.threads.net');
      if (u.pathname.endsWith('/me/threads')) sent.push(Object.fromEntries(options.body));
      return Response.json({ id: String(500 + sent.length) });
    },
  };
  await runDue(ctx);
  assert.deepEqual(
    sent.map((s) => s.text),
    [modified.current.text, ...modified.current.options.replies.map((r) => r.text), x.current.text],
  );
  assert.equal(sent[0].topic_tag, '캠핑');
  assert.equal(
    write('/api/posts', { text: '복사', targets: [], coupangDisclosure: ['standard'] }).status,
    400,
  );
  // Pre-feature approved rows carry no mode, and retain exactly what their reviewer approved.
  db.prepare(
    "INSERT INTO posts (id,workspace_id,title,text,targets,status,scheduled_at,created_at,updated_at) VALUES('legacy','ws','',?,?,'scheduled','2000','2000','2000')",
  ).run(link, JSON.stringify([{ channel: 'x', accountId: 'x' }]));
  await runDue(ctx);
  assert.equal(sent.at(-1).text, link);
});
