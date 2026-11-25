import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, rm, writeFile, stat, truncate } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { initLibrary } from '../server/library.js';
import {
  videoExchange,
  videoOptions,
  videoProfile,
  publishVideo,
  validateVideoTarget,
  reconcileVideoDelivery,
} from '../server/video-social.js';

const exec = promisify(execFile);
const hasFfmpeg = ['ffmpeg', 'ffprobe'].every(
  (binary) => spawnSync(binary, ['-version'], { stdio: 'ignore' }).status === 0,
);
const json = (res, data, status = 200) => {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
};
const read = async (req) => {
  const parts = [];
  for await (const chunk of req) parts.push(chunk);
  return Buffer.concat(parts);
};
const tt = (res, data) => json(res, { error: { code: 'ok' }, data });

async function fixture(t, handler) {
  const errors = [];
  const server = createServer(async (req, res) => {
    try {
      await handler(new URL(req.url, 'http://local.test'), req, res);
    } catch (err) {
      errors.push(err);
      res.writeHead(500).end();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const root = 'http://127.0.0.1:' + server.address().port;
  const dataDir = await mkdtemp(join(tmpdir(), 'video-provider-'));
  await mkdir(join(dataDir, 'media'));
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE workspaces(id TEXT PRIMARY KEY); INSERT INTO workspaces VALUES('one'),('two');
    CREATE TABLE social_accounts(id TEXT PRIMARY KEY, workspace_id TEXT, channel TEXT);
    CREATE TABLE posts(id TEXT PRIMARY KEY,workspace_id TEXT,targets TEXT,status TEXT,version INTEGER DEFAULT 1,updated_at TEXT);
    CREATE TABLE deliveries(post_id TEXT,account_id TEXT,status TEXT,external_id TEXT,message TEXT,updated INTEGER,PRIMARY KEY(post_id,account_id));`);
  initLibrary(db);
  t.after(async () => {
    db.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await rm(dataDir, { force: true, recursive: true });
    assert.deepEqual(errors, []);
  });
  return {
    db,
    dataDir,
    env: {
      YOUTUBE_CLIENT_ID: 'yt-app',
      YOUTUBE_CLIENT_SECRET: 'yt-fixture',
      TIKTOK_CLIENT_ID: 'tt-app',
      TIKTOK_CLIENT_SECRET: 'tt-fixture',
    },
    request: (url, options) => {
      const endpoint = new URL(url);
      return fetch(root + '/' + endpoint.host + endpoint.pathname + endpoint.search, options);
    },
  };
}
async function insertMedia(ctx) {
  const row = await stat(join(ctx.dataDir, 'media', 'file'));
  ctx.db
    .prepare(
      "INSERT INTO media(id,workspace_id,name,mime,size,created) VALUES('file','one','영상.mp4','video/mp4',?,'2026-11-25')",
    )
    .run(row.size);
}
const media = [{ type: 'video', mediaId: 'file' }];
const ytTarget = {
  channel: 'youtube',
  media,
  options: {
    title: '테스트',
    madeForKids: false,
    privacyStatus: 'private',
    containsSyntheticMedia: true,
  },
};
const ttTarget = {
  channel: 'tiktok',
  media,
  options: { consent: true, privacyLevel: 'SELF_ONLY', disableComment: false, disableDuet: false },
};
const creator = {
  creator_nickname: '테스트 계정',
  privacy_level_options: ['SELF_ONLY'],
  max_video_post_duration_sec: 10,
  comment_disabled: true,
  duet_disabled: false,
  stitch_disabled: false,
};

test('Google and TikTok use their official token and profile schemas', async (t) => {
  const ctx = await fixture(t, async (url, req, res) => {
    if (url.pathname.endsWith('/token') || url.pathname.endsWith('/token/')) {
      const fields = new URLSearchParams(String(await read(req)));
      const ttProvider = url.pathname.includes('tiktok');
      assert.equal(
        fields.get(ttProvider ? 'client_key' : 'client_id'),
        ttProvider ? 'tt-app' : 'yt-app',
      );
      assert.equal(fields.get('grant_type'), 'refresh_token');
      assert.equal(fields.get('refresh_token'), 'old');
      return json(res, { access_token: 'fresh', refresh_token: 'rotated' });
    }
    assert.equal(req.headers.authorization, 'Bearer fresh');
    if (url.pathname.endsWith('/channels')) {
      assert.equal(url.searchParams.get('mine'), 'true');
      return json(res, { items: [{ id: 'channel-id', snippet: { title: '영상 채널' } }] });
    }
    if (url.pathname.endsWith('/user/info/'))
      return tt(res, { user: { open_id: 'creator-id', display_name: '영상 계정' } });
    if (url.pathname.endsWith('/creator_info/query/')) return tt(res, creator);
    assert.fail('unexpected provider URL');
  });
  for (const provider of ['youtube', 'tiktok']) {
    const result = await videoExchange(ctx, provider, {
      grant_type: 'refresh_token',
      refresh_token: 'old',
    });
    assert.equal(result.refresh_token, 'rotated');
  }
  assert.deepEqual(await videoProfile(ctx, 'youtube', 'fresh'), { id: 'channel-id', name: '영상 채널' });
  assert.deepEqual(await videoProfile(ctx, 'tiktok', 'fresh'), { id: 'creator-id', name: '영상 계정' });
  assert.deepEqual((await videoOptions(ctx, { channel: 'tiktok' }, 'fresh')).privacyLevels, [
    'SELF_ONLY',
  ]);
});

test('YouTube resumes from acknowledged bytes in the same upload session', async (t) => {
  const bytes = Buffer.from('fixture video bytes'),
    ranges = [];
  let sessionCount = 0;
  const ctx = await fixture(t, async (url, req, res) => {
    assert.equal(req.headers.authorization, 'Bearer access');
    if (url.pathname.endsWith('/v3/videos')) {
      sessionCount++;
      const meta = JSON.parse(String(await read(req)));
      assert.equal(meta.snippet.title, '테스트');
      assert.equal(meta.status.privacyStatus, 'private');
      assert.equal(meta.status.containsSyntheticMedia, true);
      assert.equal(Number(req.headers['x-upload-content-length']), bytes.length);
      return res.writeHead(200, { Location: 'https://www.googleapis.com/upload/session/abc' }).end();
    }
    assert.equal(url.pathname, '/www.googleapis.com/upload/session/abc');
    const range = req.headers['content-range'];
    ranges.push(range);
    const body = await read(req);
    if (ranges.length === 1) {
      assert.deepEqual(body, bytes);
      return res.writeHead(503).end();
    }
    if (ranges.length === 2) {
      assert.equal(body.length, 0);
      return res.writeHead(308, { Range: 'bytes=0-4' }).end();
    }
    assert.deepEqual(body, bytes.subarray(5));
    return json(res, { id: 'video-1' }, 201);
  });
  await writeFile(join(ctx.dataDir, 'media', 'file'), bytes);
  await insertMedia(ctx);
  assert.match(validateVideoTarget(ctx.db, 'two', ytTarget, ''), /워크스페이스/);
  assert.match(validateVideoTarget(ctx.db, 'one', { ...ytTarget, options: {} }, ''), /제목/);
  const output = await publishVideo(
    ctx,
    { workspace_id: 'one', channel: 'youtube' },
    'access',
    ytTarget,
    '본문',
  );
  assert.equal(output, 'video-1');
  assert.equal(sessionCount, 1);
  assert.deepEqual(ranges, ['bytes 0-18/19', 'bytes */19', 'bytes 5-18/19']);
});

test(
  'TikTok streams chunks, keeps receipts pending through processing, and preserves large final IDs',
  { skip: !hasFfmpeg },
  async (t) => {
    const chunk = 8 * 1024 ** 2,
      total = 2 * chunk + 137;
    let state = 'PROCESSING_UPLOAD',
      initCount = 0,
      transferred = 0;
    const ctx = await fixture(t, async (url, req, res) => {
      if (url.pathname.endsWith('/creator_info/query/')) return tt(res, creator);
      if (url.pathname.endsWith('/video/init/')) {
        initCount++;
        const data = JSON.parse(String(await read(req)));
        assert.deepEqual(data.source_info, {
          source: 'FILE_UPLOAD',
          video_size: total,
          chunk_size: chunk,
          total_chunk_count: 2,
        });
        assert.equal(data.post_info.disable_comment, true);
        assert.equal(data.post_info.disable_duet, false);
        assert.equal(data.post_info.disable_stitch, true);
        return tt(res, {
          upload_url: 'https://upload.us.tiktokapis.com/video/?upload_token=fake',
          publish_id: 'receipt-1',
        });
      }
      if (url.pathname.startsWith('/upload.us.tiktokapis.com')) {
        assert.equal(req.headers.authorization, undefined);
        assert.equal(
          ctx.db.prepare("SELECT external_id FROM deliveries WHERE post_id='post'").get().external_id,
          'receipt-1',
        );
        const length = (await read(req)).length;
        assert.equal(
          req.headers['content-range'],
          'bytes ' + transferred + '-' + (transferred + length - 1) + '/' + total,
        );
        transferred += length;
        return res.writeHead(transferred === total ? 201 : 206).end();
      }
      if (url.pathname.endsWith('/status/fetch/')) {
        assert.deepEqual(JSON.parse(String(await read(req))), { publish_id: 'receipt-1' });
        if (state === 'PUBLISH_COMPLETE')
          return res
            .writeHead(200, { 'Content-Type': 'application/json' })
            .end(
              '{"data":{"status":"PUBLISH_COMPLETE","publicaly_available_post_id":[987654321012345678]},"error":{"code":"ok"}}',
            );
        return tt(res, { status: state });
      }
      assert.fail('unexpected TikTok endpoint');
    });
    const path = join(ctx.dataDir, 'media', 'file');
    await exec('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=blue:s=96x64',
      '-t',
      '1',
      '-c:v',
      'libx264',
      '-f',
      'mp4',
      path,
    ]);
    await truncate(path, total);
    await insertMedia(ctx);
    ctx.postId = 'post';
    ctx.db.exec(`INSERT INTO social_accounts VALUES ('acc','one','tiktok');
    INSERT INTO posts(id,workspace_id,targets,status) VALUES('post','one','[{"accountId":"acc"}]','publishing');
    INSERT INTO deliveries VALUES ('post','acc','sending',NULL,NULL,0);`);
    const account = { id: 'acc', workspace_id: 'one', channel: 'tiktok' };
    assert.match(
      validateVideoTarget(
        ctx.db,
        'one',
        { ...ttTarget, options: { ...ttTarget.options, consent: false } },
        '',
      ),
      /동의/,
    );
    const restricted = {
      ...ttTarget,
      options: { ...ttTarget.options, privacyLevel: 'PUBLIC_TO_EVERYONE' },
    };
    await assert.rejects(publishVideo(ctx, account, 'access', restricted, '설명'), { status: 409 });
    assert.equal(initCount, 0);
    await assert.rejects(publishVideo(ctx, account, 'access', ttTarget, '설명'), {
      pendingVideo: true,
      receipt: 'receipt-1',
    });
    assert.equal(transferred, total);
    assert.equal(initCount, 1);
    ctx.db.exec("UPDATE deliveries SET status='processing',updated=0");
    assert.equal(await reconcileVideoDelivery(ctx, async () => 'access'), true);
    assert.equal(ctx.db.prepare('SELECT status FROM posts').get().status, 'publishing');
    state = 'PUBLISH_COMPLETE';
    ctx.db.exec('UPDATE deliveries SET updated=0');
    await reconcileVideoDelivery(ctx, async () => 'access');
    assert.equal(
      ctx.db.prepare('SELECT external_id FROM deliveries').get().external_id,
      '987654321012345678',
    );
    assert.equal(ctx.db.prepare('SELECT status FROM posts').get().status, 'published');
    assert.equal(initCount, 1);
  },
);
