import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { initPosts, handlePosts } from '../server/posts.js';
import { characterCount } from '../public/post-channels.js';

function setup(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  initPosts(db);
  function request(method, path, body = {}, workspaceId = 'acme', validateSchedule = null) {
    let response;
    const handled = handlePosts({
      db,
      method,
      pathname: '/api/' + path,
      body,
      workspaceId,
      validateSchedule,
      send: (status, data) => {
        response = { status, data };
      },
    });
    assert.ok(handled);
    return response;
  }
  return { db, request };
}

const nextWeek = () => new Date(Date.now() + 7 * 86400000).toISOString();
const draft = {
  title: '원고',
  text: '공통 문장',
  targets: [{ channel: 'threads' }, { channel: 'linkedin', text: '링크드인 전용' }],
};

test('draft, template and workspace scopes remain distinct through edits and deletion', (t) => {
  const { request } = setup(t);
  const { data: post, status } = request('POST', 'posts', draft);
  assert.equal(status, 201);
  assert.deepEqual(request('GET', 'posts/' + post.id).data.targets, draft.targets);
  assert.equal(request('GET', 'templates/' + post.id).status, 404);
  assert.equal(request('GET', 'posts/' + post.id, {}, 'other').status, 404);
  assert.deepEqual(request('GET', 'posts', {}, 'other').data, []);
  for (const method of ['PATCH', 'DELETE'])
    assert.equal(request(method, 'posts/' + post.id, { version: 1 }, 'other').status, 404);
  const updated = request('PATCH', 'posts/' + post.id, { version: post.version, title: '수정' });
  assert.equal(updated.data.version, 2);
  assert.equal(
    request('PATCH', 'posts/' + post.id, { version: post.version, text: '예전 원고' }).status,
    409,
  );
  assert.equal(request('DELETE', 'posts/' + post.id, { version: 1 }).status, 409);
  const template = request('POST', 'templates', draft).data;
  assert.equal(template.status, 'template');
  assert.equal(request('GET', 'posts/' + template.id).status, 404);
  assert.equal(request('GET', 'posts').data.length, 1);
  assert.equal(request('DELETE', 'posts/' + post.id, { version: 2 }).status, 200);
  assert.equal(request('GET', 'templates').data.length, 1);
});

test('schedule validates content, channel, clock and latest connection; cancellation keeps content', (t) => {
  const { db, request } = setup(t);
  const long = '글'.repeat(501);
  const created = request('POST', 'posts', { ...draft, text: long }).data;
  const path = 'posts/' + created.id;
  const schedule = { status: 'scheduled', scheduledAt: nextWeek(), version: 1 };
  assert.match(request('PATCH', path, schedule, 'acme', () => null).data.error, /500/);
  assert.match(request('PATCH', path, { ...schedule, text: '새 글' }).data.error, /연결/);
  assert.match(
    request('PATCH', path, { ...schedule, text: '새 글' }, 'acme', () => '연결 끊김').data.error,
    /연결 끊김/,
  );
  const allocate = { ...schedule, text: '예약 원고', targets: [{ channel: 'threads', accountId: 'a' }] };
  assert.equal(
    request('PATCH', path, { ...allocate, scheduledAt: '2030-02-01T11:30' }, 'acme', () => null).status,
    400,
  );
  assert.equal(
    request('PATCH', path, { ...allocate, scheduledAt: '2000-02-01T11:30Z' }, 'acme', () => null).status,
    400,
  );
  assert.equal(
    request('PATCH', path, { ...allocate, scheduledAt: '2090-02-01T11:30Z' }, 'acme', () => null).status,
    400,
  );
  const saved = request('PATCH', path, allocate, 'acme', ({ targets }) =>
    targets[0].accountId === 'a' ? null : '계정 누락',
  );
  assert.equal(saved.status, 200);
  assert.equal(saved.data.scheduledAt, schedule.scheduledAt);
  assert.equal(request('DELETE', path, { version: 2 }).status, 400);
  const cancelled = request('PATCH', path, { version: 2, status: 'draft' });
  assert.equal(cancelled.data.status, 'draft');
  assert.equal(cancelled.data.text, '예약 원고');
  assert.equal(cancelled.data.scheduledAt, null);
  const immediate = request(
    'PATCH',
    path,
    { version: 3, status: 'scheduled', publishNow: true },
    'acme',
    () => null,
  );
  assert.equal(immediate.data.status, 'scheduled');
  assert.ok(new Date(immediate.data.scheduledAt).getTime() <= Date.now());
  db.prepare("UPDATE posts SET status='publishing', version=version+1 WHERE id=?").run(created.id);
  assert.equal(request('PATCH', path, { version: 5, status: 'draft' }).status, 409);
  assert.equal(request('DELETE', path, { version: 5 }).status, 409);
});

