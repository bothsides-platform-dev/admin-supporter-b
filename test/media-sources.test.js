import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.js';

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'media-sources-'));
  const app = createApp({
    dataDir: dir,
    origin: 'http://127.0.0.1:0',
    env: { PEXELS_API_KEY: 'fixture' },
    request: async () => {
      throw Error('No external request is expected');
    },
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  t.after(async () => {
    app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    app.close();
    await rm(dir, { force: true, recursive: true });
  });
  const reg = await fetch(origin + '/api/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'sources', email: 'sources@media.test', password: 'media source test' }),
  });
  const cookie = reg.headers.get('set-cookie').split(';')[0];
  const ws = (await (await fetch(origin + '/api/session', { headers: { cookie } })).json()).workspaces[0].id;
  const call = async (path, body, method = body ? 'POST' : 'GET') => {
    const res = await fetch(origin + path, {
      method,
      headers: { cookie, 'x-workspace-id': ws, 'content-type': 'application/json' },
      ...(body && { body: JSON.stringify(body) }),
    });
    return { status: res.status, data: await res.json() };
  };
  const media = (id, name) =>
    app.db
      .prepare("INSERT INTO media(id,workspace_id,name,mime,size,created) VALUES(?,?,?,'image/png',10,'2026-11-25')")
      .run(id, ws, name);
  media('stock-photo', 'pexels-1.png');
  media('ai-photo', 'AI 카드 이미지 - 꽃.png');
  media('own-photo', '직접 올린 사진.png');
  app.db
    .prepare('INSERT INTO stock_assets(id,workspace_id,provider,remote,details,media_id,listed) VALUES(?,?,?,?,?,?,1)')
    .run(
      'asset',
      ws,
      'pexels',
      '1',
      JSON.stringify({ provider: 'pexels', remote: '1', title: '꽃', author: '작가', authorUrl: '', source: '', thumb: '' }),
      'stock-photo',
    );
  app.db
    .prepare("INSERT INTO carousel_ai_requests VALUES(?,?,?,?,'2026-11-25')")
    .run(ws, 'ai-request', 'fingerprint', JSON.stringify({ id: 'ai-photo', mime: 'image/png', name: 'AI 카드 이미지 - 꽃.png' }));
  const sources = async (stock, ai) => {
    const current = (await call('/api/personas')).data.settings;
    const saved = await call(
      '/api/personas/settings',
      { version: current.version, terms: [], locales: [], sources: { stock, ai } },
      'PUT',
    );
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
  };
  return { call, sources };
}

const stockDeck = (slides) => ({
  title: '카드',
  design: {},
  slides: slides.map((stock) => ({ heading: '장', body: '', ...(stock && { stock: { id: stock } }) })),
});

test('turned-off free images are hidden and cannot be added, while placed photos stay', async (t) => {
  const { call, sources } = await setup(t);
  assert.equal((await call('/api/stock')).data.blocked, false);
  const deck = await call('/api/carousels', { ...stockDeck(['asset', null]), requestId: 'deck-1' });
  assert.equal(deck.status, 201, JSON.stringify(deck.data));

  await sources(false, true);
  assert.equal((await call('/api/stock')).data.blocked, true);
  const search = await call('/api/stock/search', { provider: 'pexels', query: '꽃' });
  assert.equal(search.status, 403);
  assert.match(search.data.error, /브랜드 규칙에서 끈 출처예요/);
  assert.equal((await call('/api/stock/save', { requestId: 'r', savedId: 'asset' })).status, 403);
  // The saved deck keeps its photo; a new deck or a newly added card photo is refused.
  const kept = await call(
    '/api/carousels/' + deck.data.id,
    { ...stockDeck(['asset', null]), title: '수정', revision: 1 },
    'PUT',
  );
  assert.equal(kept.status, 200, JSON.stringify(kept.data));
  assert.equal((await call('/api/carousels', stockDeck(['asset']))).status, 403);
  // A create retried with its request ID returns the deck saved before the source was turned off.
  const retried = await call('/api/carousels', { ...stockDeck(['asset', null]), requestId: 'deck-1' });
  assert.equal(retried.status, 201, JSON.stringify(retried.data));
  assert.equal(retried.data.id, deck.data.id);
  const added = await call('/api/carousels', stockDeck([null]));
  assert.equal(
    (await call('/api/carousels/' + added.data.id, { ...stockDeck(['asset']), revision: 1 }, 'PUT')).status,
    403,
  );
  // Scene videos: the stock image is flagged in the picker and cannot be added.
  const scenes = (await call('/api/videos/scenes')).data.images;
  assert.deepEqual(
    Object.fromEntries(scenes.map((i) => [i.id, i.blocked])),
    { 'stock-photo': true, 'ai-photo': false, 'own-photo': false },
  );
  const project = { title: '영상', voice: 'none', requestId: 'p1', scenes: [{ imageId: 'stock-photo', text: '' }] };
  assert.equal((await call('/api/videos/scenes', project)).status, 403);
  assert.equal(
    (await call('/api/videos/scenes', { ...project, requestId: 'p2', scenes: [{ imageId: 'own-photo', text: '' }] })).status,
    201,
  );
});

