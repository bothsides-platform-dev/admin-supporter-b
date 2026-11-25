import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { handleCarousels, initCarousels, textToSlides } from '../server/carousels.js';
import { packPdf, packZip } from '../public/carousels.js';
import { initLibrary } from '../server/library.js';
import { initPersonas } from '../server/personas.js';

function app(t) {
  const db = new DatabaseSync(':memory:');
  db.exec(
    "CREATE TABLE workspaces(id TEXT PRIMARY KEY); INSERT INTO workspaces VALUES ('alpha'),('beta');",
  );
  initCarousels(db);
  initLibrary(db);
  initPersonas(db);
  t.after(() => db.close());
  return async (method, suffix, body, opts = {}) => {
    let response;
    await handleCarousels({
      db,
      method,
      workspaceId: 'alpha',
      pathname: '/api/carousels' + suffix,
      body,
      ...opts,
      send(status, data) {
        response = { status, data };
      },
    });
    return response;
  };
}
const one = { title: '기획안', slides: [{ heading: '우리의 기록', body: '본문' }] };

test('editing, reopening and deleting follow workspace and revision boundaries', async (t) => {
  const call = app(t);
  const { status, data } = await call('POST', '', one);
  assert.equal(status, 201);
  const path = '/' + data.id;
  assert.equal((await call('GET', '', {}, { workspaceId: 'beta' })).data.length, 0);
  assert.equal(
    (await call('PUT', path, { ...data, title: '수정' }, { workspaceId: 'beta' })).status,
    404,
  );
  const changed = {
    ...data,
    slides: [one.slides[0], { heading: '두 번째' }],
    design: { ...data.design, accent: '#996633' },
  };
  assert.equal((await call('PUT', path, changed)).data.revision, 2);
  assert.equal((await call('PUT', path, data)).status, 409);
  assert.equal((await call('DELETE', path, { revision: 1 })).status, 409);
  assert.equal((await call('GET', path)).data.design.accent, '#996633');
  assert.equal((await call('GET', '')).data[0].slideCount, 2);
  assert.equal((await call('DELETE', path, { revision: 2 })).status, 200);
  assert.equal((await call('GET', path)).status, 404);
});

test('slide validation rejects remote image URIs, invalid colors and missing or excessive slides', async (t) => {
  const call = app(t);
  for (const invalid of [
    { ...one, slides: [] },
    { ...one, slides: Array(21).fill({}) },
    { ...one, slides: [{ image: 'https://example.org/private' }] },
    { ...one, design: { accent: 'no' } },
    { ...one, title: ' ' },
    { ...one, slides: [{ body: '가'.repeat(641) }] },
  ])
    assert.equal((await call('POST', '', invalid)).status, 400);
  assert.equal((await call('GET', '')).data.length, 0);
});

test('paragraphs create editable headings and bodies, including overflow and unicode', async (t) => {
  const call = app(t);
  const source = '계절 소식\n이번 주의 일입니다.\n\n다음 계획. 준비합니다.';
  const draft = (await call('POST', '/generate', { mode: 'text', source })).data;
  assert.equal(draft.slides[0].heading, '계절 소식');
  assert.equal(draft.slides[1].body, '준비합니다.');
  assert.equal((await call('GET', '')).data.length, 0);
  const long = '🐿️'.repeat(230);
  assert.equal(
    textToSlides(long)
      .map((s) => s.heading + s.body)
      .join(''),
    long,
  );
  assert.equal(
    (await call('POST', '/generate', { mode: 'text', source: Array(21).fill('한 장').join('\n\n') }))
      .status,
    400,
  );
  assert.equal((await call('POST', '', draft)).status, 201);
});

test('AI generation honours provider errors and validates generated decks', async (t) => {
  const call = app(t),
    body = { mode: 'ai', source: '주간 시장 소식' };
  assert.equal((await call('POST', '/generate', body)).status, 503);
  assert.equal((await call('POST', '/generate', body, { generate: () => 'invalid' })).status, 502);
  const result = await call('POST', '/generate', body, {
    generate: (prompt) => {
      assert.ok(prompt.includes(body.source));
      return JSON.stringify(one);
    },
  });
  assert.equal(result.data.slides[0].heading, one.slides[0].heading);
});

test('PNG ZIP directory references unmodified page bytes in order with valid checksums', async () => {
  const bytes = new TextEncoder().encode('123456789');
  const blob = packZip([
    { name: 'slide-01.png', bytes },
    { name: 'slide-02.png', bytes },
  ]);
  const archive = Buffer.from(await blob.arrayBuffer()),
    end = archive.length - 22;
  assert.equal(archive.readUInt32LE(end), 0x06054b50);
  assert.equal(archive.readUInt16LE(end + 10), 2);
  let central = archive.readUInt32LE(end + 16);
  for (const name of ['slide-01.png', 'slide-02.png']) {
    assert.equal(archive.readUInt32LE(central), 0x02014b50);
    const local = archive.readUInt32LE(central + 42);
    assert.equal(archive.readUInt32LE(local), 0x04034b50);
    assert.equal(archive.readUInt32LE(local + 14), 0xcbf43926);
    assert.equal(archive.toString('utf8', local + 30, local + 30 + name.length), name);
    const start = local + 30 + name.length;
    assert.deepEqual(archive.subarray(start, start + bytes.length), Buffer.from(bytes));
    central += 46 + name.length;
  }
  assert.equal(central, end);
});

test('PDF cross-reference table and page resources point to each embedded JPEG', async () => {
  const bytes = Uint8Array.of(0xff, 0xd8, 0xff, 0xd9);
  const page = { width: 1080, height: 1350, bytes };
  const pdf = Buffer.from(await packPdf([page, page]).arrayBuffer()).toString('latin1');
  const xref = Number(pdf.match(/startxref\n(\d+)/u)[1]);
  assert.equal(pdf.slice(xref, xref + 4), 'xref');
  const records = pdf.slice(xref).split('\n').slice(3, 11);
  records.forEach((record, i) =>
    assert.ok(pdf.startsWith(i + 1 + ' 0 obj', Number(record.slice(0, 10)))),
  );
  assert.ok(pdf.includes('/Kids [3 0 R 6 0 R] /Count 2'));
  assert.equal(pdf.split('/Subtype /Image').length - 1, 2);
});

test('retrying a deck creation reopens the same document and cannot revive a deleted document', async (t) => {
  const call = app(t),
    body = { ...one, requestId: 'saved-request' };
  const first = await call('POST', '', body);
  assert.equal((await call('POST', '', body)).data.id, first.data.id);
  assert.equal((await call('POST', '', { ...body, title: 'another request' })).status, 409);
  assert.equal((await call('GET', '')).data.length, 1);
  assert.equal((await call('DELETE', '/' + first.data.id, { revision: 1 })).status, 200);
  assert.equal((await call('POST', '', body)).status, 410);
});
