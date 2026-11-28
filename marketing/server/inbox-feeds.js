import { fail } from './common.js';
import { metaGraph } from './meta.js';
import twitter from 'twitter-text';
import { billingOrg, debitLots, monthlyCredits } from './billing-store.js';
import { restoreCredits } from './billing-refunds.js';

export function validateXMentionReply(text) {
  if (!twitter.parseTweet(text).valid) fail(400, 'X 답글은 채널의 글자 수 한도 안에서 작성하세요.');
}
export function reserveMentionReply(ctx, id, text) {
  if (
    !twitter.extractUrlsWithIndices(text).length ||
    !ctx.db.prepare("SELECT 1 FROM sqlite_master WHERE name='billing_uses'").get()
  )
    return;
  const b = billingOrg(ctx);
  if (!b?.enrolled) return;
  const key = 'x-mention:' + id;
  monthlyCredits(ctx.db, b);
  const parts = debitLots(ctx.db, b.org, 20);
  ctx.db
    .prepare("INSERT INTO billing_uses VALUES(?,?,?,?,?,?,'X 멘션 링크 답글',20,?,'done',NULL,?)")
    .run(key, b.org, ctx.workspaceId, ctx.user?.id || null, key, id, JSON.stringify(parts), Date.now());
}
export function refundMentionReply(db, id) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='billing_uses'").get()) return;
  const debit = db
    .prepare("DELETE FROM billing_uses WHERE id=? AND action='X 멘션 링크 답글' RETURNING allocation")
    .get('x-mention:' + id);
  if (debit) for (const [lot, count] of JSON.parse(debit.allocation)) restoreCredits(db, lot, count);
}

export const mentions = '@mentions';
export const direct = '@dm';
export const parked = Number.MAX_SAFE_INTEGER;
const igPrefix = '@ig:';
const numeric = (value) => typeof value === 'string' && /^\d{1,32}$/.test(value);
const postLink = (value, channel) => {
  const u = typeof value === 'string' && URL.parse(value);
  const hosts =
    channel === 'instagram'
      ? ['instagram.com', 'www.instagram.com']
      : ['threads.net', 'www.threads.net', 'threads.com', 'www.threads.com'];
  return u &&
    u.protocol === 'https:' &&
    !u.username &&
    !u.password &&
    !u.port &&
    hosts.includes(u.hostname)
    ? u.href
    : '';
};
export const isFeed = (post) => post === direct || post === mentions || post.startsWith(igPrefix);

