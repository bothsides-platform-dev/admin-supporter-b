import { fail, transaction } from './common.js';
import { metaGraph } from './meta.js';
import { linkedinHeaders } from './linkedin.js';
import { accessToken } from './social.js';
import { disclosedTarget } from '../public/coupang.js';

const channels = ['instagram', 'facebook', 'youtube', 'linkedin'];

export function initFirstComments(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS first_comments (
    post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    account_id TEXT NOT NULL REFERENCES social_accounts(id) ON DELETE CASCADE,
    workspace_id TEXT NOT NULL, text TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'queued',
    remote TEXT, detail TEXT, updated INTEGER NOT NULL, PRIMARY KEY(post_id,account_id));
    CREATE INDEX IF NOT EXISTS first_comment_queue ON first_comments(state,updated);`);
  // The comment is reserved in the same transaction that records the post receipt, so a
  // restart between the two cannot lose it, and a second 'sent' update cannot repeat it.
  for (const event of ['INSERT', 'UPDATE OF status']) {
    db.exec(`CREATE TRIGGER IF NOT EXISTS first_comment_on_${event === 'INSERT' ? 'insert' : 'update'} AFTER ${event} ON deliveries
      WHEN NEW.status='sent' BEGIN
        INSERT OR IGNORE INTO first_comments(post_id,account_id,workspace_id,text,updated)
        SELECT p.id,a.id,p.workspace_id,json_extract(t.value,'$.options.firstComment'),NEW.updated
        FROM posts p JOIN social_accounts a ON a.workspace_id=p.workspace_id JOIN json_each(p.targets) t
        WHERE p.id=NEW.post_id AND a.id=NEW.account_id AND json_extract(t.value,'$.accountId')=a.id
        AND a.channel IN (${channels.map((c) => `'${c}'`).join(',')})
        AND json_type(t.value,'$.options.firstComment')='text'
        AND trim(json_extract(t.value,'$.options.firstComment'))<>'';
      END`);
  }
}

function commentRequest(ctx, account, access, postId, text) {
  if (account.channel === 'youtube')
    return {
      url: 'https://www.googleapis.com/youtube/v3/commentThreads?part=snippet',
      init: {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + access, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          snippet: {
            channelId: account.external_id,
            videoId: postId,
            topLevelComment: { snippet: { textOriginal: text } },
          },
        }),
      },
      read: async (response) => (await response.json()).id,
    };
  if (account.channel === 'linkedin') {
    const actor = /^urn:li:organization:\d+$/.test(account.external_id)
      ? account.external_id
      : 'urn:li:person:' + account.external_id;
    return {
      url: 'https://api.linkedin.com/rest/socialActions/' + encodeURIComponent(postId) + '/comments',
      init: {
        method: 'POST',
        headers: { ...linkedinHeaders(ctx, access), 'Content-Type': 'application/json' },
        body: JSON.stringify({ actor, object: postId, message: { text } }),
      },
      read: async (response) => {
        const header = response.headers.get('x-restli-id');
        if (header) {
          await response.body?.cancel();
          return header;
        }
        const body = await response.json().catch(() => ({}));
        return body.$URN || body.commentUrn || body.id;
      },
    };
  }
  return {
    url: metaGraph + '/' + encodeURIComponent(postId) + '/comments',
    init: {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + access },
      body: new URLSearchParams({ message: text }),
    },
    read: async (response) => (await response.json()).id,
  };
}

export async function runFirstComments(ctx) {
  const { db } = ctx,
    now = Date.now();
  const job = transaction(db, () => {
    db.prepare(
      "UPDATE first_comments SET state='unknown',detail=? WHERE state='sending' AND updated<?",
    ).run('첫 댓글의 처리 결과를 확인하지 못했습니다. 채널에서 댓글이 달렸는지 확인하세요.', now - 180000);
    const row = db
      .prepare("SELECT * FROM first_comments WHERE state='queued' ORDER BY updated LIMIT 1")
      .get();
    if (row)
      db.prepare(
        "UPDATE first_comments SET state='sending',updated=? WHERE post_id=? AND account_id=?",
      ).run(now, row.post_id, row.account_id);
    return row;
  });
  if (!job) return false;
  const done = (state, remote, detail) =>
    db
      .prepare(
        "UPDATE first_comments SET state=?,remote=?,detail=?,updated=? WHERE post_id=? AND account_id=? AND state='sending'",
      )
      .run(state, remote, detail, Date.now(), job.post_id, job.account_id);
  const account = db
    .prepare('SELECT * FROM social_accounts WHERE id=? AND workspace_id=?')
    .get(job.account_id, job.workspace_id);
  if (!account || !channels.includes(account.channel)) {
    done('cancelled', null, '계정이 다른 워크스페이스로 이동했거나 연결이 해제되었습니다.');
    return true;
  }
  const delivery = db
    .prepare("SELECT external_id FROM deliveries WHERE post_id=? AND account_id=? AND status='sent'")
    .get(job.post_id, job.account_id);
  if (!delivery?.external_id) {
    done('failed', null, '채널에서 게시물 ID를 받지 못해 첫 댓글을 달 수 없습니다.');
    return true;
  }
  let submitted = false;
  try {
    // Instagram comments use the linked page token, as inbox replies do.
    const access = await accessToken(ctx, account, account.channel === 'instagram' ? 'inbox' : undefined);
    // Apply the same Coupang Partners notice that the preview and approval showed.
    const mode = db.prepare('SELECT coupang_disclosure FROM posts WHERE id=?').get(job.post_id)?.coupang_disclosure;
    const text =
      disclosedTarget({ channel: account.channel, text: '', options: { firstComment: job.text } }, '', mode)
        .options?.firstComment ?? job.text;
    const { url, init, read } = commentRequest(ctx, account, access, delivery.external_id, text);
    // Nothing is retried after this point: a lost response may still have created the comment.
    submitted = true;
    const response = await ctx.request(url, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      const rejected = response.status >= 400 && response.status < 500 && response.status !== 408;
      done(
        rejected ? 'failed' : 'unknown',
        null,
        rejected
          ? '채널이 첫 댓글을 거절했습니다 (HTTP ' +
              response.status +
              '). 댓글 권한을 승인한 계정인지, 게시물에 댓글을 달 수 있는지 확인하세요.'
          : '첫 댓글 응답을 확인하지 못했습니다 (HTTP ' + response.status + '). 채널에서 확인하세요.',
      );
      return true;
    }
    const remote = await read(response);
    done(
      remote ? 'sent' : 'unknown',
      remote ? String(remote) : null,
      remote ? null : '채널에서 댓글 ID를 받지 못했습니다. 채널에서 댓글을 확인하세요.',
    );
  } catch (err) {
    done(
      submitted ? 'unknown' : 'failed',
      null,
      submitted
        ? '첫 댓글 응답을 확인하지 못했습니다. 채널에서 댓글이 달렸는지 확인하세요.'
        : err.status
          ? err.message
          : '계정 인증을 확인하지 못해 첫 댓글을 보내지 않았습니다.',
    );
  }
  return true;
}

// A rejected comment can be sent again. An unconfirmed one may already exist, so the
// person must confirm after checking the channel.
export function handleFirstComments(ctx) {
  if (ctx.pathname !== '/api/first-comments/retry' || ctx.method !== 'POST') return false;
  if (ctx.role === 'client') fail(403, '첫 댓글을 다시 보낼 권한이 없습니다.');
  const { post, account, confirmUnknown } = ctx.body ?? {};
  if (typeof post !== 'string' || typeof account !== 'string') fail(400, '게시물과 계정을 선택하세요.');
  transaction(ctx.db, () => {
    const row = ctx.db
      .prepare(
        `SELECT f.state FROM first_comments f JOIN social_accounts a ON a.id=f.account_id AND a.workspace_id=f.workspace_id
        WHERE f.workspace_id=? AND f.post_id=? AND f.account_id=?`,
      )
      .get(ctx.workspaceId, post, account);
    if (!row) fail(404, '첫 댓글 기록을 찾을 수 없습니다.');
    if (row.state === 'unknown' && confirmUnknown !== true)
      fail(409, '채널에 이미 댓글이 달렸을 수 있습니다. 채널에서 확인한 뒤 다시 보내기를 확인하세요.');
    if (!['failed', 'unknown'].includes(row.state))
      fail(409, '실패했거나 결과를 확인하지 못한 첫 댓글만 다시 보낼 수 있습니다.');
    ctx.db
      .prepare(
        "UPDATE first_comments SET state='queued',detail=NULL,updated=? WHERE post_id=? AND account_id=?",
      )
      .run(Date.now(), post, account);
  });
  ctx.send(202, { ok: true });
  return true;
}
