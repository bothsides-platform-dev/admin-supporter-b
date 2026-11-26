import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.js';

async function fixture(t, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'creative-review-'));
  const app = createApp({ dataDir: dir, origin: 'http://127.0.0.1:0', env: {}, ...options });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + app.server.address().port;
  t.after(async () => {
    app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    app.close();
    await rm(dir, { recursive: true, force: true });
  });
  async function user(name) {
    const r = await fetch(base + '/api/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, email: name + '@example.test', password: 'password-for-review' }),
    });
    const cookie = r.headers.get('set-cookie').split(';')[0],
      s = await (await fetch(base + '/api/session', { headers: { Cookie: cookie } })).json();
    return { id: s.user.id, ws: s.workspaces[0].id, cookie };
  }
  const owner = await user('owner'),
    writer = await user('writer'),
    client = await user('client'),
    other = await user('other');
  for (const [u, role] of [
    [writer, 'member'],
    [client, 'client'],
  ])
    app.db.prepare('INSERT INTO members VALUES(?,?,?)').run(owner.ws, u.id, role);
  async function call(path, method = 'GET', data, actor = owner, ws = owner.ws) {
    const response = await fetch(base + '/api/' + path, {
      method,
      headers: {
        Cookie: actor.cookie,
        'X-Workspace-Id': ws,
        ...(data && { 'Content-Type': 'application/json' }),
      },
      body: data ? JSON.stringify(data) : undefined,
    });
    return {
      status: response.status,
      data: response.headers.get('Content-Type')?.includes('application/json')
        ? await response.json()
        : Buffer.from(await response.arrayBuffer()),
    };
  }
  const config = async (mode, version = 0, views = ['carousel', 'video']) =>
    call('approvals/settings', 'PATCH', {
      mode,
      version,
      reviewers: [owner.id],
      approvers: [client.id],
      clientViews: views.map((kind) => ({ id: client.id, kind })),
    });
  const decision = (r, actor, action = 'approve', note = '') =>
    call('approvals/' + r.id + '/decision', 'POST', { version: r.version, action, note }, actor);
  async function media(id, mime) {
    const bytes = Buffer.from('bytes ' + id);
    await writeFile(join(dir, 'media', id), bytes);
    app.db
      .prepare('INSERT INTO media(id,workspace_id,name,mime,size,created) VALUES(?,?,?,?,?,?)')
      .run(id, owner.ws, id, mime, bytes.length, new Date().toISOString());
  }
  return { app, dir, base, owner, writer, client, other, call, config, decision, media };
}
const deck = { title: '봄 신상품', slides: [{ heading: '첫 장', body: '안내' }] };
test('saved card editions, channel copy and rendered slides require the assigned internal and client decisions', async (t) => {
  const f = await fixture(t),
    { call, config, decision, owner, client, writer, other } = f;
  const saved = (await call('carousels', 'POST', deck, writer)).data,
    path = 'creative-reviews/carousel/' + saved.id + '/';
  assert.equal((await call(path + 'check', 'POST', {})).data.enabled, false);
  await config('two');
  assert.equal((await call(path + 'check', 'POST', {})).status, 409);
  const q = (await call(path + 'request', 'POST', { revision: 1 }, writer)).data;
  assert.equal(q.stage, 'review');
  assert.equal((await decision(q, client)).status, 403);
  assert.equal((await call(path + 'request', 'POST', {}, client)).status, 403);
  assert.equal(
    (await call('creative-reviews/detail/' + q.id, 'GET', null, other, other.ws)).status,
    404,
  );
  assert.equal((await decision(q, owner)).status, 200);
  const next = (await call(path + 'status', 'POST', {}, client)).data;
  assert.equal((await decision(next, client, 'changes', '색을 바꿔 주세요')).status, 200);
  const edited = (
    await call(
      'carousels/' + saved.id,
      'PUT',
      { ...saved, title: '봄 제품', slides: [{ heading: '수정한 장', body: '출시 예정' }] },
      writer,
    )
  ).data;
  assert.equal((await decision(next, client)).status, 409);
  const v = (await call(path + 'request', 'POST', { revision: edited.revision }, writer)).data;
  const proof = (await call('creative-reviews/detail/' + v.id)).data;
  assert.equal(proof.previous.asset.slides[0].heading, '첫 장');
  assert.equal(proof.current.asset.slides[0].heading, '수정한 장');
  await decision(v, owner);
  await decision((await call(path + 'status', 'POST', {}, client)).data, client);
  assert.equal((await call(path + 'check', 'POST', { revision: 2 }, client)).data.deck.title, '봄 제품');
  const zh = {
    variant: 'xiaohongshu',
    title: '春天',
    caption: '文案',
    tags: '#春',
    cover: 0,
    fit: true,
  };
  assert.equal((await call(path + 'check', 'POST', zh)).status, 409);
  const q2 = (await call(path + 'request', 'POST', zh, writer)).data;
  await decision(q2, owner);
  await decision((await call(path + 'status', 'POST', zh, client)).data, client);
  assert.equal((await call(path + 'check', 'POST', zh, client)).status, 200);
  assert.equal((await call(path + 'check', 'POST', { ...zh, caption: '다른 원고' })).status, 409);
  await f.media('source', 'image/png');
  assert.equal((await call('media/source/file')).status, 200);
  await call('carousels/' + saved.id, 'PUT', { ...edited, title: '바뀐 제목' }, writer);
  assert.equal((await call(path + 'check', 'POST', {}, client)).status, 409);
  assert.equal((await call('approvals', 'GET', null, client)).data.items[0].stage, 'stale');
  await config('two', 1, []);
  assert.equal((await call('approvals', 'GET', null, client)).data.items.length, 0);
  assert.equal((await call('creative-reviews/detail/' + v.id, 'GET', null, client)).status, 403);
});
test('final MP4, SRT and channel packages use the same approved render and independent package copy; source files remain usable', async (t) => {
  const f = await fixture(t),
    { app, owner, client, writer, call, config, decision } = f;
  await f.media('original', 'video/mp4');
  await f.media('movie', 'video/mp4');
  const captions = join(f.dir, 'test.srt');
  await writeFile(captions, '1\n00:00:00,000 --> 00:00:01,000\nhello\n');
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=c=red:s=64x64:r=12:d=2',
    '-i',
    captions,
    '-c:v',
    'libx264',
    '-threads',
    '1',
    '-c:s',
    'mov_text',
    '-f',
    'mp4',
    '-y',
    join(f.dir, 'media', 'movie'),
  ]);
  app.db
    .prepare(
      "INSERT INTO video_clips(id,workspace_id,request_id,source_id,source_name,title,start,end,aspect,fit,subtitles,status,result_id,created,output_duration) VALUES('clip',?,'req','original','original','작품',0,2,'9:16','cover',?,'done','movie',?,2)",
    )
    .run(owner.ws, '1\n00:00:00,000 --> 00:00:01,000\n안녕\n', new Date().toISOString());
  await config('one');
  assert.equal((await call('media/original/file', 'GET', null, writer)).status, 200);
  assert.equal((await call('media/movie/file')).status, 409);
  const pv = await call('videos/preview/movie');
  assert.equal(pv.status, 200);
  assert.ok(pv.data.includes(Buffer.from('moov')));
  assert.equal((await call('videos/exports/movie/subtitles')).status, 409);
  const variant = { platform: 'douyin', title: '영상', caption: '안내', tags: '', coverSecond: 0 };
  assert.equal((await call('videos/exports/movie', 'POST', variant)).status, 409);
  const q = (await call('creative-reviews/video/movie/request', 'POST', {}, writer)).data;
  await decision(q, client);
  assert.equal((await call('media/movie/file', 'GET', null, client)).status, 200);
  assert.equal((await call('videos/exports/movie/subtitles')).status, 200);
  assert.equal((await call('videos/exports/movie', 'POST', variant)).status, 409);
  const q2 = (
    await call('creative-reviews/video/movie/request', 'POST', { ...variant, variant: 'douyin' }, writer)
  ).data;
  await decision(q2, client);
  assert.equal(
    (await call('creative-reviews/video/movie/check', 'POST', { ...variant, variant: 'douyin' })).status,
    200,
  );
  const zip = await call('videos/exports/movie', 'POST', variant);
  assert.equal(zip.status, 200);
  assert.ok(zip.data.includes(Buffer.from('cover.jpg')));
  assert.equal(
    (await call('videos/exports/movie', 'POST', { ...variant, caption: '바뀜' })).status,
    409,
  );
  await config('two', 1, []);
  assert.equal((await call('media/movie/file', 'GET', null, client)).status, 403);
  assert.equal((await call('media/movie/file')).status, 409);
});

