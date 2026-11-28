import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import Excel from 'exceljs';
import { initAccess } from '../server/access.js';
import { initSocial } from '../server/social.js';
import { initLibrary } from '../server/library.js';
import { initPosts } from '../server/posts.js';
import { initBulk, handleBulk } from '../server/bulk.js';
import { initPersonas } from '../server/personas.js';

function setup(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  initAccess(db);
  initPosts(db);
  initLibrary(db);
  initSocial(db);
  initBulk(db);
  initPersonas(db);
  db.exec("INSERT INTO workspaces VALUES('a','팀 A'),('b','팀 B')");
  for (const [id, ws, channel, name] of [
    ['ta', 'a', 'threads', 'team'],
    ['la', 'a', 'linkedin', 'team'],
    ['tb', 'b', 'threads', 'other'],
  ]) {
    db.prepare(
      'INSERT INTO social_accounts(id,workspace_id,channel,external_id,name,credentials) VALUES(?,?,?,?,?,?)',
    ).run(id, ws, channel, id, name, 'unused');
  }
  async function call(path = '', body = {}, method = 'POST', opts = {}) {
    let result;
    const ctx = {
      db,
      workspaceId: 'a',
      role: 'member',
      user: { id: 'writer' },
      pathname: '/api/bulk' + path,
      method,
      body,
      validateSchedule: () => null,
      ...opts,
      send: (status, data) => {
        result = { status, data };
      },
    };
    try {
      assert.ok(await handleBulk(ctx));
    } catch (error) {
      if (!error.status) throw error;
      return { status: error.status, error: error.message };
    }
    return result;
  }
  const slots = (ids, times, zone = 'Asia/Seoul') =>
    call(
      '/timetables',
      {
        accountIds: ids,
        timeZone: zone,
        slots: times.map((time) => ({ time, weekdays: [0, 1, 2, 3, 4, 5, 6] })),
      },
      'PUT',
    );
  return { db, call, slots };
}

test('spreadsheet parser reads quoted and multiline CSV, pasted tabs and XLSX calendar timestamps', async (t) => {
  const { call } = setup(t);
  const csv = await call('/read', {
    format: 'csv',
    text: '\uFEFF본문,계정\r\n"인사,\n여러분",threads team\r\n',
  });
  assert.equal(csv.data.rows[0].text, '인사,\n여러분');
  const tsv = await call('/read', { format: 'tsv', text: '계정\t본문\nthreads team\t"첫 줄\n둘째 줄"' });
  assert.equal(tsv.data.rows[0].text, '첫 줄\n둘째 줄');
  const sample = await call('/template', {}, 'GET');
  const book = new Excel.Workbook();
  await book.xlsx.load(Buffer.from(sample.data.base64, 'base64'));
  assert.deepEqual(
    book.worksheets.map((s) => s.name),
    ['예약 게시물', '작성 방법'],
  );
  const sheet = book.worksheets[0],
    values = sheet.getRow(1).values;
  sheet.getCell(2, values.indexOf('본문')).value = '내용';
  sheet.getCell(2, values.indexOf('예약 시각')).value = new Date('2029-03-01T09:30:00Z');
  const parse = async () =>
    call('/read', {
      format: 'xlsx',
      base64: Buffer.from(await book.xlsx.writeBuffer()).toString('base64'),
    });
  assert.equal((await parse()).data.rows[0].scheduledAt, '2029-03-01 09:30');
  sheet.getCell(2, values.indexOf('본문')).value = { formula: '1+1', result: 2 };
  assert.equal((await parse()).status, 400);
  assert.equal(
    (
      await call('/read', {
        format: 'csv',
        text: '본문\n' + Array.from({ length: 201 }, () => '글').join('\n'),
      })
    ).status,
    400,
  );
});

test('per-account timetable intersection assigns free slots and reserves explicit rows regardless of ordering', async (t) => {
  const { call, slots } = setup(t);
  await slots(['ta'], ['08:00', '10:00']);
  await slots(['la'], ['10:00', '14:00']);
  const next = (await call('/next', { accountIds: ['ta', 'la'] })).data.scheduledAt;
  assert.match(next, /T01:00:00/);
  const data = {
    timeZone: 'Asia/Seoul',
    defaultAccounts: ['ta', 'la'],
    rows: [{ text: '빈칸 하나' }, { text: '지정', scheduledAt: next }, { text: '빈칸 둘' }],
  };
  const preview = await call('/preview', data);
  const times = preview.data.rows.map((r) => r.scheduledAt);
  assert.equal(times[1], next);
  assert.ok(times[0] > times[1] && times[2] > times[0]);
  const batch = { ...data, expectedTimes: times, requestId: 'batch-1' };
  const created = await call('/commit', batch);
  assert.equal(created.data.count, 3);
  assert.deepEqual((await call('/commit', batch)).data, created.data);
  assert.equal((await call('/commit', { ...batch, rows: [{ text: '교체' }] })).status, 409);
  assert.ok((await call('/next', { accountIds: ['ta', 'la'] })).data.scheduledAt > times[2]);
  await slots(['ta'], ['07:00']);
  assert.equal((await call('/next', { accountIds: ['ta', 'la'] })).status, 400);
});

