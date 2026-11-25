import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawnSync } from 'node:child_process';
import { readFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.js';
import { seal, validateSchedule } from '../server/social.js';
import { targetIssue } from '../public/post-channels.js';

const opts = {
  postType: 'photo',
  photoTitle: '전시의 하루',
  coverIndex: 1,
  privacyLevel: 'PUBLIC_TO_EVERYONE',
  consent: true,
  disableComment: false,
  autoAddMusic: true,
  brandContentToggle: true,
  containsSyntheticMedia: true,
};
const external = { type: 'image', url: 'https://photos.example/tiktok/two.webp' };
const target = (media, options = opts) => ({ channel: 'tiktok', accountId: 'tt', media, options });
const ok = (data) => ({ error: { code: 'ok' }, data });
const hasTools = ['ffmpeg', 'ffprobe'].every(
  (b) => spawnSync(b, ['-version'], { stdio: 'ignore' }).status === 0,
);

async function start(t, respond) {
  const dir = await mkdtemp(join(tmpdir(), 'marketing-photo-'));
  const calls = [],
    errors = [];
  const fake = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const path = req.url,
        body = JSON.parse(Buffer.concat(chunks));
      assert.equal(req.method, 'POST');
      assert.equal(req.headers.authorization, 'Bearer fixture-token');
      calls.push({ path, body });
      const result = await respond(path, body);
      if (result === 'lost') {
        res.destroy();
        return;
      }
      res.writeHead(result.http ?? 200, { 'Content-Type': 'application/json' });
      res.end(
        typeof result === 'string'
          ? result
          : JSON.stringify(result.data || result.error ? result : ok(result)),
      );
    } catch (e) {
      errors.push(e);
      res.writeHead(500).end();
    }
  });
  fake.listen(0, '127.0.0.1');
  await once(fake, 'listening');
  const prefix = 'http://127.0.0.1:' + fake.address().port;
  const env = { TIKTOK_VERIFIED_URL_PREFIXES: 'https://photos.example/tiktok/' },
    origin = 'https://studio.example';
  const app = createApp({
    dataDir: dir,
    origin,
    env,
    request: (raw, options) => {
      const u = new URL(raw);
      assert.equal(u.origin, 'https://open.tiktokapis.com');
      assert.ok(u.pathname.startsWith('/v2/post/publish/'));
      return fetch(prefix + u.pathname, options);
    },
  });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const local = 'http://127.0.0.1:' + app.server.address().port;
  t.after(async () => {
    for (const s of [fake, app.server]) {
      s.closeAllConnections();
      await new Promise((r) => s.close(r));
    }
    app.close();
    await rm(dir, { recursive: true, force: true });
    assert.deepEqual(errors, []);
  });
  const register = await fetch(local + '/api/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: '크리에이터',
      email: 'creator@example.test',
      password: 'fixture-test-password',
    }),
  });
  assert.equal(register.status, 200);
  const ws = app.db.prepare('SELECT id FROM workspaces').get().id;
  const key = await readFile(join(dir, 'credential.key'));
  app.db
    .prepare('INSERT INTO social_accounts VALUES(?,?,?,?,?,?)')
    .run('tt', ws, 'tiktok', 'open-id', '사진 계정', seal({ access: 'fixture-token' }, key));
  function queue(tgt, text = '설명') {
    app.db
      .prepare(
        "INSERT INTO posts(id,workspace_id,title,text,targets,status,scheduled_at,created_at,updated_at) VALUES('p',?,'사진',?,?,'scheduled','2025-01-01','2025-01-01','2025-01-01')",
      )
      .run(ws, text, JSON.stringify([tgt]));
  }
  function row() {
    return { ...app.db.prepare('SELECT status,external_id,message FROM deliveries').get() };
  }
  return { app, dir, calls, local, ws, origin, env, queue, row };
}
const creator = {
  creator_nickname: '사진 계정',
  privacy_level_options: ['PUBLIC_TO_EVERYONE', 'SELF_ONLY'],
  comment_disabled: true,
};
function generate(format, dimensions = '64x48') {
  const process = spawnSync('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=green:s=' + dimensions,
    '-frames:v',
    '1',
    '-threads',
    '1',
    '-c:v',
    format,
    '-f',
    'image2pipe',
    'pipe:1',
  ]);
  assert.equal(process.status, 0, String(process.stderr));
  return process.stdout;
}
async function addPhoto(f, id, bytes, mime) {
  await writeFile(join(f.dir, 'media', id), bytes);
  f.app.db
    .prepare('INSERT INTO media(id,workspace_id,name,mime,size,created) VALUES(?,?,?,?,?,?)')
    .run(id, f.ws, id, mime, bytes.length, '2025-01-01');
}
test(
  'a TikTok HTTP provider downloads signed JPEG/WebP bytes and a restored worker polls its original photo receipt',
  { skip: !hasTools },
  async (t) => {
    const jpg = generate('mjpeg'),
      webp = Buffer.from(
        'UklGRkgAAABXRUJQVlA4IDwAAAAwAwCdASoYABgAPpFCnEolo6KhqAgAsBIJZQDJAoAAQFBQAP7u09/8W5+3XSH/+LQ60OtDRFFInwgAAAA=',
        'base64',
      );
    let state = 'PROCESSING_DOWNLOAD';
    const f = await start(t, async (path, body) => {
      if (path.endsWith('/creator_info/query/')) return creator;
      if (path.endsWith('/content/init/')) {
        assert.deepEqual(body.post_info, {
          title: '전시의 하루',
          description: '사진 설명',
          privacy_level: 'PUBLIC_TO_EVERYONE',
          disable_comment: true,
          auto_add_music: true,
          brand_content_toggle: true,
          brand_organic_toggle: false,
        });
        assert.equal(body.is_aigc, true);
        assert.equal(body.post_mode, 'DIRECT_POST');
        assert.equal(body.media_type, 'PHOTO');
        assert.equal(body.source_info.photo_cover_index, 1);
        assert.equal(body.source_info.source, 'PULL_FROM_URL');
        for (const [index, raw] of body.source_info.photo_images.entries()) {
          const url = new URL(raw);
          assert.equal(url.origin, f.origin);
          assert.equal(url.searchParams.get('w'), f.ws);
          assert.ok(Number(url.searchParams.get('expires')) > Date.now() / 1000 + 3600);
          const response = await fetch(f.local + url.pathname + url.search);
          assert.equal(response.status, 200);
          assert.equal(response.headers.get('content-type'), index ? 'image/webp' : 'image/jpeg');
          assert.deepEqual(Buffer.from(await response.arrayBuffer()), index ? webp : jpg);
        }
        return { publish_id: 'photo-receipt' };
      }
      assert.ok(path.endsWith('/status/fetch/'));
      assert.deepEqual(body, { publish_id: 'photo-receipt' });
      assert.equal(
        f.app.db.prepare('SELECT external_id FROM deliveries').get().external_id,
        'photo-receipt',
      );
      return state === 'PUBLISH_COMPLETE'
        ? '{"error":{"code":"ok"},"data":{"status":"PUBLISH_COMPLETE","publicaly_available_post_id":[987654321012345678]}}'
        : { status: state };
    });
    await addPhoto(f, 'first', jpg, 'image/jpeg');
    await addPhoto(f, 'second', webp, 'image/webp');
    f.queue(
      target([
        { type: 'image', mediaId: 'first' },
        { type: 'image', mediaId: 'second' },
      ]),
      '사진 설명',
    );
    await f.app.runDue();
    assert.equal(f.row().status, 'processing');
    f.app.db.prepare("UPDATE deliveries SET status='sending',updated=?").run(Date.now() - 700000);
    await f.app.runDue();
    state = 'PUBLISH_COMPLETE';
    await f.app.reconcileVideo();
    assert.equal(f.row().external_id, '987654321012345678');
    assert.equal(f.row().status, 'sent');
    assert.equal(f.app.db.prepare('SELECT status FROM posts').get().status, 'published');
    assert.equal(await f.app.runDue(), false);
    assert.equal(f.calls.filter((c) => c.path.endsWith('/content/init/')).length, 1);
  },
);
test('verified CDN paths, media count, cover, description, workspace and authorization are validated before upload', async (t) => {
  const f = await start(t, async () => creator);
  const tgt = target([external, external]);
  const check = (post, workspaceId = f.ws, origin = f.origin) =>
    validateSchedule(f.app.db, { workspaceId, targets: [post], text: '' }, origin, f.env);
  assert.equal(check(tgt), null);
  for (const url of [
    'https://unconfigured.example/tiktok/a.jpg',
    'https://photos.example/tiktok-other/a.jpg',
    'http://photos.example/tiktok/a.jpg',
  ])
    assert.match(check(target([external, { type: 'image', url }])), /소유권/);
  assert.match(check(target([external, { type: 'image', mediaId: 'unavailable' }])), /워크스페이스/);
  assert.match(targetIssue(target([external], { ...opts, coverIndex: 1 }), ''), /표지/);
  assert.match(targetIssue(target(Array.from({ length: 36 }, () => external)), ''), /35/);
  assert.equal(targetIssue(tgt, '가'.repeat(4000)), '');
  assert.match(targetIssue(tgt, '가'.repeat(4001)), /4,000/);
  assert.match(check(target([external, external], { ...opts, consent: false })), /동의/);
  assert.match(check(target([external, external], { ...opts, privacyLevel: 'SELF_ONLY' })), /파트너십/);
  assert.match(check(target([external, { type: 'video', mediaId: 'file' }])), /사진/);
  await addPhoto(f, 'png', Buffer.from('bad'), 'image/png');
  assert.match(check(target([external, { type: 'image', mediaId: 'png' }])), /JPEG/);
  await addPhoto(f, 'jpg', Buffer.from('bad'), 'image/jpeg');
  assert.match(
    check(target([external, { type: 'image', mediaId: 'jpg' }]), f.ws, 'http://localhost:4317'),
    /APP_ORIGIN/,
  );
  assert.equal(f.calls.length, 0);
});
test('TikTok rejects unverified URLs explicitly and a lost initialization is never replayed', async (t) => {
  for (const mode of ['reject', 'lost'])
    await t.test(mode, async (t) => {
      const f = await start(t, async (path) =>
        path.endsWith('/creator_info/query/')
          ? creator
          : mode === 'lost'
            ? 'lost'
            : { http: 403, error: { code: 'url_ownership_unverified' } },
      );
      f.queue(target([external], { ...opts, coverIndex: 0 }));
      await f.app.runDue();
      assert.equal(f.row().status, mode === 'lost' ? 'unknown' : 'failed');
      if (mode === 'reject') assert.match(f.row().message, /소유권/);
      assert.equal(await f.app.runDue(), false);
      assert.equal(await f.app.reconcileVideo(), false);
      assert.equal(f.calls.filter((c) => c.path.endsWith('/content/init/')).length, 1);
    });
});
test('completed private photos are marked published without fabricating a public post ID', async (t) => {
  const f = await start(t, async (path) =>
    path.endsWith('/creator_info/query/')
      ? creator
      : path.endsWith('/content/init/')
        ? { publish_id: 'private-receipt' }
        : { status: 'PUBLISH_COMPLETE' },
  );
  f.queue(target([external], { consent: true, privacyLevel: 'SELF_ONLY', postType: 'photo' }));
  await f.app.runDue();
  assert.equal(f.row().status, 'processing');
  f.app.db.prepare('UPDATE deliveries SET updated=0').run();
  await f.app.reconcileVideo();
  assert.equal(f.row().status, 'sent');
  assert.equal(f.row().external_id, null);
  assert.match(f.row().message, /공개 게시물 ID/);
});
test('status reconciliation records a platform rejection or an unrecognized receipt without resubmitting', async (t) => {
  for (const [reason, expected] of [
    ['download', 'failed'],
    ['receipt', 'unknown'],
  ]) {
    await t.test(reason, async (t) => {
      let ready = false;
      const f = await start(t, async (path) => {
        if (path.endsWith('/creator_info/query/')) return creator;
        if (path.endsWith('/content/init/')) return { publish_id: 'photo-trace' };
        if (!ready) return { status: 'PROCESSING_DOWNLOAD' };
        return reason === 'download'
          ? { status: 'FAILED', fail_reason: 'picture_size_check_failed' }
          : { http: 400, error: { code: 'invalid_publish_id' } };
      });
      f.queue(target([external], { ...opts, coverIndex: 0 }));
      await f.app.runDue();
      ready = true;
      f.app.db.prepare('UPDATE deliveries SET updated=0').run();
      await f.app.reconcileVideo();
      assert.equal(f.row().status, expected);
      assert.match(f.row().message, reason === 'download' ? /picture_size_check_failed/ : /추적 번호/);
      assert.equal(await f.app.runDue(), false);
      assert.equal(f.calls.filter((c) => c.path.endsWith('/content/init/')).length, 1);
    });
  }
});
test(
  'an oversized local photo is rejected before TikTok receives a URL',
  { skip: !hasTools },
  async (t) => {
    const f = await start(t, async () => creator);
    await addPhoto(f, 'large', generate('mjpeg', '2000x1200'), 'image/jpeg');
    f.queue(target([{ type: 'image', mediaId: 'large' }], { ...opts, coverIndex: 0 }));
    await f.app.runDue();
    assert.equal(f.row().status, 'failed');
    assert.match(f.row().message, /1080p/);
    assert.equal(f.calls.length, 0);
  },
);