test('separate language editions retain independent decisions and a changed scene project invalidates its old MP4', async (t) => {
  const f = await fixture(t),
    { app, owner, client, writer, call, config, decision } = f;
  const base = (await call('carousels', 'POST', deck, writer)).data;
  const path = 'creative-editions/carousel/' + base.id;
  const locale = (await call(path, 'POST', { language: 'ja', revision: 1 }, writer)).data;
  assert.equal((await call(path, 'POST', { language: 'ja', revision: 1 }, writer)).data.id, locale.id);
  assert.equal((await call(path + '', 'GET')).data.editions.length, 2);
  const japanese = (await call('carousels/' + locale.id)).data;
  await call('carousels/' + locale.id, 'PUT', { ...japanese, title: '春の新商品' }, writer);
  await config('one');
  const q = (await call('creative-reviews/carousel/' + base.id + '/request', 'POST', {}, writer)).data;
  await decision(q, client);
  assert.equal(
    (await call('creative-reviews/carousel/' + locale.id + '/check', 'POST', {})).status,
    409,
  );
  const other = (await call('creative-reviews/carousel/' + locale.id + '/request', 'POST', {}, writer))
    .data;
  assert.equal((await call('creative-reviews/detail/' + other.id)).data.current.asset.language, 'ja');
  const scene = {
    requestId: 'script',
    title: '기획',
    voice: 'none',
    scenes: [{ text: '계절 이야기', duration: 1, background: '#112233' }],
  };
  const project = (await call('videos/scenes', 'POST', scene, writer)).data;
  await f.media('film', 'video/mp4');
  app.db
    .prepare(
      "INSERT INTO video_scene_jobs(id,workspace_id,project_id,request_id,version,title,voice,scenes,status,result_id,output_duration,created) VALUES('render',?,?,'render',1,'기획','none','[]','done','film',1,?)",
    )
    .run(owner.ws, project.id, new Date().toISOString());
  const rq = (await call('creative-reviews/video/film/request', 'POST', {}, writer)).data;
  await decision(rq, client);
  assert.equal((await call('media/film/file')).status, 200);
  assert.equal(
    (await call('videos/scenes/' + project.id, 'PUT', { ...project, title: '다른 편집본' }, writer))
      .status,
    200,
  );
  assert.equal((await call('media/film/file')).status, 409);
  assert.equal((await call('creative-reviews/video/film/check', 'POST', {})).status, 409);
  assert.equal((await call('creative-reviews/carousel/' + base.id + '/check', 'POST', {})).status, 200);
});

