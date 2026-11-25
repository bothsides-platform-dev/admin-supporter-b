import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createApp } from '../server/app.js';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9WlFCRYAAAAASUVORK5CYII=',
  'base64',
);
async function harness(t) {
  const dir = await mkdtemp(join(tmpdir(), 'workspace-stock-')),
    calls = [],
    downloads = [];
  const env = {
    PEXELS_API_KEY: 'pexels-key-fixture',
    PIXABAY_API_KEY: 'pixabay-key-fixture',
    UNSPLASH_ACCESS_KEY: 'unsplash-key-fixture',
  };
  const app = createApp({
    dataDir: dir,
    env,
    origin: 'http://127.0.0.1:0',
    request: async (raw, opts) => {
      const u = new URL(raw),
        q = u.searchParams.get('query') ?? u.searchParams.get('q');
      calls.push({ u, opts });
      if (u.pathname.endsWith('/download')) {
        if (u.pathname.includes('lost')) throw Error('response lost');
        return Response.json({ url: 'https://images.unsplash.com/unneeded-download' });
      }
      if (u.hostname === 'api.pexels.com') {
        const id = q === 'large' ? 10 : q === 'bad' ? 11 : 1;
        const photo = {
          id,
          alt: '서울',
          url: 'https://www.pexels.com/photo/1/',
          photographer: '민서',
          photographer_url: 'https://www.pexels.com/@min',
          src: {
            medium: 'https://images.pexels.com/small.jpg',
            large2x: 'https://images.pexels.com/' + id + '.png',
          },
        };
        return Response.json({
          photos: [
            photo,
            { ...photo, id: 3, src: { ...photo.src, medium: 'http://127.0.0.1/private' } },
          ],
          total_results: 22,
        });
      }
      if (u.hostname === 'pixabay.com')
        return Response.json({
          hits: [
            {
              id: 2,
              tags: '봄 풍경',
              pageURL: 'https://pixabay.com/photos/2/',
              user: 'Mina',
              user_id: 7,
              previewURL: 'https://cdn.pixabay.com/small.jpg',
              largeImageURL: 'https://pixabay.com/get/2.jpg',
            },
          ],
          totalHits: 1,
        });
      if (u.hostname === 'api.unsplash.com') {
        const id = q === 'lost' ? 'lost' : 'U1';
        return Response.json({
          results: [
            {
              id,
              alt_description: '벽지',
              urls: {
                small: 'https://images.unsplash.com/s?ixid=orig',
                regular: 'https://images.unsplash.com/h?ixid=orig',
              },
              links: {
                html: 'https://unsplash.com/photos/' + id,
                download_location: 'https://api.unsplash.com/photos/' + id + '/download?ixid=trace',
              },
              user: { name: 'Jun', links: { html: 'https://unsplash.com/@jun' } },
            },
          ],
          total: 1,
        });
      }
      throw Error('unexpected upstream');
    },
    stockDownload: async (url) => {
      downloads.push(url);
      await new Promise((r) => setTimeout(r, 10));
      const s = Readable.from([url.includes('11.png') ? Buffer.from('<html>') : png]);
      s.headers = { 'content-length': url.includes('10.png') ? 99e6 : png.byteLength };
      return s;
    },
  });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const url = 'http://127.0.0.1:' + app.server.address().port;
  t.after(async () => {
    app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const client = async (name) => {
    const r = await fetch(url + '/api/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: name + '@test.local', name, password: 'stock-fixture-12345' }),
    });
    const cookie = r.headers.get('set-cookie').split(';')[0];
    return async (path, body, method = body ? 'POST' : 'GET') => {
      const reply = await fetch(url + path, {
        method,
        headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: reply.status, data: await reply.json() };
    };
  };
  const a = await client('one'),
    b = await client('two');
  const search = (provider, query = '서울') => a('/api/stock/search', { provider, query });
  return { a, b, search, app, dir, env, calls, downloads };
}

test('source attribution, licensed caching and workspace tickets protect photo selection and file copies', async (t) => {
  const { a, b, search, dir, app, calls, downloads, env } = await harness(t);
  const p = (await search('pexels')).data;
  assert.equal(p.next, 2);
  assert.equal(p.items.length, 1);
  assert.equal(p.items[0].author, '민서');
  assert.ok(p.items[0].authorUrl.includes('pexels.com/@min'));
  assert.ok(!JSON.stringify(p).includes('pexels-key-fixture'));
  assert.equal(calls[0].opts.headers.Authorization, env.PEXELS_API_KEY);
  const [first] = await Promise.all([search('pixabay'), search('pixabay')]);
  const pb = first.data;
  await search('pixabay');
  assert.equal(calls.filter((c) => c.u.hostname === 'pixabay.com').length, 1);
  assert.equal(calls[1].u.searchParams.get('safesearch'), 'true');
  assert.ok(!JSON.stringify(pb).includes(env.PIXABAY_API_KEY));
  const selection = { requestId: 'pex-save', ticket: p.items[0].ticket };
  assert.equal((await b('/api/stock/save', selection)).status, 403);
  assert.notEqual(
    (await a('/api/stock/save', { requestId: 'raw', image: 'https://127.0.0.1/p' })).status,
    201,
  );
  const all = await Promise.all([
    a('/api/stock/save', selection),
    a('/api/stock/save', selection),
    a('/api/stock/save', { ...selection, requestId: 'second-click' }),
  ]);
  assert.ok(all.every((v) => v.status === 201));
  assert.equal(new Set(all.map((v) => v.data.id)).size, 1);
  const saved = all[0].data;
  assert.deepEqual(await readFile(join(dir, 'media', saved.mediaId)), png);
  assert.equal(downloads.length, 1);
  assert.equal((await a('/api/media')).data.length, 1);
  assert.equal((await b('/api/stock')).data.saved.length, 0);
  assert.equal(
    (await a('/api/stock/save', { requestId: 'pex-save', ticket: pb.items[0].ticket })).status,
    409,
  );
  assert.equal(
    (await a('/api/stock/save', { requestId: 'save-pix', ticket: pb.items[0].ticket })).status,
    201,
  );
  const card = {
    title: '스톡',
    slides: [{ heading: '서울', stock: { id: saved.id, image: 'https://invalid.test/' } }],
  };
  const deck = (await a('/api/carousels', card)).data;
  assert.match(deck.slides[0].stock.image, /^\/api\/media\//);
  assert.ok(!JSON.stringify(deck).includes('invalid.test'));
  assert.equal((await b('/api/carousels', card)).status, 400);
  assert.equal((await a('/api/media/' + saved.mediaId, null, 'DELETE')).status, 409);
  for (const [q, status] of [
    ['bad', 422],
    ['large', 413],
  ]) {
    const found = (await search('pexels', q)).data.items[0];
    assert.equal((await a('/api/stock/save', { requestId: q, ticket: found.ticket })).status, status);
  }
  assert.equal(app.db.prepare('SELECT count(*) n FROM media').get().n, 2);
});

test('Unsplash uses hotlinked originals and exact authorized tracking links, recording distinct placements once', async (t) => {
  const { a, search, dir, calls, downloads, env } = await harness(t);
  const photo = (await search('unsplash')).data.items[0];
  assert.equal(photo.image, 'https://images.unsplash.com/h?ixid=orig');
  assert.match(photo.authorUrl, /utm_source=onair_studio/);
  const operation = { requestId: 'original', ticket: photo.ticket };
  const results = await Promise.all([a('/api/stock/save', operation), a('/api/stock/save', operation)]);
  assert.equal(results[0].data.mediaId, null);
  assert.equal((await a('/api/stock/save', operation)).data.id, results[0].data.id);
  const again = await a('/api/stock/save', { requestId: 'apply-on-slide', savedId: results[0].data.id });
  assert.equal(again.status, 201);
  assert.equal((await a('/api/stock')).data.saved.length, 1);
  assert.equal(downloads.length, 0);
  assert.equal((await a('/api/media')).data.length, 0);
  const tracks = calls.filter((c) => c.u.pathname.endsWith('/download'));
  assert.equal(tracks.length, 2);
  assert.equal(tracks[0].u.search, '?ixid=trace');
  assert.equal(tracks[0].opts.headers.Authorization, 'Client-ID ' + env.UNSPLASH_ACCESS_KEY);
  const deck = (
    await a('/api/carousels', { title: '원본 링크 적용', slides: [{ stock: { id: again.data.id } }] })
  ).data;
  assert.equal(deck.slides[0].stock.image, photo.image);
  assert.equal((await a('/api/stock/' + again.data.id, null, 'DELETE')).status, 200);
  assert.equal((await a('/api/stock')).data.saved.length, 0);
  assert.equal((await a('/api/carousels/' + deck.id)).data.slides[0].stock.author, 'Jun');
  const lost = (await search('unsplash', 'lost')).data.items[0];
  const unknown = { requestId: 'ambiguous', ticket: lost.ticket };
  assert.equal((await a('/api/stock/save', unknown)).status, 502);
  assert.equal((await a('/api/stock/save', unknown)).status, 409);
  assert.equal(calls.filter((c) => c.u.pathname === '/photos/lost/download').length, 1);
});
