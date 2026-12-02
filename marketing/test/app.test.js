import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { createApp } from '../server/app.js';

async function harness(t, options = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'workspace-test-'));
  const app = createApp({ dataDir, env: {}, ...options });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const url = 'http://127.0.0.1:' + app.server.address().port;
  t.after(async () => {
    await new Promise((resolve) => app.server.close(resolve));
    app.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  function client() {
    let cookie = '',
      ws = '';
    async function request(path, method = 'GET', body, headers = {}) {
      const r = await fetch(url + path, {
        method,
        headers: {
          ...(cookie ? { Cookie: cookie } : {}),
          'X-Workspace-Id': ws,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...headers,
        },
        redirect: 'manual',
        body: Buffer.isBuffer(body) ? body : body === undefined ? undefined : JSON.stringify(body),
      });
      if (r.headers.get('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0];
      return { status: r.status, data: r.status === 303 ? null : await r.json(), headers: r.headers };
    }
    return {
      request,
      select: (id) => (ws = id),
      register: async (name) => {
        assert.equal(
          (
            await request('/api/register', 'POST', {
              email: name + '@example.test',
              name,
              password: 'correct horse battery',
            })
          ).status,
          200,
        );
        const { data } = await request('/api/session');
        ws = data.workspaces[0].id;
        return ws;
      },
    };
  }
  return { ...app, client, url };
}

for (const [path, body, language, cost] of [
  ['/api/write', { action: 'draft', source: '소재' }, '한국어', 5],
  ['/api/personas/remix', { posts: [{ accountId: 'a', id: 'p' }], language: 'English' }, 'English', 10],
]) {
  test(`${path} uses the writing rules from the start of each new draft and replays its receipt`, async (t) => {
    const prompts = [];
    const app = await harness(t, {
      env: { AI_API_KEY: 'fixture', AI_MODEL: 'writer', BILLING_MODE: 'managed', BILLING_TRIAL_CREDITS: '30' },
      request: async (_url, options) => {
        prompts.push(JSON.parse(options.body).messages);
        if (prompts.length === 1) {
          await saveRules(2);
          assert.equal((await write('first')).status, 409);
        }
        return Response.json({ choices: [{ message: { content: '오타 원고' } }] });
      },
    });
    const client = app.client();
    const workspace = await client.register('writer');
    assert.equal((await client.request('/api/billing/trial', 'POST', { plan: 'creator' })).status, 200);
    app.db.prepare(
      "INSERT INTO social_accounts(id,workspace_id,channel,external_id,name,credentials) VALUES('a',?,'x','42','편집부','fixture')",
    ).run(workspace);
    app.db.prepare(
      "INSERT INTO analytics_posts(account_id,external_id,title,published,format,metrics,sampled) VALUES('a','p','성과 글',1,'text','{}',1)",
    ).run();
    const { data: persona } = await client.request('/api/personas', 'POST', {
      name: '편집자',
      voice: '말투 1',
    });

    async function saveRules(version) {
      const brand = await client.request('/api/brand', 'PUT', { brand: '브랜드 ' + version, language: '일본어' });
      assert.equal(brand.status, 200);
      const settings = await client.request('/api/personas/settings', 'PUT', {
        version: version - 1,
        locales: ['한국어', 'English'].map((language) => ({ language, voice: language + ' ' + version })),
        nouns: [
          {
            official: '이름 ' + version,
            wrong: ['오타'],
            languages: [{ language: 'English', official: 'Name ' + version }],
          },
        ],
        phrases: [
          {
            text: '고지 ' + version,
            at: 'closing',
            languages: [{ language: 'English', text: 'Notice ' + version }],
          },
        ],
        terms: ['고지 ' + version, 'Notice ' + version],
        company: { intro: '회사 소개 ' + version },
      });
      assert.equal(settings.status, 200);
      if (version === 2) {
        const edited = await client.request('/api/personas/' + persona.id, 'PUT', {
          ...persona,
          voice: '말투 2',
        });
        assert.equal(edited.status, 200);
      }
    }
    await saveRules(1);
    const write = (key) =>
      client.request(path, 'POST', { ...body, personaId: persona.id }, { 'Idempotency-Key': key });
    const first = await write('first');
    assert.equal(first.status, 200, JSON.stringify(first.data));
    const replay = await write('first');
    assert.deepEqual(replay.data, first.data);
    assert.equal(prompts.length, 1);
    const next = await write('next');
    assert.equal(next.status, 200, JSON.stringify(next.data));
    assert.equal(prompts.length, 2);
    for (const [index, result] of [first, next].entries()) {
      const version = index + 1;
      const noun = (language === 'English' ? 'Name ' : '이름 ') + version;
      const phrase = (language === 'English' ? 'Notice ' : '고지 ') + version;
      assert.equal(result.data.content, noun + ' 원고\n\n' + phrase);
      assert.equal(result.data.total, 1);
      const [match] = result.data.matches;
      assert.equal(match.term, phrase);
      assert.equal(result.data.content.slice(match.start, match.end), phrase);
      const [system, user] = prompts[index];
      const line = system.content.split('\n')[0];
      const preferences = JSON.parse(line.slice(line.indexOf('{')));
      assert.equal(preferences.brand, '브랜드 ' + version);
      assert.equal(preferences.language, language);
      assert.equal(preferences.localization.voice, language + ' ' + version);
      assert.equal(preferences.persona.voice, '말투 ' + version);
      assert.equal(preferences.properNouns[0].official, noun);
      assert.equal(preferences.companyFacts.intro, '회사 소개 ' + version);
      if (body.posts) {
        const remix = JSON.parse(user.content.split('\n').at(-1));
        assert.equal(remix.outputLanguage, language);
        assert.deepEqual(remix.preferences.persona, preferences.persona);
        assert.deepEqual(remix.preferences.forbiddenExpressions, preferences.forbiddenExpressions);
      } else assert.ok(user.content.includes('언어는 ' + language + '입니다.'));
    }
    const { data: billing } = await client.request('/api/billing');
    assert.equal(billing.balance.total, 30 - 2 * cost);
  });
}

test('workspace boundaries, viewer invites, API key revocation, logout and CSRF are enforced over HTTP', async (t) => {
  const app = await harness(t),
    a = app.client(),
    b = app.client(),
    bot = app.client();
  const workspace = await a.register('owner');
  await b.register('viewer');
  assert.equal(
    (await a.request('/api/ideas', 'POST', { title: '검토', source: '서울 전시' })).status,
    201,
  );
  b.select(workspace);
  assert.equal((await b.request('/api/ideas')).status, 403);
  const invite = await a.request('/api/invites', 'POST', { role: 'client' });
  const token = invite.data.url.split('/').pop();
  assert.equal((await b.request('/api/invites/accept', 'POST', { token })).status, 200);
  assert.equal((await b.request('/api/ideas')).data.length, 1);
  assert.equal((await b.request('/api/ideas', 'POST', { title: '!', source: '!' })).status, 403);
  assert.equal((await b.request('/api/invites/accept', 'POST', { token })).status, 404);
  assert.equal(
    (await a.request('/api/keys', 'POST', { name: '자동화' }, { Origin: 'https://somewhere.example' }))
      .status,
    403,
  );
  const { data: key } = await a.request('/api/keys', 'POST', { name: '자동화' });
  const auth = { Authorization: 'Bearer ' + key.token };
  assert.equal((await bot.request('/api/ideas', 'GET', undefined, auth)).data.length, 1);
  assert.equal((await bot.request('/api/keys', 'GET', undefined, auth)).status, 403);
  await a.request('/api/keys/' + key.id, 'DELETE');
  assert.equal((await bot.request('/api/ideas', 'GET', undefined, auth)).status, 401);
  await a.request('/api/logout', 'POST');
  assert.equal((await a.request('/api/posts')).status, 401);
});

test('OAuth state binds account and session, scheduled worker records a remote ID only on successful dispatch', async (t) => {
  const calls = [];
  const mock = async (url, opts) => {
    const path = String(url);
    calls.push({ path, opts });
    if (path.endsWith('/oauth2/token'))
      return Response.json({ access_token: 'remote-fixture-token', expires_in: 7200 });
    if (path.endsWith('/users/me'))
      return Response.json({ data: { id: 'provider-user', username: '테스트 계정' } });
    if (path.endsWith('/2/tweets'))
      return Response.json({ data: { id: 'external-post' } }, { status: 201 });
    throw Error('unexpected request');
  };
  const app = await harness(t, {
    env: { X_CLIENT_ID: 'test-client', X_CLIENT_SECRET: 'test-secret' },
    request: mock,
  });
  const a = app.client(),
    b = app.client();
  await a.register('author');
  await b.register('other');
  const oauth = await a.request('/api/accounts/x/connect', 'POST');
  const redirect = new URL(oauth.data.url);
  assert.equal(redirect.searchParams.get('code_challenge_method'), 'S256');
  const callback = '/oauth/x/callback?code=issued&state=' + redirect.searchParams.get('state');
  assert.equal((await b.request(callback)).status, 403);
  assert.equal((await a.request(callback)).status, 303);
  assert.equal((await a.request(callback)).status, 403);
  const accounts = (await a.request('/api/accounts')).data.accounts;
  assert.equal(accounts.length, 1);
  assert.ok(!JSON.stringify(accounts).includes('token'));
  assert.ok(
    !app.db
      .prepare('SELECT credentials FROM social_accounts')
      .get()
      .credentials.includes('remote-fixture-token'),
  );
  const post = await a.request('/api/posts', 'POST', {
    text: '게시 원고',
    status: 'scheduled',
    publishNow: true,
    targets: [{ channel: 'x', accountId: accounts[0].id }],
  });
  assert.equal(post.status, 201);
  await Promise.all([app.runDue(), app.runDue()]);
  assert.equal((await a.request('/api/posts/' + post.data.id)).data.status, 'published');
  assert.equal((await a.request('/api/deliveries')).data[0].externalId, 'external-post');
  assert.equal(calls.filter((c) => c.path.endsWith('/2/tweets')).length, 1);
  assert.equal(JSON.parse(calls.at(-1).opts.body).text, '게시 원고');
  const next = await a.request('/api/posts', 'POST', {
    text: '연결 해제 테스트',
    status: 'scheduled',
    publishNow: true,
    targets: [{ channel: 'x', accountId: accounts[0].id }],
  });
  await a.request('/api/accounts/' + accounts[0].id, 'DELETE');
  await app.runDue();
  assert.equal((await a.request('/api/posts/' + next.data.id)).data.status, 'failed');
  assert.equal(calls.filter((c) => c.path.endsWith('/2/tweets')).length, 1);
});

test('a revocable client link connects Instagram without a seat and publishes a photo only after Meta finishes processing', async (t) => {
  const requests = [];
  const upstream = async (url, options) => {
    requests.push({ url: new URL(url), options });
    const u = new URL(url),
      p = u.pathname;
    if (p.endsWith('/oauth/access_token'))
      return Response.json({ access_token: 'granted', expires_in: 7200 });
    if (p.endsWith('/me/accounts'))
      return Response.json({
        data: [
          {
            id: 'page1',
            name: '매장',
            access_token: 'page-only',
            instagram_business_account: { id: 'ig1', username: 'cafe' },
          },
        ],
      });
    if (p.endsWith('/ig1/media')) return Response.json({ id: 'container1' });
    if (p.endsWith('/container1')) return Response.json({ status_code: 'FINISHED' });
    if (p.endsWith('/ig1/media_publish')) return Response.json({ id: 'real-provider-fixture-id' });
    throw Error('Unexpected Meta endpoint');
  };
  const app = await harness(t, {
    env: { INSTAGRAM_CLIENT_ID: 'i', INSTAGRAM_CLIENT_SECRET: 's' },
    request: upstream,
  });
  const manager = app.client(),
    guest = app.client();
  await manager.register('manager');
  const access = async () => {
    const { data } = await manager.request('/api/client-links', 'POST', { label: '고객사' });
    const path = '/api/client-connect/' + data.url.split('/').pop();
    assert.equal((await guest.request(path)).data.workspace, 'manager의 워크스페이스');
    const {
      data: { url },
    } = await guest.request(path, 'POST', { channel: 'instagram' });
    return {
      id: data.id,
      callback: '/oauth/instagram/callback?code=ok&state=' + new URL(url).searchParams.get('state'),
    };
  };
  const revoked = await access();
  assert.equal((await manager.request('/api/client-links/' + revoked.id, 'DELETE')).status, 200);
  assert.equal((await guest.request(revoked.callback)).status, 403);
  assert.equal(requests.length, 0);
  const authorised = await access();
  const done = await guest.request(authorised.callback);
  assert.equal(done.status, 303);
  assert.equal(done.headers.get('location'), '/#connected');
  assert.equal((await guest.request('/api/posts')).status, 401);
  const {
    data: { accounts },
  } = await manager.request('/api/accounts');
  assert.equal(accounts[0].name, 'cafe');
  const photo = 'https://example.org/photo.jpg';
  const { data: post } = await manager.request('/api/posts', 'POST', {
    text: '새 메뉴',
    targets: [
      { channel: 'instagram', accountId: accounts[0].id, media: [{ type: 'image', url: photo }] },
    ],
    status: 'scheduled',
    publishNow: true,
  });
  assert.equal(post.status, 'scheduled');
  await app.runDue();
  assert.equal((await manager.request('/api/posts/' + post.id)).data.status, 'published');
  assert.equal(
    requests.find((r) => r.url.pathname.endsWith('/ig1/media')).options.body.get('image_url'),
    photo,
  );
  assert.equal(
    (await manager.request('/api/deliveries')).data[0].externalId,
    'real-provider-fixture-id',
  );
});

test('a LinkedIn company OAuth grant connects only the chosen approved company, and real files reach the versioned Posts API', async (t) => {
  const requests = [],
    posts = [],
    bytes = [];
  let assetCount = 0,
    unsafeUpload = false,
    limitedGrant = false;
  const fixture = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://fixture.test');
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    requests.push({ url, method: req.method, headers: req.headers });
    const json = (data) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(data));
    };
    if (url.pathname === '/oauth/v2/accessToken')
      return json({
        access_token: 'fixture-only',
        ...(limitedGrant ? { scope: 'rw_organization_admin' } : {}),
      });
    if (url.pathname === '/v2/userinfo') return json({ sub: '71', name: '개인 담당자' });
    if (url.pathname === '/rest/organizationsLookup') {
      const id = url.searchParams.get('ids').match(/^List\((\d+)\)$/)[1];
      return json({ results: { [id]: { id, localizedName: '주식회사 예시' } } });
    }
    if (url.pathname === '/rest/organizations')
      return json({ elements: [{ id: 71, vanityName: 'our-page', localizedName: '주식회사 예시' }] });
    if (url.pathname === '/rest/organizationAcls') {
      const start = Number(url.searchParams.get('start'));
      if (!start)
        return json({
          elements: [
            { organizationTarget: 'urn:li:organization:99', role: 'ANALYST', state: 'APPROVED' },
          ],
          paging: { start: 0, count: 100, links: [{ rel: 'next' }] },
        });
      return json({
        elements: [
          {
            organizationTarget: 'urn:li:organization:71',
            role: 'CONTENT_ADMINISTRATOR',
            state: 'APPROVED',
          },
          { organizationTarget: 'urn:li:organization:99', role: 'ADMINISTRATOR', state: 'REQUESTED' },
        ],
      });
    }
    if (url.searchParams.get('action') === 'initializeUpload') {
      assert.equal(JSON.parse(body).initializeUploadRequest.owner, 'urn:li:organization:71');
      const kind = url.pathname.endsWith('/images') ? 'image' : 'document';
      const id = ++assetCount;
      return json({
        value: {
          [kind]: 'urn:li:' + kind + ':' + id,
          uploadUrl:
            (unsafeUpload ? 'https://files.example.test/upload/' : 'https://www.linkedin.com/upload/') +
            id,
        },
      });
    }
    if (url.pathname.startsWith('/upload/')) {
      bytes.push(body);
      res.writeHead(201).end();
      return;
    }
    if (url.pathname === '/rest/posts' || url.pathname === '/v2/ugcPosts') {
      posts.push(JSON.parse(body));
      res.writeHead(201, { 'x-restli-id': 'urn:li:share:' + posts.length }).end();
      return;
    }
    res.writeHead(404).end();
  });
  fixture.listen(0, '127.0.0.1');
  await once(fixture, 'listening');
  t.after(() => new Promise((done) => fixture.close(done)));
  const env = {
    LINKEDIN_CLIENT_ID: 'local',
    LINKEDIN_CLIENT_SECRET: 'local',
    LINKEDIN_VERSION: '202611',
  };
  const app = await harness(t, {
    env,
    request: (raw, options) => {
      const dest = new URL(raw);
      assert.ok(['www.linkedin.com', 'api.linkedin.com'].includes(dest.hostname));
      return fetch('http://127.0.0.1:' + fixture.address().port + dest.pathname + dest.search, options);
    },
  });
  const editor = app.client(),
    outsider = app.client();
  await editor.register('company');
  await outsider.register('another');
  const connect = (organization) =>
    editor.request('/api/accounts/linkedin/connect', 'POST', organization ? { organization } : {});
  const callback = (grant) =>
    '/oauth/linkedin/callback?code=local&state=' + new URL(grant.data.url).searchParams.get('state');
  assert.equal((await connect('71')).status, 403);
  env.LINKEDIN_ORGANIZATIONS = '1';
  assert.equal((await connect('https://example.test/company/ours')).status, 400);
  const personal = await connect();
  assert.equal(new URL(personal.data.url).searchParams.get('scope'), 'openid profile w_member_social');
  assert.equal((await editor.request(callback(personal))).status, 303);
  const grant = await connect('https://www.linkedin.com/company/our-page/');
  assert.equal(
    new URL(grant.data.url).searchParams.get('scope'),
    'rw_organization_admin w_organization_social',
  );
  assert.equal((await outsider.request(callback(grant))).status, 403);
  assert.equal((await editor.request(callback(grant))).status, 303);
  assert.equal((await editor.request(callback(grant))).status, 403);
  assert.equal((await editor.request(callback(await connect('71')))).status, 303);
  assert.equal((await editor.request(callback(await connect('99')))).status, 403);
  limitedGrant = true;
  assert.equal((await editor.request(callback(await connect('71')))).status, 403);
  limitedGrant = false;
  const accounts = (await editor.request('/api/accounts')).data.accounts;
  assert.equal(accounts.length, 2);
  const company = accounts.find((a) => a.accountType === 'organization');
  const member = accounts.find((a) => a.accountType === 'person');
  assert.equal(company.name, '주식회사 예시');
  assert.equal((await outsider.request('/api/accounts')).data.accounts.length, 0);

  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9WlFCRYAAAAASUVORK5CYII=',
    'base64',
  );
  const pdf = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF');
  const upload = async (client, data, name, mime) =>
    (await client.request('/api/media', 'POST', data, { 'Content-Type': mime, 'X-File-Name': name }))
      .data.id;
  const photo = await upload(editor, png, 'photo.png', 'image/png');
  const second = await upload(editor, png, 'second.png', 'image/png');
  const doc = await upload(editor, pdf, 'report.pdf', 'application/pdf');
  const foreign = await upload(outsider, pdf, 'private.pdf', 'application/pdf');
  const target = (id, media = []) => ({ channel: 'linkedin', accountId: id, media });
  const image = (mediaId) => ({ mediaId, type: 'image' });
  const document = (mediaId) => ({ mediaId, type: 'document' });
  const schedule = (client, destination) =>
    client.request('/api/posts', 'POST', {
      text: '주간 (소식)',
      status: 'scheduled',
      publishNow: true,
      targets: [destination],
    });
  assert.equal((await schedule(outsider, target(company.id))).status, 400);
  assert.equal((await schedule(editor, target(company.id, [document(foreign)]))).status, 400);
  assert.equal((await schedule(editor, target(company.id, [document(doc), image(photo)]))).status, 400);
  env.LINKEDIN_ORGANIZATIONS = '0';
  assert.equal((await schedule(editor, target(company.id))).status, 400);
  env.LINKEDIN_ORGANIZATIONS = '1';
  for (const dest of [
    target(member.id),
    target(company.id),
    target(company.id, [image(photo)]),
    target(company.id, [image(photo), image(second)]),
    target(company.id, [document(doc)]),
  ]) {
    const created = await schedule(editor, dest);
    assert.equal(created.status, 201, JSON.stringify(created.data));
    await app.runDue();
    const stored = await editor.request('/api/posts/' + created.data.id);
    assert.equal(
      stored.data.status,
      'published',
      JSON.stringify((await editor.request('/api/deliveries')).data),
    );
  }
  assert.equal(posts[0].author, 'urn:li:person:71');
  assert.equal(
    posts[0].specificContent['com.linkedin.ugc.ShareContent'].shareCommentary.text,
    '주간 (소식)',
  );
  assert.ok(
    posts
      .slice(1)
      .every((p) => p.author === 'urn:li:organization:71' && p.commentary === '주간 \\(소식\\)'),
  );
  assert.equal(posts[1].content, undefined);
  assert.deepEqual(posts[2].content, { media: { id: 'urn:li:image:1' } });
  assert.deepEqual(posts[3].content, {
    multiImage: { images: [{ id: 'urn:li:image:2' }, { id: 'urn:li:image:3' }] },
  });
  assert.deepEqual(posts[4].content, { media: { id: 'urn:li:document:4', title: 'report.pdf' } });
  assert.deepEqual(bytes, [png, png, png, pdf]);
  assert.ok(
    requests
      .filter((r) => r.url.pathname.startsWith('/rest/'))
      .every(
        (r) =>
          r.headers['linkedin-version'] === '202611' &&
          r.headers['x-restli-protocol-version'] === '2.0.0',
      ),
  );
  assert.ok((await editor.request('/api/deliveries')).data.every((d) => d.externalId));
  const corrupt = await upload(editor, Buffer.from('plain text'), 'claimed.pdf', 'application/pdf');
  const beforePosts = posts.length;
  for (const media of [document(corrupt), image(photo)]) {
    unsafeUpload = media.type === 'image';
    const created = await schedule(editor, target(company.id, [media]));
    assert.equal(created.status, 201);
    await app.runDue();
    assert.equal((await editor.request('/api/posts/' + created.data.id)).data.status, 'failed');
    const delivery = (await editor.request('/api/deliveries')).data.find(
      (d) => d.postId === created.data.id,
    );
    assert.equal(delivery.status, 'failed');
  }
  assert.equal(posts.length, beforePosts);
  assert.equal(bytes.length, 4);
  env.LINKEDIN_ANALYTICS = '1';
  assert.equal(
    (await editor.request('/api/analytics/sync', 'POST', { accountId: company.id })).status,
    422,
  );
});