test('uploaded raw media and an identical slide are independent, while retrying the immutable slide reuses its ID', async (t) => {
  const f = await fixture(t),
    { base, owner, client, writer, call, config, decision } = f;
  const d = (await call('carousels', 'POST', deck, writer)).data;
  const upload = async (bytes, slide) => {
    const res = await fetch(
      base +
        '/api/media' +
        (slide ? '?purpose=carousel-slide&deck=' + d.id + '&revision=1&slide=0' : ''),
      {
        method: 'POST',
        body: bytes,
        headers: {
          Cookie: writer.cookie,
          'X-Workspace-Id': owner.ws,
          'Content-Type': 'image/png',
          'X-File-Name': 'same.png',
          'X-Content-SHA256': createHash('sha256').update(bytes).digest('hex'),
        },
      },
    );
    return { status: res.status, data: await res.json() };
  };
  const png = (color) =>
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=' + color + ':s=1080x1350',
      '-frames:v',
      '1',
      '-threads',
      '1',
      '-c:v',
      'png',
      '-f',
      'image2pipe',
      'pipe:1',
    ]);
  const bytes = png('red'),
    src = await upload(bytes, false),
    out = await upload(bytes, true);
  assert.equal(out.status, 201);
  assert.notEqual(src.data.id, out.data.id);
  assert.equal((await upload(bytes, true)).data.id, out.data.id);
  assert.equal((await upload(png('blue'), true)).status, 409);
  await config('one');
  assert.equal((await call('media/' + src.data.id + '/file')).status, 200);
  assert.equal((await call('media/' + out.data.id + '/file')).status, 409);
  const q = (await call('creative-reviews/carousel/' + d.id + '/request', 'POST', {}, writer)).data;
  await decision(q, client);
  assert.equal((await call('media/' + out.data.id + '/file')).status, 200);
  await call('carousels/' + d.id, 'PUT', { ...d, title: '수정한 판' }, writer);
  assert.equal((await call('media/' + out.data.id + '/file')).status, 409);
  assert.equal((await call('media/' + src.data.id + '/file')).status, 200);
});
test('only the assigned viewer receives a quarter-hour approval digest; an opted-out author receives no decision email', async (t) => {
  const calls = [];
  const f = await fixture(t, {
    env: { RESEND_API_KEY: 'fixture', NOTIFICATION_EMAIL_FROM: 'notify@example.test' },
    request: async (url, opts) => {
      assert.equal(String(url), 'https://api.resend.com/emails');
      calls.push(JSON.parse(opts.body));
      return Response.json({ id: 'fixture' });
    },
  });
  const { app, client, writer, call, config, decision } = f;
  const d = (await call('carousels', 'POST', deck, writer)).data;
  await config('one');
  const q = (await call('creative-reviews/carousel/' + d.id + '/request', 'POST', {}, writer)).data;
  await app.runNotificationQueue();
  const jobs = app.db.prepare("SELECT * FROM notice_jobs WHERE kind='creative'").all();
  assert.deepEqual(
    jobs.map((j) => j.user),
    [client.id],
  );
  assert.equal(calls.length, 0);
  app.db.prepare('UPDATE notice_jobs SET due=? WHERE id=?').run(Date.now() - 1, jobs[0].id);
  await app.runNotificationQueue();
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].to, ['client@example.test']);
  assert.ok(calls[0].text.includes('#approvals'));
  const route = 'notifications';
  const prefs = {
    frequency: 'quarter',
    approvalMail: false,
    email: { on: false, dm: false, comment: false },
    push: { on: false, dm: false, comment: false },
    workspace: { on: true, all: true, accounts: [] },
  };
  assert.equal((await call(route, 'PUT', prefs, writer)).status, 200);
  await decision(q, client);
  await app.runNotificationQueue();
  assert.equal(
    app.db.prepare("SELECT count(*) n FROM notice_jobs WHERE user=? AND kind='creative'").get(writer.id)
      .n,
    0,
  );
});