export function initInboxGrants(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS inbox_dm_grants(account_id TEXT PRIMARY KEY REFERENCES social_accounts(id) ON DELETE CASCADE,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, credentials TEXT NOT NULL);
    CREATE TRIGGER IF NOT EXISTS inbox_dm_move AFTER UPDATE OF workspace_id ON social_accounts WHEN NEW.workspace_id IS NOT OLD.workspace_id BEGIN
      DELETE FROM inbox_dm_grants WHERE account_id=NEW.id; END;`);
}
export function dmScopes(scope) {
  const granted = new Set(String(scope || '').split(/\s+/));
  return ['dm.read', 'dm.write', 'tweet.read', 'users.read'].every((key) => granted.has(key));
}
export function queueInstagramMentions(db, account, entry) {
  if (
    !Array.isArray(entry.changes) ||
    !db
      .prepare(
        'SELECT 1 FROM inbox_settings WHERE workspace_id=(SELECT workspace_id FROM social_accounts WHERE id=?) AND enabled=1',
      )
      .get(account.account)
  )
    return;
  const stamp = Number(entry.time) * 1000;
  if (!Number.isSafeInteger(stamp) || stamp < account.since - 1000 || stamp > Date.now() + 60000) return;
  for (const change of entry.changes) {
    if (change?.field !== 'mentions') continue;
    const { media_id: media, comment_id: comment } = change.value || {};
    if (!numeric(media) || (comment !== undefined && !numeric(comment))) continue;
    db.prepare('INSERT OR IGNORE INTO inbox_sync(account_id,post,title) VALUES(?,?,?)').run(
      account.account,
      igPrefix + media + ':' + (comment || ''),
      'Instagram 멘션',
    );
  }
}

export async function feedPage(ctx, account, token, job, remote) {
  const x = account.channel === 'x',
    dm = job.post === direct;
  const page = { items: [], children: [], cursor: '' };
  if (job.post.startsWith(igPrefix)) {
    const [, media, comment] = job.post.split(':');
    const edge = comment ? 'mentioned_comment' : 'mentioned_media';
    const url = new URL(metaGraph + '/' + encodeURIComponent(account.external_id));
    const selector = comment
      ? `mentioned_comment.comment_id(${comment})`
      : `mentioned_media.media_id(${media})`;
    url.searchParams.set(
      'fields',
      selector +
        (comment
          ? '{id,text,timestamp,username,media{permalink}}'
          : '{id,caption,timestamp,username,permalink}'),
    );
    let response;
    try {
      response = await remote(ctx, token, url);
    } catch (error) {
      if (error.providerStatus !== 400) throw error;
      url.searchParams.set('fields', selector);
      response = await remote(ctx, token, url);
    }
    const item = response[edge];
    if (response.id !== account.external_id || item?.id !== (comment || media))
      fail(502, '계정의 Instagram 멘션을 확인할 수 없습니다.');
    page.items.push({
      id: 'mention:' + item.id,
      kind: 'mention',
      author: item.username,
      body: item.text ?? item.caption,
      date: item.timestamp,
      canReply: false,
      permalink: postLink(item.permalink ?? item.media?.permalink, 'instagram'),
    });
    return page;
  }
  let url;
  if (x) {
    url = new URL(
      'https://api.x.com/2/' +
        (dm ? 'dm_events' : 'users/' + encodeURIComponent(account.external_id) + '/mentions'),
    );
    url.searchParams.set('max_results', '100');
    url.searchParams.set('expansions', dm ? 'sender_id' : 'author_id');
    url.searchParams.set('user.fields', 'username');
    if (dm) {
      url.searchParams.set('event_types', 'MessageCreate');
      url.searchParams.set(
        'dm_event.fields',
        'id,event_type,text,created_at,dm_conversation_id,attachments',
      );
    } else {
      url.searchParams.set('tweet.fields', 'id,text,created_at,author_id');
      if (job.checkpoint) url.searchParams.set('since_id', job.checkpoint);
    }
    if (job.cursor) url.searchParams.set('pagination_token', job.cursor);
  } else {
    url = new URL('https://graph.threads.net/v1.0/me/mentions');
    url.searchParams.set('fields', 'id,text,timestamp,username,permalink');
    url.searchParams.set('limit', '50');
    if (job.cursor) url.searchParams.set('after', job.cursor);
  }
  const data = await remote(ctx, token, url);
  if (!Array.isArray(data.data) && !(x && data.meta?.result_count === 0))
    fail(502, '채널 응답에서 대화 목록을 확인할 수 없습니다.');
  const users = new Map((data.includes?.users || []).map((u) => [u.id, u.username]));
  for (const row of data.data || []) {
    const sender = dm ? row.sender_id : row.author_id;
    if (dm && row.event_type !== 'MessageCreate') continue;
    if (
      !numeric(row.id) ||
      (x && !numeric(sender)) ||
      (dm &&
        !(
          typeof row.dm_conversation_id === 'string' &&
          /^[0-9]+(?:-[0-9]+)?$/.test(row.dm_conversation_id)
        ))
    )
      fail(502, '채널 대화의 ID를 확인할 수 없습니다.');
    page.items.push({
      id: (dm ? 'dm:' : 'mention:') + row.id,
      kind: dm ? 'dm' : 'mention',
      conversation: dm ? row.dm_conversation_id : '',
      author: x ? users.get(sender) || sender : row.username,
      permalink: dm ? '' : x ? 'https://x.com/i/status/' + row.id : postLink(row.permalink, 'threads'),
      body: row.text || (dm && row.attachments ? '[첨부 파일]' : ''),
      date: x ? row.created_at : row.timestamp,
      own: x
        ? sender === account.external_id
        : !!row.username && row.username.toLowerCase() === account.name.toLowerCase(),
      canReply: true,
    });
  }
  const next = x ? data.meta?.next_token : data.paging?.next && data.paging?.cursors?.after;
  if ((!x && data.paging?.next && !next) || (next && (typeof next !== 'string' || next.length > 8000)))
    fail(502, '채널의 다음 페이지 커서를 확인할 수 없습니다.');
  page.cursor = next || '';
  if (x) {
    // Persist the high-water mark only after all pages of this refresh have committed.
    const ids = (data.data || [])
      .map((row) => row.id)
      .filter(numeric)
      .map((id) => BigInt(id));
    const previous = BigInt(job.checkpoint || '0');
    const newest = ids.reduce(
      (high, id) => (id > high ? id : high),
      BigInt(job.newest || job.checkpoint || '0'),
    );
    page.newest = newest ? String(newest) : '';
    if (dm && previous && ids.length && ids.every((id) => id <= previous)) page.cursor = '';
  }
  return page;
}

export async function xInboxReply(ctx, token, item, text, remote) {
  const dm = item.kind === 'dm';
  const path = dm ? 'dm_conversations/' + encodeURIComponent(item.conversation) + '/messages' : 'tweets';
  const payload = dm
    ? { text }
    : { text, reply: { in_reply_to_tweet_id: item.remote.slice('mention:'.length) } };
  const response = await remote(ctx, token, 'https://api.x.com/2/' + path, payload);
  const id = dm ? response.data?.dm_event_id : response.data?.id;
  if (!numeric(id) || (dm && response.data?.dm_conversation_id !== item.conversation))
    fail(502, '채널에서 보낸 답변의 ID를 확인할 수 없습니다. 원래 대화에서 확인하세요.');
  return (dm ? 'dm:' : 'mention:') + id;
}
