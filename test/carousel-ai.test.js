import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { initCarousels } from '../server/carousels.js';
import { initLibrary } from '../server/library.js';
import { carouselAi } from '../server/carousel-ai.js';

const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAACXBIWXMAAAABAAAAAQBPJcTWAAAAEElEQVR4nGP8w4AALAxEcQAz1AEKG5dMywAAAABJRU5ErkJggg==';
const style = {
  name: '저녁 전시',
  background: '#f1eba2',
  foreground: '#162323',
  accent: '#ae6411',
  font: 'serif',
  align: 'center',
  photoPosition: 'bottom',
  format: 'tall',
};
async function setup(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'carousel-ai-'));
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE workspaces(id TEXT PRIMARY KEY);INSERT INTO workspaces VALUES ('one'),('two');");
  initCarousels(db);
  initLibrary(db);
  await mkdir(join(dataDir, 'media'));
  t.after(async () => {
    db.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  for (const [id, ws] of [
    ['ref', 'one'],
    ['private', 'two'],
  ]) {
    const bytes = Buffer.from(png, 'base64');
    db.prepare('INSERT INTO media(id,workspace_id,name,mime,size,created) VALUES(?,?,?,?,?,?)').run(
      id,
      ws,
      id + '.png',
      'image/png',
      bytes.length,
      '2025-01-01',
    );
    await writeFile(join(dataDir, 'media', id), bytes);
  }
  const calls = [];
  const env = {
    AI_IMAGE_MODEL: 'draw',
    AI_VISION_MODEL: 'look',
    AI_IMAGE_BASE_URL: 'https://draw.example/v1',
    AI_IMAGE_API_KEY: 'image-key',
    AI_VISION_BASE_URL: 'https://see.example/v1',
    AI_VISION_API_KEY: 'vision-key',
    AI_API_KEY: 'main-key',
  };
  const ctx = {
    db,
    dataDir,
    workspaceId: 'one',
    env,
    request: async (url, opts) => {
      calls.push({ url, opts });
      return Response.json(
        url.endsWith('/chat/completions')
          ? { choices: [{ message: { content: JSON.stringify(style) } }] }
          : { data: [{ b64_json: png }] },
      );
    },
  };
  return { ctx, calls };
}
test('generation requires model-specific opt-in, validates the reference locally and never sends a foreign asset', async (t) => {
  const { ctx, calls } = await setup(t);
  const body = { prompt: '전시 사진', requestId: 'request', mediaId: 'private' };
  await assert.rejects(carouselAi({ ...ctx, body }, 'slide-image'), { status: 404 });
  await assert.rejects(
    carouselAi({ ...ctx, env: { AI_API_KEY: 'text-only', AI_MODEL: 'text' }, body }, 'slide-image'),
    { status: 503 },
  );
  const info = await carouselAi(
    {
      ...ctx,
      env: {
        AI_IMAGE_BASE_URL: 'https://separate.example/v1',
        AI_IMAGE_MODEL: 'draw',
        AI_API_KEY: 'main',
      },
    },
    'ai-tools',
  );
  assert.equal(info.image.enabled, false);
  assert.equal(calls.length, 0);
  assert.ok(!JSON.stringify(await carouselAi(ctx, 'ai-tools')).includes('key'));
});
test('generates or edits exactly one image, caches completed requests, and stores original PNGs in the workspace', async (t) => {
  const { ctx, calls } = await setup(t);
  const body = { prompt: '창가의 꽃병', requestId: 'generated' };
  const generated = await carouselAi({ ...ctx, body }, 'slide-image');
  assert.equal(calls[0].url, 'https://draw.example/v1/images/generations');
  assert.equal(calls[0].opts.headers.Authorization, 'Bearer image-key');
  assert.equal(calls[0].opts.redirect, 'error');
  assert.deepEqual(JSON.parse(calls[0].opts.body), {
    model: 'draw',
    prompt: body.prompt,
    size: '1024x1024',
    n: 1,
    output_format: 'png',
  });
  assert.deepEqual(await readFile(join(ctx.dataDir, 'media', generated.id)), Buffer.from(png, 'base64'));
  assert.equal((await carouselAi({ ...ctx, body }, 'slide-image')).id, generated.id);
  assert.equal(calls.length, 1);
  await assert.rejects(carouselAi({ ...ctx, body: { ...body, prompt: '다른 입력' } }, 'slide-image'), {
    status: 409,
  });
  const edited = await carouselAi(
    { ...ctx, body: { ...body, mediaId: 'ref', requestId: 'edit' } },
    'slide-image',
  );
  assert.notEqual(edited.id, generated.id);
  assert.equal(calls[1].url, 'https://draw.example/v1/images/edits');
  assert.deepEqual([...calls[1].opts.body.keys()].sort(), [
    'image',
    'model',
    'n',
    'output_format',
    'prompt',
    'size',
  ]);
  assert.deepEqual(
    Buffer.from(await calls[1].opts.body.get('image').arrayBuffer()),
    Buffer.from(png, 'base64'),
  );
  assert.equal(
    ctx.db.prepare('SELECT workspace_id FROM media WHERE id=?').get(edited.id).workspace_id,
    'one',
  );
});
test('vision extracts editable style properties, isolates saved templates, and rejects unusable provider responses', async (t) => {
  const { ctx, calls } = await setup(t);
  const body = { mediaId: 'ref', requestId: 'style' };
  const result = await carouselAi({ ...ctx, body }, 'extract-template');
  assert.equal(calls[0].url, 'https://see.example/v1/chat/completions');
  assert.equal(calls[0].opts.headers.Authorization, 'Bearer vision-key');
  const request = JSON.parse(calls[0].opts.body);
  assert.equal(request.messages[0].content[1].image_url.url, 'data:image/png;base64,' + png);
  assert.equal(result.style.align, 'center');
  assert.equal(result.style.photoPosition, 'bottom');
  assert.equal((await carouselAi(ctx, 'ai-tools')).templates[0].id, result.id);
  assert.deepEqual((await carouselAi({ ...ctx, workspaceId: 'two' }, 'ai-tools')).templates, []);
  const broken = {
    ...ctx,
    body: { ...body, requestId: 'invalid' },
    request: async () => Response.json({ choices: [{ message: { content: '{"background":"red"}' } }] }),
  };
  await assert.rejects(carouselAi(broken, 'extract-template'), { status: 502 });
  const staleURL = {
    ...ctx,
    body: { requestId: 'bad-png', prompt: '테스트' },
    request: async () => Response.json({ data: [{ url: 'https://result.invalid/asset' }] }),
  };
  await assert.rejects(carouselAi(staleURL, 'slide-image'), { status: 502 });
  assert.equal((await carouselAi(ctx, 'ai-tools')).templates.length, 1);
});