test('ambiguous and foreign accounts, invalid rows, stale previews and client mutations are rejected without partial registration', async (t) => {
  const { db, call, slots } = setup(t);
  const data = {
    timeZone: 'Asia/Seoul',
    defaultAccounts: ['ta'],
    rows: [{ text: '통과' }, { text: '별칭', accounts: '@team' }, { text: '외부', accounts: 'tb' }],
  };
  await slots(['ta'], ['09:30']);
  const result = await call('/preview', data);
  assert.ok(result.data.rows[0].scheduledAt);
  assert.match(result.data.rows[1].error, /식별/);
  assert.match(result.data.rows[2].error, /식별/);
  assert.equal((await call('/commit', { ...data, requestId: 'invalid' })).status, 400);
  assert.equal(db.prepare('SELECT count(*) n FROM posts').get().n, 0);
  assert.equal((await slots(['tb'], ['10:00'])).status, 400);
  const single = { ...data, rows: [{ text: '원고', accounts: 'threads @team' }] };
  const first = (await call('/preview', single)).data.rows[0];
  const submit = { ...single, expectedTimes: [first.scheduledAt], requestId: 'first' };
  assert.equal((await call('/commit', submit, 'POST', { role: 'client' })).status, 403);
  db.prepare("INSERT INTO approval_settings VALUES('a','one','[]','[\"approver\"]',1)").run();
  assert.equal((await call('/commit', submit)).status, 201);
  assert.equal(db.prepare('SELECT status FROM posts').get().status, 'pending_approval');
  assert.equal((await call('/commit', { ...submit, requestId: 'later' })).status, 409);
  assert.equal(db.prepare('SELECT count(*) n FROM posts').get().n, 1);
});

test('a bulk first comment becomes a reply on Threads and a post comment on LinkedIn', async (t) => {
  const { call, db } = setup(t);
  const later = new Date(Date.now() + 3 * 86400000).toISOString();
  const data = {
    timeZone: 'Asia/Seoul',
    defaultAccounts: ['ta', 'la'],
    rows: [{ text: '본문', scheduledAt: later, firstComment: '링크는 여기' }],
  };
  const preview = await call('/preview', data);
  assert.equal(preview.status, 200, JSON.stringify(preview));
  const created = await call('/commit', {
    ...data,
    expectedTimes: preview.data.rows.map((r) => r.scheduledAt),
    requestId: 'comment-batch',
  });
  assert.equal(created.data.count, 1);
  const targets = JSON.parse(db.prepare('SELECT targets FROM posts').get().targets);
  assert.deepEqual(
    targets.map((x) => [x.channel, x.options]),
    [
      ['threads', { replies: [{ text: '링크는 여기' }] }],
      ['linkedin', { firstComment: '링크는 여기' }],
    ],
  );
});

test('bulk rows report banned expressions in their status without blocking the schedule', async (t) => {
  const { call, db } = setup(t);
  db.prepare('INSERT INTO voice_settings(workspace_id,locales,terms,version) VALUES(?,?,?,1)').run('a', '[]', JSON.stringify(['최저가', 'free']));
  const later = new Date(Date.now() + 3 * 86400000).toISOString();
  const data = {
    timeZone: 'Asia/Seoul',
    defaultAccounts: ['la'],
    rows: [
      { text: '오늘만 최 저가! https://shop.test/free', scheduledAt: later, firstComment: 'FREE 배송' },
      { text: '깨끗한 문장', scheduledAt: new Date(Date.now() + 4 * 86400000).toISOString() },
    ],
  };
  const preview = await call('/preview', data);
  assert.equal(preview.status, 200, JSON.stringify(preview));
  assert.deepEqual(
    preview.data.rows.map((r) => r.banned),
    [
      { total: 1, places: ['첫 댓글 "FREE"'] },
      { total: 0, places: [] },
    ],
  );
  const created = await call('/commit', {
    ...data,
    expectedTimes: preview.data.rows.map((r) => r.scheduledAt),
    requestId: 'banned-batch',
  });
  assert.equal(created.data.count, 2);
});