test('scheduled Threads reply attachments stay in the workspace library until cancellation', async (t) => {
  const app = await harness(t, { origin: 'https://studio.test' });
  const editor = app.client();
  const ws = await editor.register('thread-files');
  app.db
    .prepare('INSERT INTO social_accounts VALUES(?,?,?,?,?,?)')
    .run('acct', ws, 'threads', 'external', '테스트', 'unused');
  const file = await editor.request('/api/media', 'POST', Buffer.from('a fixture'), {
    'Content-Type': 'image/png',
    'X-File-Name': 'reply.png',
  });
  const post = await editor.request('/api/posts', 'POST', {
    text: '첫 글',
    status: 'scheduled',
    scheduledAt: new Date(Date.now() + 3600000).toISOString(),
    targets: [
      {
        channel: 'threads',
        accountId: 'acct',
        options: { replies: [{ text: '둘째 글', media: [{ type: 'image', mediaId: file.data.id }] }] },
      },
    ],
  });
  assert.equal(post.status, 201);
  const path = '/api/media/' + file.data.id;
  assert.equal((await editor.request(path, 'DELETE')).status, 409);
  const cancelled = await editor.request('/api/posts/' + post.data.id, 'PATCH', {
    version: post.data.version,
    status: 'draft',
  });
  assert.equal(cancelled.status, 200);
  assert.equal((await editor.request(path, 'DELETE')).status, 200);
});
