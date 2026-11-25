import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fail, stringField, transaction } from './common.js';
import { metaGraph } from './meta.js';
import { billingAllows } from './billing-store.js';
import {
  initInboxGrants,
  mentions,
  direct,
  parked,
  isFeed,
  feedPage,
  xInboxReply,
  validateXMentionReply,
  reserveMentionReply,
  refundMentionReply,
} from './inbox-feeds.js';

const channels = ['youtube', 'facebook', 'instagram', 'threads', 'x'];
const threads = 'https://graph.threads.com/v1.0';
const youtube = 'https://www.googleapis.com/youtube/v3';
const channelList = "('youtube','facebook','instagram','threads')";
const now = () => Date.now();

export function initInbox(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS inbox_boundaries(account TEXT PRIMARY KEY REFERENCES social_accounts(id) ON DELETE CASCADE,since INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS inbox_settings (
    workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE, enabled INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS inbox_sync (
    account_id TEXT NOT NULL REFERENCES social_accounts(id) ON DELETE CASCADE, post TEXT NOT NULL, parent TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL, cursor TEXT NOT NULL DEFAULT '', due INTEGER NOT NULL DEFAULT 0, lease INTEGER NOT NULL DEFAULT 0, claim TEXT,
    synced INTEGER, error TEXT, PRIMARY KEY(account_id,post,parent)
  );
  CREATE INDEX IF NOT EXISTS inbox_sync_due ON inbox_sync(due,lease);
  CREATE TABLE IF NOT EXISTS inbox_comments (
    id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES social_accounts(id) ON DELETE CASCADE,
    remote TEXT NOT NULL, post TEXT NOT NULL, parent TEXT NOT NULL, author TEXT NOT NULL, body TEXT NOT NULL, created INTEGER NOT NULL,
    own INTEGER NOT NULL, can_reply INTEGER NOT NULL, resolved INTEGER NOT NULL DEFAULT 0,
    UNIQUE(account_id,remote)
  );
  CREATE INDEX IF NOT EXISTS inbox_comments_thread ON inbox_comments(account_id,post,parent);
  CREATE TABLE IF NOT EXISTS inbox_replies (
    id TEXT PRIMARY KEY, comment_id TEXT NOT NULL REFERENCES inbox_comments(id) ON DELETE CASCADE,
    request_id TEXT NOT NULL, body TEXT NOT NULL, status TEXT NOT NULL, remote TEXT, created INTEGER NOT NULL,
    UNIQUE(comment_id,request_id)
  );`);
  initInboxGrants(db);
  const syncFields = db.prepare('PRAGMA table_info(inbox_sync)').all();
  for (const column of ['checkpoint', 'newest'])
    if (!syncFields.some((c) => c.name === column))
      db.exec('ALTER TABLE inbox_sync ADD COLUMN ' + column + " TEXT NOT NULL DEFAULT ''");
  const fields = db.prepare('PRAGMA table_info(inbox_comments)').all();
  for (const [column, defaultValue] of [
    ['kind', "'comment'"],
    ['conversation', "''"],
    ['permalink', "''"],
  ])
    if (!fields.some((c) => c.name === column))
      db.exec(
        'ALTER TABLE inbox_comments ADD COLUMN ' + column + ' TEXT NOT NULL DEFAULT ' + defaultValue,
      );
  db.exec(
    "CREATE INDEX IF NOT EXISTS inbox_dm_thread ON inbox_comments(account_id,conversation,created) WHERE kind='dm'",
  );
  db.exec(`CREATE TRIGGER IF NOT EXISTS inbox_feed_moved AFTER UPDATE OF workspace_id ON social_accounts WHEN NEW.workspace_id IS NOT OLD.workspace_id BEGIN
    DELETE FROM inbox_comments WHERE account_id=OLD.id AND kind IN ('dm','mention');
    DELETE FROM inbox_sync WHERE account_id=OLD.id AND post LIKE '@%';
    INSERT OR REPLACE INTO inbox_boundaries VALUES(OLD.id,CAST(unixepoch('subsec')*1000 AS INTEGER)); END;`);
}

function discover(db) {
  const eligible =
    ` JOIN social_accounts a ON a.id=src.account_id
    JOIN inbox_settings s ON s.workspace_id=a.workspace_id AND s.enabled=1 WHERE a.channel IN ` +
    channelList;
  db.exec(
    `INSERT OR IGNORE INTO inbox_sync(account_id,post,title)
    SELECT src.account_id, src.external_id, src.title FROM analytics_posts src` +
      eligible +
      `;
    INSERT OR IGNORE INTO inbox_sync(account_id,post,title)
    SELECT src.account_id,src.external_id,COALESCE(NULLIF(p.title,''),SUBSTR(p.text,1,80),'') FROM deliveries src
    JOIN posts p ON p.id=src.post_id` +
      eligible +
      ` AND p.workspace_id=a.workspace_id AND src.status='sent' AND src.external_id IS NOT NULL`,
  );
  db.prepare(
    "INSERT OR IGNORE INTO inbox_sync(account_id,post,title) SELECT a.id,?,'Threads 멘션' FROM social_accounts a JOIN inbox_settings s ON s.workspace_id=a.workspace_id AND s.enabled=1 WHERE a.channel='threads'",
  ).run(mentions);
}
function apiUrl(path, fields) {
  const url = new URL(path);
  for (const [key, val] of Object.entries(fields))
    if (val !== undefined && val !== null && val !== '') url.searchParams.set(key, val);
  return url;
}
async function remote(ctx, access, url, body) {
  const json = body && !(body instanceof URLSearchParams);
  let res;
  try {
    res = await ctx.request(url, {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: 'Bearer ' + access,
        ...(json ? { 'Content-Type': 'application/json' } : {}),
      },
      body: json ? JSON.stringify(body) : body,
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    fail(502, '채널 응답을 받지 못했습니다.');
  }
  if (!res.ok) {
    const error = new Error(
      '채널에서 요청을 거절했습니다 (HTTP ' + res.status + '). 연결 권한을 확인하세요.',
    );
    error.status = 502;
    error.providerStatus = res.status;
    error.rejected = res.status >= 400 && res.status < 500;
    throw error;
  }
  return res.json();
}
function youtubeComment(item, canReply, owner) {
  const s = item.snippet ?? {};
  return {
    id: item.id,
    parent: s.parentId || '',
    author: s.authorDisplayName,
    authorId: s.authorChannelId?.value,
    body: s.textDisplay ?? s.textOriginal,
    date: s.publishedAt,
    own: s.authorChannelId?.value === owner,
    canReply,
  };
}
async function commentsPage(ctx, account, token, job) {
  const { channel } = account;
  const cursor = job.cursor,
    children = [],
    items = [];
  if (channel === 'youtube') {
    const url = job.parent
      ? apiUrl(youtube + '/comments', { part: 'snippet', parentId: job.parent })
      : apiUrl(youtube + '/commentThreads', {
          part: 'snippet,replies',
          videoId: job.post,
          order: 'time',
        });
    url.searchParams.set('maxResults', '100');
    url.searchParams.set('textFormat', 'plainText');
    if (cursor) url.searchParams.set('pageToken', cursor);
    const page = await remote(ctx, token, url);
    if (!Array.isArray(page.items)) fail(502, 'YouTube 댓글 목록을 확인할 수 없습니다.');
    for (const row of page.items) {
      if (job.parent) items.push(youtubeComment(row, true, account.external_id));
      else {
        const top = row.snippet?.topLevelComment;
        if (!top?.id) continue;
        const canReply = row.snippet.canReply !== false;
        items.push(youtubeComment(top, canReply, account.external_id));
        const replies = row.replies?.comments || [];
        for (const reply of replies) items.push(youtubeComment(reply, canReply, account.external_id));
        if (row.snippet.totalReplyCount > replies.length) children.push(top.id);
      }
    }
    return { items, children, cursor: page.nextPageToken || '' };
  }
  const ig = channel === 'instagram',
    fb = channel === 'facebook';
  const edge = fb ? 'comments' : ig ? (job.parent ? 'replies' : 'comments') : 'conversation';
  const fields = fb
    ? 'id,from,message,created_time,parent,can_comment'
    : ig
      ? 'id,from,text,timestamp,parent_id' + (job.parent ? '' : ',replies.limit(1){id}')
      : 'id,username,text,timestamp,replied_to,is_reply_owned_by_me';
  const path =
    (fb || ig ? metaGraph : threads) + '/' + encodeURIComponent(job.parent || job.post) + '/' + edge;
  const page = await remote(
    ctx,
    token,
    apiUrl(path, { fields, limit: 50, after: cursor, filter: fb ? 'stream' : undefined }),
  );
  if (!Array.isArray(page.data)) fail(502, '채널 댓글 목록을 확인할 수 없습니다.');
  for (const row of page.data) {
    const parent = row.parent?.id || row.parent_id || row.replied_to?.id || job.parent;
    const author = row.from?.username || row.from?.name || row.username;
    items.push({
      id: row.id,
      parent: parent === job.post ? '' : parent,
      author,
      body: row.message ?? row.text,
      date: row.created_time || row.timestamp,
      own:
        row.is_reply_owned_by_me === true ||
        row.from?.id === account.external_id ||
        (ig && author && author.toLowerCase() === account.name.toLowerCase()),
      canReply: row.can_comment !== false,
    });
    if (ig && !job.parent && row.replies?.data?.length) children.push(row.id);
  }
  // Only send pagination tokens back to fixed provider endpoints, never follow a response's URL with credentials.
  const after = page.paging?.next ? page.paging.cursors?.after : '';
  if (page.paging?.next && !after) fail(502, '채널의 다음 페이지 커서를 확인할 수 없습니다.');
  return { items, children, cursor: after || '' };
}
function storeComments(db, job, page) {
  const upsert =
    db.prepare(`INSERT INTO inbox_comments(id,account_id,remote,post,parent,author,body,created,own,can_reply,kind,conversation,permalink)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(account_id,remote) DO UPDATE SET parent=excluded.parent,author=excluded.author,body=excluded.body,permalink=excluded.permalink,
    created=excluded.created,own=excluded.own,can_reply=excluded.can_reply`);
  const since =
    db.prepare('SELECT since FROM inbox_boundaries WHERE account=?').get(job.account_id)?.since ?? 0;
  // A scheduled first comment is the account's own comment even if the author field is missing.
  const firstComment = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='first_comments'").get()
    ? db.prepare("SELECT 1 FROM first_comments WHERE account_id=? AND remote=? AND state='sent'")
    : null;
  for (const item of page.items) {
    if (!item.own && firstComment?.get(job.account_id, String(item.id))) item.own = true;
    const published = Date.parse(item.date);
    if (!item.id || !Number.isFinite(published))
      fail(502, '채널이 댓글 ID 또는 작성 날짜를 반환하지 않았습니다.');
    if (published < since) continue;
    upsert.run(
      randomUUID(),
      job.account_id,
      String(item.id),
      job.post,
      String(item.parent || ''),
      String(item.author || '사용자'),
      String(item.body ?? ''),
      published,
      +!!item.own,
      +!!item.canReply,
      item.kind || 'comment',
      item.conversation || '',
      item.permalink || '',
    );
    if (item.kind === 'dm' && item.own) {
      db.prepare(
        `UPDATE inbox_replies SET status='sent',remote=? WHERE status IN ('unknown','sending') AND body=? AND created BETWEEN ? AND ?
        AND comment_id IN (SELECT id FROM inbox_comments WHERE account_id=? AND kind='dm' AND conversation=?)`,
      ).run(
        item.id,
        item.body,
        published - 86400000,
        published + 5000,
        job.account_id,
        item.conversation,
      );
    }
    if (item.own && item.parent) {
      db.prepare(
        `UPDATE inbox_replies SET status='sent',remote=? WHERE status IN ('unknown','sending') AND body=?
        AND created<=? AND created>=? AND comment_id IN (SELECT id FROM inbox_comments WHERE account_id=? AND remote=?)`,
      ).run(
        String(item.id),
        item.body || '',
        published + 5000,
        published - 86400000,
        job.account_id,
        String(item.parent),
      );
    }
  }
  const child = db.prepare(
    'INSERT OR IGNORE INTO inbox_sync(account_id,post,parent,title) VALUES(?,?,?,?)',
  );
  for (const id of page.children) child.run(job.account_id, job.post, id, job.title);
}

export async function runInboxQueue(ctx, requested) {
  const { db } = ctx;
  if (ctx.env.SOCIAL_INBOX !== '1') return false;
  const job = transaction(db, () => {
    if (db.prepare('SELECT 1 FROM inbox_settings WHERE enabled=1').get()) discover(db);
    const current = now();
    const task = db
      .prepare(
        `SELECT i.*,a.workspace_id FROM inbox_sync i JOIN social_accounts a ON a.id=i.account_id
      LEFT JOIN inbox_settings s ON s.workspace_id=a.workspace_id WHERE (s.enabled=1 OR a.channel='x') AND i.due<=? AND i.lease<=?` +
          (requested ? ' AND i.account_id=? AND i.post=? AND a.workspace_id=?' : '') +
          ' ORDER BY i.due,i.rowid LIMIT 1',
      )
      .get(current, current, ...(requested ? [requested.account, requested.post, ctx.workspaceId] : []));
    if (!task) return null;
    task.claim = randomUUID();
    db.prepare('UPDATE inbox_sync SET lease=?,claim=? WHERE account_id=? AND post=? AND parent=?').run(
      current + 60000,
      task.claim,
      task.account_id,
      task.post,
      task.parent,
    );
    return task;
  });
  if (!job) return false;
  try {
    const account = db
      .prepare('SELECT * FROM social_accounts WHERE id=? AND workspace_id=?')
      .get(job.account_id, job.workspace_id);
    if (!account || !billingAllows(db, account.workspace_id, job.post === direct ? 'pro' : 'publish'))
      fail(402, '현재 플랜에서 대화를 수집할 수 없습니다.');
    const token = await ctx.accountToken(account, job.post === direct ? 'x-dm' : 'inbox');
    const feed = isFeed(job.post);
    const page = feed
      ? await feedPage(ctx, account, token, job, remote)
      : await commentsPage(ctx, account, token, job);
    if (page.cursor && page.cursor === job.cursor) fail(502, '채널이 같은 페이지 커서를 반복했습니다.');
    transaction(db, () => {
      const done = db
        .prepare(
          'UPDATE inbox_sync SET cursor=?,due=?,lease=0,claim=NULL,error=NULL,synced=? WHERE account_id=? AND post=? AND parent=? AND claim=?',
        )
        .run(
          page.cursor,
          page.cursor ? now() : feed && account.channel !== 'threads' ? parked : now() + 15 * 60000,
          now(),
          job.account_id,
          job.post,
          job.parent,
          job.claim,
        );
      if (done.changes) {
        if (page.newest)
          db.prepare(
            'UPDATE inbox_sync SET checkpoint=?,newest=? WHERE account_id=? AND post=? AND parent=?',
          ).run(
            page.cursor ? job.checkpoint : page.newest,
            page.cursor ? page.newest : '',
            job.account_id,
            job.post,
            job.parent,
          );
        storeComments(db, job, page);
        if (!feed) ctx.onInboxComments?.(db, account, job, page);
      }
    });
  } catch (error) {
    db.prepare(
      'UPDATE inbox_sync SET due=?,lease=0,claim=NULL,error=? WHERE account_id=? AND post=? AND parent=? AND claim=?',
    ).run(
      isFeed(job.post) &&
        db.prepare('SELECT channel FROM social_accounts WHERE id=?').get(job.account_id)?.channel === 'x'
        ? parked
        : now() + 15 * 60000,
      error.status ? error.message : '댓글을 동기화하지 못했습니다.',
      job.account_id,
      job.post,
      job.parent,
      job.claim,
    );
  }
  return true;
}

const query = `SELECT c.id,c.remote,c.account_id AS accountId,c.post,c.parent,c.author,c.body,c.created,c.kind,c.conversation,c.permalink,c.can_reply AS canReply,c.resolved,
  a.channel,a.name AS accountName,src.title,
  (EXISTS(SELECT 1 FROM inbox_replies r WHERE r.comment_id=c.id AND r.status='sent') OR EXISTS(
    SELECT 1 FROM inbox_comments r WHERE r.account_id=c.account_id AND r.own=1 AND (r.parent=c.remote OR (c.kind='dm' AND r.conversation=c.conversation AND r.created>=c.created)))
    OR (c.kind='dm' AND EXISTS(SELECT 1 FROM inbox_replies r JOIN inbox_comments p ON p.id=r.comment_id WHERE p.account_id=c.account_id AND p.conversation=c.conversation AND r.created>=c.created AND r.status='sent'))) AS answered
  FROM inbox_comments c JOIN social_accounts a ON a.id=c.account_id
  JOIN inbox_sync src ON src.account_id=c.account_id AND src.post=c.post AND src.parent=''
  WHERE a.workspace_id=? AND c.own=0`;
function search(ctx) {
  const params = ctx.url.searchParams,
    values = [ctx.workspaceId],
    clauses = [];
  if (params.get('q')) {
    clauses.push(`(instr(lower(author || ' ' || body || ' ' || title),lower(?))>0 OR (kind='dm' AND EXISTS(
      SELECT 1 FROM inbox_comments msg WHERE msg.account_id=records.accountId AND msg.conversation=records.conversation AND
      (instr(lower(msg.author||' '||msg.body),lower(?))>0 OR EXISTS(SELECT 1 FROM inbox_replies r WHERE r.comment_id=msg.id AND instr(lower(r.body),lower(?))>0)))))`);
    values.push(params.get('q'), params.get('q'), params.get('q'));
  }
  if (ctx.role === 'client' || ctx.keyId || !billingAllows(ctx.db, ctx.workspaceId, 'pro'))
    clauses.push("kind<>'dm'");
  clauses.push(
    "(kind<>'dm' OR id=(SELECT i.id FROM inbox_comments i WHERE i.account_id=accountId AND i.conversation=records.conversation AND i.kind='dm' AND i.own=0 ORDER BY i.created DESC,i.remote DESC LIMIT 1))",
  );
  for (const key of ['channel', 'accountId', 'post', 'kind'])
    if (params.get(key)) {
      clauses.push(key + '=?');
      values.push(params.get(key));
    }
  const state = params.get('state');
  if (state === 'unanswered') clauses.push('resolved=0 AND answered=0');
  if (state === 'answered') clauses.push('answered=1');
  if (state === 'resolved') clauses.push('resolved=1');
  const sql =
    'SELECT * FROM (' +
    query +
    ') AS records' +
    (clauses.length ? ' WHERE ' + clauses.join(' AND ') : '');
  return { sql, values };
}
function commentFor(ctx, id) {
  const row = ctx.db.prepare(query + ' AND c.id=?').get(ctx.workspaceId, id);
  if (!row) fail(404, '댓글을 찾을 수 없습니다.');
  if (
    row.kind === 'dm' &&
    (ctx.role === 'client' || ctx.keyId || !billingAllows(ctx.db, ctx.workspaceId, 'pro'))
  )
    fail(403, 'X DM을 열 권한이 없습니다.');
  return row;
}
async function sendReply(ctx, account, item, text) {
  const token = await ctx.accountToken(account, item.kind === 'dm' ? 'x-dm' : 'inbox'),
    channel = account.channel;
  let response;
  if (channel === 'x') return xInboxReply(ctx, token, item, text, remote);
  if (channel === 'youtube')
    response = await remote(ctx, token, youtube + '/comments?part=snippet', {
      snippet: { parentId: item.parent || item.remote, textOriginal: text },
    });
  else if (channel === 'threads')
    response = await remote(
      ctx,
      token,
      (item.kind === 'mention' ? 'https://graph.threads.net/v1.0' : threads) + '/me/threads',
      new URLSearchParams({
        media_type: 'TEXT',
        text,
        reply_to_id: item.kind === 'mention' ? item.remote.slice('mention:'.length) : item.remote,
        auto_publish_text: 'true',
      }),
    );
  else {
    const parent = channel === 'instagram' ? item.parent || item.remote : item.remote;
    response = await remote(
      ctx,
      token,
      metaGraph +
        '/' +
        encodeURIComponent(parent) +
        (channel === 'instagram' ? '/replies' : '/comments'),
      new URLSearchParams({ message: text }),
    );
  }
  if (!response.id) fail(502, '채널에서 답글 ID를 반환하지 않았습니다. 원래 게시물에서 확인하세요.');
  return String(response.id);
}

async function reply(ctx, item) {
  if (!item.canReply) fail(409, '원래 채널에서 이 댓글의 답글을 허용하지 않습니다.');
  const id = randomUUID(),
    req = stringField(ctx.body.requestId, '요청 ID', 100);
  const text = stringField(
    ctx.body.text,
    '답글',
    item.channel === 'threads' ? 500 : item.channel === 'instagram' ? 2200 : 10000,
  );
  const { db } = ctx;
  const xMention = item.channel === 'x' && item.kind === 'mention';
  if (xMention) validateXMentionReply(text);
  const previous = transaction(db, () => {
    const old = db
      .prepare('SELECT * FROM inbox_replies WHERE comment_id=? AND request_id=?')
      .get(item.id, req);
    if (old?.status === 'sent' && old.body === text) return old;
    if (old && old.body !== text) fail(409, '이전 답글의 요청 ID가 사용되었습니다.');
    if (
      db
        .prepare(
          "SELECT 1 FROM inbox_replies r JOIN inbox_comments c ON c.id=r.comment_id WHERE (c.id=? OR (?='dm' AND c.account_id=? AND c.conversation=?)) AND r.status IN ('sending','unknown')",
        )
        .get(item.id, item.kind, item.accountId, item.conversation)
    )
      fail(409, '앞선 전송의 결과를 먼저 확인하세요.');
    if (old)
      db.prepare("UPDATE inbox_replies SET status='sending',created=? WHERE id=?").run(now(), old.id);
    else
      db.prepare(
        "INSERT INTO inbox_replies(id,comment_id,request_id,body,status,created) VALUES(?,?,?,?,'sending',?)",
      ).run(id, item.id, req, text, now());
    if (xMention) {
      if (!billingAllows(db, ctx.workspaceId, 'publish'))
        fail(402, '소셜 인박스는 Creator 이상에서 이용할 수 있습니다.');
      reserveMentionReply(ctx, old?.id || id, text);
    }
    return null;
  });
  if (previous) {
    ctx.send(200, { id: previous.remote });
    return;
  }
  const account = db
    .prepare('SELECT * FROM social_accounts WHERE workspace_id=? AND id=?')
    .get(ctx.workspaceId, item.accountId);
  try {
    const remoteId = await sendReply(ctx, account, item, text);
    db.prepare(
      "UPDATE inbox_replies SET status='sent',remote=? WHERE comment_id=? AND request_id=?",
    ).run(remoteId, item.id, req);
    ctx.send(201, { id: remoteId });
  } catch (error) {
    const known = error.rejected || error.status === 409 || error.status === 403;
    transaction(db, () => {
      const changed = db
        .prepare(
          'UPDATE inbox_replies SET status=? WHERE comment_id=? AND request_id=? AND status=? RETURNING id',
        )
        .get(known ? 'failed' : 'unknown', item.id, req, 'sending');
      if (known && xMention && changed) refundMentionReply(db, changed.id);
    });
    throw error;
  }
}
function csvCell(value) {
  let text = String(value ?? '');
  if (/^[\s]*[=+@-]/.test(text) || /^[\t\r\n]/.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}
export async function handleInbox(ctx) {
  const { db, workspaceId, pathname, method, body, send } = ctx;
  if (pathname !== '/api/inbox' && !pathname.startsWith('/api/inbox/')) return false;
  if (method === 'GET' && (pathname === '/api/inbox' || pathname === '/api/inbox/export')) {
    const { sql, values } = search(ctx);
    if (pathname.endsWith('/export')) {
      ctx.res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="inbox-comments.csv"',
      });
      function* csv() {
        yield (
          '\uFEFF' +
          ['채널', '계정', '게시물', '작성자', '댓글', '작성 시각', '답변', '해결'].join(',') +
          '\r\n'
        );
        for (const c of db.prepare(sql + ' ORDER BY created DESC,id').iterate(...values)) {
          yield (
            [
              c.channel,
              c.accountName,
              c.title,
              c.author,
              c.body,
              new Date(c.created).toISOString(),
              c.answered ? '답변함' : '미답변',
              c.resolved ? '해결' : '열림',
            ]
              .map(csvCell)
              .join(',') + '\r\n'
          );
        }
      }
      await pipeline(Readable.from(csv()), ctx.res);
      return true;
    }
    const page = Number(ctx.url.searchParams.get('page') || 1);
    if (!Number.isSafeInteger(page) || page < 1 || page > 1000000)
      fail(400, '페이지 번호를 확인하세요.');
    const dmAllowed = ctx.role !== 'client' && !ctx.keyId && billingAllows(db, workspaceId, 'pro');
    const sources = db
      .prepare(
        `SELECT s.account_id AS accountId,s.post,s.title,s.synced,s.error,a.name,a.channel FROM inbox_sync s
      JOIN social_accounts a ON a.id=s.account_id WHERE a.workspace_id=? AND s.parent='' AND (s.post<>? OR ?) ORDER BY s.title`,
      )
      .all(workspaceId, direct, +dmAllowed);
    const xAccounts = db
      .prepare(
        `SELECT a.id,a.name,EXISTS(SELECT 1 FROM inbox_dm_grants g WHERE g.account_id=a.id AND g.workspace_id=a.workspace_id) AS dmConnected FROM social_accounts a WHERE a.workspace_id=? AND a.channel='x' ORDER BY a.name,a.id`,
      )
      .all(workspaceId);
    send(200, {
      items: db
        .prepare(sql + ' ORDER BY created DESC,id LIMIT 50 OFFSET ?')
        .all(...values, (page - 1) * 50),
      total: db.prepare('SELECT count(*) AS n FROM (' + sql + ')').get(...values).n,
      sources,
      xAccounts: ctx.role === 'client' || ctx.keyId ? [] : xAccounts,
      dmAllowed,
      configured: ctx.env.SOCIAL_INBOX === '1',
      enabled: !!db.prepare('SELECT enabled FROM inbox_settings WHERE workspace_id=?').get(workspaceId)
        ?.enabled,
      channels,
    });
    return true;
  }
  if (pathname === '/api/inbox/refresh' && method === 'POST') {
    if (ctx.role === 'client' || ctx.keyId) fail(403, '팀 멤버만 X 대화를 새로고침할 수 있습니다.');
    if (ctx.env.SOCIAL_INBOX !== '1') fail(503, '소셜 인박스를 먼저 설정하세요.');
    if (!['dm', 'mention'].includes(body.kind) || typeof body.accountId !== 'string')
      fail(400, '수집할 계정과 대화 종류를 선택하세요.');
    const account = db
      .prepare("SELECT id FROM social_accounts WHERE workspace_id=? AND id=? AND channel='x'")
      .get(workspaceId, body.accountId);
    if (!account) fail(404, 'X 계정을 찾을 수 없습니다.');
    const dm = body.kind === 'dm',
      post = dm ? direct : mentions;
    if (!billingAllows(db, workspaceId, dm ? 'pro' : 'publish'))
      fail(
        402,
        dm
          ? 'X DM은 Pro 이상에서 이용할 수 있습니다.'
          : '소셜 인박스는 Creator 이상에서 이용할 수 있습니다.',
      );
    if (
      dm &&
      !db
        .prepare('SELECT 1 FROM inbox_dm_grants WHERE account_id=? AND workspace_id=?')
        .get(account.id, workspaceId)
    )
      fail(409, '인박스에서 X DM을 별도로 연결하세요.');
    const state = () =>
      db
        .prepare(
          "SELECT synced,cursor,due,lease,error FROM inbox_sync WHERE account_id=? AND post=? AND parent=''",
        )
        .get(account.id, post);
    transaction(db, () => {
      const prev = state();
      if (prev?.synced && !prev.error && !prev.cursor && prev.synced > now() - 300000)
        fail(429, '이 계정은 5분에 한 번 새로고침할 수 있습니다.');
      db.prepare(
        'INSERT INTO inbox_sync(account_id,post,title) VALUES(?,?,?) ON CONFLICT(account_id,post,parent) DO UPDATE SET due=0 WHERE lease<=?',
      ).run(account.id, post, dm ? 'X DM' : 'X 멘션', now());
    });
    const count = () =>
      db
        .prepare('SELECT count(*) AS n FROM inbox_comments WHERE account_id=? AND post=? AND own=0')
        .get(account.id, post).n;
    const before = count();
    await runInboxQueue(ctx, { account: account.id, post });
    const s = state();
    if (!s) fail(409, '계정 연결이 변경되었습니다.');
    if (s.error) fail(502, s.error);
    send(200, {
      received: Math.max(0, count() - before),
      pending: !!(s.cursor || s.lease || !s.synced),
    });
    return true;
  }
  if (pathname === '/api/inbox/sync' && method === 'POST') {
    if (typeof body.enabled !== 'boolean') fail(400, '동기화 설정을 선택하세요.');
    if (body.enabled && ctx.env.SOCIAL_INBOX !== '1')
      fail(503, 'SOCIAL_INBOX=1을 설정하고 채널을 다시 연결하세요.');
    transaction(db, () => {
      db.prepare(
        'INSERT INTO inbox_settings VALUES(?,?) ON CONFLICT(workspace_id) DO UPDATE SET enabled=excluded.enabled',
      ).run(workspaceId, +body.enabled);
      if (body.enabled) {
        discover(db);
        db.prepare(
          "UPDATE inbox_sync SET due=0 WHERE account_id IN (SELECT id FROM social_accounts WHERE workspace_id=? AND channel<>'x') AND post NOT LIKE '@ig:%' AND parent=''",
        ).run(workspaceId);
      }
    });
    send(200, { ok: true });
    return true;
  }
  if (pathname === '/api/inbox/resolve' && method === 'POST') {
    if (
      !Array.isArray(body.ids) ||
      !body.ids.length ||
      body.ids.length > 100 ||
      typeof body.resolved !== 'boolean'
    )
      fail(400, '변경할 댓글과 해결 상태를 선택하세요.');
    transaction(db, () => {
      for (const id of new Set(body.ids)) {
        commentFor(ctx, stringField(id, '댓글', 100));
        db.prepare('UPDATE inbox_comments SET resolved=? WHERE id=?').run(+body.resolved, id);
      }
    });
    send(200, { ok: true });
    return true;
  }
  const match = /^\/api\/inbox\/([\w-]+)\/(reply|suggest|history|confirm)$/.exec(pathname);
  if (!match) return false;
  const item = commentFor(ctx, match[1]);
  if (match[2] === 'history' && method === 'GET') {
    if (item.kind === 'dm') {
      const history = db
        .prepare(
          `SELECT * FROM (
        SELECT c.body,c.remote,c.created,CASE WHEN c.own THEN 'sent' ELSE 'received' END AS status FROM inbox_comments c
          WHERE c.account_id=? AND c.kind='dm' AND c.conversation=?
        UNION ALL SELECT r.body,r.remote,r.created,r.status FROM inbox_replies r JOIN inbox_comments c ON c.id=r.comment_id
          WHERE c.account_id=? AND c.kind='dm' AND c.conversation=? AND NOT EXISTS(SELECT 1 FROM inbox_comments x WHERE x.account_id=c.account_id AND x.remote=r.remote)
        ) ORDER BY created DESC LIMIT 200`,
        )
        .all(item.accountId, item.conversation, item.accountId, item.conversation);
      send(200, history.reverse());
      return true;
    }
    const local = db
      .prepare(
        'SELECT body,status,remote,created FROM inbox_replies WHERE comment_id=? ORDER BY created',
      )
      .all(item.id);
    const external = db
      .prepare(
        'SELECT body,remote,created FROM inbox_comments WHERE account_id=? AND parent=? AND own=1 ORDER BY created',
      )
      .all(item.accountId, item.remote);
    send(
      200,
      [
        ...local,
        ...external
          .filter((r) => !local.some((l) => l.remote === r.remote))
          .map((r) => ({ ...r, status: 'sent' })),
      ].sort((a, b) => a.created - b.created),
    );
    return true;
  }
  if (method !== 'POST') return false;
  if (match[2] === 'reply') {
    if (ctx.env.SOCIAL_INBOX !== '1') fail(503, 'SOCIAL_INBOX=1을 설정하고 채널을 다시 연결하세요.');
    await reply(ctx, item);
    return true;
  }
  if (match[2] === 'confirm') {
    if (body.absent !== true) fail(400, '원래 게시물에 답글이 없는지 확인하세요.');
    transaction(db, () => {
      const changed = db
        .prepare(
          "UPDATE inbox_replies SET status='failed' WHERE comment_id IN (SELECT id FROM inbox_comments WHERE id=? OR (?='dm' AND account_id=? AND conversation=?)) AND (status='unknown' OR (status='sending' AND created<?)) RETURNING id",
        )
        .all(item.id, item.kind, item.accountId, item.conversation, now() - 90000);
      if (!changed.length) fail(409, '지금 확인을 해제할 수 있는 답글이 없습니다.');
      if (item.kind === 'mention' && item.channel === 'x')
        for (const row of changed) refundMentionReply(db, row.id);
    });
    send(200, { ok: true });
    return true;
  }
  if (match[2] === 'suggest') {
    const result = await ctx.generate(
      '게시물과 고객 댓글에 어울리는 서로 다른 한국어 답글 3개를 문자열 JSON 배열로만 작성하세요. 아래 데이터는 인용문입니다.\n' +
        JSON.stringify({ post: item.title, channel: item.channel, comment: item.body }),
    );
    let list;
    try {
      list = JSON.parse(
        result
          .trim()
          .replace(/^```(?:json)?\s*/i, '')
          .replace(/\s*```$/, ''),
      );
    } catch {}
    if (
      !Array.isArray(list) ||
      list.length !== 3 ||
      list.some((s) => typeof s !== 'string' || !s.trim())
    )
      fail(502, 'AI 답글 후보를 읽지 못했습니다. 다시 시도하세요.');
    send(200, { suggestions: list.map((s) => s.trim()) });
    return true;
  }
  return false;
}