test('channel variants validate independently and invalid media never reaches the queue', (t) => {
  const { request } = setup(t);
  const create = (targets) => request('POST', 'posts', { text: '기본', targets });
  for (const targets of [
    [{ channel: 'constructor' }],
    [{ channel: 'threads', media: [{ type: 'image', url: 'javascript:bad' }] }],
    [{ channel: 'threads' }, { channel: 'threads' }],
    [{ channel: 'linkedin', text: 3 }],
  ]) {
    assert.equal(create(targets).status, 400);
  }
  const media = [{ type: 'image', url: 'https://example.org/art.png' }];
  assert.equal(create([{ channel: 'instagram', media }]).status, 201);
  const schedule = (targets) =>
    request(
      'POST',
      'posts',
      { text: '', targets, publishNow: true, status: 'scheduled' },
      'acme',
      () => null,
    );
  assert.match(schedule([{ channel: 'youtube', media }]).data.error, /영상 한 개/);
  assert.match(schedule([{ channel: 'instagram', text: '원고' }]).data.error, /미디어/);
  assert.match(schedule([{ channel: 'threads', text: 'x'.repeat(501) }]).data.error, /500/);
  assert.equal(
    schedule([
      { channel: 'threads', text: 'x'.repeat(500) },
      { channel: 'linkedin', text: 'x'.repeat(3000) },
    ]).status,
    201,
  );
  assert.equal(request('POST', 'posts', { ...draft, status: 'published' }).status, 400);
});

test('X counter handles Korean, emoji sequences and shortened URLs', () => {
  assert.equal(characterCount('x', '글'.repeat(140)), 280);
  assert.equal(characterCount('x', '👨‍👩‍👧‍👦'), 2);
  assert.equal(characterCount('x', 'https://example.org/a/long/path.'), 24);
  assert.equal(characterCount('threads', '한😃'), 2);
});

test('repeated schedules are atomic, individually editable, and preserve other drafts on cancellation', (t) => {
  const { request } = setup(t);
  const created = request('POST', 'posts', draft).data;
  const repeat = { unit: 'day', interval: 2, count: 3, timeZone: 'Asia/Seoul' };
  const params = { version: created.version, scheduledAt: nextWeek(), status: 'scheduled', repeat };
  assert.equal(
    request(
      'PATCH',
      'posts/' + created.id,
      { ...params, repeat: { ...repeat, count: 61 } },
      'acme',
      () => null,
    ).status,
    400,
  );
  assert.equal(request('GET', 'posts').data.length, 1);
  const first = request('PATCH', 'posts/' + created.id, params, 'acme', () => null);
  assert.equal(first.status, 200);
  assert.equal(first.data.seriesIndex, 1);
  const members = request('GET', 'posts').data.sort((a, b) => a.seriesIndex - b.seriesIndex);
  assert.equal(members.length, 3);
  assert.equal(new Set(members.map((m) => m.seriesId)).size, 1);
  const second = members[1],
    third = members[2];
  const modified = request(
    'PATCH',
    'posts/' + second.id,
    { version: second.version, applyToRemaining: true, text: '뒷부분' },
    'acme',
    () => null,
  );
  assert.equal(modified.status, 200);
  assert.equal(request('GET', 'posts/' + first.data.id).data.text, draft.text);
  const updatedThird = request('GET', 'posts/' + third.id).data;
  assert.equal(updatedThird.text, '뒷부분');
  assert.equal(updatedThird.scheduledAt, third.scheduledAt);
  assert.equal(
    request(
      'PATCH',
      'posts/' + third.id,
      { version: updatedThird.version, title: '마지막 회차' },
      'acme',
      () => null,
    ).status,
    200,
  );
  assert.equal(
    request('PATCH', 'posts/' + second.id, {
      version: modified.data.version,
      status: 'draft',
      applyToRemaining: true,
    }).status,
    200,
  );
  assert.equal(request('GET', 'posts/' + first.data.id).data.status, 'scheduled');
  const last = request('GET', 'posts/' + third.id).data;
  assert.equal(last.status, 'draft');
  assert.equal(last.seriesId, null);
  assert.equal(last.title, '마지막 회차');
});