test('turned-off AI images cannot be generated or added, and are hidden from the card picker', async (t) => {
  const { call, sources } = await setup(t);
  const project = await call('/api/videos/scenes', {
    title: '영상',
    voice: 'none',
    requestId: 'p1',
    scenes: [{ imageId: 'ai-photo', text: '' }],
  });
  assert.equal(project.status, 201);
  await sources(true, false);
  const tools = (await call('/api/carousels/ai-tools')).data;
  assert.deepEqual(tools.sources, { stock: true, ai: false });
  assert.deepEqual(tools.blockedMedia, ['ai-photo']);
  const generated = await call('/api/carousels/slide-image', { prompt: '꽃', requestId: 'img' });
  assert.equal(generated.status, 403);
  // The saved project keeps the AI image; a new project cannot add it.
  const saved = (await call('/api/videos/scenes/' + project.data.id)).data;
  const update = await call(
    '/api/videos/scenes/' + project.data.id,
    { title: '새 제목', voice: 'none', scenes: saved.scenes, version: saved.version },
    'PUT',
  );
  assert.equal(update.status, 200, JSON.stringify(update.data));
  assert.equal(
    (await call('/api/videos/scenes', { title: '둘째', voice: 'none', requestId: 'p2', scenes: [{ imageId: 'ai-photo' }] }))
      .status,
    403,
  );
  assert.equal((await call('/api/personas/settings', { version: 1, terms: [], locales: [], sources: { stock: 'yes' } }, 'PUT')).status, 400);
});

test('brand rules can be read from another workspace the person edits, but not from others', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'rule-import-'));
  const app = createApp({
    dataDir: dir,
    origin: 'http://127.0.0.1:0',
    env: {},
    request: async () => {
      throw Error('No external request is expected');
    },
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  t.after(async () => {
    app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    app.close();
    await rm(dir, { force: true, recursive: true });
  });
  const reg = await fetch(origin + '/api/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'importer', email: 'import@rules.test', password: 'rule import test' }),
  });
  const cookie = reg.headers.get('set-cookie').split(';')[0];
  const session = await (await fetch(origin + '/api/session', { headers: { cookie } })).json();
  const [ws, user] = [session.workspaces[0].id, session.user.id];
  for (const [id, role] of [
    ['second', 'admin'],
    ['viewer', 'client'],
    ['foreign', null],
  ]) {
    app.db.prepare('INSERT INTO workspaces VALUES(?,?)').run(id, id);
    if (role) app.db.prepare('INSERT INTO members VALUES(?,?,?)').run(id, user, role);
    app.db
      .prepare("INSERT INTO voice_settings(workspace_id,locales,terms,version,rules) VALUES(?,'[]',?,3,?)")
      .run(id, JSON.stringify(['최저가']), JSON.stringify({ phrases: [{ text: '광고', at: 'every', languages: [] }] }));
  }
  app.db.prepare("UPDATE voice_settings SET locales=? WHERE workspace_id='second'").run(
    JSON.stringify([{ language: '영어', voice: 'Use we', cta: 'Join us' }]),
  );
  const read = (from) =>
    fetch(origin + '/api/personas/import?workspace=' + from, { headers: { cookie, 'x-workspace-id': ws } });
  const second = await read('second');
  assert.equal(second.status, 200);
  const rules = await second.json();
  assert.deepEqual(rules.terms, ['최저가']);
  assert.deepEqual(rules.phrases, [{ text: '광고', at: 'every', languages: [] }]);
  assert.equal(rules.version, undefined);
  // Per-language tone and CTA stay with each workspace.
  assert.equal(rules.locales, undefined);
  // A REST key has no person to check, so it cannot read another workspace.
  const key = await (
    await fetch(origin + '/api/keys', {
      method: 'POST',
      headers: { cookie, 'x-workspace-id': ws, 'content-type': 'application/json' },
      body: JSON.stringify({ name: '자동화' }),
    })
  ).json();
  const byKey = await fetch(origin + '/api/personas/import?workspace=second', {
    headers: { authorization: 'Bearer ' + key.token },
  });
  assert.equal(byKey.status, 403);
  assert.equal((await read('viewer')).status, 404);
  assert.equal((await read('foreign')).status, 404);
  // Reading does not change the current workspace.
  const own = await (await fetch(origin + '/api/personas', { headers: { cookie, 'x-workspace-id': ws } })).json();
  assert.deepEqual(own.settings.terms, []);
});
