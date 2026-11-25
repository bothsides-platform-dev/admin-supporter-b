import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { metaTargetIssue, publishMeta, resolveMetaReceipt } from '../server/meta.js';
import { metaType } from '../public/post-channels.js';
import { initPosts } from '../server/posts.js';
import { initSocial, runDue, seal } from '../server/social.js';
import { reconcileVideoDelivery } from '../server/video-social.js';
import { initLibrary } from '../server/library.js';

const image = { type: 'image', url: 'https://cdn.example/story.jpg' },
  video = { type: 'video', url: 'https://cdn.example/reel.mp4' };
const account = (channel) => ({ id: 'a', external_id: 'profile', workspace_id: 'ws', channel });
const target = (channel, kind, media) => ({
  channel,
  accountId: 'a',
  media,
  ...(kind ? { options: { postType: kind } } : {}),
});
function recording(respond) {
  const calls = [];
  return {
    calls,
    request: async (raw, opts) => {
      const url = new URL(raw),
        fields = Object.fromEntries(opts.body || []);
      calls.push({ url, fields, opts });
      const result = await respond(url, fields, opts);
      return result instanceof Response ? result : Response.json(result);
    },
  };
}
test('Instagram makes story containers without captions and retains implicit reels, feed sharing, carousel and legacy feed behavior', async () => {
  for (const [kind, media, expected] of [
    ['story', [image], 'STORIES'],
    ['story', [video], 'STORIES'],
    ['reel', [video], 'REELS'],
    ['feed', [video], 'REELS'],
    [null, [video], 'REELS'],
    [null, [image], undefined],
    [null, [image, video], 'CAROUSEL'],
  ]) {
    const api = recording((u) =>
      u.pathname.endsWith('/media')
        ? { id: 'container' }
        : u.pathname.endsWith('/media_publish')
          ? { id: 'published' }
          : { status_code: 'FINISHED' },
    );
    assert.equal(
      await publishMeta(api, account('instagram'), 'token', target('instagram', kind, media), '본문'),
      'published',
    );
    const containers = api.calls.filter((c) => c.url.pathname.endsWith('/media')),
      last = containers.at(-1);
    assert.equal(last.fields.media_type, expected);
    assert.equal(last.fields.caption, kind === 'story' ? undefined : '본문');
    assert.equal(
      last.fields.share_to_feed,
      kind === 'feed' ? 'true' : kind === 'reel' ? 'false' : undefined,
    );
    if (media.length === 2) {
      assert.equal(containers[0].fields.is_carousel_item, 'true');
      assert.equal(containers[1].fields.media_type, 'VIDEO');
    }
    assert.equal(api.calls.filter((c) => c.url.pathname.endsWith('/media_publish')).length, 1);
    assert.equal(api.calls.at(-1).fields.creation_id, 'container');
  }
});
test('Facebook stages an unpublished photo or hosted video before the story/reel; a reel is confirmed only by published status', async () => {
  for (const [kind, medium] of [
    ['story', image],
    ['story', video],
    ['reel', video],
  ]) {
    const api = recording((url, f) => {
      if (url.pathname.endsWith('/photos')) return { id: 'fresh-photo' };
      if (url.pathname.endsWith('/photo_stories')) return { success: true, post_id: 'story-id' };
      if (f.upload_phase === 'start')
        return {
          video_id: 'uploaded-video',
          upload_url: 'https://rupload.facebook.com/video-upload/v26.0/uploaded-video',
        };
      if (url.hostname === 'rupload.facebook.com') return { success: true };
      if (f.upload_phase === 'finish')
        return kind === 'story' ? { success: true, post_id: 'story-id' } : { success: true };
      return {
        status: {
          video_status: 'ready',
          publishing_phase: { status: 'complete', publish_status: 'published' },
        },
      };
    });
    assert.equal(
      await publishMeta(
        api,
        account('facebook'),
        'page-token',
        target('facebook', kind, [medium]),
        '설명',
      ),
      kind === 'story' ? 'story-id' : 'uploaded-video',
    );
    if (medium === image) {
      assert.deepEqual(api.calls[0].fields, { url: image.url, published: 'false' });
      assert.deepEqual(api.calls[1].fields, { photo_id: 'fresh-photo' });
    } else {
      const [start, upload, finish] = api.calls;
      assert.ok(start.url.pathname.endsWith(kind === 'story' ? '/video_stories' : '/video_reels'));
      assert.deepEqual(upload.opts.headers, { Authorization: 'OAuth page-token', file_url: video.url });
      assert.equal(finish.fields.video_state, kind === 'reel' ? 'PUBLISHED' : undefined);
      assert.equal(finish.fields.description, kind === 'reel' ? '설명' : undefined);
    }
  }
  const malicious = recording(() => ({
    video_id: 'one',
    upload_url: 'https://elsewhere.example/video-upload/one',
  }));
  await assert.rejects(
    publishMeta(malicious, account('facebook'), 'token', target('facebook', 'reel', [video]), ''),
    { status: 409 },
  );
  assert.equal(malicious.calls.length, 1);
});
test('lost final response produces a durable receipt, recovers across a worker restart, and never publishes the story twice', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec("CREATE TABLE workspaces(id TEXT PRIMARY KEY);INSERT INTO workspaces VALUES('ws');");
  initSocial(db);
  initPosts(db);
  initLibrary(db);
  const key = randomBytes(32);
  db.prepare('INSERT INTO social_accounts VALUES(?,?,?,?,?,?)').run(
    'a',
    'ws',
    'facebook',
    'profile',
    '페이지',
    seal({ access: 'page-token' }, key),
  );
  db.prepare(
    "INSERT INTO media(id,workspace_id,name,mime,size,created) VALUES('photo','ws','표지.jpg','image/jpeg',128,'2026-01-01')",
  ).run();
  const targets = [target('facebook', 'story', [{ type: 'image', mediaId: 'photo' }])];
  db.prepare(
    "INSERT INTO posts(id,workspace_id,title,text,targets,status,scheduled_at,created_at,updated_at) VALUES('post','ws','','본문',?,'scheduled',?,?,?)",
  ).run(JSON.stringify(targets), '2025-01-01', '2025-01-01', '2025-01-01');
  const api = recording((u, f) => {
    if (u.pathname.endsWith('/photos')) {
      assert.match(f.url, /https:\/\/publish.example\/publish-media\/photo\?.*sig=/);
      return { id: 'staged' };
    }
    if (u.pathname.endsWith('/photo_stories')) {
      assert.match(
        db.prepare('SELECT external_id FROM deliveries').get().external_id,
        /^meta:story:staged:/,
      );
      throw Error('response lost');
    }
    if (u.pathname.endsWith('/stories'))
      return { data: [{ post_id: 'actual-post-id', media_id: 'staged', status: 'PUBLISHED' }] };
    throw Error('Unexpected Meta endpoint');
  });
  const ctx = { ...api, db, key, origin: 'https://publish.example', env: {} };
  assert.equal(await runDue(ctx), true);
  assert.equal(db.prepare('SELECT status FROM deliveries').get().status, 'processing');
  db.prepare("UPDATE deliveries SET status='sending',updated=?").run(Date.now() - 700000);
  await runDue(ctx);
  assert.equal(await reconcileVideoDelivery(ctx, async () => 'page-token'), true);
  assert.deepEqual(
    { ...db.prepare('SELECT status,external_id FROM deliveries').get() },
    { status: 'sent', external_id: 'actual-post-id' },
  );
  assert.equal(db.prepare('SELECT status FROM posts').get().status, 'published');
  assert.equal(await runDue(ctx), false);
  assert.equal(api.calls.filter((c) => c.url.pathname.endsWith('/photo_stories')).length, 1);
});
test('confirmed IG container does not claim a media ID, and an incomplete reel remains pending', async () => {
  const recent = Date.now(),
    acct = account('facebook');
  const progress = recording(() => ({
    status: {
      video_status: 'ready',
      publishing_phase: { status: 'in_progress', publish_status: 'published' },
    },
  }));
  assert.equal(
    (await resolveMetaReceipt(progress, acct, 'token', 'meta:reel:aa:' + recent)).status,
    'processing',
  );
  assert.equal(
    (await resolveMetaReceipt(progress, acct, 'token', 'meta:reel:aa:' + (recent - 90000000))).status,
    'unknown',
  );
  const ig = await resolveMetaReceipt(
    recording(() => ({ status_code: 'PUBLISHED' })),
    account('instagram'),
    'token',
    'meta:instagram:container:' + recent,
  );
  assert.equal(ig.status, 'sent');
  assert.equal(ig.id, null);
  assert.equal(
    (
      await resolveMetaReceipt(
        recording(() => ({ status_code: 'ERROR' })),
        account('instagram'),
        'token',
        'meta:instagram:container:' + recent,
      )
    ).status,
    'failed',
  );
});
test('media combinations, known MIME/size constraints and legacy defaults are validated', () => {
  assert.match(metaTargetIssue(target('facebook', 'story', [image, image])), /한 개/);
  assert.match(metaTargetIssue(target('instagram', 'reel', [image])), /동영상/);
  assert.match(
    metaTargetIssue(target('instagram', 'story', [{ ...image, mime: 'image/png', size: 120 }])),
    /JPEG/,
  );
  assert.match(
    metaTargetIssue(target('facebook', 'story', [{ ...image, mime: 'image/jpeg', size: 10000001 }])),
    /10MB/,
  );
  assert.equal(metaType(target('instagram', null, [video])), 'reel');
  assert.equal(metaType(target('facebook', null, [video])), 'feed');
});
test(
  'a horizontal workspace upload is rejected before any Facebook reel transfer',
  {
    skip: ['ffmpeg', 'ffprobe'].some(
      (bin) => spawnSync(bin, ['-version'], { stdio: 'ignore' }).status !== 0,
    ),
  },
  async (t) => {
    const dataDir = await mkdtemp(join(tmpdir(), 'meta-reels-'));
    t.after(() => rm(dataDir, { recursive: true, force: true }));
    await mkdir(join(dataDir, 'media'));
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=blue:s=640x360:r=24',
      '-t',
      '3',
      '-c:v',
      'libx264',
      '-f',
      'mp4',
      join(dataDir, 'media', 'asset'),
    ]);
    const api = recording(() => {
      throw Error('no request expected');
    });
    await assert.rejects(
      publishMeta(
        { ...api, dataDir },
        account('facebook'),
        'token',
        target('facebook', 'reel', [{ ...video, mediaId: 'asset' }]),
        '',
      ),
      /9:16/,
    );
    assert.equal(api.calls.length, 0);
  },
);
