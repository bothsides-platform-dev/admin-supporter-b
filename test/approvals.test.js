import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { initAccess } from '../server/access.js';
import { initPosts, handlePosts } from '../server/posts.js';
import { handleApprovals } from '../server/approvals.js';

function setup(t) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  t.after(() => db.close());
  initAccess(db);
  initPosts(db);
  db.exec("INSERT INTO workspaces VALUES('w','워크'),('other','다른 곳')");
  const members = {
    owner: 'owner',
    reviewer: 'member',
    client: 'client',
    writer: 'member',
    stranger: 'owner',
  };
  for (const [id, role] of Object.entries(members)) {
    db.prepare('INSERT INTO users VALUES(?,?,?,?)').run(id, id + '@example.org', id, 'unused');
    db.prepare('INSERT INTO members VALUES(?,?,?)').run(id === 'stranger' ? 'other' : 'w', id, role);
  }
  function call(path, method = 'GET', body = {}, actor = 'owner') {
    let result;
    const ctx = {
      db,
      workspaceId: actor === 'stranger' ? 'other' : 'w',
      user: actor === 'key' ? null : { id: actor },
      keyId: actor === 'key' ? 'key' : null,
      role: members[actor] ?? 'member',
      pathname: '/api/' + path,
      method,
      body,
      validateSchedule: () => null,
      send: (status, data) => {
        result = { status, data };
      },
    };
    try {
      assert.ok(handlePosts(ctx) || handleApprovals(ctx));
    } catch (error) {
      if (!error.status) throw error;
      result = { status: error.status, data: { error: error.message } };
    }
    return result;
  }
  function config(mode = 'two', extra = {}) {
    return call('approvals/settings', 'PATCH', {
      mode,
      version: 0,
      reviewers: ['reviewer'],
      approvers: ['client'],
      ...extra,
    });
  }
  function make(extra = {}, actor = 'writer') {
    return call(
      'posts',
      'POST',
      {
        text: '첫 원고',
        targets: [{ channel: 'threads', accountId: 'a' }],
        status: 'scheduled',
        scheduledAt: new Date(Date.now() + 86400000).toISOString(),
        ...extra,
      },
      actor,
    ).data;
  }
  const items = (actor = 'writer') => call('approvals', 'GET', {}, actor).data.items;
  function decision(item, actor, action = 'approve', extra = {}) {
    return call(
      'approvals/' + item.id + '/decision',
      'POST',
      { action, version: item.version, ...extra },
      actor,
    );
  }
  return { db, call, make, config, items, decision };
}

test('per-destination two-step decisions, revision history, stale decisions and reapproval', (t) => {
  const { call, make, config, items, decision } = setup(t);
  assert.equal(config().status, 200);
  const p = make({
    targets: [
      { channel: 'threads', accountId: 'a' },
      { channel: 'linkedin', accountId: 'b' },
    ],
  });
  assert.equal(p.status, 'pending_review');
  const first = items('reviewer');
  assert.equal(first.filter((i) => i.mine).length, 2);
  assert.equal(decision(first[0], 'owner').status, 403);
  assert.equal(decision(first[0], 'client').status, 403);
  assert.equal(decision(first[0], 'stranger').status, 404);
  assert.equal(decision(first[0], 'key').status, 403);
  assert.equal(decision(first[0], 'reviewer', 'changes').status, 400);
  const group = call(
    'approvals/batch/decision',
    'POST',
    { entries: first.map(({ id, version }) => ({ id, version })), action: 'approve' },
    'reviewer',
  );
  assert.equal(group.status, 200);
  assert.equal(call('posts/' + p.id).data.status, 'pending_approval');
  const awaiting = items('client');
  assert.equal(
    decision(awaiting[0], 'client', 'changes', { note: '행사 기간을 명시해 주세요.' }).status,
    200,
  );
  assert.equal(call('posts/' + p.id).data.status, 'changes_requested');
  assert.equal(decision(awaiting[0], 'client').status, 409);
  let current = call('posts/' + p.id).data;
  const edited = call(
    'posts/' + p.id,
    'PATCH',
    { version: current.version, status: 'scheduled', text: '수정 원고' },
    'writer',
  );
  assert.equal(edited.data.status, 'pending_review');
  const next = items();
  assert.equal(next[0].previous.text, '첫 원고');
  assert.equal(next[0].current.text, '수정 원고');
  assert.ok(next[0].events.some((e) => e.note.includes('행사 기간')));
  for (const item of next) assert.equal(decision(item, 'reviewer').status, 200);
  for (const item of items()) assert.equal(decision(item, 'client').status, 200);
  current = call('posts/' + p.id).data;
  assert.equal(current.status, 'scheduled');
  const moved = call(
    'posts/' + p.id,
    'PATCH',
    { version: current.version, scheduledAt: new Date(Date.now() + 2 * 86400000).toISOString() },
    'writer',
  ).data;
  assert.equal(moved.status, 'scheduled');
  const changed = call(
    'posts/' + p.id,
    'PATCH',
    { version: moved.version, text: '다시 수정' },
    'writer',
  ).data;
  assert.equal(changed.status, 'pending_review');
});