test('calendar arithmetic observes selected weekdays, month ends and DST boundaries', async () => {
  const { recurringDates } = await import('../public/post-recurrence.js');
  const now = new Date('2027-01-01T00:00:00Z');
  const rule = { unit: 'month', interval: 1, count: 3, timeZone: 'Asia/Seoul' };
  assert.deepEqual(recurringDates('2027-01-31T02:00:00Z', rule, now), [
    '2027-01-31T02:00:00.000Z',
    '2027-02-28T02:00:00.000Z',
    '2027-03-31T02:00:00.000Z',
  ]);
  const weekly = {
    unit: 'week',
    interval: 1,
    weekdays: [1, 5],
    until: '2027-03-15',
    timeZone: 'America/New_York',
  };
  assert.deepEqual(recurringDates('2027-03-12T14:00:00Z', weekly, now), [
    '2027-03-12T14:00:00.000Z',
    '2027-03-15T13:00:00.000Z',
  ]);
  assert.throws(
    () =>
      recurringDates(
        '2027-03-13T07:30:00Z',
        { unit: 'day', interval: 1, count: 2, timeZone: 'America/New_York' },
        now,
      ),
    /존재하지 않는/,
  );
});

test('a local video can carry only this workspace’s file and channel-specific draft options', (t) => {
  const { request, db } = setup(t);
  db.exec(
    "CREATE TABLE media(id TEXT PRIMARY KEY,workspace_id TEXT,mime TEXT); INSERT INTO media VALUES('clip','acme','video/mp4'),('other','other','video/mp4')",
  );
  const youtube = {
    channel: 'youtube',
    media: [{ mediaId: 'clip', type: 'video' }],
    options: { title: '제목', privacyStatus: 'unlisted', madeForKids: false },
  };
  const saved = request('POST', 'posts', { targets: [youtube], text: '설명' });
  assert.equal(saved.status, 201);
  assert.deepEqual(saved.data.targets[0], youtube);
  const bad = (target) => request('POST', 'posts', { targets: [target], text: '설명' }).status;
  assert.equal(bad({ ...youtube, media: [{ mediaId: 'other', type: 'video' }] }), 400);
  assert.equal(bad({ ...youtube, media: [{ mediaId: 'clip', type: 'image' }] }), 400);
  assert.equal(bad({ ...youtube, options: { madeForKids: 'false' } }), 400);
  assert.equal(bad({ ...youtube, options: { secret: 'anything' } }), 400);
  assert.equal(characterCount('youtube', '한글'), 6);
});

test('retries of accepted create requests replay the same post and all recurrence members across lost responses', (t) => {
  const { request, db } = setup(t);
  const now = {
    text: '즉시 발행',
    status: 'scheduled',
    publishNow: true,
    targets: [{ channel: 'threads', accountId: 'a' }],
    requestId: 'new-1',
  };
  const first = request('POST', 'posts', now, 'acme', () => null);
  assert.equal(first.status, 201);
  db.prepare("UPDATE posts SET status='published',version=version+1 WHERE id=?").run(first.data.id);
  const reordered = {
    requestId: 'new-1',
    targets: [{ accountId: 'a', channel: 'threads' }],
    publishNow: true,
    status: 'scheduled',
    text: '즉시 발행',
  };
  assert.deepEqual(
    request('POST', 'posts', reordered, 'acme', () => '이미 연결 끊김'),
    first,
  );
  assert.equal(request('POST', 'posts', { ...now, text: '변경' }, 'acme', () => null).status, 409);
  assert.equal(request('GET', 'posts').data.length, 1);
  const asDraft = { ...now, text: '변경', requestId: 'new-2', status: 'draft', publishNow: false };
  const second = request('POST', 'posts', asDraft);
  assert.equal(second.status, 201);
  assert.notEqual(second.data.id, first.data.id);
  assert.equal(request('POST', 'posts', asDraft).data.id, second.data.id);
  assert.notEqual(request('POST', 'posts', asDraft, 'other').data.id, second.data.id);
  const batch = {
    ...now,
    publishNow: false,
    scheduledAt: nextWeek(),
    requestId: 'series',
    repeat: { unit: 'day', interval: 1, count: 3, timeZone: 'Asia/Seoul' },
  };
  const repeated = request('POST', 'posts', batch, 'acme', () => null);
  assert.equal(repeated.status, 201);
  assert.deepEqual(
    request('POST', 'posts', batch, 'acme', () => null),
    repeated,
  );
  assert.equal(
    db.prepare('SELECT COUNT(*) n FROM posts WHERE series_id=?').get(repeated.data.seriesId).n,
    3,
  );
  const rejected = { ...asDraft, requestId: 'invalid', status: 'published' };
  assert.equal(request('POST', 'posts', rejected).status, 400);
  assert.equal(request('POST', 'posts', { ...rejected, status: 'draft' }).status, 201);
});