test('manager settings validate assignments and can hold existing posts; switching off leaves drafts', (t) => {
  const { call, make, config, items } = setup(t);
  const p = make();
  assert.equal(p.status, 'scheduled');
  assert.equal(call('approvals/settings', 'PATCH', { mode: 'off', version: 0 }, 'writer').status, 403);
  assert.equal(config('one', { approvers: [] }).status, 400);
  assert.equal(config('two', { reviewers: ['stranger'] }).status, 400);
  assert.equal(config('one', { applyExisting: true }).status, 200);
  assert.equal(call('posts/' + p.id).data.status, 'pending_approval');
  assert.ok(items('client')[0].mine);
  assert.equal(config('off').status, 409);
  assert.equal(config('off', { version: 1 }).status, 200);
  assert.equal(call('posts/' + p.id).data.status, 'draft');
  assert.equal(items().length, 0);
});

test('recurring approvals propagate only within matching content and user stages; late client approval holds delivery', (t) => {
  const { db, call, config, make, decision, items } = setup(t);
  config('one');
  const p = make({ repeat: { unit: 'day', interval: 1, count: 3, timeZone: 'Asia/Seoul' } });
  const rows = call('posts').data.sort((a, b) => a.seriesIndex - b.seriesIndex);
  call('posts/' + rows[1].id, 'PATCH', { version: rows[1].version, text: '별도 회차' }, 'writer');
  db.prepare('UPDATE posts SET scheduled_at=? WHERE id=?').run('2020-01-01T00:00:00.000Z', p.id);
  const overdue = items().find((i) => i.postId === p.id);
  assert.equal(decision(overdue, 'client', 'approve', { publishNow: true }).status, 403);
  assert.equal(decision(overdue, 'client').status, 200);
  assert.equal(call('posts/' + p.id).data.status, 'awaiting_time');
  assert.equal(call('posts/' + rows[1].id).data.status, 'pending_approval');
  assert.equal(call('posts/' + rows[2].id).data.status, 'scheduled');
  const late = call('posts/' + p.id).data;
  const rescheduled = call(
    'posts/' + p.id,
    'PATCH',
    { version: late.version, scheduledAt: new Date(Date.now() + 86400000).toISOString() },
    'writer',
  );
  assert.equal(rescheduled.data.status, 'scheduled');
});

test('batch decisions roll back on stale items and API-created posts always enter the configured gate', (t) => {
  const { call, config, make, items } = setup(t);
  config('one');
  const keyed = make({}, 'key');
  assert.equal(keyed.status, 'pending_approval');
  make();
  const entries = items().map(({ id, version }) => ({ id, version }));
  entries[1].version = 0;
  assert.equal(
    call('approvals/batch/decision', 'POST', { entries, action: 'approve' }, 'client').status,
    409,
  );
  assert.equal(items().filter((i) => i.stage === 'approval').length, 2);
});

test('editing only an approved first comment sends that destination back for review with the comment diff', (t) => {
  const { call, make, config, items, decision } = setup(t);
  assert.equal(config().status, 200);
  const p = make({
    targets: [
      { channel: 'threads', accountId: 'a' },
      { channel: 'linkedin', accountId: 'b', options: { firstComment: '신청은 프로필 링크에서' } },
    ],
  });
  for (const item of items('reviewer')) assert.equal(decision(item, 'reviewer').status, 200);
  for (const item of items('client')) assert.equal(decision(item, 'client').status, 200);
  let current = call('posts/' + p.id).data;
  assert.equal(current.status, 'scheduled');
  const targets = current.targets.map((x) =>
    x.channel === 'linkedin' ? { ...x, options: { firstComment: '신청은 https://example.org/form 에서' } } : x,
  );
  current = call('posts/' + p.id, 'PATCH', { version: current.version, targets }, 'writer').data;
  assert.equal(current.status, 'pending_review');
  const pending = items('reviewer').filter((i) => i.stage === 'review');
  assert.equal(pending.length, 1);
  assert.equal(pending[0].current.channel, 'linkedin');
  assert.equal(pending[0].previous.options.firstComment, '신청은 프로필 링크에서');
  assert.equal(pending[0].current.options.firstComment, '신청은 https://example.org/form 에서');
});
